// Ollama Helper (AI Search) — Cinnamon applet
// Panel icon only, popup search for apps/files, Ollama chat, and web/AI summaries.

const Applet = imports.ui.applet;
const PopupMenu = imports.ui.popupMenu;
const Settings = imports.ui.settings;
const SignalManager = imports.misc.signalManager;
const Main = imports.ui.main;
const ByteArray = imports.byteArray;
const Gettext = imports.gettext;

const Cinnamon = imports.gi.Cinnamon;
const Clutter = imports.gi.Clutter;
const Gio = imports.gi.Gio;
const GLib = imports.gi.GLib;
const Pango = imports.gi.Pango;
const St = imports.gi.St;

const UUID = "ai-search-box@dale";
Gettext.bindtextdomain(UUID, GLib.get_home_dir() + "/.local/share/locale");

function _(text) {
    return Gettext.dgettext(UUID, text);
}

const EllipsizeMode = Pango.EllipsizeMode;
const DEFAULT_EXCLUDED_DIRS = ".cache,.git,node_modules,.local/share/Trash,.local/share/flatpak,.var,venv,.venv,__pycache__,.Trash-1000,$RECYCLE.BIN,.dtrash,System Volume Information";
const DEFAULT_SYSTEM_PROMPT = "You are a concise desktop assistant in the user's Cinnamon panel. Answer in the user's language. Use the provided read-only tools only when needed for local apps, files, current time, weather, calendar, holidays, moon phase, or local system status. For Linux Mint, Cinnamon, or Windows-switcher help, use included built-in help or search_mint_help when available. When an answer involves an app, file, or folder, use suggest_open when available to offer a clickable Open button; suggest_open never opens anything itself. Never invent tools, output tool calls as plain text, or claim you opened or searched something unless a tool did. If no tool is needed, answer directly. Be brief unless detail is needed.";

function _truncate(text, max) {
    text = (text === undefined || text === null) ? "" : String(text);
    text = text.replace(/\s+/g, " ").trim();
    if (text.length <= max) return text;
    return text.slice(0, max - 1).trimEnd() + "…";
}

function _shortenHome(path) {
    const home = GLib.get_home_dir();
    if (!path) return "";
    if (path === home) return "~";
    if (path.indexOf(home + "/") === 0) return "~" + path.slice(home.length);
    return path;
}

function _displayUrl(url) {
    let s = String(url || "");
    s = s.replace(/^https?:\/\//i, "").replace(/^www\./i, "");
    if (s.length > 58) s = s.slice(0, 57) + "…";
    return s;
}

function _splitSettingList(value) {
    if (!value) return [];
    if (Array.isArray(value)) return value.map(x => String(x).trim()).filter(Boolean);
    return String(value).split(/[,\n]/).map(x => x.trim()).filter(Boolean);
}

function _normalizeQuery(query) {
    return String(query || "").trim().toLowerCase().split(/\s+/).filter(Boolean);
}

function _looksLikeQuestion(text) {
    const q = String(text || "").trim().toLowerCase();
    if (!q) return false;
    if (/^(?:please\s+)?(?:open|launch|start|run)\b/.test(q)) return false;
    const fileLookup = /^(?:where\s+(?:is|are)|find|locate|search)\b/.test(q) &&
        /\b(?:file|files|folder|folders|document|documents|directory|directories)\b/.test(q);
    if (fileLookup) return false;
    if (q.endsWith("?")) return true;
    return /^(?:what|how|why|when|who|whom|whose|where|which|can you|could you|would you|should i|is it|are there|do you|does|define|explain|tell me|summarize|translate)\b/.test(q);
}

function _isSubsequence(needle, hay) {
    let i = 0;
    for (let j = 0; j < hay.length && i < needle.length; j++) {
        if (hay.charAt(j) === needle.charAt(i)) i++;
    }
    return i === needle.length;
}

function _editDistance(a, b) {
    if (a === b) return 0;
    const rows = a.length + 1;
    const cols = b.length + 1;
    let prev = new Array(cols);
    for (let j = 0; j < cols; j++) prev[j] = j;
    for (let i = 1; i < rows; i++) {
        const cur = new Array(cols);
        cur[0] = i;
        for (let j = 1; j < cols; j++) {
            const cost = a.charAt(i - 1) === b.charAt(j - 1) ? 0 : 1;
            cur[j] = Math.min(cur[j - 1] + 1, prev[j] + 1, prev[j - 1] + cost);
        }
        prev = cur;
    }
    return prev[cols - 1];
}

function _fuzzyAppTokenScore(token, text) {
    if (!token || !text) return 0;
    if (text.indexOf(token) !== -1) return 400;
    if (token.length < 4) return 0;
    if (_isSubsequence(token, text)) return 170;
    const maxDist = token.length >= 6 ? 2 : 1;
    let best = 0;
    for (let word of text.split(/[^a-z0-9]+/)) {
        if (!word || Math.abs(word.length - token.length) > maxDist) continue;
        if (_editDistance(token, word) <= maxDist) best = Math.max(best, 190);
    }
    return best;
}

function _extractCodeBlocks(text) {
    const blocks = [];
    const re = /```(?:[a-zA-Z0-9_+-]+)?\s*\n([\s\S]*?)```/g;
    let m;
    while ((m = re.exec(String(text || ""))) !== null) {
        const body = m[1].replace(/\n$/, "");
        if (body.trim()) blocks.push(body);
    }
    return blocks;
}

function _formatBytes(bytes) {
    let value = Number(bytes);
    if (!isFinite(value) || value < 0) return "";
    const units = ["B", "KB", "MB", "GB", "TB"];
    let idx = 0;
    while (value >= 1024 && idx < units.length - 1) {
        value /= 1024;
        idx++;
    }
    return idx === 0 ? Math.round(value) + " B" : value.toFixed(1) + " " + units[idx];
}

function _parseDurationText(text) {
    let raw = String(text || "").trim().toLowerCase();
    if (!raw) return null;
    raw = raw.replace(/\ban?\s+(?=(?:second|minute|min|hour|hr|day))/, "1 ");
    const re = /(\d+(?:\.\d+)?)\s*(seconds?|secs?|s|minutes?|mins?|m|hours?|hrs?|h|days?|d)\b/g;
    let ms = 0;
    let parts = [];
    let matched = false;
    let m;
    while ((m = re.exec(raw)) !== null) {
        matched = true;
        const value = Number(m[1]);
        if (!isFinite(value) || value <= 0) return null;
        const unit = m[2].charAt(0);
        const factor = unit === "s" ? 1000 : unit === "m" ? 60000 : unit === "h" ? 3600000 : 86400000;
        ms += value * factor;
        let full;
        if (unit === "s") full = value === 1 ? _("second") : _("seconds");
        else if (unit === "m") full = value === 1 ? _("minute") : _("minutes");
        else if (unit === "h") full = value === 1 ? _("hour") : _("hours");
        else full = value === 1 ? _("day") : _("days");
        parts.push(value + " " + full);
    }
    if (!matched || ms <= 0) return null;
    const leftover = raw.replace(re, " ").replace(/\b(?:and)\b/g, " ").replace(/[,\s]+/g, " ").trim();
    if (leftover) return null;
    return { ms: Math.round(ms), label: parts.join(" ") };
}

function _formatClockLabel(date) {
    let hour = date.getHours();
    const minute = String(date.getMinutes()).padStart(2, "0");
    const suffix = hour >= 12 ? _("PM") : _("AM");
    hour = hour % 12 || 12;
    return hour + ":" + minute + " " + suffix;
}

function _parseClockTime(text) {
    const raw = String(text || "").trim().toLowerCase();
    const m = raw.match(/^(?:(today|tomorrow)\s+)?(?:at\s+|until\s+|by\s+)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)?$/);
    if (!m) return null;
    let hour = parseInt(m[2], 10);
    const minute = parseInt(m[3] || "0", 10);
    const meridiem = m[4] || "";
    if (!isFinite(hour) || !isFinite(minute) || minute < 0 || minute > 59) return null;
    if (meridiem) {
        if (hour < 1 || hour > 12) return null;
        if (meridiem === "pm" && hour !== 12) hour += 12;
        if (meridiem === "am" && hour === 12) hour = 0;
    } else if (hour < 0 || hour > 23) {
        return null;
    }
    const now = new Date();
    const target = new Date(now.getFullYear(), now.getMonth(), now.getDate(), hour, minute, 0, 0);
    if (m[1] === "tomorrow") {
        target.setDate(target.getDate() + 1);
    } else if (m[1] !== "today" && target.getTime() <= now.getTime()) {
        target.setDate(target.getDate() + 1);
    }
    if (target.getTime() <= now.getTime()) return null;
    return { ms: target.getTime() - now.getTime(), label: _formatClockLabel(target), date: target };
}

function _formatRemaining(ms) {
    let seconds = Math.max(0, Math.round(ms / 1000));
    const days = Math.floor(seconds / 86400); seconds %= 86400;
    const hours = Math.floor(seconds / 3600); seconds %= 3600;
    const minutes = Math.floor(seconds / 60); seconds %= 60;
    const parts = [];
    if (days) parts.push(days + "d");
    if (hours) parts.push(hours + "h");
    if (minutes) parts.push(minutes + "m");
    if (!days && !hours) parts.push(seconds + "s");
    return parts.join(" ");
}

function _parseTimerQuery(text) {
    const q = String(text || "").trim();
    if (!q) return null;
    if (/^(?:cancel|stop|clear)\s+(?:all\s+)?(?:timers?|reminders?)$/i.test(q)) {
        return { kind: "cancel" };
    }
    if (/^(?:show|list)\s+(?:active\s+)?(?:timers?|reminders?)$/i.test(q) || /^(?:timers?|reminders?)$/i.test(q)) {
        return { kind: "list" };
    }
    let m = q.match(/^(?:set\s+)?(?:a\s+)?timer\s+(?:(?:for|in|after|until|at|by)\s+)?(.+)$/i);
    if (m) {
        const dur = _parseDurationText(m[1]);
        if (dur) return { kind: "timer", ms: dur.ms, label: dur.label, message: "" };
        const clock = _parseClockTime(m[1]);
        if (clock) return { kind: "timer", ms: clock.ms, label: clock.label, message: "", absolute: true };
    }
    m = q.match(/^(?:set\s+)?(?:a\s+)?reminder\s+(?:(?:for|in|after|until|at|by)\s+)?(.+)$/i) ||
        q.match(/^remind\s+me\s+(?:(?:in|after|for|until|at|by)\s+)?(.+)$/i);
    if (m) {
        const rest = m[1].trim();
        const split = rest.match(/^(.+?)\s+(?:to|about|that)\s+(.+)$/i);
        const timeText = split ? split[1] : rest;
        const message = split ? split[2].trim() : "";
        const dur = _parseDurationText(timeText);
        if (dur) return { kind: "reminder", ms: dur.ms, label: dur.label, message: message };
        const clock = _parseClockTime(timeText);
        if (clock) return { kind: "reminder", ms: clock.ms, label: clock.label, message: message, absolute: true };
    }
    return null;
}

function _formatFileSubtitle(f) {
    const parts = [];
    if (f.dir) parts.push(_shortenHome(f.dir));
    if (!f.is_dir && f.size !== null && f.size !== undefined) {
        const s = _formatBytes(f.size);
        if (s) parts.push(s);
    }
    if (f.mtime) {
        try {
            const d = new Date(Number(f.mtime) * 1000);
            if (!isNaN(d.getTime())) {
                parts.push(d.toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" }));
            }
        } catch (e) {}
    }
    return parts.join(" · ");
}

const APP_ALIASES = {
    "task manager": "System Monitor",
    "taskmanager": "System Monitor",
    "file explorer": "Files",
    "windows explorer": "Files",
    "explorer": "Files",
    "control panel": "System Settings",
    "command prompt": "Terminal",
    "cmd": "Terminal",
    "powershell": "Terminal",
    "notepad": "Text Editor",
    "word": "LibreOffice Writer",
    "microsoft word": "LibreOffice Writer",
    "excel": "LibreOffice Calc",
    "microsoft excel": "LibreOffice Calc",
    "powerpoint": "LibreOffice Impress",
    "microsoft powerpoint": "LibreOffice Impress",
    "app store": "Software Manager",
    "software store": "Software Manager",
    "device manager": "Driver Manager",
    "disk management": "Disks",
    "disk cleanup": "Disk Usage Analyzer",
};

function _formatAnswerText(text) {
    // Light markdown cleanup for display; the raw answer is still copied unchanged.
    return String(text || "")
        .replace(/^```[a-zA-Z0-9_-]*\s*$/gm, "")
        .replace(/^#{1,6}\s+/gm, "")
        .replace(/\*\*(.*?)\*\*/g, "$1")
        .replace(/__(.*?)__/g, "$1")
        .replace(/`([^`\n]*)`/g, "$1");
}

function _looksLikeUrl(text) {
    const q = String(text || "").trim();
    if (!q || /\s/.test(q)) return false;
    if (/^https?:\/\/[^\s]+$/i.test(q)) return true;
    if (/^www\.[a-z0-9-]+(\.[a-z0-9-]+)+(\/[^\s]*)?$/i.test(q)) return true;
    if (/^[a-z0-9][a-z0-9-]*(\.[a-z0-9-]+)*\.(com|org|net|edu|gov|io|dev|ai|co|uk|de|ca|us|info|app|me|xyz|tv|gg|so|sh|fr|nl|au|nz|jp|in)(:\d+)?(\/[^\s]*)?$/i.test(q)) {
        return true;
    }
    return false;
}

function _normalizeUrl(text) {
    let q = String(text || "").trim();
    if (!/^https?:\/\//i.test(q)) q = "https://" + q;
    return q;
}

class AISearchBoxApplet extends Applet.TextIconApplet {
    constructor(metadata, orientation, panel_height, instance_id) {
        super(orientation, panel_height, instance_id);
        this.metadata = metadata;
        this._orientation = orientation;
        this._instanceId = instance_id;
        this._destroyed = false;
        this._ready = false;

        // State
        this._apps = [];
        this._appsLoading = false;
        this._appsLoadedAt = 0;
        this._appsLastAttempt = 0;
        this._models = [];
        this._modelDetails = {};
        this._modelsLoading = false;
        this._modelsLoadedAt = 0;
        this._modelsError = "";
        this._pullModelBusy = false;
        this._conversation = [];
        this._rows = [];
        this._selectedIndex = -1;
        this._view = "idle"; // idle | rows | answer
        this._parsed = { mode: "all", q: "" };
        this._local = { calc: null, files: null, content: null, done: false };
        this._localPending = false;
        this._localAborted = false;
        this._localSeq = 0;
        this._localHandle = null;
        this._localDebounceId = 0;
        this._webDebounceId = 0;
        this._webPending = false;
        this._enterWhenReady = false;
        this._activeHandle = null;
        this._requestSeq = 0;
        this._busy = false;
        this._answerMode = null; // ask | web | web_ai
        this._answerStreaming = false;
        this._answerText = "";
        this._answerError = "";
        this._answerStopped = false;
        this._sources = [];
        this._openOptions = [];
        this._activeQuery = "";
        this._resetting = false;
        this._hotkeyId = null;
        this._signalManager = new SignalManager.SignalManager(null);
        this._pythonPath = "/usr/bin/python3";
        this._whiteIconPath = (this.metadata && this.metadata.path) ?
            this.metadata.path + "/panel-icon.png" : "";
        this._whiteIconExists = !!this._whiteIconPath;
        this._currentScrollHeight = 0;
        this._copyFlashId = 0;
        this._helpLineCount = 5;
        this._timers = [];
        this._timerSeq = 0;
        this._appUsage = {};
        this._recentQueries = [];
        this._recentQueryIndex = -1;
        this._stateDir = "";
        this._historyPath = "";
        this._stateSaveId = 0;

        try {
            this.setAllowedLayout(Applet.AllowedLayout.BOTH);
        } catch (e) {
            global.logWarning("AI Search: " + e);
        }

        this._bindSettings();
        this._migrateSettings();
        this._initStatePaths();
        this._buildUi();
        this._ready = true;
        this._loadState();
        this._resolvePythonPath();
        this._applyEntryStyle();
        this._applyIcon();
        this._checkWhiteIcon();
        this._applyLayout();
        this._applyHotkey();
        this._updateTooltip();

        this._showIdle();
        this._refreshApps(true);
        this._refreshModels(true);
    }

    // ------------------------------------------------------------------
    // Settings
    // ------------------------------------------------------------------

    _bindSettings() {
        this.settings = new Settings.AppletSettings(this, UUID, this._instanceId);
        const bind = (key, prop, cb) => {
            this.settings.bind(key, prop, () => {
                if (this._ready && cb) cb();
            });
        };
        bind("ollama-url", "ollama_url", null);
        bind("model", "model", () => {
            this._updateTooltip();
            this._populateModelMenu();
        });
        bind("temperature", "temperature", null);
        bind("context-size", "context_size", null);
        bind("enable-tools", "enable_tools", null);
        bind("weather-location", "weather_location", null);
        bind("system-prompt", "system_prompt", null);
        bind("search-roots", "search_roots", null);
        bind("search-roots-list", "search_roots_list", null);
        bind("search-scope", "search_scope", null);
        bind("search-system", "search_system", null);
        bind("excluded-dirs", "excluded_dirs", null);
        bind("excluded-dirs-picker", "excluded_dirs_picker", () => this._addPickedExcludedDir());
        bind("search-content", "search_content", null);
        bind("max-results", "max_results", null);
        bind("reset-after-action", "reset_after_action", null);
        bind("browser-search-url", "browser_search_url", null);
        bind("max-web-results", "max_web_results", null);
        bind("web-summary-pages", "web_summary_pages", null);
        bind("searxng-url", "searxng_url", null);
        bind("offline-mode", "offline_mode", null);
        bind("follow-theme", "follow_theme", () => this._applyEntryStyle());
        bind("background-color", "bg_color", () => this._applyEntryStyle());
        bind("text-color", "txt_color", () => this._applyEntryStyle());
        bind("popup-width", "popup_width", () => this._applyLayout());
        bind("popup-max-height", "popup_max_height", () => this._applyLayout());
        bind("use-themed-icon", "use_themed_icon", () => this._applyIcon());
        bind("keybinding", "keybinding", () => this._applyHotkey());
    }

    _migrateSettings() {
        // Older versions used a comma-separated string and a system switch.
        // Convert those values in place the first time the new controls load.
        let scopeChanged = false;
        if (this.search_scope !== "home" && this.search_scope !== "mint" && this.search_scope !== "system") {
            this.search_scope = this.search_system === false ? "home" : "system";
            scopeChanged = true;
        } else if (this.search_system === false && this.search_scope === "system") {
            this.search_scope = "home";
            scopeChanged = true;
        }
        if (scopeChanged) {
            try { this.settings.setValue("search-scope", this.search_scope); } catch (e) {}
        }
        if (this.search_system === false) {
            this.search_system = true;
            try { this.settings.setValue("search-system", true); } catch (e) {}
        }
        const legacyRoots = _splitSettingList(this.search_roots);
        let paths = this._searchRootPathsFromList();
        if (paths.length === 0 && legacyRoots.length > 0) {
            this.search_roots_list = legacyRoots.map(p => ({ path: p }));
            this.search_roots = "";
            try {
                this.settings.setValue("search-roots-list", this.search_roots_list);
                this.settings.setValue("search-roots", "");
            } catch (e) {}
        }
    }

    _searchRootPathsFromList() {
        const list = Array.isArray(this.search_roots_list) ? this.search_roots_list : [];
        const paths = [];
        for (let item of list) {
            const value = (typeof item === "string") ? item : (item && item.path);
            const path = String(value || "").trim();
            if (path && paths.indexOf(path) === -1) paths.push(path);
        }
        return paths;
    }

    _addPickedExcludedDir() {
        const picked = String(this.excluded_dirs_picker || "").trim();
        if (!picked) return;
        const dirs = _splitSettingList(this.excluded_dirs);
        if (dirs.indexOf(picked) === -1) {
            dirs.push(picked);
            try { this.settings.setValue("excluded-dirs", dirs.join(",")); } catch (e) {}
        }
        try { this.settings.setValue("excluded-dirs-picker", ""); } catch (e) {}
    }

    on_reset_search_roots() {
        this.search_roots_list = [];
        this.search_roots = "";
        try {
            this.settings.setValue("search-roots-list", []);
            this.settings.setValue("search-roots", "");
        } catch (e) {}
    }

    on_reset_excluded_dirs() {
        this.excluded_dirs = DEFAULT_EXCLUDED_DIRS;
        try { this.settings.setValue("excluded-dirs", DEFAULT_EXCLUDED_DIRS); } catch (e) {}
    }

    on_reset_system_prompt() {
        this.system_prompt = DEFAULT_SYSTEM_PROMPT;
        try { this.settings.setValue("system-prompt", DEFAULT_SYSTEM_PROMPT); } catch (e) {}
    }

    on_clear_saved_state() {
        this._clearSavedState();
    }

    on_clear_document_cache() {
        let handled = false;
        this._spawnHelper({ action: "clear_document_cache" }, (msg) => {
            if (this._destroyed || handled) return;
            if (msg.type === "error") {
                handled = true;
                try { Main.notify(_("Ollama Helper (AI Search)"), msg.message || _("Could not clear document cache.")); } catch (e) {}
            } else if (msg.type === "done") {
                handled = true;
                try { Main.notify(_("Ollama Helper (AI Search)"), msg.text || _("Document cache cleared.")); } catch (e) {}
            }
        }, (code) => {
            if (!this._destroyed && !handled && code !== 0) {
                try { Main.notify(_("Ollama Helper (AI Search)"), _("Document cache clear stopped.")); } catch (e) {}
            }
        });
    }

    _exportConversation() {
        const conv = Array.isArray(this._conversation) ? this._conversation : [];
        if (!conv.length) {
            try { Main.notify(_("Ollama Helper (AI Search)"), _("No conversation to export.")); } catch (e) {}
            return;
        }
        const now = new Date();
        const pad = n => String(n).padStart(2, "0");
        const stamp = now.getFullYear() + pad(now.getMonth() + 1) + pad(now.getDate()) + "-" +
            pad(now.getHours()) + pad(now.getMinutes()) + pad(now.getSeconds());
        const dir = GLib.get_user_special_dir(GLib.UserDirectory.DIRECTORY_DOCUMENTS) || GLib.get_home_dir();
        const path = dir + "/ai-search-conversation-" + stamp + ".md";
        const lines = ["# " + _("AI Search conversation"), ""];
        for (let item of conv) {
            if (!item || !item.content) continue;
            lines.push((item.role === "user" ? "## " + _("You") : "## " + _("Assistant")), "", item.content, "");
        }
        const content = lines.join("\n") + "\n";
        try {
            const file = Gio.File.new_for_path(path);
            file.replace_contents_bytes_async(
                GLib.Bytes.new(ByteArray.fromString(content)),
                null, false, Gio.FileCreateFlags.NONE, null,
                (f, res) => {
                    try {
                        f.replace_contents_finish(res);
                        try { Main.notify(_("Ollama Helper (AI Search)"), _("Exported conversation: %s").format(path)); } catch (e) {}
                    } catch (e) {
                        try { Main.notify(_("Ollama Helper (AI Search)"), _("Could not export conversation: %s").format(e.message)); } catch (e2) {}
                    }
                });
        } catch (e) {
            global.logError("AI Search: export conversation error: " + e);
        }
    }

    _populateRecentQueriesMenu() {
        if (!this._recentQueriesMenuItem) return;
        try {
            const menu = this._recentQueriesMenuItem.menu;
            menu.removeAll();
            const queries = Array.isArray(this._recentQueries) ? this._recentQueries : [];
            if (!queries.length) {
                menu.addMenuItem(new PopupMenu.PopupMenuItem(_("No recent queries"), { reactive: false }));
                return;
            }
            for (let i = 0; i < Math.min(queries.length, 10); i++) {
                const query = queries[i];
                const item = new PopupMenu.PopupMenuItem(_truncate(query, 50));
                item.connect("activate", () => {
                    this._setSearchText(query);
                    if (!this.menu.isOpen) this.menu.open();
                    this._focusEntry();
                });
                menu.addMenuItem(item);
            }
            menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
            const clear = new PopupMenu.PopupMenuItem(_("Clear recent queries"));
            clear.connect("activate", () => {
                this._recentQueries = [];
                this._recentQueryIndex = -1;
                this._saveState();
                this._populateRecentQueriesMenu();
            });
            menu.addMenuItem(clear);
        } catch (e) {
            global.logWarning("AI Search: could not populate recent queries: " + e);
        }
    }

    _initStatePaths() {
        let base = "";
        try {
            base = (typeof GLib.get_user_state_dir === "function") ? GLib.get_user_state_dir() : "";
        } catch (e) {}
        if (!base) {
            try { base = GLib.get_user_data_dir(); } catch (e) { base = GLib.get_home_dir() + "/.local/share"; }
        }
        this._stateDir = base + "/" + UUID;
        this._historyPath = this._stateDir + "/state.json";
    }

    _loadState() {
        if (!this._historyPath) return;
        try {
            const file = Gio.File.new_for_path(this._historyPath);
            file.load_contents_async(null, (f, res) => {
                try {
                    const [ok, contents] = f.load_contents_finish(res);
                    if (!ok || !contents || this._destroyed) return;
                    const raw = (typeof contents === "string") ? contents : ByteArray.toString(contents);
                    const data = JSON.parse(raw);
                    if (data && data.appUsage && typeof data.appUsage === "object") {
                        this._appUsage = data.appUsage;
                    }
                    if (data && Array.isArray(data.recentQueries)) {
                        this._recentQueries = data.recentQueries
                            .filter(q => typeof q === "string" && q.trim())
                            .slice(0, 20);
                    }
                    if (data && Array.isArray(data.conversation) && this._conversation.length === 0) {
                        const loaded = [];
                        for (let item of data.conversation) {
                            if (!item || (item.role !== "user" && item.role !== "assistant")) continue;
                            if (typeof item.content !== "string" || !item.content.trim()) continue;
                            loaded.push({ role: item.role, content: item.content });
                            if (loaded.length >= 12) break;
                        }
                        this._conversation = loaded;
                        if (this._view === "idle" && !this.searchEntry.get_text().trim()) this._showIdle();
                    }
                    if (data && Array.isArray(data.timers)) {
                        this._restoreTimers(data.timers);
                    }
                } catch (e) {}
            });
        } catch (e) {}
    }

    _saveState() {
        if (!this._historyPath || this._stateSaveId) return;
        this._stateSaveId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 300, () => {
            this._stateSaveId = 0;
            this._writeStateNow();
            return GLib.SOURCE_REMOVE;
        });
    }

    _writeStateNow() {
        if (!this._historyPath) return;
        let json = "";
        try {
            json = JSON.stringify({
                conversation: (this._conversation || []).slice(-12),
                appUsage: this._appUsage || {},
                recentQueries: (this._recentQueries || []).slice(0, 20),
                timers: (this._timers || []).map(t => ({
                    id: t.id,
                    label: t.label,
                    title: t.title,
                    body: t.body,
                    endsAt: t.endsAt,
                })),
            });
        } catch (e) {
            return;
        }
        const write = () => {
            try {
                const file = Gio.File.new_for_path(this._historyPath);
                file.replace_contents_bytes_async(
                    GLib.Bytes.new(ByteArray.fromString(json)),
                    null, false, Gio.FileCreateFlags.NONE, null,
                    (f, res) => {
                        try { f.replace_contents_finish(res); } catch (e) {}
                    });
            } catch (e) {}
        };
        try {
            const dir = Gio.File.new_for_path(this._stateDir);
            dir.make_directory_with_parents_async(GLib.PRIORITY_DEFAULT, null, (d, res) => {
                try { d.make_directory_with_parents_finish(res); } catch (e) {}
                write();
            });
        } catch (e) {
            write();
        }
    }

    _clearSavedState() {
        this._conversation = [];
        this._appUsage = {};
        this._recentQueries = [];
        this._recentQueryIndex = -1;
        this._cancelTimers();
        this._saveState();
        try { Main.notify(_("Ollama Helper (AI Search)"), _("Saved history, app usage, and timers cleared")); } catch (e) {}
        if (this._view === "idle") this._showIdle();
    }

    _recordRecentQuery(query) {
        const text = String(query || "").trim();
        if (!text || text.length > 400) return;
        if (!Array.isArray(this._recentQueries)) this._recentQueries = [];
        this._recentQueries = this._recentQueries.filter(q => q !== text);
        this._recentQueries.unshift(text);
        if (this._recentQueries.length > 20) this._recentQueries = this._recentQueries.slice(0, 20);
        this._recentQueryIndex = -1;
        this._saveState();
    }

    _recallRecentQuery(delta) {
        if (!Array.isArray(this._recentQueries) || !this._recentQueries.length) return;
        if (typeof this._recentQueryIndex !== "number") this._recentQueryIndex = -1;
        let idx = this._recentQueryIndex + delta;
        if (delta < 0 && this._recentQueryIndex === -1) idx = 0;
        if (idx < 0) idx = 0;
        if (idx >= this._recentQueries.length) {
            this._recentQueryIndex = -1;
            this._setSearchText("");
            return;
        }
        this._recentQueryIndex = idx;
        this._setSearchText(this._recentQueries[idx]);
    }

    _recordAppUsage(app) {
        if (!app) return;
        const key = app.id || app.name || app.path;
        if (!key) return;
        if (!this._appUsage || typeof this._appUsage !== "object") this._appUsage = {};
        const current = this._appUsage[key] || { count: 0, last: 0 };
        current.count = Number(current.count || 0) + 1;
        current.last = Date.now();
        this._appUsage[key] = current;
        this._saveState();
    }

    _applyEntryStyle() {
        if (!this.searchEntry) return;
        if (this.follow_theme !== false) {
            // Let the Cinnamon theme supply the foreground; use a neutral
            // translucent surface that works on both dark and light themes.
            this.searchEntry.style =
                "background-color: rgba(128,128,128,0.16);" +
                " selection-background-color: #0c75de;" +
                " selected-color: #ffffff;";
            for (let icon of [this._searchInactiveIcon, this._searchActiveIcon]) {
                if (icon) {
                    try { icon.style = ""; } catch (e) {}
                }
            }
            return;
        }
        const txt = this.txt_color || "rgb(36,31,49)";
        this.searchEntry.style =
            "background-color: " + (this.bg_color || "rgb(222,221,218)") + ";" +
            " color: " + txt + ";" +
            " caret-color: " + txt + ";" +
            " selection-background-color: #0c75de;" +
            " selected-color: #ffffff;";
        for (let icon of [this._searchInactiveIcon, this._searchActiveIcon]) {
            if (icon) {
                try { icon.style = "color: " + txt + ";"; } catch (e) {}
            }
        }
    }

    _applyMenuAppearance() {
        if (!this.menu || !this.menu.actor) return;
        try {
            const node = this.menu.actor.get_theme_node();
            const bg = node.get_background_color();
            const r = (bg && bg.alpha > 0) ? bg.red : 34;
            const g = (bg && bg.alpha > 0) ? bg.green : 34;
            const b = (bg && bg.alpha > 0) ? bg.blue : 38;
            let style = String(this.menu.actor.style || "");
            style = style
                .replace(/background-color\s*:[^;]*;?/g, "")
                .replace(/border-radius\s*:[^;]*;?/g, "")
                .replace(/border\s*:[^;]*;?/g, "")
                .replace(/margin-bottom\s*:[^;]*;?/g, "");
            this.menu.actor.style = style +
                " background-color: rgba(" + r + "," + g + "," + b + ",0.84);" +
                " border-radius: 18px;" +
                " border: 1px solid rgba(128,128,128,0.28);" +
                " margin-bottom: 18px;";
        } catch (e) {}
    }

    _resolvePythonPath() {
        if (typeof Cinnamon.find_program_in_path === "function") {
            Cinnamon.find_program_in_path("python3", (path) => {
                if (!this._destroyed && path) this._pythonPath = path;
            });
        } else {
            this._pythonPath = GLib.find_program_in_path("python3") || "/usr/bin/python3";
        }
    }

    _checkWhiteIcon() {
        if (!this._whiteIconPath) {
            this._whiteIconExists = false;
            this._applyIcon();
            return;
        }
        Gio.File.new_for_path(this._whiteIconPath).query_info_async(
            "standard::type", Gio.FileQueryInfoFlags.NONE, GLib.PRIORITY_DEFAULT, null,
            (file, res) => {
                let exists = false;
                try { exists = !!file.query_info_finish(res); } catch (e) {}
                if (this._destroyed) return;
                if (exists !== this._whiteIconExists) {
                    this._whiteIconExists = exists;
                    this._applyIcon();
                }
            });
    }

    _applyIcon() {
        if (!this.metadata || !this.metadata.path) return;
        try {
            this.set_applet_label("");
            if (typeof this.hide_applet_label === "function") this.hide_applet_label(true);
            if (this.use_themed_icon || !this._whiteIconExists || !this._whiteIconPath) {
                this.set_applet_icon_symbolic_name("edit-find-symbolic");
            } else {
                this.set_applet_icon_path(this._whiteIconPath);
            }
        } catch (e) {
            global.logWarning("AI Search: could not set applet icon: " + e);
        }
    }

    _applyLayout() {
        if (!this._searchArea) return;
        const w = Math.max(340, Number(this.popup_width) || 560);
        try {
            this._searchArea.set_width(w);
            // Keep the entry inside the popup even if the typed text is very
            // long. Without an explicit width, St.Entry can grow its natural
            // width and spill past the rounded popup surface.
            const innerWidth = Math.max(200, w - 28);
            if (this._searchBox) this._searchBox.set_width(innerWidth);
            if (this.searchEntry) this.searchEntry.set_width(innerWidth);
        } catch (e) {}
        if (this._view === "rows" || this._view === "idle") this._updateHeight();
        else if (this._view === "answer") {
            this._fitAnswerHeight();
        }
    }

    _maxResultsHeight() {
        return Math.max(180, Number(this.popup_max_height) || 400);
    }

    _removeHotkey() {
        const kb = Main.keybindingManager;
        try {
            if (typeof kb.removeXletHotKey === "function") {
                kb.removeXletHotKey(this, "toggle");
            } else if (this._hotkeyId) {
                kb.removeHotKey(this._hotkeyId);
            }
        } catch (e) {}
        this._hotkeyId = null;
    }

    _applyHotkey() {
        this._removeHotkey();
        if (this.keybinding) {
            const kb = Main.keybindingManager;
            const callback = () => {
                if (this._destroyed) return;
                if (this.menu.isOpen) {
                    this._focusEntry();
                } else {
                    this.menu.open();
                }
            };
            try {
                if (typeof kb.addXletHotKey === "function") {
                    kb.addXletHotKey(this, "toggle", this.keybinding, callback);
                    this._hotkeyId = "toggle";
                } else {
                    this._hotkeyId = "ai-search-box-hotkey-" + this._instanceId;
                    kb.addHotKey(this._hotkeyId, this.keybinding, callback);
                }
            } catch (e) {
                global.logError("AI Search: invalid keybinding '" + this.keybinding + "': " + e);
            }
        }
        this._updateTooltip();
    }

    _updateTooltip() {
        if (!this._ready && !this.set_applet_tooltip) return;
        try {
            const model = this.model || "Ollama";
            this.set_applet_tooltip(_("Ollama Helper (AI Search) · %s — click to open").format(model));
        } catch (e) {}
    }

    // ------------------------------------------------------------------
    // UI construction
    // ------------------------------------------------------------------

    _buildUi() {
        this.menuManager = new PopupMenu.PopupMenuManager(this);
        this.menu = new Applet.AppletPopupMenu(this, this._orientation);
        this.menuManager.addMenu(this.menu);

        this._searchArea = new St.BoxLayout({ vertical: true, style_class: "ai-search-area", x_expand: true });
        this.menu.addActor(this._searchArea);

        this._searchBox = new St.BoxLayout({ vertical: false, style_class: "ai-search-box", x_expand: true });
        this._searchArea.add_actor(this._searchBox);

        this.searchEntry = new St.Entry({
            name: "ai-search-entry",
            style_class: "ai-search-entry",
            hint_text: _("Search apps, files, or ask anything…"),
            accessible_name: _("Search apps, files, or ask anything"),
            track_hover: true,
            can_focus: true,
            x_expand: true,
        });
        this._searchInactiveIcon = new St.Icon({
            style_class: "ai-search-entry-icon",
            icon_name: "edit-find-symbolic",
            icon_type: St.IconType.SYMBOLIC,
            icon_size: 16,
        });
        this._searchActiveIcon = new St.Icon({
            style_class: "ai-search-entry-icon",
            icon_name: "edit-clear-symbolic",
            icon_type: St.IconType.SYMBOLIC,
            icon_size: 16,
        });
        this.searchEntry.set_secondary_icon(this._searchInactiveIcon);
        this._searchBox.add_actor(this.searchEntry);

        this.searchEntryText = this.searchEntry.get_clutter_text();
        try {
            this.searchEntryText.set_single_line_mode(true);
            this.searchEntryText.set_line_wrap(false);
        } catch (e) {}
        this._signalManager.connect(this.searchEntryText, "text-changed", () => this._onSearchTextChanged());
        this._signalManager.connect(this.searchEntryText, "key-press-event", (actor, event) => this._onKeyPress(actor, event));
        this._signalManager.connect(this.searchEntry, "secondary-icon-clicked", () => this._resetSearch(true));

        this._resultsScroll = new St.ScrollView({
            style_class: "ai-search-scroll",
            x_expand: true,
        });
        this._resultsScroll.set_policy(St.PolicyType.NEVER, St.PolicyType.AUTOMATIC);
        this._resultsScroll.set_clip_to_allocation(true);
        try { this._resultsScroll.set_mouse_scrolling(true); } catch (e) {}
        this._searchArea.add_actor(this._resultsScroll);

        this._resultsBox = new St.BoxLayout({ vertical: true, style_class: "ai-search-results", x_expand: true });
        this._resultsScroll.add_actor(this._resultsBox);

        this._rowsContainer = new St.BoxLayout({ vertical: true, style_class: "ai-search-rows", x_expand: true });
        this._resultsBox.add_actor(this._rowsContainer);

        this._answerContainer = new St.BoxLayout({ vertical: true, style_class: "ai-answer-container", x_expand: true });
        this._answerContainer.hide();
        this._resultsBox.add_actor(this._answerContainer);

        // Status row
        this._answerStatusBox = new St.BoxLayout({ vertical: false, style_class: "ai-answer-status-box" });
        this._answerStatusIcon = new St.Icon({
            icon_name: "process-working-symbolic",
            icon_type: St.IconType.SYMBOLIC,
            icon_size: 16,
        });
        this._answerStatusLabel = new St.Label({ text: "", style_class: "ai-search-status" });
        this._answerStatusBox.add_actor(this._answerStatusIcon);
        this._answerStatusBox.add_actor(this._answerStatusLabel);
        this._answerStatusBox.hide();
        this._answerContainer.add_actor(this._answerStatusBox);

        // Answer text
        this._answerLabel = new St.Label({ text: "", style_class: "ai-search-answer", x_expand: true });
        const act = this._answerLabel.get_clutter_text();
        act.set_line_wrap(true);
        act.set_line_wrap_mode(Pango.WrapMode.WORD_CHAR);
        this._answerContainer.add_actor(this._answerLabel);

        // Open buttons (offered by the model's suggest_open tool or detected app names)
        this._openActionsBox = new St.BoxLayout({ vertical: true, style_class: "ai-open-actions", x_expand: true });
        this._openActionsBox.hide();
        this._answerContainer.add_actor(this._openActionsBox);

        // Action buttons
        this._answerActionsBox = new St.BoxLayout({ vertical: false, style_class: "ai-answer-actions" });
        const actionButton = (icon, label, accessible, callback) => {
            const btn = new St.Button({
                style_class: "ai-search-action-button",
                can_focus: false,
                reactive: true,
                track_hover: true,
                accessible_name: accessible || label,
                child: this._buttonContent(icon, label),
            });
            this._signalManager.connect(btn, "clicked", callback);
            this._answerActionsBox.add_actor(btn);
            return btn;
        };
        this._copyButton = actionButton("edit-copy-symbolic", _("Copy"), _("Copy answer"), () => this._copyCurrentAnswer());
        this._saveNoteButton = actionButton("document-save-symbolic", _("Save note"), _("Save answer as a note"), () => this._saveCurrentAnswerNote());
        this._copyCodeButton = actionButton("text-x-generic-symbolic", _("Copy code"), _("Copy code blocks"), () => this._copyCurrentCode());
        this._copySourcesButton = actionButton("edit-copy-symbolic", _("Copy sources"), _("Copy sources"), () => this._copyCurrentSources());
        this._openSourcesButton = actionButton("web-browser-symbolic", _("Open all"), _("Open all sources"), () => this._openAllSources());
        this._stopButton = actionButton("process-stop-symbolic", _("Stop"), _("Stop answering"), () => this._stopStreaming());
        this._newChatButton = actionButton("edit-clear-all-symbolic", _("New chat"), _("Start a new chat"), () => this._newChat(true));
        this._answerContainer.add_actor(this._answerActionsBox);

        this._followupActionsBox = new St.BoxLayout({ vertical: false, style_class: "ai-answer-actions" });
        const followupButton = (icon, label, accessible, callback) => {
            const btn = new St.Button({
                style_class: "ai-search-action-button",
                can_focus: false,
                reactive: true,
                track_hover: true,
                accessible_name: accessible || label,
                child: this._buttonContent(icon, label),
            });
            this._signalManager.connect(btn, "clicked", callback);
            this._followupActionsBox.add_actor(btn);
            return btn;
        };
        this._explainMoreButton = followupButton("dialog-information-symbolic", _("Explain more"), _("Explain the answer in more detail"), () => this._askFollowUp("Please explain your previous answer in more detail, with concrete examples."));
        this._shorterButton = followupButton("view-more-symbolic", _("Shorter"), _("Give a shorter answer"), () => this._askFollowUp("Please give a shorter, more concise version of your previous answer."));
        this._webFollowupButton = followupButton("web-browser-symbolic", _("Search web"), _("Search the web for this query"), () => this._searchWebFollowUp());
        this._answerContainer.add_actor(this._followupActionsBox);

        // Sources
        this._sourcesHeader = new St.Label({ text: _("Sources"), style_class: "ai-sources-header" });
        this._sourcesHeader.hide();
        this._answerContainer.add_actor(this._sourcesHeader);
        this._sourcesBox = new St.BoxLayout({ vertical: true, style_class: "ai-sources-box", x_expand: true });
        this._sourcesBox.hide();
        this._answerContainer.add_actor(this._sourcesBox);

        // Context menu additions
        this._newChatItem = new PopupMenu.PopupMenuItem(_("New chat"));
        this._signalManager.connect(this._newChatItem, "activate", () => this._newChat(false));
        this._applet_context_menu.addMenuItem(this._newChatItem);

        this._cancelTimersItem = new PopupMenu.PopupMenuItem(_("Cancel all timers"));
        this._signalManager.connect(this._cancelTimersItem, "activate", () => {
            this._cancelTimers();
            try { Main.notify(_("Ollama Helper (AI Search)"), _("All timers and reminders cancelled")); } catch (e) {}
        });
        this._applet_context_menu.addMenuItem(this._cancelTimersItem);

        this._clearStateItem = new PopupMenu.PopupMenuItem(_("Clear saved history and usage"));
        this._signalManager.connect(this._clearStateItem, "activate", () => this._clearSavedState());
        this._applet_context_menu.addMenuItem(this._clearStateItem);

        this._recentQueriesMenuItem = new PopupMenu.PopupSubMenuMenuItem(_("Recent queries"));
        this._signalManager.connect(this._recentQueriesMenuItem, "open-state-changed", (menu, open) => {
            if (open) this._populateRecentQueriesMenu();
        });
        this._applet_context_menu.addMenuItem(this._recentQueriesMenuItem);

        this._exportConversationItem = new PopupMenu.PopupMenuItem(_("Export conversation"));
        this._signalManager.connect(this._exportConversationItem, "activate", () => this._exportConversation());
        this._applet_context_menu.addMenuItem(this._exportConversationItem);

        this._modelMenuItem = new PopupMenu.PopupSubMenuMenuItem(_("Model"));
        this._applet_context_menu.addMenuItem(this._modelMenuItem);
        this._populateModelMenu();
        try {
            this._signalManager.connect(this._applet_context_menu, "open-state-changed", (menu, open) => {
                if (open) {
                    this._refreshModels(false);
                    this._populateRecentQueriesMenu();
                }
            });
        } catch (e) {}

        this._signalManager.connect(this.menu, "open-state-changed", (menu, open) => this._onMenuOpenChanged(open));
    }

    _buttonContent(iconName, text) {
        const box = new St.BoxLayout({ vertical: false, style_class: "ai-search-action-inner" });
        box.add_actor(new St.Icon({
            icon_name: iconName,
            icon_type: St.IconType.SYMBOLIC,
            icon_size: 14,
        }));
        box.add_actor(new St.Label({ text: text, style_class: "ai-search-action-label" }));
        return box;
    }

    _clearContainer(container) {
        try {
            const children = container.get_children();
            for (let i = 0; i < children.length; i++) children[i].destroy();
        } catch (e) {
            try { container.destroy_all_children(); } catch (e2) {}
        }
    }

    // ------------------------------------------------------------------
    // Menu / focus / keyboard
    // ------------------------------------------------------------------

    _focusEntry() {
        try {
            global.stage.set_key_focus(this.searchEntry);
        } catch (e) {}
    }

    _onMenuOpenChanged(open) {
        if (open) {
            this._applyMenuAppearance();
            if (this._apps.length === 0 || Date.now() - this._appsLastAttempt > 120000) {
                this._refreshApps(true);
            }
            if (this._localAborted && this._view === "rows" && this._parsed.q &&
                (this._parsed.mode === "all" || this._parsed.mode === "files" ||
                 this._parsed.mode === "folders")) {
                this._localAborted = false;
                this._startFreshLocal(this._parsed, this._parsed.mode === "all");
            } else if (this._webPending && this._parsed.mode === "web" &&
                       this._view === "rows" && this._parsed.q &&
                       !this._busy && !this._answerStreaming) {
                this._showWebPending(this._parsed.q);
            }
            this._focusEntry();
            return;
        }
        // Closing the popup cancels in-flight work; completed rows/answers stay.
        const hadPendingLocal = this._localPending;
        const wasBusy = this._busy || this._answerStreaming;
        this._cancelDebounce();
        if (hadPendingLocal) {
            this._localAborted = true;
        }
        this._cancelLocalSearch();
        if (hadPendingLocal) {
            this._local.files = this._local.files === null ? [] : this._local.files;
            this._local.content = this._local.content === null ? [] : this._local.content;
            this._local.done = true;
        }
        this._enterWhenReady = false;
        if (wasBusy) {
            this._cancelActiveRequest();
            this._answerStreaming = false;
            this._answerStopped = true;
            this._busy = false;
            if (this._view === "answer") {
                this._setStatus(_("Stopped. Press Enter to try again."), "dialog-information-symbolic");
                if (this._sources.length > 0) this._renderSources(this._sources);
                this._updateAnswerButtons();
                this._fitAnswerHeight();
            }
        }
    }

    on_applet_clicked(event) {
        this.menu.toggle();
        if (this.menu.isOpen) this._focusEntry();
    }

    on_orientation_changed(orientation) {
        this._orientation = orientation;
    }

    on_applet_removed_from_panel() {
        this._destroyed = true;
        this._cancelDebounce();
        this._cancelLocalSearch();
        this._cancelActiveRequest();
        if (this._stateSaveId) {
            try { GLib.source_remove(this._stateSaveId); } catch (e) {}
            this._stateSaveId = 0;
            this._writeStateNow();
        }
        if (this._copyFlashId) {
            try { GLib.source_remove(this._copyFlashId); } catch (e) {}
            this._copyFlashId = 0;
        }
        for (let timer of this._timers || []) {
            if (timer.sourceId) {
                try { GLib.source_remove(timer.sourceId); } catch (e) {}
            }
        }
        this._timers = [];
        this._removeHotkey();
        try { this._signalManager.disconnectAllSignals(); } catch (e) {}
        try { this.settings.finalize(); } catch (e) {}
    }

    _onKeyPress(actor, event) {
        const symbol = event.get_key_symbol();
        const state = event.get_state();
        const shift = (state & Clutter.ModifierType.SHIFT_MASK) !== 0;
        const ctrl = (state & Clutter.ModifierType.CONTROL_MASK) !== 0;
        const alt = (state & Clutter.ModifierType.MOD1_MASK) !== 0;

        if (alt && (symbol === Clutter.KEY_Up || symbol === Clutter.KEY_Down)) {
            this._recallRecentQuery(symbol === Clutter.KEY_Up ? -1 : 1);
            return Clutter.EVENT_STOP;
        }
        if (symbol === Clutter.KEY_Up && this._view !== "rows" && !ctrl) {
            this._recallRecentQuery(-1);
            return Clutter.EVENT_STOP;
        }

        if (ctrl && !shift) {
            if (symbol === Clutter.KEY_1) { this._switchMode("? "); return Clutter.EVENT_STOP; }
            if (symbol === Clutter.KEY_2) { this._switchMode("/"); return Clutter.EVENT_STOP; }
            if (symbol === Clutter.KEY_3) { this._switchMode("!"); return Clutter.EVENT_STOP; }
            if (symbol === Clutter.KEY_4) { this._switchMode(":"); return Clutter.EVENT_STOP; }
            if (symbol === Clutter.KEY_5) { this._switchMode("@"); return Clutter.EVENT_STOP; }
        }

        if (symbol === Clutter.KEY_Escape) {
            if (this._busy || this._answerStreaming) {
                this._stopStreaming();
                return Clutter.EVENT_STOP;
            }
            return Clutter.EVENT_PROPAGATE;
        }
        if (symbol === Clutter.KEY_Return || symbol === Clutter.KEY_KP_Enter) {
            if (shift) {
                const q = (this._parsed && this._parsed.q) ? this._parsed.q : this.searchEntry.get_text().trim();
                if (q) this._openBrowserSearch(q);
                return Clutter.EVENT_STOP;
            }
            this._activatePrimary();
            return Clutter.EVENT_STOP;
        }
        if (symbol === Clutter.KEY_Up || symbol === Clutter.KEY_KP_Up) {
            if (this._view === "rows") {
                this._moveSelection(-1);
                return Clutter.EVENT_STOP;
            }
            return Clutter.EVENT_PROPAGATE;
        }
        if (symbol === Clutter.KEY_Down || symbol === Clutter.KEY_KP_Down) {
            if (this._view === "rows") {
                this._moveSelection(1);
                return Clutter.EVENT_STOP;
            }
            return Clutter.EVENT_PROPAGATE;
        }
        return Clutter.EVENT_PROPAGATE;
    }

    _activatePrimary() {
        if (this._view === "rows") {
            if (this._selectedIndex >= 0 && this._rows[this._selectedIndex]) {
                const row = this._rows[this._selectedIndex];
                if (row.activate) {
                    row.activate();
                } else if (row.selectable === false && this._localPending) {
                    this._enterWhenReady = true;
                }
            } else if (this._localPending) {
                this._enterWhenReady = true;
            }
            return;
        }
        if (this._view === "answer" && !this._busy) {
            if (this._answerStopped || this._answerError) {
                this._retryAnswer();
            }
        }
    }

    _clearQuery() {
        this._resetting = true;
        try { this.searchEntry.set_text(""); } catch (e) {}
        this._resetting = false;
        this._updateSecondaryIcon("");
    }

    _resetSearch(focus) {
        this._cancelDebounce();
        this._cancelLocalSearch();
        this._cancelActiveRequest();
        this._answerStreaming = false;
        this._busy = false;
        this._localAborted = false;
        this._webPending = false;
        this._enterWhenReady = false;
        this._answerStopped = false;
        this._answerError = "";
        this._answerText = "";
        this._sources = [];
        this._openOptions = [];
        this._renderOpenOptions();
        this._parsed = { mode: "all", q: "" };
        this._activeQuery = "";
        this._clearQuery();
        this._showIdle();
        if (focus) this._focusEntry();
    }

    _closeAndReset() {
        const localWasPending = this._localPending;
        this._cancelDebounce();
        this._cancelLocalSearch();
        this._enterWhenReady = false;
        if (this.reset_after_action) {
            this._resetSearch(false);
        } else {
            this._cancelActiveRequest();
            this._answerStreaming = false;
            this._busy = false;
            // Let the next open retry the local search if we interrupted it.
            if (localWasPending) this._localAborted = true;
        }
        this.menu.close();
    }

    _afterExternalAction() {
        this._closeAndReset();
    }

    _onSearchTextChanged() {
        if (this._resetting) return;
        const text = this.searchEntry.get_text();
        this._updateSecondaryIcon(text);

        // Typing starts a new interaction: stop any request in progress.
        this._cancelDebounce();
        this._cancelLocalSearch();
        if (this._busy || this._answerStreaming) {
            this._cancelActiveRequest();
            this._answerStreaming = false;
        }
        this._enterWhenReady = false;
        this._answerStopped = false;
        this._answerError = "";
        this._webPending = false;
        this._localAborted = false;

        if (!text.trim()) {
            this._parsed = { mode: "all", q: "" };
            this._showIdle();
            return;
        }

        const parsed = this._parseQuery(text);
        this._parsed = parsed;

        if (parsed.mode === "clipboard") {
            this._showClipboardActions(parsed.q);
            return;
        }
        if (!parsed.q) {
            if (parsed.mode === "ask") this._showHint(_("Type a question after ?"));
            else if (parsed.mode === "web") this._showHint(_("Type a search after !"));
            else if (parsed.mode === "web_ai") this._showHint(_("Type a question after @"));
            else if (parsed.mode === "apps") this._showHint(_("Type an app name after >"));
            else if (parsed.mode === "folders") this._showHint(_("Type a folder name after //"));
            else if (parsed.mode === "files") this._showHint(_("Type a file name after /"));
            else this._showIdle();
            return;
        }

        if (parsed.mode === "ask") {
            this._showActionRows([this._makeAskRow(parsed.q)]);
            return;
        }
        if (parsed.mode === "web_ai" || parsed.mode === "web") {
            if (this.offline_mode) {
                this._showHint(_("Offline mode is on — web search is disabled in settings"));
                return;
            }
            if (parsed.mode === "web_ai") {
                this._showActionRows([this._makeWebAiRow(parsed.q)]);
            } else {
                this._showWebPending(parsed.q);
            }
            return;
        }
        if (parsed.mode === "apps") {
            this._renderAppsOnly(parsed.q);
            return;
        }
        if (parsed.mode === "files" || parsed.mode === "folders") {
            this._startFreshLocal(parsed, false);
            return;
        }
        if (parsed.mode === "all") {
            const timerInfo = _parseTimerQuery(parsed.q);
            if (timerInfo) {
                this._showTimerAction(timerInfo);
                return;
            }
        }
        this._startFreshLocal(parsed, true);
    }

    _parseQuery(text) {
        const t = String(text || "").trim();
        if (t.charAt(0) === ">") return { mode: "apps", q: t.slice(1).trim() };
        if (t.indexOf("//") === 0) return { mode: "folders", q: t.slice(2).trim() };
        if (t.charAt(0) === "/") return { mode: "files", q: t.slice(1).trim() };
        if (t.charAt(0) === "!") return { mode: "web", q: t.slice(1).trim() };
        if (t.charAt(0) === "?") return { mode: "ask", q: t.slice(1).trim() };
        if (t.charAt(0) === "@") return { mode: "web_ai", q: t.slice(1).trim() };
        if (t.charAt(0) === ":") return { mode: "clipboard", q: t.slice(1).trim() };
        return { mode: "all", q: t };
    }

    _updateSecondaryIcon(text) {
        if (!this.searchEntry) return;
        this.searchEntry.set_secondary_icon(text.length > 0 ? this._searchActiveIcon : this._searchInactiveIcon);
        this._applyEntryStyle();
    }

    // ------------------------------------------------------------------
    // Idle / hints / rows
    // ------------------------------------------------------------------

    _showIdle() {
        this._view = "idle";
        this._webPending = false;
        this._rows = [];
        this._selectedIndex = -1;
        this._answerContainer.hide();
        this._rowsContainer.show();
        this._clearContainer(this._rowsContainer);

        const lines = [
            { text: _("Ollama Helper (AI Search) — search apps and files, or ask your local AI"), cls: "ai-search-help-title", opacity: 255 },
            { text: _("?  Ask Ollama   @  Web + AI   :  Clipboard actions"), cls: "ai-search-help-line", opacity: 210 },
            { text: _("!  Web results   >  apps   /  files   //  folders"), cls: "ai-search-help-line", opacity: 210 },
            { text: _("Enter open · Shift+Enter Google · Esc close"), cls: "ai-search-help-line", opacity: 165 },
            { text: _("Model: %s · history: %d messages").format(this.model || "—", Math.floor(this._conversation.length / 2)), cls: "ai-search-help-line", opacity: 150 },
        ];
        this._helpLineCount = lines.length;
        for (let line of lines) {
            const label = new St.Label({ text: line.text, style_class: line.cls, x_expand: true });
            label.set_opacity(line.opacity);
            this._rowsContainer.add_actor(label);
        }
        this._updateHeight();
        this._scrollToTop();
    }

    _showHint(text) {
        this._view = "rows";
        this._answerContainer.hide();
        this._rowsContainer.show();
        this._setRows([
            {
                id: "hint:" + text,
                selectable: false,
                icon: "dialog-information-symbolic",
                title: text,
                subtitle: "",
                badge: "",
            },
        ]);
        this._setResultsHeight(64);
        this._scrollToTop();
    }

    _setSearchText(text) {
        try {
            this.searchEntry.set_text(String(text || ""));
            const ct = this.searchEntry.get_clutter_text();
            if (ct && typeof ct.set_cursor_position === "function") {
                ct.set_cursor_position(String(text || "").length);
            }
        } catch (e) {}
        this._focusEntry();
    }

    _switchMode(prefix) {
        let text = String(this.searchEntry.get_text() || "").trim();
        text = text.replace(/^(?:\?|!|@|:|\/\/|\/|>)\s*/, "").trim();
        this._setSearchText(prefix + text);
    }

    _withClipboardText(callback) {
        try {
            const clipboard = St.Clipboard.get_default();
            clipboard.get_text(St.ClipboardType.CLIPBOARD, (clip, text) => {
                if (this._destroyed) return;
                const value = String(text || "").trim();
                if (!value) {
                    this._showHint(_("Clipboard is empty"));
                    return;
                }
                callback(value);
            });
        } catch (e) {
            this._showHint(_("Could not read the clipboard"));
        }
    }

    _runClipboardAction(kind, target) {
        this._withClipboardText((text) => {
            const clipped = text.length > 8000 ? text.slice(0, 8000) + "\n[... truncated ...]" : text;
            let prompt = "";
            let title = "";
            if (kind === "summarize") {
                title = "Summarize clipboard";
                prompt = "Summarize the following clipboard text:\n\n" + clipped;
            } else if (kind === "explain") {
                title = "Explain clipboard";
                prompt = "Explain the following clipboard text clearly:\n\n" + clipped;
            } else if (kind === "fix") {
                title = "Fix clipboard grammar";
                prompt = "Fix the grammar and wording in the following text. Return only the corrected text:\n\n" + clipped;
            } else if (kind === "translate") {
                const lang = String(target || "").trim();
                if (!lang) {
                    this._setSearchText(":translate ");
                    return;
                }
                title = "Translate clipboard";
                prompt = "Translate the following text to " + lang + ". Return only the translation:\n\n" + clipped;
            } else {
                return;
            }
            this._activeQuery = title;
            this._startAsk(prompt);
            this._answerIsClipboard = true;
            this._updateAnswerButtons();
        });
    }

    _showClipboardActions(arg) {
        const q = String(arg || "").trim();
        const low = q.toLowerCase();
        const rows = [];
        if (!low || "summarize".startsWith(low)) {
            rows.push({
                id: "clipboard:summarize",
                icon: "edit-copy-symbolic",
                title: _("Summarize clipboard"),
                subtitle: _("Short summary of copied text"),
                badge: _("Clip"),
                activate: () => this._runClipboardAction("summarize", ""),
            });
        }
        if (!low || "explain".startsWith(low)) {
            rows.push({
                id: "clipboard:explain",
                icon: "dialog-information-symbolic",
                title: _("Explain clipboard"),
                subtitle: _("Explain copied text or code in plain language"),
                badge: _("Clip"),
                activate: () => this._runClipboardAction("explain", ""),
            });
        }
        if (!low || "fix".startsWith(low)) {
            rows.push({
                id: "clipboard:fix",
                icon: "edit-copy-symbolic",
                title: _("Fix grammar and wording"),
                subtitle: _("Correct copied text and return the fixed version"),
                badge: _("Clip"),
                activate: () => this._runClipboardAction("fix", ""),
            });
        }
        const translateMatch = q.match(/^translate(?:\s+(.+))?$/i);
        if (!low || "translate".startsWith(low) || translateMatch) {
            const lang = translateMatch && translateMatch[1] ? translateMatch[1].trim() : "";
            rows.push({
                id: "clipboard:translate",
                icon: "web-browser-symbolic",
                title: lang ? _("Translate clipboard to %s").format(lang) : _("Translate clipboard to…"),
                subtitle: lang ? _("Translate copied text and return only the translation") : _("Type :translate <language>"),
                badge: _("Clip"),
                activate: () => {
                    if (lang) this._runClipboardAction("translate", lang);
                    else this._setSearchText(":translate ");
                },
            });
        }
        if (!rows.length) {
            rows.push({
                id: "clipboard:help",
                selectable: false,
                icon: "dialog-information-symbolic",
                title: _("Clipboard actions"),
                subtitle: _("Use :summarize, :explain, :fix, or :translate <language>"),
                badge: "",
            });
        }
        this._view = "rows";
        this._answerContainer.hide();
        this._rowsContainer.show();
        this._setRows(rows);
        this._setResultsHeight(Math.min(this._maxResultsHeight(), Math.max(64, rows.length * 54 + 10)));
        this._scrollToTop();
    }

    _scheduleTimer(timer, ms) {
        const duration = Math.max(1000, Math.min(Math.round(ms), 2147483647));
        timer.sourceId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, duration, () => {
            timer.sourceId = 0;
            this._timers = (this._timers || []).filter(t => t.id !== timer.id);
            this._saveState();
            try { Main.notify(timer.title, timer.body); } catch (e) {}
            return GLib.SOURCE_REMOVE;
        });
    }

    _startTimer(info) {
        if (!info || !info.ms) return;
        const ms = Math.max(1000, Math.min(Math.round(info.ms), 2147483647));
        const title = info.kind === "reminder" ? _("Reminder") : _("Timer");
        const body = info.kind === "reminder"
            ? (info.message || _("Reminder: %s elapsed.").format(info.label))
            : _("Timer finished: %s").format(info.label);
        if (!Array.isArray(this._timers)) this._timers = [];
        const timer = {
            id: ++this._timerSeq,
            sourceId: 0,
            label: info.label,
            title: title,
            body: body,
            endsAt: Date.now() + ms,
        };
        this._timers.push(timer);
        this._scheduleTimer(timer, ms);
        this._saveState();
        const kindLabel = info.kind === "reminder" ? _("Reminder") : _("Timer");
        this._showHint(_("%s set: %s · %d active").format(kindLabel, info.label, this._timers.length));
    }

    _cancelTimer(id) {
        const timers = this._timers || [];
        const kept = [];
        for (let timer of timers) {
            if (timer.id === id) {
                if (timer.sourceId) {
                    try { GLib.source_remove(timer.sourceId); } catch (e) {}
                    timer.sourceId = 0;
                }
            } else {
                kept.push(timer);
            }
        }
        this._timers = kept;
        this._saveState();
    }

    _cancelTimers() {
        const timers = this._timers || [];
        for (let timer of timers) {
            if (timer.sourceId) {
                try { GLib.source_remove(timer.sourceId); } catch (e) {}
                timer.sourceId = 0;
            }
        }
        this._timers = [];
        this._saveState();
    }

    _restoreTimers(list) {
        if (!Array.isArray(list)) return;
        const missed = [];
        if (!Array.isArray(this._timers)) this._timers = [];
        for (let item of list) {
            if (!item || !item.endsAt) continue;
            const id = Number(item.id) || 0;
            this._timerSeq = Math.max(this._timerSeq || 0, id);
            const timer = {
                id: id || ++this._timerSeq,
                sourceId: 0,
                label: String(item.label || _("Timer")),
                title: String(item.title || _("Timer")),
                body: String(item.body || ""),
                endsAt: Number(item.endsAt) || 0,
            };
            if (this._timers.some(t => t.id === timer.id)) timer.id = ++this._timerSeq;
            const remaining = timer.endsAt - Date.now();
            if (remaining <= 0) missed.push(timer);
            else {
                this._timers.push(timer);
                this._scheduleTimer(timer, remaining);
            }
        }
        if (missed.length > 0) {
            GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
                if (this._destroyed) return GLib.SOURCE_REMOVE;
                for (let timer of missed) {
                    try {
                        Main.notify(timer.title, _("Missed while Cinnamon was reloaded: %s").format(timer.body));
                    } catch (e) {}
                }
                return GLib.SOURCE_REMOVE;
            });
            this._saveState();
        }
    }

    _showTimerAction(info) {
        const rows = [];
        if (info.kind === "list") {
            const timers = (this._timers || []).slice().sort((a, b) => (a.endsAt || 0) - (b.endsAt || 0));
            if (!timers.length) {
                rows.push({
                    id: "timer:list:empty",
                    selectable: false,
                    icon: "alarm-symbolic",
                    title: _("No active timers or reminders"),
                    subtitle: _("Try: set a timer for 10 minutes"),
                    badge: "",
                });
            }
            for (let timer of timers) {
                const remaining = _formatRemaining((timer.endsAt || Date.now()) - Date.now());
                const cancel = () => {
                    this._cancelTimer(timer.id);
                    if (this._timers.length) this._showTimerAction({ kind: "list" });
                    else this._showHint(_("No active timers"));
                    try { Main.notify(_("Ollama Helper (AI Search)"), _("Timer cancelled: %s").format(timer.label)); } catch (e) {}
                };
                rows.push({
                    id: "timer:list:" + timer.id,
                    icon: "alarm-symbolic",
                    title: (timer.title === _("Reminder") ? _("Reminder: %s") : _("Timer: %s")).format(timer.label),
                    subtitle: timer.body ? _("%s · ends in %s").format(timer.body, remaining) : _("ends in %s").format(remaining),
                    badge: timer.title,
                    actions: [{ icon: "process-stop-symbolic", label: _("Cancel"), activate: cancel }],
                    activate: cancel,
                });
            }
            if (timers.length > 1) {
                rows.push({
                    id: "timer:cancel",
                    icon: "process-stop-symbolic",
                    title: _("Cancel all timers and reminders"),
                    subtitle: _("%d active").format(timers.length),
                    badge: _("Timer"),
                    activate: () => {
                        this._cancelTimers();
                        this._showHint(_("All timers and reminders cancelled"));
                    },
                });
            }
        } else if (info.kind === "cancel") {
            rows.push({
                id: "timer:cancel",
                icon: "process-stop-symbolic",
                title: _("Cancel all timers and reminders"),
                subtitle: _("%d active").format(this._timers ? this._timers.length : 0),
                badge: _("Timer"),
                activate: () => {
                    this._cancelTimers();
                    this._showHint(_("All timers and reminders cancelled"));
                },
            });
        } else {
            const isReminder = info.kind === "reminder";
            const subtitle = isReminder
                ? (info.message ? _("Remind you to %s in %s").format(info.message, info.label) : _("Reminder in %s").format(info.label))
                : _("Notify after %s").format(info.label);
            rows.push({
                id: "timer:" + info.kind + ":" + info.ms + ":" + (info.message || ""),
                icon: "alarm-symbolic",
                title: (isReminder ? _("Set reminder: %s") : _("Set timer: %s")).format(info.label),
                subtitle: subtitle,
                badge: isReminder ? _("Reminder") : _("Timer"),
                activate: () => this._startTimer(info),
            });
        }
        this._view = "rows";
        this._answerContainer.hide();
        this._rowsContainer.show();
        this._setRows(rows);
        this._setResultsHeight(Math.min(this._maxResultsHeight(), Math.max(64, rows.length * 54 + 10)));
        this._scrollToTop();
    }

    _showActionRows(rows) {
        this._answerContainer.hide();
        this._rowsContainer.show();
        const list = rows.slice();
        if (this._parsed.mode === "all") {
            list.push(this._makeAskRow(this._parsed.q));
            list.push(this._makeBrowserRow(this._parsed.q));
        }
        this._setRows(list);
        this._setResultsHeight(Math.max(64, Math.min(this._maxResultsHeight(), list.length * 54 + 10)));
        this._scrollToTop();
    }

    _makeAskRow(query) {
        const toolsText = this.enable_tools ? _(" · can search files & apps") : "";
        return {
            id: "action:ask:" + query,
            icon: "system-run-symbolic",
            title: _("Ask Ollama: “%s”").format(_truncate(query, 70)),
            subtitle: _("Model: %s%s").format(this.model || "—", toolsText),
            badge: _("AI"),
            activate: () => this._startAsk(query),
        };
    }

    _makeWebAiRow(query) {
        return {
            id: "action:webai:" + query,
            icon: "web-browser-symbolic",
            title: _("Search the web + AI summary: “%s”").format(_truncate(query, 70)),
            subtitle: _("Web results · top %d pages · %s").format(Number(this.web_summary_pages) || 3, this.model || "—"),
            badge: _("Web+AI"),
            activate: () => this._startWebAI(query),
        };
    }

    _makeWebRow(query) {
        return {
            id: "action:web:" + query,
            icon: "web-browser-symbolic",
            title: _("Search DuckDuckGo for “%s”").format(_truncate(query, 70)),
            subtitle: _("Press Enter, or wait a moment…"),
            badge: _("Web"),
            activate: () => this._startWeb(query),
        };
    }

    _makeBrowserRow(query) {
        return {
            id: "action:browser:" + query,
            icon: "web-browser-symbolic",
            title: _("Search Google in browser for “%s”").format(_truncate(query, 70)),
            subtitle: this.browser_search_url || "https://www.google.com/search?q=",
            badge: _("Web"),
            activate: () => this._openBrowserSearch(query),
        };
    }

    _showWebPending(query) {
        this._webPending = true;
        if (this._webDebounceId) {
            try { GLib.source_remove(this._webDebounceId); } catch (e) {}
            this._webDebounceId = 0;
        }
        this._showActionRows([this._makeWebRow(query)]);
        this._webDebounceId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 420, () => {
            this._webDebounceId = 0;
            if (this._destroyed) return GLib.SOURCE_REMOVE;
            if (this._webPending && this._parsed.mode === "web" && this._parsed.q === query &&
                this._view === "rows") {
                this._startWeb(query);
            }
            return GLib.SOURCE_REMOVE;
        });
    }

    _setRows(rows) {
        this._view = "rows";
        const prev = this._rows[this._selectedIndex];
        const prevId = prev ? prev.id : null;
        this._rows = rows;

        this._clearContainer(this._rowsContainer);
        for (let i = 0; i < rows.length; i++) {
            const actor = this._buildRowActor(rows[i], i);
            rows[i].actor = actor;
            this._rowsContainer.add_actor(actor);
        }

        let newSel = -1;
        // Keep the cursor on a chosen result, but let fallback action rows
        // (Ask/Browser) give way to real results that arrive later.
        if (prevId && prevId.indexOf("action:") !== 0) {
            for (let i = 0; i < rows.length; i++) {
                if (rows[i].id === prevId && rows[i].selectable !== false) {
                    newSel = i;
                    break;
                }
            }
        }
        if (newSel < 0) {
            for (let i = 0; i < rows.length; i++) {
                if (rows[i].selectable !== false) {
                    newSel = i;
                    break;
                }
            }
        }
        this._selectedIndex = newSel;
        this._highlightSelection();
        this._updateHeight();
        this._ensureRowVisible();

        if (this._enterWhenReady) {
            this._enterWhenReady = false;
            if (newSel >= 0 && rows[newSel] && rows[newSel].activate) {
                const targetId = rows[newSel].id;
                GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
                    if (this._view !== "rows") return GLib.SOURCE_REMOVE;
                    const row = this._rows[this._selectedIndex];
                    if (row && row.id === targetId && row.activate) row.activate();
                    return GLib.SOURCE_REMOVE;
                });
            }
        }
    }

    _buildRowActor(row, index) {
        const selectable = row.selectable !== false;
        // x_fill makes short rows use the full width instead of shrinking and centering.
        const inner = new St.BoxLayout({ vertical: false, style_class: "ai-search-row-inner", x_expand: true });
        inner.x_fill = true;

        let icon;
        if (typeof row.icon === "string" && row.icon.charAt(0) === "/") {
            icon = new St.Icon({
                gicon: Gio.FileIcon.new(Gio.File.new_for_path(row.icon)),
                icon_size: 24,
                style_class: "ai-search-row-icon",
            });
        } else {
            icon = new St.Icon({
                icon_name: row.icon || "text-x-generic-symbolic",
                icon_type: row.fullcolor ? St.IconType.FULLCOLOR : St.IconType.SYMBOLIC,
                icon_size: 24,
                style_class: "ai-search-row-icon",
            });
        }
        inner.add(icon, { y_fill: false, y_align: St.Align.MIDDLE });

        const textBox = new St.BoxLayout({ vertical: true, style_class: "ai-search-row-text", x_expand: true });
        const title = new St.Label({
            text: _truncate(row.title || "", 100),
            style_class: row.titleClass || "ai-search-row-title",
            x_expand: true,
        });
        title.get_clutter_text().ellipsize = EllipsizeMode.END;
        textBox.add_actor(title);

        if (row.subtitle) {
            const sub = new St.Label({
                text: _truncate(row.subtitle, 130),
                style_class: "ai-search-row-subtitle",
                x_expand: true,
            });
            sub.get_clutter_text().ellipsize = EllipsizeMode.END;
            sub.set_opacity(170);
            textBox.add_actor(sub);
        }
        inner.add_actor(textBox);

        if (row.badge) {
            const badge = new St.Label({ text: row.badge, style_class: "ai-search-row-badge" });
            inner.add(badge, { y_fill: false, y_align: St.Align.MIDDLE });
        }

        if (selectable) {
            const button = new St.Button({
                style_class: "ai-search-row",
                can_focus: false,
                reactive: true,
                track_hover: true,
                accessible_name: row.title || _("Result"),
                x_expand: true,
                child: inner,
            });
            // St.Bin centres children unless it fills its allocated width.
            button.x_fill = true;
            button.x_align = St.Align.START;
            button.connect("clicked", () => {
                if (index >= 0 && index < this._rows.length) this._activateRow(index);
            });
            if (Array.isArray(row.actions) && row.actions.length > 0) {
                row.mainActor = button;
                const wrap = new St.BoxLayout({
                    vertical: false,
                    style_class: "ai-search-row-wrap",
                    x_expand: true,
                });
                wrap.x_fill = true;
                wrap.add(button, { x_expand: true, x_fill: true });
                for (let action of row.actions) {
                    const actionInner = new St.BoxLayout({
                        vertical: false,
                        style_class: "ai-search-row-action-inner",
                    });
                    actionInner.add_actor(new St.Icon({
                        icon_name: action.icon || "edit-copy-symbolic",
                        icon_type: St.IconType.SYMBOLIC,
                        icon_size: 13,
                    }));
                    actionInner.add_actor(new St.Label({
                        text: action.label || "",
                        style_class: "ai-search-row-action-label",
                    }));
                    const actionButton = new St.Button({
                        style_class: "ai-search-row-action",
                        can_focus: false,
                        reactive: true,
                        track_hover: true,
                        accessible_name: action.label || _("Row action"),
                        child: actionInner,
                    });
                    const fn = action.activate;
                    actionButton.connect("clicked", () => {
                        if (typeof fn === "function") fn();
                    });
                    wrap.add(actionButton, { y_fill: false, y_align: St.Align.MIDDLE });
                }
                return wrap;
            }
            return button;
        }
        const holder = new St.BoxLayout({ vertical: false, style_class: "ai-search-row ai-search-row-disabled", x_expand: true });
        holder.add(inner, { x_expand: true, x_fill: true });
        holder.set_opacity(170);
        return holder;
    }

    _highlightSelection() {
        for (let i = 0; i < this._rows.length; i++) {
            const row = this._rows[i];
            const target = row.mainActor || row.actor;
            if (!target || !target.add_style_class_name) continue;
            if (i === this._selectedIndex && row.selectable !== false) {
                target.add_style_class_name("ai-search-row-selected");
            } else {
                target.remove_style_class_name("ai-search-row-selected");
            }
        }
    }

    _moveSelection(delta) {
        const n = this._rows.length;
        if (!n) return;
        let cur = this._selectedIndex;
        for (let step = 1; step <= n; step++) {
            let idx = ((cur < 0 ? (delta > 0 ? -1 : n) : cur) + delta * step) % n;
            if (idx < 0) idx += n;
            if (this._rows[idx] && this._rows[idx].selectable !== false) {
                this._selectedIndex = idx;
                this._highlightSelection();
                this._ensureRowVisible();
                return;
            }
        }
    }

    _ensureRowVisible() {
        const row = this._rows[this._selectedIndex];
        if (!row || !row.actor) return;
        const actor = row.actor;
        GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            if (this._destroyed || this._view !== "rows") return GLib.SOURCE_REMOVE;
            // Rows are rebuilt on every update; ignore an idle callback whose actor
            // was replaced/destroyed by a newer render.
            if (this._rows[this._selectedIndex] !== row || row.actor !== actor) {
                return GLib.SOURCE_REMOVE;
            }
            try {
                const adj = this._resultsScroll.vscroll.adjustment;
                const box = actor.get_allocation_box();
                const top = box.y1;
                const bottom = box.y2;
                if (top < adj.value) {
                    adj.set_value(Math.max(0, top));
                } else if (bottom > adj.value + adj.page_size) {
                    adj.set_value(Math.max(0, bottom - adj.page_size));
                }
            } catch (e) {}
            return GLib.SOURCE_REMOVE;
        });
    }

    _activateRow(index) {
        const row = this._rows[index];
        if (!row) return;
        if (row.selectable === false) {
            if (this._view === "rows" && this._localPending) this._enterWhenReady = true;
            return;
        }
        if (row.activate) row.activate();
    }

    // ------------------------------------------------------------------
    // Local search
    // ------------------------------------------------------------------

    _settingsRoots() {
        const paths = this._searchRootPathsFromList();
        if (paths.length > 0) return paths;
        return _splitSettingList(this.search_roots);
    }

    _settingsSearchScope() {
        if (this.search_scope === "home" || this.search_scope === "mint" || this.search_scope === "system") {
            return this.search_scope;
        }
        return this.search_system !== false ? "system" : "home";
    }

    _settingsExcludes() {
        return _splitSettingList(this.excluded_dirs);
    }

    _cancelDebounce() {
        if (this._localDebounceId) {
            try { GLib.source_remove(this._localDebounceId); } catch (e) {}
            this._localDebounceId = 0;
        }
        if (this._webDebounceId) {
            try { GLib.source_remove(this._webDebounceId); } catch (e) {}
            this._webDebounceId = 0;
        }
    }

    _cancelLocalSearch() {
        this._localSeq++;
        this._localPending = false;
        if (this._localHandle) {
            try { this._localHandle.cancel(); } catch (e) {}
            this._localHandle = null;
        }
    }

    _filterApps(query, limit) {
        const tokens = _normalizeQuery(query);
        if (!tokens.length || !this._apps.length) return [];
        const phrase = tokens.join(" ");
        const usage = this._appUsage || {};
        const addUsageScore = (app, score) => {
            const u = usage[app.id] || usage[app.name];
            if (u) {
                score += Math.min(20, Number(u.count || 0)) * 12;
                if (Date.now() - Number(u.last || 0) < 7 * 86400000) score += 80;
            }
            return score;
        };
        const scored = [];
        const scoreApp = (app, fuzzy) => {
            const name = String(app.name || "").toLowerCase();
            const hay = [app.name, app.generic, app.comment, app.keywords, app.categories, app.id].join(" ").toLowerCase();
            let score = 0;
            if (!fuzzy) {
                let ok = true;
                for (let t of tokens) {
                    if (hay.indexOf(t) === -1) { ok = false; break; }
                }
                if (!ok) return 0;
                if (name === phrase) score += 1000;
                else {
                    let allInName = true;
                    for (let t of tokens) if (name.indexOf(t) === -1) { allInName = false; break; }
                    if (allInName) score += 600;
                }
                if (name.indexOf(tokens[0]) === 0) score += 300;
                if (tokens.length > 1 && name.indexOf(tokens[0]) === 0) score += 100;
            } else {
                let total = 0;
                for (let t of tokens) {
                    const ts = Math.max(_fuzzyAppTokenScore(t, name), Math.floor(_fuzzyAppTokenScore(t, hay) * 0.55));
                    if (!ts) return 0;
                    total += ts;
                }
                score += total;
            }
            score -= name.length * 0.1;
            score = addUsageScore(app, score);
            return score;
        };
        for (let app of this._apps) {
            const score = scoreApp(app, false);
            if (score > 0) scored.push({ score: score, app: app });
        }
        if (!scored.length) {
            for (let app of this._apps) {
                const score = scoreApp(app, true);
                if (score > 0) scored.push({ score: score, app: app });
            }
        }
        scored.sort((a, b) => (b.score - a.score) || a.app.name.localeCompare(b.app.name));
        return scored.slice(0, limit).map(x => x.app);
    }

    _renderAppsOnly(query) {
        const apps = this._filterApps(query, Number(this.max_results) || 10);
        const rows = apps.map(app => this._makeAppRow(app));
        if (!rows.length) {
            rows.push({
                id: "noapps:" + query,
                selectable: false,
                icon: "application-x-executable-symbolic",
                title: _("No matching apps"),
                subtitle: this._appsLoadedAt === 0 ? _("Still loading the app list…") : _("Try a different name or prefix"),
                badge: "",
            });
        }
        this._answerContainer.hide();
        this._rowsContainer.show();
        this._setRows(rows);
        this._setResultsHeight(Math.max(64, Math.min(this._maxResultsHeight(), rows.length * 54 + 10)));
        this._scrollToTop();
    }

    _makeAppRow(app) {
        return {
            id: "app:" + app.id,
            icon: app.icon || "application-x-executable",
            fullcolor: true,
            title: app.name,
            subtitle: app.comment || app.generic || app.id,
            badge: _("App"),
            activate: () => {
                this._launchApp(app);
                this._afterExternalAction();
            },
        };
    }

    _makeFileActions(f) {
        const actions = [
            {
                icon: "edit-copy-symbolic",
                label: _("Copy path"),
                activate: () => this._copyToClipboard(f.path),
            },
        ];
        if (f.dir && f.dir !== f.path) {
            actions.push({
                icon: "folder-symbolic",
                label: _("Copy folder"),
                activate: () => this._copyToClipboard(f.dir),
            });
            actions.push({
                icon: "folder-symbolic",
                label: f.is_dir ? _("Parent") : _("Folder"),
                activate: () => {
                    this._openPath(f.dir);
                    this._afterExternalAction();
                },
            });
        }
        return actions;
    }

    _makeFileRow(f) {
        const system = f.scope === "system";
        const name = String(f.name || f.path || "");
        const isImage = !f.is_dir && /\.(?:png|jpe?g|webp|bmp|gif|svg|tiff?|avif|heic)$/i.test(name);
        return {
            id: (f.is_dir ? "dir:" : "file:") + f.path,
            icon: f.is_dir ? "folder-symbolic" : (isImage ? f.path : "text-x-generic-symbolic"),
            title: f.name || f.path,
            subtitle: _formatFileSubtitle(f),
            badge: system ? (f.is_dir ? _("System folder") : _("System")) : (f.is_dir ? _("Folder") : _("File")),
            actions: this._makeFileActions(f),
            activate: () => {
                this._openPath(f.path);
                this._afterExternalAction();
            },
        };
    }

    _makeContentRow(c) {
        const loc = c.page ? _("page %d").format(c.page) : String(c.line_no || "");
        return {
            id: "content:" + c.path + ":" + (c.line_no || 0),
            icon: "edit-find-symbolic",
            title: c.name,
            subtitle: _shortenHome(c.dir) + (loc ? ":" + loc : "") + " · " + (c.line || ""),
            badge: c.kind ? _("In %s").format(c.kind) : _("In file"),
            actions: this._makeFileActions(c),
            activate: () => {
                this._openPath(c.path);
                this._afterExternalAction();
            },
        };
    }

    _settingsSystemSearch() {
        return this._settingsSearchScope() === "system";
    }

    _startFreshLocal(parsed, includeApps) {
        this._cancelDebounce();
        this._cancelLocalSearch();
        const seq = this._localSeq;
        this._local = { calc: null, files: null, content: null, done: false, status: "", notice: "" };
        this._localPending = true;
        this._localAborted = false;
        this._localIncludeApps = includeApps;
        this._localQuery = parsed.q;
        this._localMode = parsed.mode;
        this._enterWhenReady = false;

        this._view = "rows";
        this._answerContainer.hide();
        this._rowsContainer.show();

        // Immediate partial render (calculator + apps from cache; files arrive
        // from the helper after a short debounce).
        this._renderLocalRows();

        const delay = 90;
        this._localDebounceId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, delay, () => {
            this._localDebounceId = 0;
            if (this._destroyed || seq !== this._localSeq) return GLib.SOURCE_REMOVE;
            this._launchLocalSearch(seq, parsed);
            return GLib.SOURCE_REMOVE;
        });
    }

    _launchLocalSearch(seq, parsed) {
        const payload = {
            action: "local",
            query: parsed.q,
            mode: parsed.mode,
            roots: this._settingsRoots(),
            scope: this._settingsSearchScope(),
            system: this._settingsSystemSearch(),
            excludes: this._settingsExcludes(),
            content: !!this.search_content && parsed.mode !== "folders",
            folders_only: parsed.mode === "folders",
            max_results: Number(this.max_results) || 10,
            calc: parsed.mode === "all",
        };
        const handle = this._spawnHelper(payload, (msg) => {
            if (seq !== this._localSeq || this._destroyed) return;
            if (msg.type === "status") {
                this._local.status = msg.text || "";
                this._renderLocalRows();
            } else if (msg.type === "notice") {
                this._local.notice = msg.text || "";
                this._renderLocalRows();
            } else if (msg.type === "calc") {
                this._local.calc = (msg.result === null || msg.result === undefined) ? null : String(msg.result);
                this._renderLocalRows();
            } else if (msg.type === "files") {
                this._local.files = Array.isArray(msg.results) ? msg.results : [];
                if (!this.search_content) this._local.content = this._local.content || [];
                this._renderLocalRows();
            } else if (msg.type === "content") {
                this._local.content = Array.isArray(msg.results) ? msg.results : [];
                this._renderLocalRows();
            } else if (msg.type === "done") {
                this._local.done = true;
                this._local.status = "";
                if (this._local.files === null) this._local.files = [];
                if (this._local.content === null) this._local.content = [];
                this._local.contentDone = true;
                this._localPending = false;
                this._renderLocalRows();
            } else if (msg.type === "error") {
                this._local.done = true;
                this._localPending = false;
                if (this._local.files === null) this._local.files = [];
                if (this._local.content === null) this._local.content = [];
                this._local.error = msg.message || "Local search failed";
                this._renderLocalRows();
            }
        }, (code) => {
            if (seq !== this._localSeq || this._destroyed) return;
            if (this._localPending) {
                this._local.done = true;
                this._localPending = false;
                if (this._local.files === null) this._local.files = [];
                if (this._local.content === null) this._local.content = [];
                this._local.error = "File search stopped unexpectedly";
                this._renderLocalRows();
            }
        });
        if (seq === this._localSeq && this._localPending) this._localHandle = handle;
    }

    _renderLocalRows() {
        if (this._destroyed || this._view !== "rows" || this._localAborted) return;
        const parsed = { mode: this._localMode || "all", q: this._localQuery || "" };
        const maxResults = Number(this.max_results) || 10;
        const rows = [];
        const filesPending = this._local.files === null && this._local.done !== true;
        const contentPending = !!this.search_content &&
            this._local.files !== null &&
            this._local.content === null &&
            !this._local.done;

        // Calculator / conversions / date math
        if (parsed.mode === "all" && this._local.calc) {
            const result = this._local.calc;
            const hasEquals = String(result).indexOf("=") >= 0;
            rows.push({
                id: "calc:" + result,
                icon: "accessories-calculator-symbolic",
                title: hasEquals ? String(result) : "= " + result,
                subtitle: _("Press Enter to copy · ") + this._localQuery,
                badge: _("Calc"),
                activate: () => {
                    this._copyToClipboard(String(result));
                    this._afterExternalAction();
                },
            });
        }

        // Direct URL (plain mode only)
        if (parsed.mode === "all" && _looksLikeUrl(this._localQuery)) {
            const url = _normalizeUrl(this._localQuery);
            rows.push({
                id: "url:" + url,
                icon: "web-browser-symbolic",
                title: _truncate(url, 90),
                subtitle: _("Open in default browser"),
                badge: _("URL"),
                activate: () => {
                    this._openUrl(url);
                    this._afterExternalAction();
                },
            });
        }

        // Apps
        if (parsed.mode === "all" || parsed.mode === "apps") {
            const apps = this._filterApps(this._localQuery, maxResults);
            for (let app of apps) rows.push(this._makeAppRow(app));
        }

        // Files
        if (this._local.files !== null) {
            for (let f of this._local.files) rows.push(this._makeFileRow(f));
        } else if (filesPending) {
            rows.push({
                id: "loading:files",
                selectable: false,
                icon: "process-working-symbolic",
                title: _("Searching files…"),
                subtitle: "",
                badge: "",
            });
        }

        // Content matches
        if (this._local.content !== null) {
            for (let c of this._local.content) rows.push(this._makeContentRow(c));
        }
        if (contentPending) {
            const searchingDocs = this._local.status && /document/i.test(this._local.status);
            rows.push({
                id: "loading:content",
                selectable: false,
                icon: "process-working-symbolic",
                title: searchingDocs ? _("Searching inside documents…") : _("Searching inside files…"),
                subtitle: this._local.status || _("Name results are ready; content results will appear here"),
                badge: "",
            });
        }

        // If the helper returned no local records at all, say so.
        if (parsed.mode === "files" && this._local.files !== null && this._local.files.length === 0 &&
            (this._local.content === null || this._local.content.length === 0) && this._local.done) {
            rows.push({
                id: "nofiles:" + this._localQuery,
                selectable: false,
                icon: "text-x-generic-symbolic",
                title: _("No matching files"),
                subtitle: this.search_content ? _("Name and content searches found nothing") : _("Try a different name"),
                badge: "",
            });
        }
        if (this._local.error) {
            rows.push({
                id: "localerror",
                selectable: false,
                icon: "dialog-error-symbolic",
                title: _("Local search problem"),
                subtitle: this._local.error,
                badge: "",
            });
        }
        if (this._local.notice && (!this._local.content || this._local.content.length === 0)) {
            rows.push({
                id: "localnotice",
                selectable: false,
                icon: "dialog-information-symbolic",
                title: _("Document search"),
                subtitle: this._local.notice,
                badge: "",
            });
        }

        // Action rows in plain mode appear as soon as a selectable local row
        // exists (or the file-name search has returned). For question-like
        // text, put Ask Ollama first so Enter asks without needing a "?" prefix
        // while keeping local matches available below it.
        if (parsed.mode === "all") {
            const questionFirst = !this._local.calc && _looksLikeQuestion(this._localQuery);
            const showActions = questionFirst || this._local.files !== null ||
                rows.some(r => r.selectable !== false && r.id.indexOf("loading:") !== 0);
            if (showActions) {
                const actionRows = [
                    this._makeAskRow(this._localQuery),
                    this._makeBrowserRow(this._localQuery),
                ];
                if (questionFirst) rows.unshift(...actionRows);
                else rows.push(...actionRows);
            }
        }

        this._answerContainer.hide();
        this._rowsContainer.show();
        this._setRows(rows);
    }

    // ------------------------------------------------------------------
    // Helper process plumbing
    // ------------------------------------------------------------------

    _spawnHelper(payload, onEvent, onExit) {
        const helper = this.metadata.path + "/helper.py";
        let proc;
        try {
            proc = Gio.Subprocess.new(
                [this._pythonPath, "-u", helper],
                Gio.SubprocessFlags.STDIN_PIPE | Gio.SubprocessFlags.STDOUT_PIPE
            );
        } catch (e) {
            global.logError("AI Search: could not start helper: " + e);
            if (onExit) onExit(-1);
            return { cancel: function () {} };
        }

        let ended = false;
        const finish = (code) => {
            if (ended) return;
            ended = true;
            if (onExit) {
                try { onExit(code); } catch (e) { global.logError("AI Search: helper exit handler: " + e); }
            }
        };

        try {
            const stdinStream = new Gio.DataOutputStream({ base_stream: proc.get_stdin_pipe() });
            stdinStream.put_string(JSON.stringify(payload), null);
            stdinStream.close(null);
        } catch (e) {
            global.logWarning("AI Search: could not send request to helper: " + e);
        }

        const stdout = new Gio.DataInputStream({ base_stream: proc.get_stdout_pipe() });
        const readNext = () => {
            if (ended) return;
            stdout.read_line_async(GLib.PRIORITY_DEFAULT, null, (stream, res) => {
                if (ended) return;
                let line = null;
                try {
                    const result = stream.read_line_finish_utf8(res);
                    line = result[0];
                } catch (e) {
                    finish(-1);
                    return;
                }
                if (line === null) {
                    finish(0);
                    return;
                }
                let msg = null;
                try { msg = JSON.parse(line); } catch (e) { msg = null; }
                if (msg) {
                    try { onEvent(msg); } catch (e) { global.logError("AI Search: event handler: " + e); }
                }
                if (!ended) readNext();
            });
        };
        readNext();

        try {
            proc.wait_async(null, (p, res) => {
                try { p.wait_finish(res); } catch (e) {}
            });
        } catch (e) {}

        return {
            cancel: () => {
                if (ended) return;
                ended = true;
                try { proc.force_exit(); } catch (e) {}
            },
        };
    }

    _cancelActiveRequest() {
        this._requestSeq++;
        this._busy = false;
        if (this._activeHandle) {
            try { this._activeHandle.cancel(); } catch (e) {}
            this._activeHandle = null;
        }
    }

    _runStreamingRequest(payload, onEvent) {
        this._cancelLocalSearch();
        this._cancelDebounce();
        this._cancelActiveRequest();
        const seq = ++this._requestSeq;
        this._busy = true;
        let finished = false;
        const handle = this._spawnHelper(payload, (msg) => {
            if (seq !== this._requestSeq || this._destroyed) return;
            if (msg.type === "done") {
                if (finished) return;
                finished = true;
                this._busy = false;
                this._activeHandle = null;
                onEvent(msg);
                return;
            }
            onEvent(msg);
        }, (code) => {
            if (seq !== this._requestSeq || this._destroyed || finished) return;
            finished = true;
            this._busy = false;
            this._activeHandle = null;
            onEvent({ type: "helper_exit", code: code });
        });
        if (seq === this._requestSeq && this._busy) this._activeHandle = handle;
        return seq;
    }

    // ------------------------------------------------------------------
    // Answer view
    // ------------------------------------------------------------------

    _enterAnswerView(mode, initialStatus) {
        this._view = "answer";
        this._rows = [];
        this._selectedIndex = -1;
        this._clearContainer(this._rowsContainer);
        this._rowsContainer.hide();
        this._answerContainer.show();

        this._answerMode = mode;
        this._answerText = "";
        this._answerError = "";
        this._answerStopped = false;
        this._sources = [];
        this._openOptions = [];
        this._answerStreaming = true;

        this._answerLabel.set_text("");
        this._setStatus(initialStatus || "", "process-working-symbolic");
        this._renderSources([]);
        this._renderOpenOptions();
        this._updateAnswerButtons();
        this._setResultsHeight(96);
        this._scrollToTop();
    }

    _setStatus(text, iconName) {
        if (!text) {
            this._answerStatusBox.hide();
            return;
        }
        if (iconName) {
            try { this._answerStatusIcon.icon_name = iconName; } catch (e) {}
            this._answerStatusIcon.show();
        } else {
            this._answerStatusIcon.hide();
        }
        this._answerStatusLabel.set_text(text);
        this._answerStatusBox.show();
    }

    _updateAnswerButtons() {
        if (this._view !== "answer") return;
        const streaming = this._answerStreaming;
        const hasText = !streaming && this._answerText.trim().length > 0;
        const hasSources = !streaming && Array.isArray(this._sources) && this._sources.length > 0;
        const hasCode = hasText && _extractCodeBlocks(this._answerText).length > 0;
        this._stopButton.visible = streaming;
        const askFollowup = hasText && this._answerMode === "ask" && !this._answerIsClipboard;
        this._copyButton.visible = hasText;
        this._saveNoteButton.visible = hasText;
        this._copyCodeButton.visible = hasCode;
        this._explainMoreButton.visible = askFollowup;
        this._shorterButton.visible = askFollowup;
        this._webFollowupButton.visible = askFollowup && !!this._activeQuery && !this.offline_mode;
        this._copySourcesButton.visible = hasSources;
        this._openSourcesButton.visible = hasSources;
        this._answerActionsBox.show();
        if (this._followupActionsBox) {
            if (askFollowup) this._followupActionsBox.show();
            else this._followupActionsBox.hide();
        }
    }

    _appendAnswerDelta(text) {
        if (!text) return;
        const first = this._answerText.length === 0;
        this._answerText += text;
        // Match the final trimmed display text so trailing whitespace/newlines
        // streamed by the model cannot make the box shrink when done arrives.
        this._answerLabel.set_text(_formatAnswerText(this._answerText.trim()));
        this._syncAnswerLabelHeight();
        // Keep the status row for thinking/tool phases only. Hiding it before
        // answer text starts streaming avoids a height drop when the answer
        // finishes and the status row disappears.
        if (first) this._setStatus("");
        this._fitAnswerHeight();
        this._scrollAnswerToBottom();
    }

    _clearAnswerText() {
        this._answerText = "";
        this._answerLabel.set_text("");
        this._updateAnswerButtons();
        this._fitAnswerHeight();
    }

    _scrollAnswerToBottom() {
        GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            if (this._destroyed || this._view !== "answer") return GLib.SOURCE_REMOVE;
            try {
                const adj = this._resultsScroll.vscroll.adjustment;
                adj.set_value(Math.max(0, adj.upper - adj.page_size));
            } catch (e) {}
            return GLib.SOURCE_REMOVE;
        });
    }

    _answerLabelWidth() {
        // Keep the answer content (and its scrollbar gutter) no wider than the
        // search entry's inner width. Otherwise a long answer forces the
        // results scroll view to grow, which in turn widens the search entry.
        // The 79px allowance covers the popup padding, scrollbar gutter and
        // answer card padding/border.
        return Math.max(120, Math.round((Number(this.popup_width) || 560) - 79));
    }

    _syncAnswerLabelHeight() {
        // A wrapped St.Label reports a tiny minimum height, so a constrained
        // BoxLayout would squash long answers instead of scrolling. Pin the
        // label to its wrapped natural height so the scroll view can overflow.
        if (!this._answerLabel) return;
        try {
            const width = this._answerLabelWidth();
            this._answerLabel.set_width(width);
            this._answerLabel.set_height(-1);
            if (!String(this._answerLabel.text || "").trim()) return;
            const pref = this._answerLabel.get_preferred_height(width);
            const nat = (pref && pref.length >= 2 && isFinite(pref[1])) ? Math.round(pref[1]) : 0;
            if (nat > 0) this._answerLabel.set_height(nat);
        } catch (e) {}
    }

    _fitAnswerHeight() {
        if (this._fitAnswerPending) return;
        this._fitAnswerPending = true;
        GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._fitAnswerPending = false;
            if (this._destroyed || this._view !== "answer") return GLib.SOURCE_REMOVE;
            let target = 120;
            try {
                this._syncAnswerLabelHeight();
                const width = Math.max(200, this._resultsScroll.width || this._searchArea.width || 520);
                const pref = this._answerContainer.get_preferred_height(width);
                if (pref && pref.length >= 2 && isFinite(pref[1]) && pref[1] > 0) {
                    target = Math.round(pref[1] + 6);
                } else if (this._answerContainer.height > 0) {
                    target = Math.round(this._answerContainer.height + 6);
                }
            } catch (e) {}
            this._currentScrollHeight = -1;
            this._setResultsHeight(Math.min(this._maxResultsHeight(), Math.max(96, target)));
            return GLib.SOURCE_REMOVE;
        });
    }

    _finishAnswer(finalText, sources, addToConversation, query) {
        if (typeof finalText === "string" && finalText.length > 0 && finalText.trim().length > 0) {
            this._answerText = finalText;
            this._answerLabel.set_text(_formatAnswerText(finalText.trim()));
            this._syncAnswerLabelHeight();
        }
        if (Array.isArray(sources)) this._sources = sources;
        this._answerStreaming = false;
        this._busy = false;
        this._answerStopped = false;
        this._answerError = "";
        this._setStatus("");
        this._renderSources(this._sources);
        this._addFallbackAppSuggestions(query);
        this._renderOpenOptions();
        this._updateAnswerButtons();
        if (this._answerText.trim().length > 0) {
            this._fitAnswerHeight();
        } else {
            this._setStatus(_("The model returned an empty answer."), "dialog-information-symbolic");
            this._answerStopped = true;
            this._fitAnswerHeight();
        }

        if (addToConversation && this._answerText.trim().length > 0) {
            this._conversation.push({ role: "user", content: query });
            this._conversation.push({ role: "assistant", content: this._answerText });
            if (this._conversation.length > 12) this._conversation = this._conversation.slice(-12);
            this._saveState();
        }
    }

    _failAnswer(message, mode) {
        this._answerStreaming = false;
        this._busy = false;
        this._answerStopped = true;
        this._answerError = message || _("Something went wrong.");
        this._setStatus(this._answerError, "dialog-error-symbolic");
        if (this._sources.length > 0) this._renderSources(this._sources);
        this._updateAnswerButtons();
        this._fitAnswerHeight();
    }

    _stopStreaming() {
        if (!this._busy && !this._answerStreaming) return;
        const mode = this._answerMode;
        this._cancelActiveRequest();
        this._answerStreaming = false;
        this._answerStopped = true;
        this._busy = false;
        if (mode === "web") {
            this._showWebError(_("Web search cancelled."));
            return;
        }
        this._setStatus(_("Stopped. Press Enter to try again."), "dialog-information-symbolic");
        if (this._sources.length > 0) this._renderSources(this._sources);
        this._updateAnswerButtons();
        this._fitAnswerHeight();
    }

    _retryAnswer() {
        const q = this._activeQuery || this._parsed.q;
        if (!q) return;
        const mode = this._answerMode || (this._parsed.mode === "web" ? "web" :
            (this._parsed.mode === "web_ai" ? "web_ai" : "ask"));
        if (mode === "web") this._startWeb(q);
        else if (mode === "web_ai") this._startWebAI(q);
        else this._startAsk(q);
    }

    _copyCurrentAnswer() {
        if (!this._answerText) return;
        this._copyToClipboard(this._answerText);
        this._flashCopied();
    }

    _flashCopied() {
        if (this._copyFlashId) {
            try { GLib.source_remove(this._copyFlashId); } catch (e) {}
            this._copyFlashId = 0;
        }
        if (this._view === "answer" && !this._answerStreaming) {
            this._setStatus(_("Copied to clipboard"), "emblem-ok-symbolic");
            this._copyFlashId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 1800, () => {
                this._copyFlashId = 0;
                if (!this._destroyed && this._view === "answer" && !this._answerStreaming) {
                    this._setStatus("");
                }
                return GLib.SOURCE_REMOVE;
            });
        }
    }

    _copyToClipboard(text) {
        try {
            const clipboard = St.Clipboard.get_default();
            clipboard.set_text(St.ClipboardType.CLIPBOARD, text);
        } catch (e) {
            global.logError("AI Search: clipboard error: " + e);
        }
    }

    _copyCurrentCode() {
        const blocks = _extractCodeBlocks(this._answerText);
        if (!blocks.length) return;
        this._copyToClipboard(blocks.join("\n\n"));
        this._flashCopied();
    }

    _copyCurrentSources() {
        const sources = Array.isArray(this._sources) ? this._sources : [];
        if (!sources.length) return;
        const lines = [];
        for (let i = 0; i < sources.length; i++) {
            const src = sources[i] || {};
            const title = src.title || src.url || "";
            const url = src.url || "";
            lines.push("[" + (src.index || (i + 1)) + "] " + title + (url ? "\n" + url : ""));
        }
        this._copyToClipboard(lines.join("\n\n"));
        this._flashCopied();
    }

    _openAllSources() {
        const sources = Array.isArray(this._sources) ? this._sources : [];
        let opened = 0;
        for (let src of sources) {
            if (opened >= 5) break;
            const url = src && src.url;
            if (url) {
                this._openUrl(url);
                opened++;
            }
        }
    }

    _askFollowUp(prompt) {
        if (!this._activeQuery) return;
        this._startAsk(String(prompt || "").trim());
    }

    _searchWebFollowUp() {
        const query = String(this._activeQuery || "").trim();
        if (!query) return;
        this._startWebAI(query);
    }

    _copyWebResults(results) {
        const items = Array.isArray(results) ? results : [];
        if (!items.length) return;
        const lines = [];
        for (let i = 0; i < items.length; i++) {
            const r = items[i] || {};
            lines.push((i + 1) + ". " + (r.title || r.url || "") + (r.url ? "\n" + r.url : ""));
        }
        this._copyToClipboard(lines.join("\n\n"));
    }

    _openWebResults(results) {
        const items = Array.isArray(results) ? results : [];
        let opened = 0;
        for (let r of items) {
            if (opened >= 5) break;
            if (r && r.url) {
                this._openUrl(r.url);
                opened++;
            }
        }
        if (opened > 0) this._afterExternalAction();
    }

    _saveCurrentAnswerNote() {
        const text = String(this._answerText || "").trim();
        if (!text) return;
        const now = new Date();
        const pad = (n) => String(n).padStart(2, "0");
        const stamp = now.getFullYear() + pad(now.getMonth() + 1) + pad(now.getDate()) + "-" +
            pad(now.getHours()) + pad(now.getMinutes()) + pad(now.getSeconds());
        const dir = GLib.get_user_special_dir(GLib.UserDirectory.DIRECTORY_DOCUMENTS) || GLib.get_home_dir();
        const path = dir + "/ai-search-note-" + stamp + ".md";
        const parts = ["# " + _("AI Search note"), "", text];
        if (Array.isArray(this._sources) && this._sources.length > 0) {
            parts.push("", "## " + _("Sources"));
            for (let i = 0; i < this._sources.length; i++) {
                const src = this._sources[i] || {};
                parts.push((i + 1) + ". " + (src.title || src.url || "") + (src.url ? "\n   " + src.url : ""));
            }
        }
        const content = parts.join("\n") + "\n";
        try {
            const file = Gio.File.new_for_path(path);
            file.replace_contents_bytes_async(
                GLib.Bytes.new(ByteArray.fromString(content)),
                null, false, Gio.FileCreateFlags.NONE, null,
                (f, res) => {
                    try {
                        f.replace_contents_finish(res);
                        try { Main.notify(_("Ollama Helper (AI Search)"), _("Saved note: %s").format(path)); } catch (e) {}
                    } catch (e) {
                        try { Main.notify(_("Ollama Helper (AI Search)"), _("Could not save note: %s").format(e.message)); } catch (e2) {}
                    }
                });
        } catch (e) {
            global.logError("AI Search: save note error: " + e);
        }
    }

    _openOptionKey(opt) {
        if (!opt) return "";
        if (opt.kind === "app") return "app:" + (opt.id || opt.path || opt.name || "");
        return String(opt.kind || "file") + ":" + (opt.path || opt.name || "");
    }

    _pushOpenOption(opt) {
        if (!opt || !opt.kind) return false;
        const kind = String(opt.kind);
        if (kind !== "app" && kind !== "file" && kind !== "folder") return false;
        if (kind === "app") {
            if (!opt.path && !opt.id && !opt.name) return false;
        } else if (!opt.path) {
            return false;
        }
        const key = this._openOptionKey(opt);
        for (let existing of this._openOptions) {
            if (this._openOptionKey(existing) === key) return false;
        }
        if (this._openOptions.length >= 4) return false;
        this._openOptions.push({
            kind: kind,
            name: String(opt.name || ""),
            path: String(opt.path || ""),
            id: String(opt.id || ""),
            icon: String(opt.icon || ""),
            label: String(opt.label || _("Open %s").format(opt.name || (kind === "app" ? _("app") : _("item")))),
        });
        return true;
    }

    _renderOpenOptions() {
        if (!this._openActionsBox) return;
        this._clearContainer(this._openActionsBox);
        const options = this._openOptions || [];
        if (this._view !== "answer" || options.length === 0) {
            this._openActionsBox.hide();
            return;
        }
        this._openActionsBox.show();
        for (let opt of options) {
            const iconName = opt.kind === "app" ? "system-run-symbolic" :
                (opt.kind === "folder" ? "folder-symbolic" : "text-x-generic-symbolic");
            const inner = new St.BoxLayout({ vertical: false, style_class: "ai-search-action-inner" });
            inner.add_actor(new St.Icon({
                icon_name: iconName,
                icon_type: St.IconType.SYMBOLIC,
                icon_size: 15,
            }));
            const label = new St.Label({
                text: _truncate(opt.label || _("Open %s").format(opt.name || _("item")), 46),
                style_class: "ai-open-button-label",
            });
            try { label.get_clutter_text().ellipsize = EllipsizeMode.END; } catch (e) {}
            inner.add_actor(label);
            const btn = new St.Button({
                style_class: "ai-open-button",
                can_focus: false,
                reactive: true,
                track_hover: true,
                accessible_name: opt.label || _("Open"),
                x_expand: true,
                child: inner,
            });
            const chosen = opt;
            btn.connect("clicked", () => this._openSuggestion(chosen));
            this._openActionsBox.add_actor(btn);
        }
    }

    _openSuggestion(opt) {
        if (!opt) return;
        if (opt.kind === "app") {
            this._launchApp({ path: opt.path, id: opt.id, name: opt.name });
        } else if (opt.path) {
            this._openPath(opt.path);
        } else {
            return;
        }
        this._afterExternalAction();
    }

    _addFallbackAppSuggestions(query) {
        // Small models do not always call suggest_open. As a safety net, offer a
        // matching installed app when the user's question or a multi-word app
        // name in the answer clearly names it.
        if (!Array.isArray(this._apps) || this._apps.length === 0) return;
        const queryText = String(query || "").toLowerCase();
        const answerText = String(this._answerText || "").toLowerCase();
        if (!queryText && !answerText) return;
        const matches = [];
        const seen = {};
        const seenNames = {};
        const canonicalByName = {};
        for (let app of this._apps) {
            const key = String(app.name || "").trim().toLowerCase().replace(/\s+/g, " ");
            if (!key) continue;
            const idLower = String(app.id || "").toLowerCase();
            const penalty = (idLower.indexOf("kde4-") === 0 || idLower.indexOf("-kde") >= 0) ? 1 : 0;
            if (!(key in canonicalByName) || penalty < canonicalByName[key]) canonicalByName[key] = penalty;
        }
        for (let app of this._apps) {
            const name = String(app.name || "").trim();
            if (name.length < 3) continue;
            const nameKey = name.toLowerCase().replace(/\s+/g, " ");
            if (seenNames[nameKey]) continue;
            const idLower = String(app.id || "").toLowerCase();
            const canonicalPenalty = (idLower.indexOf("kde4-") === 0 || idLower.indexOf("-kde") >= 0) ? 1 : 0;
            if (canonicalPenalty > canonicalByName[nameKey]) continue;
            const aliases = [];
            for (let alias of Object.keys(APP_ALIASES)) {
                if (String(APP_ALIASES[alias]).toLowerCase() === nameKey) aliases.push(alias);
            }
            const candidates = [nameKey].concat(aliases);
            const words = nameKey.split(/\s+/).filter(Boolean);
            const escaped = words.map(w => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
            const namePattern = "(^|[^a-z0-9])" + escaped.join("[\\s_-]+") + "($|[^a-z0-9])";
            let nameRe = null;
            try { nameRe = new RegExp(namePattern, "i"); } catch (e) { continue; }
            let queryMatch = nameRe.test(queryText);
            let answerMatch = words.length >= 2 && nameRe.test(answerText);
            if (!queryMatch) {
                for (let alias of aliases) {
                    const aliasWords = alias.split(/\s+/).filter(Boolean);
                    const aliasEscaped = aliasWords.map(w => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
                    const aliasPattern = "(^|[^a-z0-9])" + aliasEscaped.join("[\\s_-]+") + "($|[^a-z0-9])";
                    try {
                        if (new RegExp(aliasPattern, "i").test(queryText)) {
                            queryMatch = true;
                            break;
                        }
                    } catch (e) {}
                }
            }
            if (!queryMatch && !answerMatch) continue;
            const key = app.id || app.path || app.name;
            if (seen[key]) continue;
            seen[key] = true;
            seenNames[nameKey] = true;
            matches.push({ app: app, rank: queryMatch ? 0 : 2 });
        }
        matches.sort((a, b) => a.rank - b.rank || String(a.app.name).localeCompare(String(b.app.name)));
        for (let item of matches.slice(0, 2)) {
            const app = item.app;
            this._pushOpenOption({
                kind: "app",
                name: app.name,
                path: app.path,
                id: app.id,
                icon: app.icon,
                label: _("Open ") + app.name,
            });
        }
    }

    _renderSources(sources) {
        this._clearContainer(this._sourcesBox);
        if (!Array.isArray(sources) || sources.length === 0) {
            this._sourcesHeader.hide();
            this._sourcesBox.hide();
            return;
        }
        this._sourcesHeader.show();
        this._sourcesBox.show();
        for (let src of sources) {
            const inner = new St.BoxLayout({ vertical: false, style_class: "ai-source-inner", x_expand: true });
            inner.x_fill = true;
            const num = new St.Label({ text: _("[") + (src.index || "") + "]", style_class: "ai-source-index" });
            inner.add_actor(num);
            const textBox = new St.BoxLayout({ vertical: true, x_expand: true });
            const title = new St.Label({ text: _truncate(src.title || src.url || "", 92), style_class: "ai-source-title", x_expand: true });
            title.get_clutter_text().ellipsize = EllipsizeMode.END;
            textBox.add_actor(title);
            const urlLabel = new St.Label({ text: _displayUrl(src.url || ""), style_class: "ai-source-url", x_expand: true });
            urlLabel.get_clutter_text().ellipsize = EllipsizeMode.END;
            urlLabel.set_opacity(155);
            textBox.add_actor(urlLabel);
            if (src.snippet) {
                const snippetLabel = new St.Label({
                    text: _truncate(src.snippet, 160),
                    style_class: "ai-source-snippet",
                    x_expand: true,
                });
                snippetLabel.get_clutter_text().ellipsize = EllipsizeMode.END;
                snippetLabel.set_opacity(150);
                textBox.add_actor(snippetLabel);
            }
            inner.add_actor(textBox);
            const btn = new St.Button({
                style_class: "ai-source-row",
                can_focus: false,
                reactive: true,
                track_hover: true,
                accessible_name: _("Open source: %s").format(src.title || src.url || ""),
                x_expand: true,
                child: inner,
            });
            btn.x_fill = true;
            btn.x_align = St.Align.START;
            const url = src.url || "";
            btn.connect("clicked", () => {
                if (url) this._openUrl(url);
            });
            this._sourcesBox.add_actor(btn);
        }
    }

    _newChat(clearEntry) {
        this._cancelDebounce();
        this._cancelLocalSearch();
        this._cancelActiveRequest();
        this._answerStreaming = false;
        this._busy = false;
        this._conversation = [];
        this._saveState();
        this._answerText = "";
        this._sources = [];
        this._answerMode = null;
        this._answerStopped = false;
        this._answerError = "";
        this._resetSearch(!!clearEntry);
    }

    // ------------------------------------------------------------------
    // Ask Ollama
    // ------------------------------------------------------------------

    _startAsk(query) {
        query = String(query || "").trim();
        if (!query) return;
        this._webPending = false;
        this._activeQuery = query;
        this._answerIsClipboard = false;
        this._recordRecentQuery(query);
        this._enterAnswerView("ask", _("Thinking with %s…").format(this.model || "Ollama"));
        const payload = {
            action: "ask",
            query: query,
            history: this._conversation.slice(-6),
            model: this.model,
            temperature: this.temperature,
            context_size: this.context_size,
            system_prompt: this.system_prompt,
            enable_tools: !!this.enable_tools,
            offline: !!this.offline_mode,
            app_usage: this._appUsage || {},
            weather_location: this.weather_location || "",
            ollama_url: this.ollama_url,
            roots: this._settingsRoots(),
            scope: this._settingsSearchScope(),
            system: this._settingsSystemSearch(),
            excludes: this._settingsExcludes(),
            max_results: Number(this.max_results) || 10,
            content: !!this.search_content,
        };
        this._runStreamingRequest(payload, (msg) => {
            if (msg.type === "status") {
                this._setStatus(msg.text || "", "process-working-symbolic");
            } else if (msg.type === "clear") {
                this._clearAnswerText();
            } else if (msg.type === "delta") {
                this._appendAnswerDelta(msg.text || "");
            } else if (msg.type === "open_option") {
                if (this._pushOpenOption(msg.option)) {
                    this._renderOpenOptions();
                    this._fitAnswerHeight();
                }
            } else if (msg.type === "done") {
                if (this._answerError) {
                    this._updateAnswerButtons();
                    return;
                }
                this._finishAnswer(msg.text || this._answerText, null, true, query);
            } else if (msg.type === "error") {
                this._failAnswer(msg.message || _("Ollama request failed."), "ask");
            } else if (msg.type === "helper_exit") {
                if (!this._answerError) {
                    this._failAnswer(_("The helper process stopped unexpectedly. Check Cinnamon's logs for details."), "ask");
                }
            }
        });
    }

    // ------------------------------------------------------------------
    // Web search and web + AI
    // ------------------------------------------------------------------

    _startWeb(query) {
        query = String(query || "").trim();
        if (!query) return;
        if (this.offline_mode) {
            this._showHint(_("Offline mode is on — web search is disabled in settings"));
            return;
        }
        this._webPending = false;
        this._activeQuery = query;
        this._recordRecentQuery(query);
        this._enterAnswerView("web", _("Searching DuckDuckGo…"));
        const payload = {
            action: "web",
            query: query,
            max_web_results: Number(this.max_web_results) || 8,
            searxng_url: this.searxng_url || "",
            offline: !!this.offline_mode,
        };
        this._runStreamingRequest(payload, (msg) => {
            if (msg.type === "status") {
                this._setStatus(msg.text || "", "process-working-symbolic");
            } else if (msg.type === "web_results") {
                this._answerStreaming = false;
                this._busy = false;
                this._showWebResults(Array.isArray(msg.results) ? msg.results : []);
            } else if (msg.type === "done") {
                if (this._view === "answer") {
                    const results = Array.isArray(msg.results) ? msg.results : [];
                    this._answerStreaming = false;
                    this._busy = false;
                    this._showWebResults(results);
                }
            } else if (msg.type === "error") {
                this._showWebError(msg.message || _("Web search failed."));
            } else if (msg.type === "helper_exit") {
                if (this._view === "answer") {
                    this._showWebError(_("Web search helper stopped unexpectedly."));
                }
            }
        });
    }

    _showWebResults(results) {
        this._answerStreaming = false;
        this._busy = false;
        const rows = [];
        const webItems = [];
        for (let r of results) {
            if (!r || !r.url) continue;
            const snippet = r.snippet || "";
            webItems.push(r);
            rows.push({
                id: "web:" + r.url,
                icon: "web-browser-symbolic",
                title: r.title || r.url,
                subtitle: _displayUrl(r.url) + (snippet ? " — " + snippet : ""),
                badge: r.engine === "Bing" ? _("Bing") : (r.engine === "SearXNG" ? _("SearXNG") : _("Web")),
                activate: () => {
                    this._openUrl(r.url);
                    this._afterExternalAction();
                },
            });
        }
        if (!rows.length) {
            rows.push({
                id: "weberror:empty",
                selectable: false,
                icon: "dialog-information-symbolic",
                title: _("No web results found"),
                subtitle: _("Try different words"),
                badge: "",
            });
        }
        if (webItems.length > 0) {
            rows.push({
                id: "web:all:" + this._activeQuery,
                icon: "web-browser-symbolic",
                title: _("All web results"),
                subtitle: _("Press Enter to open top results, or copy all links"),
                badge: _("Web"),
                actions: [{
                    icon: "edit-copy-symbolic",
                    label: _("Copy links"),
                    activate: () => this._copyWebResults(webItems),
                }],
                activate: () => this._openWebResults(webItems),
            });
        }
        rows.push({
            id: "web:browser:" + this._activeQuery,
            icon: "web-browser-symbolic",
            title: _("Search Google in browser for “%s”").format(_truncate(this._activeQuery, 65)),
            subtitle: this.browser_search_url || "https://www.google.com/search?q=",
            badge: _("Web"),
            activate: () => this._openBrowserSearch(this._activeQuery),
        });
        rows.push(this._makeWebAiRow(this._activeQuery));

        this._view = "rows";
        this._rows = [];
        this._selectedIndex = -1;
        this._clearContainer(this._rowsContainer);
        this._answerContainer.hide();
        this._rowsContainer.show();
        this._clearContainer(this._sourcesBox);
        this._sources = [];
        this._setRows(rows);
        this._setResultsHeight(Math.min(this._maxResultsHeight(), Math.max(64, rows.length * 54 + 10)));
        this._scrollToTop();
    }

    _showWebError(message) {
        this._answerStreaming = false;
        this._busy = false;
        this._sources = [];
        this._renderSources([]);
        const rows = [];
        rows.push({
            id: "weberror",
            selectable: false,
            icon: "dialog-error-symbolic",
            title: _("Web search failed"),
            subtitle: message || _("DuckDuckGo may be rate-limiting requests."),
            badge: "",
        });
        const q = this._activeQuery || this._parsed.q || "";
        if (q) {
            rows.push({
                id: "web:browser:" + q,
                icon: "web-browser-symbolic",
                title: _("Search Google in browser for “%s”").format(_truncate(q, 65)),
                subtitle: this.browser_search_url || "https://www.google.com/search?q=",
                badge: _("Web"),
                activate: () => this._openBrowserSearch(q),
            });
            rows.push(this._makeWebAiRow(q));
        }
        this._view = "rows";
        this._rows = [];
        this._selectedIndex = -1;
        this._clearContainer(this._rowsContainer);
        this._answerContainer.hide();
        this._rowsContainer.show();
        this._setRows(rows);
        this._setResultsHeight(Math.min(this._maxResultsHeight(), Math.max(64, rows.length * 54 + 10)));
        this._scrollToTop();
    }

    _startWebAI(query) {
        query = String(query || "").trim();
        if (!query) return;
        if (this.offline_mode) {
            this._showHint(_("Offline mode is on — web search is disabled in settings"));
            return;
        }
        this._webPending = false;
        this._activeQuery = query;
        this._recordRecentQuery(query);
        const directUrl = /^https?:\/\//i.test(query) || /^www\.\S+$/i.test(query);
        this._enterAnswerView("web_ai", directUrl ? _("Reading page…") : _("Searching DuckDuckGo…"));
        const payload = {
            action: "web_ai",
            query: query,
            web_summary_pages: Number(this.web_summary_pages) || 3,
            model: this.model,
            temperature: this.temperature,
            context_size: this.context_size,
            ollama_url: this.ollama_url,
            searxng_url: this.searxng_url || "",
            offline: !!this.offline_mode,
        };
        this._runStreamingRequest(payload, (msg) => {
            if (msg.type === "status") {
                this._setStatus(msg.text || "", "process-working-symbolic");
            } else if (msg.type === "sources") {
                this._sources = Array.isArray(msg.sources) ? msg.sources : [];
            } else if (msg.type === "clear") {
                this._clearAnswerText();
            } else if (msg.type === "delta") {
                this._appendAnswerDelta(msg.text || "");
            } else if (msg.type === "done") {
                if (this._answerError) {
                    this._updateAnswerButtons();
                    return;
                }
                const sources = Array.isArray(msg.sources) ? msg.sources : this._sources;
                this._finishAnswer(msg.text || this._answerText, sources, false, query);
            } else if (msg.type === "error") {
                this._failAnswer(msg.message || _("Web + AI summary failed."), "web_ai");
            } else if (msg.type === "helper_exit") {
                if (!this._answerError) {
                    this._failAnswer(_("The helper process stopped unexpectedly. Check Cinnamon's logs for details."), "web_ai");
                }
            }
        });
    }

    // ------------------------------------------------------------------
    // Height / scrolling
    // ------------------------------------------------------------------

    _setResultsHeight(height) {
        if (!this._resultsScroll) return;
        const h = Math.max(24, Math.round(height));
        if (h === this._currentScrollHeight) return;
        this._currentScrollHeight = h;
        try { this._resultsScroll.set_height(h); } catch (e) {}
    }

    _updateHeight() {
        if (this._view === "answer") {
            this._fitAnswerHeight();
            return;
        }
        if (this._view === "idle") {
            const h = this._helpLineCount * 25 + 18;
            this._setResultsHeight(Math.min(this._maxResultsHeight(), h));
            return;
        }
        // rows
        let count = 0;
        for (let row of this._rows) {
            if (row.selectable === false && (row.id === "loading:files" || row.id === "loading:content")) count += 0.75;
            else count += 1;
        }
        if (this._rows.length === 0) {
            this._setResultsHeight(64);
            return;
        }
        this._setResultsHeight(Math.min(this._maxResultsHeight(), Math.max(64, count * 52 + 12)));
    }

    _scrollToTop() {
        GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            if (this._destroyed) return GLib.SOURCE_REMOVE;
            try { this._resultsScroll.vscroll.adjustment.set_value(0); } catch (e) {}
            return GLib.SOURCE_REMOVE;
        });
    }

    // ------------------------------------------------------------------
    // Actions (apps, files, URLs, browser search)
    // ------------------------------------------------------------------

    _launchApp(app) {
        if (!app) return;
        try {
            const appSystem = Cinnamon.AppSystem.get_default();
            const id = app.id || (app.path ? GLib.path_get_basename(app.path) : "");
            const info = id ? appSystem.lookup_app(id) : null;
            if (info) {
                info.activate();
                this._recordAppUsage(app);
                return;
            }
        } catch (e) {
            global.logWarning("AI Search: launch via AppSystem failed: " + e);
        }
        global.logError("AI Search: could not launch app: " + (app.name || app.id || ""));
    }

    _openPath(path) {
        try {
            const uri = Gio.File.new_for_path(path).get_uri();
            Gio.AppInfo.launch_default_for_uri(uri, global.create_app_launch_context());
        } catch (e) {
            global.logError("AI Search: open failed: " + e);
        }
    }

    _openUrl(url) {
        url = String(url || "").trim();
        if (!/^https?:\/\//i.test(url)) return;
        try {
            Gio.AppInfo.launch_default_for_uri(url, global.create_app_launch_context());
        } catch (e) {
            global.logError("AI Search: open URL failed: " + e);
        }
    }

    _openBrowserSearch(query) {
        const base = String(this.browser_search_url || "https://www.google.com/search?q=");
        const url = base + encodeURIComponent(String(query || "").trim());
        this._openUrl(url);
        this._afterExternalAction();
    }

    // ------------------------------------------------------------------
    // Background lists (apps / Ollama models)
    // ------------------------------------------------------------------

    _refreshApps(force) {
        if (this._appsLoading) return;
        if (!force && this._apps.length && Date.now() - this._appsLoadedAt < 120000) return;
        if (this._appsLastAttempt && Date.now() - this._appsLastAttempt < 4000) return;
        this._appsLoading = true;
        this._appsLastAttempt = Date.now();
        let got = false;
        this._spawnHelper({ action: "apps" }, (msg) => {
            if (this._destroyed) return;
            if (msg.type === "apps" && Array.isArray(msg.apps)) {
                this._apps = msg.apps;
                this._appsLoadedAt = Date.now();
                got = true;
                if (this._view === "rows" && !this._busy && this._parsed.q) {
                    if (this._parsed.mode === "apps") {
                        this._renderAppsOnly(this._parsed.q);
                    } else if (this._parsed.mode === "all" && this._localQuery === this._parsed.q &&
                               !this._localAborted) {
                        this._renderLocalRows();
                    }
                }
            } else if (msg.type === "done") {
                this._appsLoading = false;
            }
        }, (code) => {
            this._appsLoading = false;
            if (!got) global.logWarning("AI Search: app list helper exited (" + code + ")");
        });
    }

    _refreshModels(force) {
        if (this._modelsLoading) return;
        if (!force && Date.now() - this._modelsLoadedAt < 30000) return;
        this._modelsLoading = true;
        let got = false;
        this._spawnHelper({ action: "models", ollama_url: this.ollama_url }, (msg) => {
            if (this._destroyed) return;
            if (msg.type === "models" && Array.isArray(msg.models)) {
                this._models = msg.models.map(m => (typeof m === "string") ? m : String(m.name || "")).filter(Boolean);
                this._modelDetails = (msg.model_details && typeof msg.model_details === "object") ? msg.model_details : {};
                this._modelsLoadedAt = Date.now();
                this._modelsError = "";
                got = true;
                this._populateModelMenu();
            } else if (msg.type === "error") {
                this._models = [];
                this._modelDetails = {};
                this._modelsError = msg.message || _("Ollama unavailable");
                this._modelsLoadedAt = Date.now();
                got = true;
                this._populateModelMenu();
            } else if (msg.type === "done") {
                this._modelsLoading = false;
                if (!got) this._populateModelMenu();
            }
        }, (code) => {
            this._modelsLoading = false;
            if (!got) {
                this._modelsError = _("Could not list Ollama models");
                this._populateModelMenu();
            }
        });
    }

    _modelMenuLabel(name) {
        const det = this._modelDetails ? this._modelDetails[name] : null;
        if (!det) return name;
        const bits = [];
        if (det.size) {
            const size = _formatBytes(det.size);
            if (size) bits.push(size);
        }
        if (det.parameter_size) bits.push(det.parameter_size);
        if (det.loaded) bits.push(det.processor ? _("loaded, %s").format(det.processor) : _("loaded"));
        return bits.length ? (name + " — " + bits.join(" · ")) : name;
    }

    _warmModel() {
        const model = this.model;
        if (!model) return;
        let handled = false;
        this._spawnHelper({
            action: "model_warmup",
            model: model,
            ollama_url: this.ollama_url,
        }, (msg) => {
            if (this._destroyed || handled) return;
            if (msg.type === "error") {
                handled = true;
                try { Main.notify(_("Ollama Helper (AI Search)"), msg.message || _("Could not warm up the model.")); } catch (e) {}
            } else if (msg.type === "done") {
                handled = true;
                try { Main.notify(_("Ollama Helper (AI Search)"), _("Model ready: %s").format(model)); } catch (e) {}
                this._refreshModels(true);
            }
        }, (code) => {
            if (this._destroyed || handled) return;
            if (code !== 0) {
                handled = true;
                try { Main.notify(_("Ollama Helper (AI Search)"), _("Model warm-up stopped.")); } catch (e) {}
            }
        });
    }

    _pullRecommendedModel() {
        if (this._pullModelBusy) return;
        const model = "llama3.2:1b";
        this._pullModelBusy = true;
        this._populateModelMenu();
        let handled = false;
        const finish = (ok, text) => {
            if (handled) return;
            handled = true;
            this._pullModelBusy = false;
            if (!this._destroyed) {
                try { Main.notify(_("Ollama Helper (AI Search)"), text); } catch (e) {}
                this._refreshModels(true);
                this._populateModelMenu();
            }
            return ok;
        };
        this._spawnHelper({
            action: "model_pull",
            model: model,
            ollama_url: this.ollama_url,
        }, (msg) => {
            if (this._destroyed || handled) return;
            if (msg.type === "error") {
                finish(false, msg.message || _("Could not download %s").format(model));
            } else if (msg.type === "done") {
                finish(true, _("Downloaded model: %s").format(model));
            }
        }, (code) => {
            if (this._destroyed || handled) return;
            if (code !== 0) finish(false, _("Model download stopped."));
        });
    }

    _populateModelMenu() {
        if (!this._modelMenuItem) return;
        try {
            const menu = this._modelMenuItem.menu;
            menu.removeAll();
            if (!this._models || this._models.length === 0) {
                let label = this._modelsLoading ? _("Loading…") : (this._modelsError ? _("Ollama unavailable") : _("No models found"));
                menu.addMenuItem(new PopupMenu.PopupMenuItem(label, { reactive: false }));
                let retry = new PopupMenu.PopupMenuItem(_("Refresh models"));
                retry.connect("activate", () => this._refreshModels(true));
                menu.addMenuItem(retry);
                return;
            }
            for (let name of this._models) {
                const item = new PopupMenu.PopupMenuItem(this._modelMenuLabel(name), { reactive: true });
                item.setShowDot(name === this.model);
                item.connect("activate", () => {
                    this.settings.setValue("model", name);
                    this._updateTooltip();
                    this._populateModelMenu();
                });
                menu.addMenuItem(item);
            }
            menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
            const warm = new PopupMenu.PopupMenuItem(_("Warm up %s").format(this.model || _("model")));
            warm.connect("activate", () => this._warmModel());
            menu.addMenuItem(warm);
            if (this._models.indexOf("llama3.2:1b") === -1) {
                const pull = new PopupMenu.PopupMenuItem(
                    this._pullModelBusy ? _("Downloading llama3.2:1b…") : _("Download smaller model (llama3.2:1b)"),
                    { reactive: !this._pullModelBusy }
                );
                if (!this._pullModelBusy) pull.connect("activate", () => this._pullRecommendedModel());
                menu.addMenuItem(pull);
            }
            menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
            const refresh = new PopupMenu.PopupMenuItem(_("Refresh models"));
            refresh.connect("activate", () => this._refreshModels(true));
            menu.addMenuItem(refresh);
        } catch (e) {
            global.logWarning("AI Search: could not populate model menu: " + e);
        }
    }
}

function main(metadata, orientation, panel_height, instance_id) {
    return new AISearchBoxApplet(metadata, orientation, panel_height, instance_id);
}
