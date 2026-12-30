/*
 * Clinnamon — chat tab
 *
 * Talks to Claude Code in headless mode:
 *   claude -p --output-format stream-json --include-partial-messages [--resume <id>]
 * The prompt is written on stdin (not argv, so it never shows up in `ps`).
 * Replies stream in token by token; the conversation continues with --resume.
 * Usage counts against the user's own Claude plan, exactly as in a terminal.
 */

const Main = imports.ui.main;
const St = imports.gi.St;
const Clutter = imports.gi.Clutter;
const Gio = imports.gi.Gio;
const GLib = imports.gi.GLib;
const Pango = imports.gi.Pango;
const Meta = imports.gi.Meta;
const GdkPixbuf = imports.gi.GdkPixbuf;

// The applet's own files: the way of Cinnamon 6.8, or the older one that 6.6 still needs.
const Extension = imports.ui.extension;
const Me = Extension.getCurrentExtension ? Extension.getCurrentExtension().imports : null;
const local = name => (Me ? Me[name] : require("./" + name + ".js")).exports_;
const U = local("util");
const History = local("history");
const Files = local("files");
const Activity = local("activity");
const { _, fmt, UUID } = U;

/* Model choices offered by the selector. "" = the default from the settings
   (or Claude Code's own default when that is empty too). */
const MODELS = [
    ["", "Default"],
    ["fable", "Fable"],
    ["opus", "Opus"],
    ["sonnet", "Sonnet"],
    ["haiku", "Haiku"],
];

const MODEL_TIPS = {
    "": () => _("Claude Code's default model for your plan"),
    "fable": () => _("Fable: the most capable model"),
    "opus": () => _("Opus: very capable, for demanding tasks"),
    "sonnet": () => _("Sonnet: fast and capable, good everyday choice"),
    "haiku": () => _("Haiku: the fastest, uses the least of your limits"),
};

/* Tool sets per permission level (see the "chat-tools" setting). */
const TOOL_MODES = {
    none: ["--tools", ""],
    read: ["--tools", "Read,Glob,Grep,WebSearch,WebFetch",
           "--allowedTools", "Read,Glob,Grep,WebSearch,WebFetch"],
    edit: ["--tools", "default", "--permission-mode", "acceptEdits",
           "--allowedTools", "Read,Glob,Grep,WebSearch,WebFetch,Edit,Write"],
    all: ["--tools", "default", "--dangerously-skip-permissions"],
};

const findClaude = U.findClaude;
const SETTINGS_CHAT_PAGE = 2;   // its rank in settings-schema.json
const HISTORY_PAGE = 50;   // messages shown at a time when a conversation is reopened

/* Minimal Markdown → Pango markup: code blocks, inline code, bold, italic,
   headings, bullets, links. Everything else is escaped. */
function mdToPango(md) {
    let esc = s => GLib.markup_escape_text(s, -1);
    let out = [];
    let parts = md.split(/```[^\n]*\n?/);
    parts.forEach((part, i) => {
        if (i % 2 === 1) {
            out.push("<span font_family=\"monospace\" size=\"small\" background=\"#00000055\">" +
                     esc(part.replace(/\n$/, "")) + "</span>" + (i < parts.length - 1 ? "\n" : ""));
            return;
        }
        let lines = part.split("\n").map(line => {
            let h = /^(#{1,6})\s+(.*)$/.exec(line);
            if (h) return (h[1].length <= 2 ? "<span size=\"larger\" weight=\"bold\">" : "<span weight=\"bold\">") + inline(h[2]) + "</span>";
            let b = /^(\s*)[-*+]\s+(.*)$/.exec(line);
            if (b) return b[1] + "•  " + inline(b[2]);
            return inline(line);
        });
        out.push(lines.join("\n"));
    });
    return out.join("");
}

/* Inline Markdown → Pango: code, bold, italic, links. */
function inline(text) {
    let esc = s => GLib.markup_escape_text(s, -1);
    // protect inline code first, so bold/italic may span around it
    let codes = [];
    text = text.replace(/`([^`]+)`/g, (m, c) => { codes.push(c); return "\uE000" + (codes.length - 1) + "\uE000"; });
    let s = esc(text);
    s = s.replace(/\*\*(.+?)\*\*/g, "<b>$1</b>");
    s = s.replace(/(^|[^*\w])\*([^*\s][^*]*?)\*(?!\w)/g, "$1<i>$2</i>");
    s = s.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, "<u>$1</u> <span alpha=\"60%\">($2)</span>");
    return s.replace(/\uE000(\d+)\uE000/g, (m, i) => "<span font_family=\"monospace\" size=\"smaller\" background=\"#8890a0\" bgalpha=\"22%\">\u2009" + esc(codes[+i]) + "\u2009</span>");
}

const TABLE_SEP = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;

function tableCells(line) {
    let t = line.trim().replace(/^\|/, "").replace(/\|$/, "");
    let cells = [], cur = "", tick = false;
    for (let i = 0; i < t.length; i++) {
        let ch = t[i];
        if (ch === "\\" && t[i + 1] === "|") { cur += "|"; i++; continue; }
        if (ch === "`") tick = !tick;
        if (ch === "|" && !tick) { cells.push(cur.trim()); cur = ""; continue; }
        cur += ch;
    }
    cells.push(cur.trim());
    return cells;
}

/* A single label draws at most 16384 glyphs (65536 vertices): beyond that its height
   is right but the rest stays blank. Cut long texts into pieces well under that, at a
   blank line if possible, else a line end, else a space. The separator is dropped. */
const MAX_LABEL = 8000;
function splitLong(text, blankLines) {
    let out = [];
    while (text.length > MAX_LABEL) {
        let cut = blankLines ? text.lastIndexOf("\n\n", MAX_LABEL) : -1, sep = 2;
        if (cut < MAX_LABEL / 2) { cut = text.lastIndexOf("\n", MAX_LABEL); sep = 1; }
        if (cut <= 0) { cut = text.lastIndexOf(" ", MAX_LABEL); sep = 1; }
        if (cut <= 0) {
            cut = MAX_LABEL; sep = 0;
            if (/[\uD800-\uDBFF]/.test(text[cut - 1])) cut--;   // keep emoji whole
        }
        out.push(text.slice(0, cut));
        text = text.slice(cut + sep);
    }
    out.push(text);
    return out;
}

/* Split Markdown into text, code and table blocks. An unclosed fence (a reply
   still streaming) runs to the end. */
function splitTables(md) {
    let lines = md.split("\n"), blocks = [], text = [];
    let flush = () => { if (text.length) for (let t of splitLong(text.join("\n"), true)) blocks.push({ type: "text", md: t }); text = []; };
    for (let i = 0; i < lines.length; i++) {
        let line = lines[i];
        let f = /^\s*```\s*([\w+#.-]*)/.exec(line);
        if (f) {
            if (text.length && text[text.length - 1].trim() === "") text.pop();
            flush();
            let code = [];
            i++;
            while (i < lines.length && !/^\s*```\s*$/.test(lines[i])) { code.push(lines[i]); i++; }
            blocks.push({ type: "code", lang: f[1], code: code.join("\n") });
            if (i + 1 < lines.length && lines[i + 1].trim() === "") i++;
            continue;
        }
        if (line.includes("|") && i + 1 < lines.length && TABLE_SEP.test(lines[i + 1]) && lines[i + 1].includes("-")) {
            let head = tableCells(line);
            let align = tableCells(lines[i + 1]).map(c => /^:-+:$/.test(c) ? "center" : /-:$/.test(c) ? "right" : "left");
            let rows = [];
            i += 2;
            while (i < lines.length && lines[i].trim().includes("|") && lines[i].trim() !== "") { rows.push(tableCells(lines[i])); i++; }
            i--;
            // drop the blank line that usually surrounds a table: the block spacing replaces it
            if (text.length && text[text.length - 1].trim() === "") text.pop();
            flush();
            blocks.push({ type: "table", head, align, rows });
            if (i + 1 < lines.length && lines[i + 1].trim() === "") i++;
            continue;
        }
        text.push(line);
    }
    flush();
    return blocks;
}

/* Pasted images are kept in the cache for the thumbnails: drop those older than 3 days. */
let _purged = false;
let _nextViewId = 1;
async function purgeOldPastes() {
    if (_purged) return;
    _purged = true;
    let dir = GLib.build_filenamev([GLib.get_user_cache_dir(), UUID]);
    let limit = Date.now() - 3 * 86400e3;
    for (let f of await Files.list(dir, "standard::name,time::modified"))
        if (f.get_name().startsWith("paste-") && Files.modified(f) < limit) Files.remove(dir + "/" + f.get_name());
}

function toolSummary(name, input) {
    input = input || {};
    let arg = input.file_path || input.path || input.pattern || input.url || input.query || input.command || input.description || "";
    arg = String(arg).replace(GLib.get_home_dir(), "~");
    if (arg.length > 48) arg = "…" + arg.slice(-47);
    return arg ? name + " · " + arg : name;
}

/* Start and end of the word at a character position (positions count characters,
   not UTF-16 units: an emoji is one). */
function wordAt(text, pos) {
    let ch = Array.from(text), word = c => c !== undefined && /[\p{L}\p{N}_]/u.test(c);
    let from = pos, to = pos;
    while (word(ch[from - 1])) from--;
    while (word(ch[to])) to++;
    return from === to ? [pos, Math.min(pos + 1, ch.length)] : [from, to];
}

class ChatView {
    /* opts: { model, prompt, isVisible(): bool, onEntryPress(entry), onModelChanged(model), onPromptChanged() } */
    constructor(applet, opts) {
        this._applet = applet;      // gives access to settings
        this._opts = opts || {};
        this._model = this._opts.model || "";
        // system prompt: null = the default one, "" = none, otherwise an id
        this._promptId = typeof this._opts.prompt === "string" ? this._opts.prompt : null;
        this._editEntries = [];     // text fields of the prompt editor, while open
        this._cwdOverride = this._opts.cwd || null;   // this conversation's own working folder
        this._proc = null;
        this._sessionId = null;
        this._bubble = null;        // assistant bubble being streamed into
        this._text = "";
        this._renderQueued = 0;
        this._gotResult = false;
        this._stderr = "";

        this.actor = new St.BoxLayout({ vertical: true, style_class: "cu-chat", x_expand: true });

        // first line: the working folder (click to change it), and the actions on the right
        let bar = new St.BoxLayout({ style_class: "cu-chat-bar" });
        this._folderBtn = new St.Button({ style_class: "cu-path-btn", can_focus: true, reactive: true, y_align: Clutter.ActorAlign.CENTER });
        let pathRow = new St.BoxLayout({ style_class: "cu-ctx-path-row" });
        pathRow.add_child(new St.Icon({ icon_name: "folder-symbolic", style_class: "cu-ctx-icon", y_align: Clutter.ActorAlign.CENTER }));
        this._ctxPath = new St.Label({ style_class: "cu-ctx-path", y_align: Clutter.ActorAlign.CENTER });
        this._ctxPath.clutter_text.ellipsize = Pango.EllipsizeMode.MIDDLE;
        pathRow.add_child(this._ctxPath);
        pathRow.add_child(new St.Label({ text: "▾", style_class: "cu-ctx-path", y_align: Clutter.ActorAlign.CENTER }));
        this._folderBtn.set_child(pathRow);
        this._folderBtn.connect("clicked", () => this.toggleFolders());
        bar.add_child(this._folderBtn);
        bar.add_child(new St.Widget({ x_expand: true }));
        bar.add_child(U.iconButton("mail-attachment-symbolic", _("Attach files (or paste an image with Ctrl+V)"), () => applet._chooseFiles(this)));
        this._histBtn = U.iconButton("document-open-recent-symbolic", _("Conversation history: reopen or delete"), () => this.toggleHistory());
        bar.add_child(this._histBtn);
        bar.add_child(U.iconButton("document-new-symbolic", _("Start a new conversation"), () => this.reset()));
        this.actor.add_child(bar);

        // second line: how Claude answers here — permissions, model, system prompt
        let chips = new St.BoxLayout({ style_class: "cu-chips" });
        this._modeBtn = new St.Button({ style_class: "cu-model-chip", can_focus: true, reactive: true });
        let modeRow = new St.BoxLayout({ style_class: "cu-mode-row" });
        this._modeDot = new St.Label({ text: "●", y_align: Clutter.ActorAlign.CENTER });
        this._ctxMode = new St.Label({ y_align: Clutter.ActorAlign.CENTER });
        modeRow.add_child(this._modeDot);
        modeRow.add_child(this._ctxMode);
        this._modeBtn.set_child(modeRow);
        this._modeBtn.connect("clicked", () => {
            if (applet.menu.isOpen) applet.menu.close();
            applet.configureApplet(SETTINGS_CHAT_PAGE);
        });
        chips.add_child(this._modeBtn);
        this._modelBtn = new St.Button({ style_class: "cu-model-chip", can_focus: true, reactive: true });
        U.tip(this._modelBtn, _("Choose the model for the next messages"));
        this._modelBtn.connect("clicked", () => {
            this.updateContext();   // the default may have changed in Claude Code meanwhile
            this._modelRow.visible = !this._modelRow.visible;
            if (!this._modelRow.visible) this._versionRow.visible = false;
        });
        chips.add_child(this._modelBtn);
        this._promptBtn = new St.Button({ style_class: "cu-model-chip cu-prompt-chip", can_focus: true, reactive: true });
        this._promptBtn.connect("clicked", () => this.togglePrompts());
        chips.add_child(this._promptBtn);
        this.actor.add_child(chips);

        // model picker (hidden until the chip is clicked); a second row lists the
        // versions of one family when its small ▾ is clicked
        this._modelRow = new St.BoxLayout({ style_class: "cu-model-row", visible: false });
        this.actor.add_child(this._modelRow);
        this._versionRow = new St.BoxLayout({ style_class: "cu-model-row cu-version-row", visible: false });
        this.actor.add_child(this._versionRow);
        this._buildModelRow();

        // conversation
        // clip_to_allocation, on every scrolled area: without it the messages scrolled out
        // of view, whose text is reactive, still get the clicks meant for what is there
        this._scroll = new St.ScrollView({ clip_to_allocation: true, style_class: "cu-chat-scroll", x_expand: true, y_expand: true,
                                           hscrollbar_policy: St.PolicyType.NEVER,
                                           vscrollbar_policy: St.PolicyType.AUTOMATIC });
        this._list = new St.BoxLayout({ vertical: true, style_class: "cu-chat-list" });
        this._scroll.add_actor(this._list);
        this.actor.add_child(this._scroll);

        // history (takes the place of the conversation while open)
        this._histScroll = new St.ScrollView({ clip_to_allocation: true, style_class: "cu-chat-scroll", x_expand: true, y_expand: true, visible: false,
                                               hscrollbar_policy: St.PolicyType.NEVER,
                                               vscrollbar_policy: St.PolicyType.AUTOMATIC });
        this._histList = new St.BoxLayout({ vertical: true, style_class: "cu-hist-list" });
        this._histScroll.add_actor(this._histList);
        this.actor.add_child(this._histScroll);

        // Cinnamon repaints only the part of a scrolled list it believes changed,
        // and misses the strip along the scrollbar (bubbles looked cut on the right
        // until something forced a full repaint): repaint the whole view instead.
        // follow the bottom while the user is there (new text, late layout), stop
        // as soon as they scroll up; reaching the top of a reopened conversation
        // shows the previous messages
        this._follow = true;
        let vadj = this._scroll.vscroll.adjustment;
        vadj.connect("notify::value", adj => {
            if (!this._settingScroll) this._follow = adj.value >= adj.upper - adj.page_size - 24;
            if (this._olderEnd && !this._opening && adj.value <= 4 && adj.upper > adj.page_size) this._showEarlier();
        });
        let stick = adj => {
            if (!this._follow || this._noAutoScroll || this._loadingEarlier) return;
            this._settingScroll = true;
            adj.value = Math.max(0, adj.upper - adj.page_size);
            this._settingScroll = false;
        };
        vadj.connect("notify::upper", stick);
        vadj.connect("notify::page-size", stick);
        for (let [sv, list] of [[this._scroll, this._list], [this._histScroll, this._histList]]) {
            let redraw = () => sv.queue_redraw();
            sv.vscroll.adjustment.connect("notify::value", redraw);
            list.connect("notify::allocation", redraw);
        }

        // pasted images waiting to be sent
        this._attachments = [];
        this.viewId = _nextViewId++;
        purgeOldPastes();
        this._attachRow = new St.BoxLayout({ style_class: "cu-attach-row", visible: false });
        this.actor.add_child(this._attachRow);

        // input
        let input = new St.BoxLayout({ style_class: "cu-chat-input" });
        this._entry = new St.Entry({ style_class: "cu-chat-entry", x_expand: true, can_focus: true,
                                     hint_text: _("Ask Claude Code…") });
        this._entry.clutter_text.connect("activate", () => this.send());
        // Keys are caught on their way down (captured-event): the text field hands
        // them to the input method first, so its own key-press-event never sees them.
        //  - Ctrl+V / Shift+Insert: an image in the clipboard becomes an attachment
        //  - Page Up / Down, Ctrl+Home / End: scroll the conversation
        //  - on a message: Ctrl+C copies the selection, typing goes to the text field
        this.actor.connect("captured-event", (a, e) => {
            if (e.type() !== Clutter.EventType.KEY_PRESS) return Clutter.EVENT_PROPAGATE;
            let sym = e.get_key_symbol(), st = e.get_state();
            let paste = ((st & Clutter.ModifierType.CONTROL_MASK) && (sym === Clutter.KEY_v || sym === Clutter.KEY_V)) ||
                        ((st & Clutter.ModifierType.SHIFT_MASK) && sym === Clutter.KEY_Insert);
            if (paste && global.stage.key_focus === this._entry.clutter_text && this._clipboardImageType()) {
                this._pasteImage();
                return Clutter.EVENT_STOP;
            }
            let f = global.stage.key_focus;
            if (f && f._cuSelectable && this._messageKey(f, e)) return Clutter.EVENT_STOP;
            return this._scrollKey(e);
        });
        this._entry.connect("button-press-event", () => {
            if (this._opts.onEntryPress) this._opts.onEntryPress(this._entry);
            return Clutter.EVENT_PROPAGATE;
        });
        input.add_child(this._entry);
        this._sendBtn = new St.Button({ style_class: "cu-btn cu-send", can_focus: true, reactive: true });
        this._sendIcon = new St.Icon({ icon_name: "mail-send-symbolic", style_class: "cu-btn-icon" });
        this._sendBtn.set_child(this._sendIcon);
        this._sendBtn.connect("clicked", () => (this._proc ? this.stop() : this.send()));
        input.add_child(this._sendBtn);
        this.actor.add_child(input);
        this._input = input;

        this._showWelcome();
        this.updateContext();
    }

    /* ------------------------------------------------------------ public */

    focus() {
        // a list is open: the message field is hidden and must not take the focus
        if (this._histScroll.visible) {
            let f = global.stage.key_focus;
            if (!f || !this._histScroll.contains(f)) global.stage.set_key_focus(this._promptBtn);
            return;
        }
        global.stage.set_key_focus(this._entry.clutter_text);
        this._scrollToEnd();
    }

    /* Versions per family, newest first, from the model list the applet fetched:
       { opus: [{ id: "claude-opus-5-6", short: "5.6", name: "Claude Opus 5.6" }, …], … } */
    _families() {
        let out = {};
        for (let m of (this._applet._models || [])) {
            let f = /^claude-([a-z]+)-/.exec(m.id);
            if (!f) continue;
            let short = (m.name || m.id).replace(new RegExp("^Claude\\s+" + f[1] + "\\s*", "i"), "") || m.id;
            (out[f[1]] = out[f[1]] || []).push({ id: m.id, short, name: m.name || m.id });
        }
        return out;
    }

    _modelName(id) {
        if (!id) return null;
        let m = (this._applet._models || []).find(x => x.id === id);
        if (m && m.name) return m.name.replace(/^Claude\s+/, "");
        let known = MODELS.find(x => x[0] === id.toLowerCase());
        return known ? known[1] : id;
    }

    /* What "Default" stands for here: { id, name }. The name is exact once Claude Code has
       told, in a reply, which model it used; name is null if nothing is known yet. */
    _defaultModel() {
        let id = this._applet.chat_model || History.configuredModel(this._cwd());
        let seen = (this._applet.seen_models || {})[id];
        if (seen) return { id, name: this._modelName(seen) };
        let plain = id.replace(/\[.*\]$/, "");   // "opus[1m]"
        let latest = (this._families()[plain.toLowerCase()] || [])[0];
        return { id, name: this._modelName(latest ? latest.id : plain) };
    }

    /* Claude Code says which model answers: remember what the name asked for gives. */
    _modelSeen(real) {
        let a = this._applet, asked = this._askedModel, seen = a.seen_models || {};
        if (!real || asked === undefined || seen[asked] === real) return;
        a.seen_models = Object.assign({}, seen, { [asked]: real });
        this.updateContext();
    }

    _buildModelRow() {
        this._modelRow.destroy_all_children();
        this._modelChips = {};
        let fams = this._families();
        for (let [id, name] of MODELS) {
            let c = new St.Button({ label: id ? name : _("Default"), style_class: "cu-model-opt", can_focus: true, reactive: true });
            U.tip(c, MODEL_TIPS[id]());
            c.connect("clicked", () => this.setModel(id));
            this._modelChips[id] = c;
            let versions = id ? fams[id] || [] : [];
            if (versions.length < 2) { this._modelRow.add_child(c); continue; }
            // family chip + a discreet ▾ that opens its versions
            c.add_style_class_name("cu-model-opt-left");
            let arrow = new St.Button({ label: "▾", style_class: "cu-model-opt cu-model-arrow", can_focus: true, reactive: true });
            U.tip(arrow, fmt(_("Other versions of %s"), name));
            arrow.connect("clicked", () => this._toggleVersions(id, name));
            c._arrow = arrow;
            let group = new St.BoxLayout({ style_class: "cu-model-group" });
            group.add_child(c);
            group.add_child(arrow);
            this._modelRow.add_child(group);
        }
        if (this._versionRow.visible) this._toggleVersions(this._verFamily, null, true);
    }

    _toggleVersions(fam, name, rebuild) {
        if (this._versionRow.visible && this._verFamily === fam && !rebuild) {
            this._versionRow.visible = false;
            this.updateContext();
            return;
        }
        this._verFamily = fam;
        name = name || (MODELS.find(m => m[0] === fam) || [fam, fam])[1];
        this._versionRow.destroy_all_children();
        let versions = this._families()[fam] || [];
        if (!versions.length) { this._versionRow.visible = false; return; }
        this._versionRow.add_child(new St.Label({ text: name, style_class: "cu-version-family", y_align: Clutter.ActorAlign.CENTER }));
        let latest = new St.Button({ label: _("latest"), style_class: "cu-model-opt cu-version-opt", can_focus: true, reactive: true });
        U.tip(latest, fmt(_("Always the newest %s (now %s)"), name, versions[0].short));
        latest.connect("clicked", () => this.setModel(fam));
        latest._model = fam;
        this._versionRow.add_child(latest);
        for (let v of versions) {
            let b = new St.Button({ label: v.short, style_class: "cu-model-opt cu-version-opt", can_focus: true, reactive: true });
            U.tip(b, v.name + "\n" + v.id);
            b.connect("clicked", () => this.setModel(v.id));
            b._model = v.id;
            this._versionRow.add_child(b);
        }
        this._versionRow.visible = true;
        this.updateContext();
    }

    /* the applet fetched a new model list */
    refreshModels() {
        this._buildModelRow();
        this.updateContext();
    }

    updateContext() {
        let s = this._applet;
        // Claude Code's own settings may have changed: shown as soon as they are read
        History.loadConfiguredModel(this._cwd()).then(changed => { if (changed && !this._destroyed) this.updateContext(); });
        let mode = { none: _("no tools"), read: _("read-only"), edit: _("can edit files"), all: _("full access") }[s.chat_tools] || s.chat_tools;
        let cwd = this._cwd().replace(GLib.get_home_dir(), "~");
        this._ctxPath.text = cwd === "~" ? _("Home folder") : cwd;
        this._ctxMode.text = mode;
        this._modeDot.style_class = "cu-mode-dot cu-mode-" + (s.chat_tools || "read");
        this._modeBtn.style_class = "cu-model-chip cu-chip-" + (s.chat_tools || "read");
        let what = {
            none: _("No tools: Claude only answers from the conversation. It cannot read your files or search the web."),
            read: _("Read-only: Claude can read files and search the web, but cannot modify anything or run commands."),
            edit: _("Can edit files: Claude can read, create and modify files, and search the web, without asking you first. It cannot run commands."),
            all: _("Full access: Claude can do everything, including running commands, without asking you first. Use with care."),
        }[s.chat_tools] || mode;
        U.tip(this._folderBtn, fmt(_("Working folder: %s (Claude Code works and looks for files there)."), cwd) + "\n" +
                               _("Change the working folder (to resume its conversations)"));
        U.tip(this._modeBtn, what + "\n" + _("Click to change it in the settings (it applies to all chats)."));
        let def = this._defaultModel();
        this._modelBtn.label = (this._model ? this._modelName(this._model)
            : def.name ? fmt(_("Default: %s"), def.name) : _("Default model")) + " ▾";
        if (this._modelChips[""])
            U.tip(this._modelChips[""], def.name ? fmt(_("Default model: %s"), def.name) + "\n" +
                (s.chat_model ? _("Chosen in the applet settings, Chat page.")
                    : def.id ? _("Chosen in Claude Code's settings (the /model command).") : _("Claude Code's default model for your plan"))
                : _("Claude Code's default model for your plan") + "\n" + _("Its name appears here after the first reply."));
        let cur = this._model || "";
        for (let id in this._modelChips) {
            let c = this._modelChips[id];
            // a family is "checked" for its alias and for any of its pinned versions
            let on = id ? (cur === id || cur.startsWith("claude-" + id + "-")) : cur === "";
            if (on) c.add_style_pseudo_class("checked"); else c.remove_style_pseudo_class("checked");
            if (c._arrow) { if (on) c._arrow.add_style_pseudo_class("checked"); else c._arrow.remove_style_pseudo_class("checked"); }
            // a pinned version shows on its family chip ("Opus 5.5")
            let base = id ? (MODELS.find(m => m[0] === id) || [id, id])[1] : _("Default");
            c.label = id && cur.startsWith("claude-" + id + "-") ? this._modelName(cur) : base;
        }
        this._updatePromptChip();
        for (let b of this._versionRow.get_children())
            if (b._model !== undefined) { if (b._model === cur) b.add_style_pseudo_class("checked"); else b.remove_style_pseudo_class("checked"); }
    }

    get model() { return this._model; }

    setModel(id) {
        this._model = id || "";
        this._modelRow.visible = false;
        this._versionRow.visible = false;
        this.updateContext();
        if (this._opts.onModelChanged) this._opts.onModelChanged(this._model);
    }

    /* ------------------------------------------------------------ system prompts
       The list belongs to the applet (shared by all chats); each chat only keeps
       which one it uses. A new conversation follows the default prompt until one
       is picked or the first message is sent. */

    /* for the saved window state: undefined while following the default */
    get prompt() { return this._promptId === null ? undefined : this._promptId; }

    _activePrompt() {
        let id = this._promptId === null ? this._applet.default_prompt : this._promptId;
        return (id && this._applet.promptList().find(p => p.id === id)) || null;
    }

    _setPrompt(id) {
        if (this._promptId === id) return;
        this._promptId = id;
        this._updatePromptChip();
        if (this._opts.onPromptChanged) this._opts.onPromptChanged();
    }

    _updatePromptChip() {
        let p = this._activePrompt();
        let name = p ? p.name : _("None");
        this._promptBtn.label = fmt(_("Prompt: %s"), name) + " ▾";
        if (p) this._promptBtn.add_style_pseudo_class("checked"); else this._promptBtn.remove_style_pseudo_class("checked");
        U.tip(this._promptBtn, p
            ? p.name + "\n" + (p.text.length > 300 ? p.text.slice(0, 300) + "…" : p.text)
            : _("System prompt: instructions Claude follows for the whole conversation"));
    }

    /* the list or the default changed, maybe from another chat */
    refreshPrompts() {
        this._updatePromptChip();
        if (this._histScroll.visible && this._panel === "prompts" && !this._editEntries.length) this._fillPrompts();
    }

    togglePrompts() {
        if (this._histScroll.visible && this._panel === "prompts") { this._closeHistory(); return; }
        if (this._histScroll.visible) this._closeHistory();
        this._panel = "prompts";
        this._histScroll.add_style_class_name("cu-prompt-panel");
        this._fillPrompts();
        this._openPanel();
    }

    /* If a focused actor is hidden or destroyed, the popup sees the focus leave and
       closes: before that, move the focus from `area` to an actor that stays. */
    _moveFocus(area, target) {
        let f = global.stage.key_focus;
        if (f && area.contains(f)) global.stage.set_key_focus(target);
    }

    /* Show the list (prompts, conversations, folders) in place of the conversation.
       The message field is of no use there: the list takes its room as well, so the
       window keeps its size. */
    _openPanel() {
        this._moveFocus(this._input, this._promptBtn);
        this._moveFocus(this._scroll, this._promptBtn);
        let gap = this.actor.get_theme_node().get_length("spacing");
        this._panelExtra = [this._input, this._attachRow].filter(a => a.visible)
            .reduce((h, a) => h + a.height + gap, 0);
        this._input.visible = this._attachRow.visible = false;
        this._scroll.visible = false;
        this._histScroll.set_height(this._chatHeight + this._panelExtra);
        this._histScroll.visible = true;
    }

    _clearPanel() {
        this._moveFocus(this._histScroll, this._promptBtn);
        this._editEntries = [];
        this._histList.destroy_all_children();
    }

    /* Title of a list, what it is for, and the button that leaves it. */
    _panelHead(title, sub, backLabel, backTip, onBack) {
        let head = new St.BoxLayout({ style_class: "cu-hist-head" });
        let col = new St.BoxLayout({ vertical: true, x_expand: true, y_align: Clutter.ActorAlign.CENTER });
        col.add_child(U.label(title, "cu-panel-title"));
        let l = U.label(sub, "cu-hist-when");
        l.clutter_text.line_wrap = true;
        col.add_child(l);
        head.add_child(col);
        let back = new St.Button({ style_class: "cu-copy", label: backLabel });
        Clutter.Actor.prototype.set_y_align.call(back, Clutter.ActorAlign.START);
        U.tip(back, backTip);
        back.connect("clicked", onBack);
        head.add_child(back);
        this._histList.add_child(head);
    }

    _fillPrompts() {
        this._clearPanel();
        this._panelHead(_("Choose a system prompt"), _("Instructions Claude follows in this conversation"), _("Back to the chat"), _("Close the list and return to the conversation"), () => this._closeHistory());

        let add = new St.Button({ style_class: "cu-flashy", label: _("New prompt…") });
        Clutter.Actor.prototype.set_x_align.call(add, Clutter.ActorAlign.START);
        U.tip(add, _("Write instructions and give them a name"));
        add.connect("clicked", () => this._editPrompt(null));
        this._histList.add_child(add);

        let active = this._activePrompt();
        let item = (p, title, sub) => {
            let b = new St.Button({ style_class: "cu-hist-item", x_expand: true, x_fill: true, can_focus: true });
            let box = new St.BoxLayout({ vertical: true, x_expand: true });
            for (let [text, cls] of [[title, "cu-hist-title"], [sub, "cu-hist-when"]]) {
                let l = new St.Label({ text, style_class: cls });
                l.clutter_text.ellipsize = Pango.EllipsizeMode.END;
                box.add_child(l);
            }
            b.set_child(box);
            if (p === active) b.add_style_pseudo_class("checked");
            U.tip(b, _("Click to use it from the next message"));
            b.connect("clicked", () => { this._setPrompt(p ? p.id : ""); this._closeHistory(); });
            let row = new St.BoxLayout({ style_class: "cu-hist-row", x_expand: true });
            row.add_child(b);
            this._histList.add_child(row);
            return row;
        };
        item(null, _("None"), _("Claude Code as it is"));
        for (let p of this._applet.promptList()) {
            let isDef = p.id === this._applet.default_prompt;
            let row = item(p, p.name, (isDef ? _("default") + " · " : "") + p.text.replace(/\s+/g, " ").slice(0, 120));
            let small = (icon, tipText, cb) => {
                let b = new St.Button({ style_class: "cu-hist-del cu-prompt-act", can_focus: true, reactive: true,
                                        child: new St.Icon({ icon_name: icon, style_class: "cu-hist-del-icon" }) });
                Clutter.Actor.prototype.set_y_align.call(b, Clutter.ActorAlign.CENTER);
                U.tip(b, tipText);
                b.connect("clicked", cb);
                row.add_child(b);
            };
            small(isDef ? "starred-symbolic" : "non-starred-symbolic",
                  isDef ? _("Used for new conversations: click to stop") : _("Use it for every new conversation"),
                  () => this._applet.setDefaultPrompt(isDef ? "" : p.id));
            small("document-edit-symbolic", _("Edit this prompt"), () => this._editPrompt(p));
            row.add_child(this._armedDelete(_("Delete this prompt (click twice)"), () => this._applet.deletePrompt(p.id)));
        }
        let hint = new St.Label({ text: _("A few prompts are provided to start with. Edit them, delete them, or add as many of your own as you like."), style_class: "cu-muted cu-prompt-hint" });
        hint.clutter_text.line_wrap = true;
        this._histList.add_child(hint);
    }

    /* Editor for a prompt (null: a new one), in place of the list. */
    _editPrompt(p) {
        this._clearPanel();
        this._panelHead(p ? _("Edit the system prompt") : _("New system prompt"), _("Instructions Claude follows in this conversation"), _("Cancel"), _("Return to the list without saving"), () => this._fillPrompts());

        let name = new St.Entry({ style_class: "cu-chat-entry", x_expand: true, can_focus: true, hint_text: _("Name, for example: Short answer") });
        name.set_text(p ? p.name : "");
        this._histList.add_child(name);

        // St centres the text of an entry vertically: a frame around it gives the
        // height, with the growing text field at its top
        let frame = new St.BoxLayout({ vertical: true, style_class: "cu-chat-entry cu-prompt-frame", x_expand: true, reactive: true });
        let text = new St.Entry({ style_class: "cu-prompt-text", x_expand: true, can_focus: true, hint_text: _("Instructions for Claude…") });
        let ct = text.clutter_text;
        ct.single_line_mode = false;
        ct.activatable = false;       // Enter starts a new line
        ct.line_wrap = true;
        ct.line_wrap_mode = Pango.WrapMode.WORD_CHAR;
        text.set_text(p ? p.text : "");
        ct.connect("key-focus-in", () => frame.add_style_pseudo_class("focus"));
        ct.connect("key-focus-out", () => frame.remove_style_pseudo_class("focus"));
        frame.add_child(text);
        this._histList.add_child(frame);

        let focus = entry => {
            if (this._opts.onEntryPress) this._opts.onEntryPress(entry);
            else entry.grab_key_focus();
        };
        frame.connect("button-press-event", () => { focus(text); return Clutter.EVENT_PROPAGATE; });
        name.clutter_text.connect("activate", () => focus(text));

        let save = new St.Button({ style_class: "cu-flashy", label: _("Save and use") });
        Clutter.Actor.prototype.set_x_align.call(save, Clutter.ActorAlign.START);
        U.tip(save, _("Save this prompt and use it in this conversation"));
        save.connect("clicked", () => {
            let body = text.get_text().trim();
            if (!body) { focus(text); return; }
            let title = name.get_text().trim() || body.split("\n")[0].slice(0, 30);
            let id = this._applet.savePrompt(p ? p.id : null, title, body);
            this._setPrompt(id);
            this._closeHistory();
        });
        this._histList.add_child(save);
        this._editEntries = [name, text];
        focus(name);
    }

    /* The text field that contains this actor, if any (a detached window takes the
       keyboard when one is clicked). */
    entryAt(actor) {
        if (actor._cuSelectable) return actor;   // a message: Ctrl+C needs the keyboard too
        return [this._entry, ...this._editEntries].find(e => e.contains(actor)) || null;
    }

    /* Claude Code reads the instructions from a file: on the command line they
       would show up in `ps`. Only readable by the user, deleted after the reply. */
    async _writePromptFile(text) {
        let path = GLib.build_filenamev([GLib.get_user_cache_dir(), UUID, "prompt-" + this.viewId + ".txt"]);
        await Files.write(path, new TextEncoder().encode(text));
        return path;
    }

    /* width: total window width; height: conversation area height */
    setSize(width, height) {
        // Plain actor sizes, not CSS: changing a style restyles every descendant.
        let inner = width - 32;
        this.actor.set_width(inner);
        // fixed width: content wider than this is clipped, never pushes the window open
        this._scroll.set_width(inner);
        this._histScroll.set_width(inner);
        this._scroll.set_height(height);
        this._chatHeight = height;
        this._histScroll.set_height(height + (this._histScroll.visible ? this._panelExtra : 0));
        if (this._maxBubble === inner - 30) return;
        let first = !this._maxBubble;
        this._maxBubble = inner - 30;
        // bubble widths and tables follow once the resize pauses
        if (this._tableTimer) GLib.source_remove(this._tableTimer);
        let apply = () => {
            this._tableTimer = 0;
            for (let row of this._list.get_children())
                for (let c of (row.get_children ? row.get_children() : []))
                    if (c._who) {
                        c.style = "max-width: " + (c._who === "user" ? Math.round(this._maxBubble * 0.85) : this._maxBubble) + "px;";
                        if (c._hasTable) this._renderMd(c, c._raw || "");
                    }
            return GLib.SOURCE_REMOVE;
        };
        if (first) apply();
        else this._tableTimer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 120, apply);
    }

    reset() {
        this.stop();
        this.acknowledge();
        if (this._histScroll.visible) this._closeHistory();
        this._sessionId = null;
        this._setPrompt(null);
        this._older = null;
        this._olderEnd = 0;
        this._clearAttachments(true);
        this._clearList();
        this._showWelcome();
        this.focus();
    }

    stop() {
        this._sending = null;
        this._sendAfter = false;
        if (this._proc) {
            try { this._proc.force_exit(); } catch (e) { }
        }
    }

    /* Hand the view over to another container (e.g. a detached window). */
    setOptions(opts) {
        this._opts = Object.assign({}, this._opts, opts);
    }

    /* the user came back to this chat: its "finished" signal is no longer needed */
    acknowledge() {
        if (!this._proc) this._applet._activity.setChat(this.viewId, "", null);
    }

    destroy() {
        this._destroyed = true;
        this._endDrag();
        this.acknowledge();
        if (this._tableTimer) { GLib.source_remove(this._tableTimer); this._tableTimer = 0; }
        this.stop();
        if (this._renderQueued) GLib.source_remove(this._renderQueued);
        this.actor.destroy();
    }

    /* ------------------------------------------------------------ sending */

    _defaultCwd() {
        let d = (this._applet.chat_directory || "").replace(/^file:\/\//, "");
        if (d) d = decodeURIComponent(d);
        return d && U.isDir(d) ? d : GLib.get_home_dir();
    }

    _cwd() {
        let o = this._cwdOverride;
        return o && U.isDir(o) ? o : this._defaultCwd();
    }

    get cwd() { return this._cwdOverride; }

    /* Work in another folder. Claude Code resumes a conversation only in the folder
       it was started in, so the current one ends and that folder's history opens. */
    setCwd(path) {
        if (!path || !U.isDir(path)) return;
        let changed = path !== this._cwd();
        this._cwdOverride = path === this._defaultCwd() ? null : path;
        if (this._opts.onCwdChanged) this._opts.onCwdChanged(this._cwdOverride);
        this.updateContext();
        if (changed && (this._sessionId || this._proc)) this.reset();
        if (this._histScroll.visible) this._closeHistory();
        History.listSessions(this._cwd(), 1).then(some => {
            if (this._destroyed || path !== this._cwd() || this._histScroll.visible) return;
            if (some.length) this.toggleHistory();
            else this._addStatus(fmt(_("Working folder: %s. No conversation there yet: your next message starts one."), path.replace(GLib.get_home_dir(), "~")));
        });
    }

    /* Folders that have conversations, to switch to one of them. */
    async toggleFolders() {
        if (this._histScroll.visible && this._panel === "folders") { this._closeHistory(); return; }
        if (this._histScroll.visible) this._closeHistory();
        this._panel = "folders";
        let home = GLib.get_home_dir();
        let short = p => p.replace(home, "~");
        this._panelHead(_("Choose the working folder"), _("Claude works there; each folder has its own conversations"),
                        _("Back to the chat"), _("Close the list and return to the conversation"), () => this._closeHistory());

        let other = new St.Button({ style_class: "cu-flashy", label: _("Other folder…") });
        Clutter.Actor.prototype.set_x_align.call(other, Clutter.ActorAlign.START);
        U.tip(other, _("Choose any folder"));
        other.connect("clicked", () => { this._closeHistory(); this._applet._chooseFiles(this, true); });
        this._histList.add_child(other);

        let cur = this._cwd();
        let item = (title, sub, path, tipText) => {
            let b = new St.Button({ style_class: "cu-hist-item", x_expand: true, x_fill: true, can_focus: true });
            let box = new St.BoxLayout({ vertical: true, x_expand: true });
            let t = new St.Label({ text: title, style_class: "cu-hist-title" });
            t.clutter_text.ellipsize = Pango.EllipsizeMode.START;
            box.add_child(t);
            if (sub) box.add_child(new St.Label({ text: sub, style_class: "cu-hist-when" }));
            b.set_child(box);
            if (path === cur) b.add_style_pseudo_class("checked");
            if (tipText) U.tip(b, tipText);
            b.connect("clicked", () => { this._closeHistory(); this.setCwd(path); });
            this._histList.add_child(b);
        };
        let def = this._defaultCwd();
        item(short(def), _("Default folder (applet settings)"), def, def);
        this._openPanel();
        this._folderBtn.add_style_pseudo_class("checked");
        let still = this._panelStays();
        let projects = await History.listProjects(40);
        if (!still()) return;
        for (let p of projects) {
            if (p.cwd === def) continue;
            let n = p.count === 1 ? _("1 conversation") : fmt(_("%s conversations"), p.count);
            item(short(p.cwd), n + " · " + U.fmtWhen(new Date(p.mtime)), p.cwd,
                 p.cwd + "\n" + _("Click to work in this folder and see its conversations"));
        }
    }

    async send() {
        if (this.busy) return;
        if (this._reading) { this._sendAfter = true; return; }   // attachments are on their way
        let prompt = this._entry.get_text().trim();
        let images = this._attachments.slice();
        if (!prompt && !images.length) return;
        let claude = findClaude();
        if (!claude) {
            this._addError(_("The “claude” command was not found. Install Claude Code to use the chat."));
            return;
        }
        if (this._welcome) { this._welcome.destroy(); this._welcome = null; }
        this._entry.set_text("");
        this._clearAttachments(false);
        this._addBubble(prompt, "user", images);

        let s = this._applet;
        let argv = [claude, "-p", "--output-format", "stream-json", "--verbose", "--include-partial-messages"];
        // with images the message goes as JSON content blocks, otherwise as plain text
        let input = prompt;
        if (images.length) {
            argv.push("--input-format", "stream-json");
            let content = images.map(att => this._contentBlock(att));
            if (prompt) content.push({ type: "text", text: prompt });
            input = JSON.stringify({ type: "user", message: { role: "user", content } }) + "\n";
        }
        argv.push(...(TOOL_MODES[s.chat_tools] || TOOL_MODES.read));
        let model = this._model || s.chat_model;
        if (model) argv.push("--model", model);
        if (this._sessionId) argv.push("--resume", this._sessionId);
        let sys = this._activePrompt(), sysFile = null;
        this._setPrompt(sys ? sys.id : "");   // a later change of default leaves this conversation alone
        let cwd = this._cwd(), asked = this._sending = {};   // stop() clears it
        await History.loadConfiguredModel(cwd);
        // a resumed conversation may keep its own model: learn only from what was asked
        this._askedModel = model || (this._sessionId ? undefined : History.configuredModel(cwd));
        if (sys) {
            try { sysFile = await this._writePromptFile(sys.text); }
            catch (e) {
                this._sending = null;
                if (!this._destroyed) this._addError(fmt(_("Could not prepare the system prompt: %s"), e.message));
                return;
            }
            // without "snapshot off", Claude Code keeps the system prompt of the first
            // message for the whole conversation and ignores a change
            argv.push("--append-system-prompt-file", sysFile, "--system-prompt-snapshot", "off");
        }
        let dropSysFile = () => { if (sysFile) Files.remove(sysFile); };
        if (this._sending !== asked) { dropSysFile(); return; }   // stopped meanwhile
        this._sending = null;

        let launcher = new Gio.SubprocessLauncher({
            flags: Gio.SubprocessFlags.STDIN_PIPE | Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_PIPE,
        });
        launcher.set_cwd(cwd);
        let proc;
        try { proc = launcher.spawnv(argv); }
        catch (e) { dropSysFile(); this._addError(fmt(_("Could not start Claude Code: %s"), e.message)); return; }

        let activity = s._activity, pid = proc.get_identifier();
        activity.addOwnPid(pid);
        activity.setChat(this.viewId, _("Chat"), "busy");

        this._proc = proc;
        this._bubble = null;
        this._text = "";
        this._gotResult = false;
        this._asked = this._failed = false;
        this._reply = "";
        this._stderr = "";
        this._setRunning(true);
        this._thinking = this._addStatus(_("Claude is thinking…"));

        // prompt on stdin, then close it
        let stdin = proc.get_stdin_pipe();
        stdin.write_bytes_async(new GLib.Bytes(new TextEncoder().encode(input)), GLib.PRIORITY_DEFAULT, null, (st, res) => {
            try { st.write_bytes_finish(res); } catch (e) { global.logError(UUID + ": stdin: " + e); }
            st.close_async(GLib.PRIORITY_DEFAULT, null, null);
        });
        this._readLines(proc);
        let err = new Gio.DataInputStream({ base_stream: proc.get_stderr_pipe() });
        let readErr = () => err.read_line_async(GLib.PRIORITY_LOW, null, (st, res) => {
            try {
                let [line] = st.read_line_finish_utf8(res);
                if (line === null) return;
                if (this._stderr.length < 2000) this._stderr += line + "\n";
                readErr();
            } catch (e) { }
        });
        readErr();

        proc.wait_async(null, () => {
            dropSysFile();
            activity.removeOwnPid(pid);
            // a failure or a question is signalled even if the chat is open; a finished reply is not
            // if the user is looking at it; nothing if it was stopped on purpose
            let seen = this._opts.isWatched ? this._opts.isWatched() : this._opts.isVisible && this._opts.isVisible();
            activity.setChat(this.viewId, _("Chat"), proc.get_if_signaled() || this._destroyed ? null
                : this._failed || !this._gotResult ? "error" : this._asked ? "waiting" : seen ? null : "done",
                { text: this._reply, seen: !!seen });
            // the view may be gone (window closed, applet reloaded): nothing left to update
            if (this._destroyed || this._proc !== proc) return;
            this._proc = null;
            this._setRunning(false);
            this._clearThinking();
            if (!this._gotResult) {
                let msg = proc.get_if_signaled() ? _("Stopped.") :
                    (this._stderr.trim().split("\n").filter(l => !/no stdin data/i.test(l)).pop() || _("Claude Code exited without answering."));
                this._addError(msg);
            }
            this._applet._onChatTurnDone();
        });
    }

    /* ------------------------------------------------------------ history */

    async toggleHistory() {
        if (this._histScroll.visible && this._panel === "history") { this._closeHistory(); return; }
        if (this._histScroll.visible) this._closeHistory();
        this._panel = "history";
        this._histList.destroy_all_children();
        this._panelHead(_("Resume a conversation"), fmt(_("Recent conversations in %s"), this._cwd().replace(GLib.get_home_dir(), "~")),
                        _("Back to the chat"), _("Close the history and return to the conversation"), () => this._closeHistory());

        let cwd = this._cwd();
        this._openPanel();
        this._histBtn.add_style_pseudo_class("checked");
        let still = this._panelStays();
        let sessions = await History.listSessions(cwd, 60);
        if (!still()) return;
        if (!sessions.length) {
            let l = new St.Label({ style_class: "cu-muted", text: fmt(_("No conversation yet in %s."), cwd.replace(GLib.get_home_dir(), "~")) });
            l.clutter_text.line_wrap = true;
            this._histList.add_child(l);
        }
        for (let s of sessions) {
            let b = new St.Button({ style_class: "cu-hist-item", x_expand: true, x_fill: true, can_focus: true });
            let box = new St.BoxLayout({ vertical: true, x_expand: true });
            let t = new St.Label({ text: s.title, style_class: "cu-hist-title" });
            t.clutter_text.ellipsize = Pango.EllipsizeMode.END;
            box.add_child(t);
            let when = U.fmtWhen(new Date(s.mtime));
            let info = [when];
            if (s.messages) info.push(s.messages === 1 ? _("1 message") : fmt(_("%s messages"), s.messages));
            if (s.context) info.push(fmt(_("%s tokens"), U.fmtTokens(s.context)));
            if (s.model) info.push(s.model);
            if (s.id === this._sessionId) info.push(_("current"));
            let infoLbl = new St.Label({ text: info.join(" · "), style_class: "cu-hist-when" });
            infoLbl.clutter_text.ellipsize = Pango.EllipsizeMode.END;
            box.add_child(infoLbl);
            b.set_child(box);
            if (s.id === this._sessionId) b.add_style_pseudo_class("checked");
            let tipText = s.title;
            if (s.context) tipText += "\n" + fmt(_("Size: %s tokens. Claude rereads all of it with each new message, so a long conversation uses your limits faster."), U.fmtTokens(s.context));
            U.tip(b, tipText + "\n" + _("Click to reopen this conversation and continue it"));
            b.connect("clicked", () => this._openSession(s));
            let row = new St.BoxLayout({ style_class: "cu-hist-row", x_expand: true });
            row.add_child(b);
            row.add_child(this._deleteButton(s, row));
            this._histList.add_child(row);
        }
    }

    /* For a list read in the background: a function that tells whether its panel is still open. */
    _panelStays() {
        let mine = this._panelId = (this._panelId || 0) + 1;
        return () => !this._destroyed && this._panelId === mine;
    }

    /* Trash icon; a first click arms it ("Delete?"), a second one runs onDelete. */
    _armedDelete(tipText, onDelete) {
        let icon = new St.Icon({ icon_name: "user-trash-symbolic", style_class: "cu-hist-del-icon" });
        let del = new St.Button({ style_class: "cu-hist-del", can_focus: true, reactive: true, child: icon });
        Clutter.Actor.prototype.set_y_align.call(del, Clutter.ActorAlign.CENTER);
        U.tip(del, tipText);
        let armed = 0;
        let disarm = () => {
            if (armed) GLib.source_remove(armed);
            armed = 0;
            del.remove_style_pseudo_class("checked");
            del.set_child(icon);
        };
        del.connect("clicked", () => {
            if (!armed) {
                del.add_style_pseudo_class("checked");
                del.set_child(new St.Label({ text: _("Delete?"), style_class: "cu-hist-del-label" }));
                armed = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 4, () => { armed = 0; disarm(); return GLib.SOURCE_REMOVE; });
                return;
            }
            disarm();
            onDelete();
        });
        del.connect("destroy", () => { if (armed) GLib.source_remove(armed); armed = 0; });
        return del;
    }

    /* The files go to the trash, so a mistake can still be undone. */
    _deleteButton(s, row) {
        return this._armedDelete(_("Delete this conversation (click twice; it goes to the trash)"), async () => {
            let shown = true;
            row.connect("destroy", () => { shown = false; });
            try { await History.deleteSession(s.path); }
            catch (e) { if (!this._destroyed) this._addError(fmt(_("Could not delete this conversation: %s"), e.message)); return; }
            if (this._destroyed) return;
            if (shown) row.destroy();
            if (s.id === this._sessionId) {
                // the conversation on screen is gone: start afresh
                this._sessionId = null;
                this._clearList();
                this._showWelcome();
            }
        });
    }

    _closeHistory() {
        this._input.visible = true;
        this._attachRow.visible = this._attachments.length > 0;
        // before hiding anything; also when the focus waited on the prompt button
        this._moveFocus(this._histScroll, this._entry.clutter_text);
        this._moveFocus(this._promptBtn, this._entry.clutter_text);
        this._histScroll.visible = false;
        this._scroll.visible = true;
        this._panel = null;
        this._panelId = (this._panelId || 0) + 1;
        this._histScroll.remove_style_class_name("cu-prompt-panel");
        this._histBtn.remove_style_pseudo_class("checked");
        this._folderBtn.remove_style_pseudo_class("checked");
        this._clearPanel();
    }

    get busy() { return !!(this._proc || this._sending); }

    /* What it takes to show the same conversation in a new view (see restore). */
    snapshot() {
        return { id: this._sessionId, cwd: this._cwd(), override: this._cwdOverride, model: this._model,
                 prompt: this._promptId, draft: this._entry.get_text() };
    }

    restore(s) {
        this._cwdOverride = s.override;
        this._model = s.model;
        this._promptId = s.prompt;
        this.refreshModels();
        this.refreshPrompts();
        this.updateContext();
        this._entry.set_text(s.draft);
        if (!s.id) return;
        let path = GLib.build_filenamev([History.projectDir(s.cwd), s.id + ".jsonl"]);
        Files.exists(path).then(there => { if (there && !this._destroyed) this._openSession({ id: s.id, path }); });
    }

    _openSession(s) {
        this._closeHistory();
        if (s.id === this._sessionId) return;
        this.stop();
        this.acknowledge();
        this._clearAttachments(true);
        this._clearList();
        this._older = null;
        this._olderEnd = 0;
        this._welcome = null;
        this._bubble = null;
        let loading = this._addStatus(_("Loading the conversation…"));
        let mine = this._openingId = (this._openingId || 0) + 1;
        let still = () => !this._destroyed && this._openingId === mine;   // not closed, no other conversation asked for
        History.loadSession(s.path).then(msgs => {
            if (!still()) return;
            loading.destroy();
            // the last PAGE messages; earlier ones come PAGE at a time, when
            // scrolling to the top or with the button there
            this._older = msgs;
            // not while the view settles at the bottom (it starts at the top)
            this._opening = true;
            GLib.timeout_add(GLib.PRIORITY_DEFAULT, 800, () => { this._opening = false; return GLib.SOURCE_REMOVE; });
            this._olderEnd = Math.max(0, msgs.length - HISTORY_PAGE);
            for (let m of msgs.slice(this._olderEnd)) this._histMsg(m);
            this._updateEarlier();
            this._sessionId = s.id;
            this._addStatus(_("Conversation resumed: your next message continues it."));
            this._scrollToEnd();
            this.focus();
        }).catch(e => {
            if (!still()) return;
            this._clearList();
            this._addError(fmt(_("Could not read this conversation: %s"), e.message));
        });
    }

    /* One message of a reopened conversation; returns the actor added to the list. */
    _histMsg(m) {
        if (m.who === "tool") return this._addStatus("⚙  " + toolSummary(m.name, m.input));
        let text = m.who === "user" && m.attachments ? (m.text ? m.text + "\n" : "") + "📎 " + fmt(_("%s attachment(s)"), m.attachments) : m.text;
        let b = this._addBubble(m.who === "assistant" ? "" : text, m.who);
        if (m.who === "assistant") { b._raw = text; this._renderMd(b, text); }
        return b.get_parent();
    }

    /* "Show earlier messages" button at the top of the list, while some are hidden. */
    _updateEarlier() {
        let n = this._olderEnd || 0;
        if (!n) {
            if (this._earlierBtn) { this._earlierBtn.destroy(); this._earlierBtn = null; }
            return;
        }
        if (!this._earlierBtn) {
            this._earlierBtn = new St.Button({ style_class: "cu-copy cu-earlier", can_focus: true });
            Clutter.Actor.prototype.set_x_align.call(this._earlierBtn, Clutter.ActorAlign.CENTER);
            this._earlierBtn.connect("clicked", () => this._showEarlier());
            this._earlierBtn.connect("destroy", () => { this._earlierBtn = null; });
            this._list.insert_child_at_index(this._earlierBtn, 0);
        }
        this._earlierBtn.label = "↑ " + fmt(_("%s earlier messages: scroll up or click to show %s more"), n, Math.min(n, HISTORY_PAGE));
    }

    _showEarlier() {
        if (!this._olderEnd || this._loadingEarlier || !this._older) return;
        this._loadingEarlier = true;
        let adj = this._scroll.vscroll.adjustment;
        let oldUpper = adj.upper, oldValue = adj.value;
        let from = Math.max(0, this._olderEnd - HISTORY_PAGE);
        let at = this._earlierBtn ? 1 : 0;
        // adding a message normally scrolls to the bottom: not for these
        this._noAutoScroll = true;
        try {
            for (let i = from; i < this._olderEnd; i++)
                this._list.set_child_at_index(this._histMsg(this._older[i]), at++);
        } finally {
            this._noAutoScroll = false;
        }
        this._olderEnd = from;
        this._updateEarlier();
        // keep the message being read in place: once the new messages are laid out
        // (the scroll range grows), shift by the height they added
        let done = false;
        let finish = () => {
            if (done) return;
            done = true;
            adj.disconnect(sig);
            if (adj.upper > oldUpper) adj.value = oldValue + (adj.upper - oldUpper);
            this._loadingEarlier = false;
        };
        let sig = adj.connect("notify::upper", () => finish());
        GLib.timeout_add(GLib.PRIORITY_DEFAULT, 500, () => { finish(); return GLib.SOURCE_REMOVE; });
    }

    /* ------------------------------------------------------------ images */

    _clipboardImageType() {
        let sel = global.display.get_selection ? global.display.get_selection() : null;
        if (!sel) return null;
        let types = sel.get_mimetypes(Meta.SelectionType.SELECTION_CLIPBOARD) || [];
        // copied text (e.g. spreadsheet cells) may also offer a picture: text wins
        if (types.some(t => t === "text/plain" || t === "UTF8_STRING" || t.startsWith("text/plain;"))) return null;
        return ["image/png", "image/jpeg", "image/webp", "image/gif", "image/bmp", "image/tiff"].find(t => types.includes(t)) || null;
    }

    _pasteImage() {
        let mime = this._clipboardImageType();
        if (!mime) return;
        if (this._attachments.length >= 10) return;
        let out = Gio.MemoryOutputStream.new_resizable();
        let sel = global.display.get_selection();
        sel.transfer_async(Meta.SelectionType.SELECTION_CLIPBOARD, mime, -1, out, null, async (o, res) => {
            try {
                sel.transfer_finish(res);
                out.close(null);
                let im = await this._attaching(this._prepareImage(out.steal_as_bytes(), mime, null));
                if (im && !this._destroyed) this._addAttachment(im);
            } catch (e) {
                if (this._destroyed) return;
                global.logError(UUID + ": paste image: " + e);
                this._addError(_("Could not read the image from the clipboard."));
            }
        });
    }

    /* Keep the image within what the API accepts, at a sensible size:
       long edge at most 1568 px (larger images are scaled down by the API anyway). */
    async _prepareImage(bytes, mime, name) {
        let loader = new GdkPixbuf.PixbufLoader();
        loader.write_bytes(bytes);
        loader.close();
        let pix = loader.get_pixbuf();
        if (!pix) return null;
        let w = pix.get_width(), h = pix.get_height(), MAX = 1568;
        let okType = ["image/png", "image/jpeg", "image/webp", "image/gif"].includes(mime);
        if (w > MAX || h > MAX || !okType || bytes.get_size() > 3.5 * 1024 * 1024) {
            if (w > MAX || h > MAX) {
                let k = MAX / Math.max(w, h);
                pix = pix.scale_simple(Math.max(1, Math.round(w * k)), Math.max(1, Math.round(h * k)), GdkPixbuf.InterpType.BILINEAR);
                w = pix.get_width(); h = pix.get_height();
            }
            let [ok, buf] = pix.save_to_bufferv("png", [], []);
            mime = "image/png";
            if (buf.length > 3.5 * 1024 * 1024) {
                if (pix.get_has_alpha()) pix = pix.composite_color_simple(w, h, GdkPixbuf.InterpType.BILINEAR, 255, 1, 0xffffff, 0xffffff);
                [ok, buf] = pix.save_to_bufferv("jpeg", ["quality"], ["88"]);
                mime = "image/jpeg";
            }
            bytes = new GLib.Bytes(buf);
        }
        // a file on disk for the thumbnails (St draws background images from files)
        let ext = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp", "image/gif": "gif" }[mime];
        let path = GLib.build_filenamev([GLib.get_user_cache_dir(), UUID, "paste-" + GLib.get_real_time() + "." + ext]);
        await Files.write(path, bytes);
        return { kind: "image", bytes, mime, w, h, path, cache: true, name };
    }

    _thumb(im, size, onRemove) {
        let k = size / Math.max(im.w, im.h);
        let tw = Math.max(16, Math.round(im.w * k)), th = Math.max(16, Math.round(im.h * k));
        let uri = Gio.File.new_for_path(im.path).get_uri();
        let btn = new St.Button({ style_class: "cu-thumb", reactive: true, can_focus: true,
                                  style: "width: " + tw + "px; height: " + th + "px; background-image: url(\"" + uri + "\"); background-size: cover;" });
        U.tip(btn, (im.name ? im.name + " — " : "") + im.w + " × " + im.h + "\n" + _("Click to open the image"));
        btn.connect("clicked", () => { try { Gio.AppInfo.launch_default_for_uri(uri, null); } catch (e) { } });
        if (!onRemove) return btn;
        let wrap = new St.Widget({ layout_manager: new Clutter.BinLayout() });
        wrap.add_child(btn);
        let x = new St.Button({ style_class: "cu-thumb-remove", label: "×", x_expand: true, y_expand: true });
        // St.Button's own x_align/y_align are St.Align: set the Clutter ones
        Clutter.Actor.prototype.set_x_align.call(x, Clutter.ActorAlign.END);
        Clutter.Actor.prototype.set_y_align.call(x, Clutter.ActorAlign.START);
        U.tip(x, _("Remove this attachment"));
        x.connect("clicked", onRemove);
        wrap.add_child(x);
        return wrap;
    }

    _addAttachment(im) {
        if (this._attachments.length >= 20) return;
        this._attachments.push(im);
        let remove = () => {
            this._attachments = this._attachments.filter(a => a !== im);
            w.destroy();
            this._removeFile(im);
            this._attachRow.visible = this._attachments.length > 0;
            if (!this._attachments.length) this._entry.hint_text = _("Ask Claude Code…");
        };
        let w = im.kind === "image" ? this._thumb(im, 56, remove) : this._chip(im, remove);
        this._attachRow.add_child(w);
        this._attachRow.visible = true;
        this._entry.hint_text = _("Add a message, or send the attachments…");
    }

    /* A file that is not an image: icon + name (+ remove button). */
    _chip(att, onRemove) {
        let box = new St.BoxLayout({ style_class: "cu-file-chip", reactive: true, y_align: Clutter.ActorAlign.CENTER });
        let icon = att.gicon || Gio.ThemedIcon.new("text-x-generic-symbolic");
        box.add_child(new St.Icon({ gicon: icon, style_class: "cu-file-chip-icon", y_align: Clutter.ActorAlign.CENTER }));
        let l = new St.Label({ text: att.name, style_class: "cu-file-chip-name", y_align: Clutter.ActorAlign.CENTER });
        l.clutter_text.ellipsize = Pango.EllipsizeMode.MIDDLE;
        box.add_child(l);
        box.reactive = true;
        U.tip(box, att.path + (att.kind === "path" ? "\n" + _("Sent as a path: Claude Code reads it with its tools.") : ""));
        if (onRemove) {
            let x = new St.Button({ style_class: "cu-file-chip-remove", label: "×" });
            U.tip(x, _("Remove this attachment"));
            x.connect("clicked", onRemove);
            box.add_child(x);
        }
        return box;
    }

    /* Files dropped on the chat or picked in the dialog. */
    async addFiles(uris) {
        if (this._histScroll.visible) this._closeHistory();   // attachments belong to the message
        this.focus();
        await this._attaching((async () => {
            for (let uri of uris) {   // one after the other: they stay in order
                try {
                    let att = await this._readAttachment(Gio.File.new_for_uri(uri));
                    if (this._destroyed) return;
                    this._addAttachment(att);
                } catch (e) {
                    if (this._destroyed) return;
                    this._addError(fmt(_("Could not attach %s: %s"), uri, e.message));
                }
            }
        })());
    }

    /* While attachments are being read, sending waits for them. */
    async _attaching(work) {
        this._reading = (this._reading || 0) + 1;
        try { return await work; }
        finally {
            this._reading--;
            if (!this._reading && this._sendAfter) {
                this._sendAfter = false;
                // once the caller has added what was read
                GLib.idle_add(GLib.PRIORITY_DEFAULT, () => { if (!this._destroyed) this.send(); return GLib.SOURCE_REMOVE; });
            }
        }
    }

    async _readAttachment(file) {
        let path = file.get_path();
        if (!path) throw new Error(_("not a local file"));
        let info = await Files.info(file, "standard::content-type,standard::size,standard::type,standard::display-name,standard::icon");
        let name = info.get_display_name(), size = info.get_size();
        let ct = info.get_content_type() || "";
        let mime = Gio.content_type_get_mime_type(ct) || "";
        let base = { name, path, gicon: info.get_icon(), cache: false };
        const MB = 1024 * 1024;
        if (info.get_file_type() === Gio.FileType.REGULAR) {
            if (/^image\/(png|jpeg|gif|webp|bmp|tiff)$/.test(mime) && size <= 40 * MB) {
                let im = await this._prepareImage(new GLib.Bytes(await Files.read(file)), mime, name);
                if (im) return im;
            }
            if (mime === "application/pdf" && size <= 20 * MB)
                return Object.assign(base, { kind: "pdf", mime, bytes: new GLib.Bytes(await Files.read(file)) });
            if ((Gio.content_type_is_a(ct, "text/plain") || /json|xml|javascript|x-sh|x-python|yaml|toml|sql|csv/.test(mime)) && size <= 400 * 1024) {
                let data = await Files.read(file);
                let text = null;
                try { text = new TextDecoder("utf-8", { fatal: true }).decode(data); } catch (e) { }
                if (text !== null && !text.includes("\0")) return Object.assign(base, { kind: "text", mime: "text/plain", text });
            }
        }
        // anything else (folders, office files, archives, big files): pass the path
        return Object.assign(base, { kind: "path" });
    }

    _contentBlock(att) {
        switch (att.kind) {
            case "image":
                return { type: "image", source: { type: "base64", media_type: att.mime, data: GLib.base64_encode(att.bytes.get_data()) } };
            case "pdf":
                return { type: "document", title: att.name, source: { type: "base64", media_type: "application/pdf", data: GLib.base64_encode(att.bytes.get_data()) } };
            case "text":
                return { type: "document", title: att.name, source: { type: "text", media_type: "text/plain", data: att.text } };
            default:
                return { type: "text", text: "[Attached file: " + att.path + "]" };
        }
    }

    /* deleteFiles: false when the images move into the conversation (still shown there) */
    _clearAttachments(deleteFiles) {
        if (deleteFiles) for (let im of this._attachments) this._removeFile(im);
        this._attachments = [];
        this._attachRow.destroy_all_children();
        this._attachRow.visible = false;
        this._entry.hint_text = _("Ask Claude Code…");
    }

    _removeFile(im) {
        if (!im.cache) return;   // only our own copies of pasted images, never the user's files
        Files.remove(im.path);
    }

    _readLines(proc) {
        let out = new Gio.DataInputStream({ base_stream: proc.get_stdout_pipe() });
        let next = () => out.read_line_async(GLib.PRIORITY_DEFAULT, null, (st, res) => {
            let line;
            try { [line] = st.read_line_finish_utf8(res); }
            catch (e) { return; }
            if (line === null) return;
            if (line.trim()) {
                try { this._onEvent(JSON.parse(line)); }
                catch (e) { global.logError(UUID + ": chat event: " + e); }
            }
            next();
        });
        next();
    }

    _onEvent(ev) {
        if (ev.session_id) this._sessionId = ev.session_id;
        switch (ev.type) {
            case "system":
                if (ev.subtype === "init") this._modelSeen(ev.model);
                break;
            case "stream_event": {
                let e = ev.event || {};
                if (e.type === "content_block_delta" && e.delta && e.delta.type === "text_delta") {
                    this._clearThinking();
                    if (!this._bubble) { this._bubble = this._addBubble("", "assistant"); this._text = ""; }
                    this._text += e.delta.text;
                    this._queueRender();
                }
                break;
            }
            case "assistant": {
                let content = (ev.message && ev.message.content) || [];
                for (let c of content) {
                    if (c.type !== "tool_use") continue;
                    this._flush();
                    this._bubble = null;   // text after a tool goes in a new bubble
                    this._clearThinking();
                    this._addStatus("⚙  " + toolSummary(c.name, c.input));
                    this._thinking = this._addStatus(_("Working…"));
                }
                break;
            }
            case "result": {
                this._gotResult = true;
                this._reply = ev.result || "";
                this._failed = !!(ev.is_error || (ev.subtype && ev.subtype !== "success"));
                this._asked = !this._failed && Activity.endsWithQuestion(ev.result);
                this._flush();
                this._clearThinking();
                if (this._failed) {
                    this._addError(ev.result || ev.subtype || _("Claude Code reported an error."));
                } else if (!this._bubble && ev.result) {
                    this._addBubble(ev.result, "assistant");
                }
                break;
            }
        }
    }

    /* ------------------------------------------------------------ rendering */

    _queueRender() {
        if (this._renderQueued) return;
        this._renderQueued = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 60, () => {
            this._renderQueued = 0;
            this._flush();
            return GLib.SOURCE_REMOVE;
        });
    }

    _flush() {
        if (!this._bubble) return;
        this._bubble._raw = this._text;
        this._renderMd(this._bubble, this._text);
        this._scrollToEnd();
    }

    _clearList() {
        this._moveFocus(this._list, this._histScroll.visible ? this._promptBtn : this._entry.clutter_text);
        this._list.destroy_all_children();
    }

    /* ------------------------------------------------------------ copying with the mouse
       Text selected in a message is ready for a middle-click paste. For Ctrl+V: the
       message's Copy button (which then copies the selection), a right click or Ctrl+C. */

    _makeSelectable(lbl) {
        let ct = lbl.clutter_text;
        ct.reactive = true;
        ct.selectable = true;
        ct._cuSelectable = true;
        // on the text itself: Clutter only hands pointer events to reactive actors, so
        // the chat's captured-event sees the keys but never a click. These handlers run
        // before the text's own, which must not get the press (see _pressText)
        ct.connect("button-press-event", (a, e) => this._pressText(ct, e));
        ct.connect("touch-event", () => Clutter.EVENT_STOP);
        // no caret in a text that cannot be edited
        ct.cursor_color = new Clutter.Color({ red: 0, green: 0, blue: 0, alpha: 0 });
        ct.selection_color = new Clutter.Color({ red: 120, green: 150, blue: 255, alpha: 130 });
        ct.connect("notify::selection-bound", () => this._selectionChanged(ct));
        ct.connect("notify::cursor-position", () => this._selectionChanged(ct));
        ct.connect("key-focus-out", () => { if (!this._destroyed) this._selectionChanged(null); });
        ct.connect("destroy", () => { if (this._drag && this._drag.ct === ct) this._endDrag(); });
        return lbl;
    }

    /* A press on the text of a message never reaches the text itself: Clutter would
       make it grab the pointer, and for a text that is not editable the grab is not
       released (every later click went to it). The selection is made here instead. */
    _pressText(ct, event) {
        this._endDrag();
        if (event.type() !== Clutter.EventType.BUTTON_PRESS) return Clutter.EVENT_STOP;
        if (event.get_button() === 3) this._copySelection();
        if (event.get_button() !== 1) return Clutter.EVENT_STOP;

        if (this._opts.onEntryPress) this._opts.onEntryPress(ct);   // detached window: take the keyboard
        else ct.grab_key_focus();
        let pos = this._textPos(ct, event);
        let now = Date.now(), last = this._lastPress;
        let clicks = last && last.ct === ct && now - last.at < 400 && Math.abs(last.pos - pos) <= 1 ? last.clicks + 1 : 1;
        this._lastPress = { ct, pos, at: now, clicks };
        if (clicks > 1) {
            // double click: the word; triple click: the whole block
            let [from, to] = clicks === 2 ? wordAt(ct.text, pos) : [0, Array.from(ct.text).length];
            ct.set_selection(from, to);
            this._publishSelection();
            return Clutter.EVENT_STOP;
        }
        ct.set_selection(pos, pos);

        // follow the pointer until the button is released, wherever it goes. The popup
        // would close on a release outside of it: it lets events pass meanwhile
        let menu = this._applet.menu;
        let drag = this._drag = { ct, menu, passed: menu.passEvents };
        menu.passEvents = true;
        drag.id = global.stage.connect("captured-event", (a, e) => {
            let t = e.type();
            if (t === Clutter.EventType.MOTION) {
                // released, but the event did not come this way
                if (!(e.get_state() & Clutter.ModifierType.BUTTON1_MASK)) {
                    this._endDrag();
                    this._publishSelection();
                    return Clutter.EVENT_PROPAGATE;
                }
                ct.set_selection(pos, this._textPos(ct, e));
                return Clutter.EVENT_STOP;
            }
            if (t === Clutter.EventType.BUTTON_RELEASE) {
                this._endDrag();
                this._publishSelection();
                return Clutter.EVENT_STOP;
            }
            if (t === Clutter.EventType.BUTTON_PRESS) this._endDrag();
            return Clutter.EVENT_PROPAGATE;
        });
        return Clutter.EVENT_STOP;
    }

    _endDrag() {
        let d = this._drag;
        if (!d) return;
        this._drag = null;
        global.stage.disconnect(d.id);
        d.menu.passEvents = d.passed;
    }

    /* Character of the text under the pointer. */
    _textPos(ct, event) {
        let [x, y] = event.get_coords();
        let [ok, tx, ty] = ct.transform_stage_point(x, y);
        if (!ok) return 0;
        let [ox, oy] = ct.get_layout_offsets();
        // Pango answers in bytes, and gives the nearest character when outside
        let [, index, trailing] = ct.get_layout().xy_to_index(Math.round((tx - ox) * Pango.SCALE), Math.round((ty - oy) * Pango.SCALE));
        let before = new TextDecoder().decode(new TextEncoder().encode(ct.text).slice(0, index));
        return Array.from(before).length + trailing;
    }

    /* As everywhere under X11: selecting is enough, a middle click (or both buttons)
       pastes it. The clipboard of Ctrl+V is left alone. */
    _publishSelection() {
        if (!this._selection) return;
        St.Clipboard.get_default().set_text(St.ClipboardType.PRIMARY, this._selection);
        this._applet.textSelected = true;
    }

    /* Keep the Copy button of the message in step with its selection. */
    _selectionChanged(ct) {
        let btn = null;
        this._selection = ct ? ct.get_selection() || "" : "";
        if (this._selection) {
            let b = ct.get_parent();
            while (b && !b._who) b = b.get_parent();
            btn = b ? b._copyBtn || null : null;
        }
        if (this._selBtn && this._selBtn !== btn) this._selBtn.label = _("Copy");
        this._selBtn = btn;
        if (btn) btn.label = _("Copy the selection");
    }

    _copySelection() {
        if (!this._selection) return false;
        St.Clipboard.get_default().set_text(St.ClipboardType.CLIPBOARD, this._selection);
        if (this._selBtn) this._selBtn.label = _("Copied");
        return true;
    }

    /* A key pressed while a message has the focus. Returns true when handled. */
    _messageKey(ct, event) {
        let sym = event.get_key_symbol(), st = event.get_state();
        if (st & Clutter.ModifierType.CONTROL_MASK) {
            if (sym === Clutter.KEY_c || sym === Clutter.KEY_C || sym === Clutter.KEY_Insert) return this._copySelection();
            if (sym === Clutter.KEY_a || sym === Clutter.KEY_A) { ct.set_selection(0, -1); return true; }
            return false;
        }
        if (st & Clutter.ModifierType.MOD1_MASK) return false;
        // the user starts typing: that is meant for the text field
        let ch = event.get_key_unicode();
        if (typeof ch !== "string" || !ch || ch.charCodeAt(0) < 32 || ch.charCodeAt(0) === 127) return false;
        let field = this._entry.clutter_text;
        if (!field.editable) return false;
        global.stage.set_key_focus(field);
        this._entry.set_text(this._entry.get_text() + ch);
        field.set_cursor_position(-1);
        return true;
    }

    _setMarkup(lbl, md) {
        try { lbl.clutter_text.set_markup(mdToPango(md)); }
        catch (e) { lbl.clutter_text.set_text(md); }
    }

    _textLabel() {
        let lbl = new St.Label({ style_class: "cu-msg-text" });
        lbl.clutter_text.line_wrap = true;
        lbl.clutter_text.line_wrap_mode = Pango.WrapMode.WORD_CHAR;
        lbl.clutter_text.ellipsize = Pango.EllipsizeMode.NONE;
        return this._makeSelectable(lbl);
    }

    /* Render an assistant message: Pango text, with Markdown tables as real grids. */
    _renderMd(bubble, md) {
        let box = bubble._content;
        let blocks = splitTables(md);
        bubble._hasTable = blocks.some(b => b.type === "table");
        let sig = blocks.map(b => b.type).join(",");
        let kids = box.get_children();
        // streaming: same block layout as last time → only update the last block's text
        if (bubble._sig === sig && !bubble._hasTable && kids.length === blocks.length) {
            let last = blocks[blocks.length - 1], k = kids[kids.length - 1];
            if (last.type === "text" && k._isText) { this._setMarkup(k, last.md.replace(/^\n+|\n+$/g, "")); return; }
            if (last.type === "code" && k._codeLabel) { k._codeLabel._setCode(last.code); k._code = last.code; return; }
        }
        bubble._sig = sig;
        this._moveFocus(box, this._entry.clutter_text);   // a selected text is replaced
        box.destroy_all_children();
        for (let b of blocks) {
            if (b.type === "text") {
                let t = b.md.replace(/^\n+|\n+$/g, "");
                if (!t && blocks.length > 1) continue;
                let lbl = this._textLabel();
                lbl._isText = true;
                this._setMarkup(lbl, t);
                box.add_child(lbl);
            } else if (b.type === "code") {
                box.add_child(this._codeBlock(b));
            } else {
                box.add_child(this._table(b));
            }
        }
    }

    /* Fenced code: its own framed block, monospace, with the language and a copy button. */
    _codeBlock(b) {
        let box = new St.BoxLayout({ vertical: true, style_class: "cu-code", x_expand: true });
        let head = new St.BoxLayout({ style_class: "cu-code-head" });
        head.add_child(new St.Label({ text: b.lang || _("code"), style_class: "cu-code-lang", x_expand: true, y_align: Clutter.ActorAlign.CENTER }));
        let copy = new St.Button({ style_class: "cu-copy", label: _("Copy") });
        U.tip(copy, _("Copy this code"));
        copy.connect("clicked", () => {
            St.Clipboard.get_default().set_text(St.ClipboardType.CLIPBOARD, box._code || "");
            copy.label = _("Copied");
            GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 2, () => { copy.label = _("Copy"); return GLib.SOURCE_REMOVE; });
        });
        head.add_child(copy);
        box.add_child(head);
        let lbl = new St.BoxLayout({ vertical: true });
        // no hyphen where a line is broken: it would look like part of the code
        lbl._setCode = code => {
            let parts = splitLong(code), kids = lbl.get_children();
            for (let k of kids.slice(parts.length)) k.destroy();
            parts.forEach((part, i) => {
                let l = kids[i];
                if (!l) {
                    l = new St.Label({ style_class: "cu-code-text" });
                    l.clutter_text.line_wrap = true;
                    l.clutter_text.line_wrap_mode = Pango.WrapMode.CHAR;
                    l.clutter_text.ellipsize = Pango.EllipsizeMode.NONE;
                    this._makeSelectable(l);
                    lbl.add_child(l);
                }
                if (l._code === part) return;
                l._code = part;
                try { l.clutter_text.set_markup("<span insert_hyphens=\"false\">" + GLib.markup_escape_text(part, -1) + "</span>"); }
                catch (e) { l.clutter_text.set_text(part); }
            });
        };
        lbl._setCode(b.code);
        box.add_child(lbl);
        box._codeLabel = lbl;
        box._code = b.code;
        return box;
    }

    _table(t) {
        let ncol = Math.max(t.head.length, ...t.rows.map(r => r.length));
        let table = new St.BoxLayout({ vertical: true, style_class: "cu-table" });
        let all = [t.head, ...t.rows];
        let cells = [];
        all.forEach((r, ri) => {
            let row = new St.BoxLayout({ style_class: "cu-table-row" + (ri === 0 ? " cu-table-head" : ri % 2 === 0 ? " cu-table-alt" : "") });
            let line = [];
            for (let c = 0; c < ncol; c++) {
                let lbl = new St.Label({ style_class: "cu-table-cell" });
                let md = r[c] || "";
                try { lbl.clutter_text.set_markup(ri === 0 ? "<b>" + inline(md) + "</b>" : inline(md)); }
                catch (e) { lbl.clutter_text.set_text(md); }
                lbl.clutter_text.ellipsize = Pango.EllipsizeMode.NONE;
                let a = t.align[c] || "left";
                lbl.clutter_text.line_alignment = a === "right" ? Pango.Alignment.RIGHT : a === "center" ? Pango.Alignment.CENTER : Pango.Alignment.LEFT;
                this._makeSelectable(lbl);
                row.add_child(lbl);
                line.push(lbl);
            }
            table.add_child(row);
            cells.push(line);
        });
        table._cells = cells;
        // column widths are computed once the table has a style (it must be on stage)
        let id = table.connect("notify::mapped", () => {
            if (!table.mapped) return;
            table.disconnect(id);
            this._layoutTable(table);
        });
        // a table too wide for the bubble scrolls sideways instead of pushing the window open
        let wrap = new St.ScrollView({ clip_to_allocation: true, style_class: "cu-table-scroll", x_expand: true,
                                       hscrollbar_policy: St.PolicyType.AUTOMATIC,
                                       vscrollbar_policy: St.PolicyType.NEVER });
        wrap.add_actor(table);
        wrap._cells = cells;
        // the table's own scroll view only scrolls sideways: hand vertical wheel
        // movements to the conversation, or the mouse over a table blocks scrolling
        wrap.connect("scroll-event", (actor, event) => this._forwardScroll(event));
        return wrap;
    }

    _layoutTable(table) {
        let cells = table._cells, ncol = cells[0].length;
        // bubble padding (2 × 11) + table border (2)
        let avail = Math.max(120, (this._maxBubble || 340) - 24);
        let nat = new Array(ncol).fill(0), min = new Array(ncol).fill(0);
        for (let line of cells) line.forEach((lbl, c) => {
            lbl.set_width(-1);   // measure afresh
            lbl.clutter_text.line_wrap = false;
            // preferred widths include the cell padding
            let [mn, nw] = lbl.get_preferred_width(-1);
            nat[c] = Math.max(nat[c], Math.ceil(nw) + 1);
            // longest word, roughly: avoid squeezing a column below it
            let words = (lbl.clutter_text.text || "").split(/\s+/);
            let longest = Math.max(1, ...words.map(w => w.length));
            min[c] = Math.max(min[c], Math.min(nat[c], longest * 7 + 16));
        });
        let sum = a => a.reduce((x, y) => x + y, 0);
        let width;
        if (sum(nat) <= avail) width = nat;
        else if (sum(min) <= avail) {
            // shrink the widest columns first, never below their minimum
            width = min.slice();
            let left = avail - sum(width);
            let want = nat.map((n, c) => n - width[c]);
            let wantSum = sum(want);
            if (left > 0 && wantSum > 0) width = width.map((w, c) => w + Math.floor(left * want[c] / wantSum));
        } else {
            width = min;   // still too wide: the table scrolls sideways
        }
        for (let line of cells) line.forEach((lbl, c) => {
            lbl.clutter_text.line_wrap = true;
            lbl.clutter_text.line_wrap_mode = Pango.WrapMode.WORD_CHAR;
            lbl.set_width(width[c]);
        });
    }

    _addBubble(text, who, images) {
        let row = new St.BoxLayout({ style_class: "cu-msg-row", x_expand: true });
        let bubble = new St.BoxLayout({ vertical: true, style_class: "cu-msg cu-msg-" + who, x_expand: who === "assistant" });
        let content = new St.BoxLayout({ vertical: true, style_class: "cu-msg-content" });
        bubble._content = content;
        bubble.add_child(content);
        if (who === "assistant") {
            let lbl = this._textLabel();
            lbl._isText = true;
            content.add_child(lbl);
            this._renderMd(bubble, text);
        } else {
            if (images && images.length) {
                let strip = new St.BoxLayout({ style_class: "cu-thumb-row" });
                for (let im of images) strip.add_child(im.kind === "image" ? this._thumb(im, 120, null) : this._chip(im, null));
                content.add_child(strip);
                bubble._images = images;
            }
            if (text) {
                let box = new St.BoxLayout({ vertical: true });
                for (let t of splitLong(text)) {
                    let lbl = this._textLabel();
                    lbl.text = t;
                    box.add_child(lbl);
                }
                content.add_child(box);
            }
        }
        bubble._raw = text;
        bubble._who = who;
        if (this._maxBubble) bubble.style = "max-width: " + (who === "user" ? Math.round(this._maxBubble * 0.85) : this._maxBubble) + "px;";

        if (who === "assistant") {
            let copy = new St.Button({ style_class: "cu-copy", label: _("Copy") });
            bubble._copyBtn = copy;
            U.tip(copy, _("Copy this reply to the clipboard (Markdown), or only the text you selected"));
            copy.connect("clicked", () => {
                if (this._selBtn === copy && this._copySelection()) return;
                St.Clipboard.get_default().set_text(St.ClipboardType.CLIPBOARD, bubble._raw || "");
                copy.label = _("Copied");
                GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 2, () => { if (this._selBtn !== copy) copy.label = _("Copy"); return GLib.SOURCE_REMOVE; });
            });
            let copyRow = new St.BoxLayout();
            copyRow.add_child(new St.Widget({ x_expand: true }));
            copyRow.add_child(copy);
            bubble.add_child(copyRow);
        }
        if (who === "user") row.add_child(new St.Widget({ x_expand: true }));
        row.add_child(bubble);
        this._list.add_child(row);
        this._scrollToEnd();
        return bubble;
    }

    _addStatus(text) {
        let l = new St.Label({ text, style_class: "cu-msg-status" });
        l.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        this._list.add_child(l);
        this._scrollToEnd();
        return l;
    }

    _addError(text) {
        let l = this._makeSelectable(new St.Label({ text, style_class: "cu-msg-error" }));
        l.clutter_text.line_wrap = true;
        this._list.add_child(l);
        this._scrollToEnd();
    }

    _clearThinking() {
        if (this._thinking) { this._thinking.destroy(); this._thinking = null; }
    }

    _showWelcome() {
        this._welcome = new St.BoxLayout({ vertical: true, style_class: "cu-chat-welcome" });
        this._welcome.add_child(new St.Label({ text: _("Chat with Claude Code"), style_class: "cu-limit-title" }));
        let t = new St.Label({ style_class: "cu-muted",
            text: _("Replies use your Claude plan, like Claude Code in a terminal. Tools, model and working folder can be changed in the settings.") });
        t.clutter_text.line_wrap = true;
        this._welcome.add_child(t);
        this._list.add_child(this._welcome);
    }

    _setRunning(running) {
        this._sendIcon.icon_name = running ? "media-playback-stop-symbolic" : "mail-send-symbolic";
        U.tip(this._sendBtn, running ? _("Stop the reply") : _("Send (Enter)"));
        this._entry.clutter_text.editable = !running;
        this._entry.opacity = running ? 150 : 255;
    }

    /* Page Up / Page Down scroll the conversation (or the open list) by a page;
       Ctrl+Home / Ctrl+End go to its start / end. Plain Home/End stay with the text field. */
    _scrollKey(event) {
        let sym = event.get_key_symbol();
        let ctrl = event.get_state() & Clutter.ModifierType.CONTROL_MASK;
        let sv = this._histScroll.visible ? this._histScroll : this._scroll;
        let adj = sv.vscroll.adjustment;
        let page = Math.max(40, adj.page_size * 0.9);
        let max = Math.max(0, adj.upper - adj.page_size);
        if (sym === Clutter.KEY_Page_Up || sym === Clutter.KEY_KP_Page_Up) adj.value = Math.max(0, adj.value - page);
        else if (sym === Clutter.KEY_Page_Down || sym === Clutter.KEY_KP_Page_Down) adj.value = Math.min(max, adj.value + page);
        else if (ctrl && (sym === Clutter.KEY_Home || sym === Clutter.KEY_KP_Home)) adj.value = 0;
        else if (ctrl && (sym === Clutter.KEY_End || sym === Clutter.KEY_KP_End)) adj.value = max;
        else return Clutter.EVENT_PROPAGATE;
        return Clutter.EVENT_STOP;
    }

    _forwardScroll(event) {
        let adj = this._scroll.vscroll.adjustment;
        let step = Math.pow(Math.max(1, adj.page_size), 2 / 3);   // same as St's wheel step
        let dir = event.get_scroll_direction();
        if (dir === Clutter.ScrollDirection.UP) adj.value -= step;
        else if (dir === Clutter.ScrollDirection.DOWN) adj.value += step;
        else if (dir === Clutter.ScrollDirection.SMOOTH) {
            let [dx, dy] = event.get_scroll_delta();
            if (Math.abs(dx) > Math.abs(dy)) return Clutter.EVENT_PROPAGATE;   // sideways: the table
            adj.value += dy * step;
        } else {
            return Clutter.EVENT_PROPAGATE;   // LEFT / RIGHT: the table
        }
        return Clutter.EVENT_STOP;
    }

    _scrollToEnd() {
        if (this._noAutoScroll) return;
        this._follow = true;
        GLib.idle_add(GLib.PRIORITY_LOW, () => {
            // the view may have been destroyed in the meantime
            let bar = this._scroll && this._scroll.get_vscroll_bar ? this._scroll.get_vscroll_bar() : null;
            if (!bar) return GLib.SOURCE_REMOVE;
            let adj = bar.get_adjustment();
            adj.value = adj.upper - adj.page_size;
            return GLib.SOURCE_REMOVE;
        });
    }
}

var exports_ = { ChatView };
