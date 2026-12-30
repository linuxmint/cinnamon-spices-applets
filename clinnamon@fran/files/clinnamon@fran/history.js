/*
 * Clinnamon — conversation history.
 *
 * Claude Code saves every conversation (terminal or headless) as a JSONL file
 * in <config dir>/projects/<working folder, non-alphanumerics → "-">/<id>.jsonl.
 * The chat lists those of its working folder and can resume one with --resume.
 * Files can be large, so the list only reads the start and the end of each.
 */

const GLib = imports.gi.GLib;
// The applet's own files: the way of Cinnamon 6.8, or the older one that 6.6 still needs.
const Extension = imports.ui.extension;
const Me = Extension.getCurrentExtension ? Extension.getCurrentExtension().imports : null;
const local = name => (Me ? Me[name] : require("./" + name + ".js")).exports_;
const U = local("util");
const Files = local("files");

const CHUNK = 96 * 1024;

function configDir() {
    let dir = GLib.getenv("CLAUDE_CONFIG_DIR");
    return dir ? U.expandHome(dir) : GLib.build_filenamev([GLib.get_home_dir(), ".claude"]);
}

/* The model Claude Code uses in this folder when none is asked for: an alias ("opus")
   or a full name; "" when nothing sets it (then it depends on the plan). Same order as
   Claude Code: environment, organisation, folder, user. */
async function _findModel(cwd) {
    let env = GLib.getenv("ANTHROPIC_MODEL");
    if (env) return env;
    for (let f of ["/etc/claude-code/managed-settings.json", cwd + "/.claude/settings.local.json",
                   cwd + "/.claude/settings.json", configDir() + "/settings.json"]) {
        try {
            let m = JSON.parse(await Files.readText(f)).model;
            if (typeof m === "string" && m) return m === "default" ? "" : m;
        } catch (e) { }   // missing, or unreadable: Claude Code reports it itself
    }
    return "";
}

/* What was found last time ("" before that); loadConfiguredModel() looks again. */
const _models = new Map();
function configuredModel(cwd) { return _models.get(cwd) || ""; }

/* Resolves to true if the model of this folder has changed since the last time. */
async function loadConfiguredModel(cwd) {
    let model = await _findModel(cwd), changed = model !== configuredModel(cwd);
    _models.set(cwd, model);
    return changed;
}

function projectDir(cwd) {
    return GLib.build_filenamev([configDir(), "projects", cwd.replace(/[^A-Za-z0-9]/g, "-")]);
}

function _lines(text, dropFirst) {
    let lines = text.split("\n");
    if (dropFirst) lines.shift();   // probably cut in the middle
    let out = [];
    for (let l of lines) {
        if (!l || l[0] !== "{") continue;
        try { out.push(JSON.parse(l)); } catch (e) { }
    }
    return out;
}

/* Text the user typed, or null for tool results, reminders and commands. */
function userText(msg) {
    let c = msg && msg.content;
    let parts = typeof c === "string" ? [c] : Array.isArray(c) ? c.filter(b => b.type === "text").map(b => b.text) : [];
    let text = parts.filter(t => t && !/^\s*</.test(t)).join("\n").trim();
    return text || null;
}

function attachmentCount(msg) {
    let c = msg && msg.content;
    return Array.isArray(c) ? c.filter(b => b.type === "image" || b.type === "document").length : 0;
}

/* Number of messages the user wrote, counted over the whole file. Only lines that
   can be one are parsed; results are kept until the file changes. */
const _countCache = new Map();
async function _countPrompts(path, mtime) {
    let hit = _countCache.get(path);
    if (hit && hit.mtime === mtime) return hit.count;
    let count = 0;
    for (let l of (await Files.readText(path)).split("\n")) {
        if (!l.includes('"type":"user"') || l.includes('"toolUseResult"') ||
            l.includes('"isMeta":true') || l.includes('"isSidechain":true')) continue;
        try {
            let d = JSON.parse(l);
            if (d.type === "user" && (userText(d.message) !== null || attachmentCount(d.message))) count++;
        } catch (e) { }
    }
    _countCache.set(path, { mtime, count });
    return count;
}

/* "claude-opus-5-5" → "Opus" */
function modelName(id) {
    let m = /^claude-([a-z]+)/.exec(id || "");
    return m ? m[1][0].toUpperCase() + m[1].slice(1) : null;
}

/* fn on each item, a few at a time, in order; stops once `limit` results are not null. */
async function _some(items, limit, fn) {
    let out = [];
    for (let i = 0; i < items.length && out.length < limit; i += 8)
        out.push(...(await Promise.all(items.slice(i, i + 8).map(it => fn(it).catch(() => null)))).filter(r => r));
    return out.slice(0, limit);
}

/* The conversation files of a folder, most recent first: [{ name, path, size, mtime }]. */
async function _conversations(dir) {
    return (await Files.list(dir, "standard::name,standard::size,time::modified"))
        .filter(i => i.get_name().endsWith(".jsonl"))
        .map(i => ({ name: i.get_name(), path: dir + "/" + i.get_name(), size: i.get_size(), mtime: Files.modified(i) }))
        .sort((a, b) => b.mtime - a.mtime);
}

/* Most recent conversations of a working folder:
   [{ id, path, mtime, title, messages, context, model }]. `context` is the size, in
   tokens, of what Claude rereads at each new message (from the last reply). */
async function listSessions(cwd, limit) {
    return _some(await _conversations(projectDir(cwd)), limit || 50, _describe);
}

async function _describe(it) {
    let head = _lines(await Files.readRange(it.path, 0, CHUNK), false);
    let tail = it.size > CHUNK ? _lines(await Files.readRange(it.path, it.size - CHUNK, CHUNK), true) : head;
    let title = null, first = null, last = null, usage = null, model = null;
    for (let d of head.concat(tail)) {
        if (d.type === "assistant" && !d.isSidechain && d.message && d.message.usage) {
            usage = d.message.usage;
            model = d.message.model || model;
        }
        if (d.type === "ai-title" && d.aiTitle) title = d.aiTitle;
        else if (d.type === "last-prompt" && d.lastPrompt) last = d.lastPrompt;
        else if (d.type === "user" && !d.isMeta && !d.isSidechain && !first) first = userText(d.message);
    }
    let text = title || first || last;
    if (!text) return null;   // nothing the user wrote: skip
    let context = usage ? (usage.input_tokens || 0) + (usage.cache_read_input_tokens || 0) +
                          (usage.cache_creation_input_tokens || 0) + (usage.output_tokens || 0) : 0;
    let messages = await _countPrompts(it.path, it.mtime).catch(() => 0);
    return { id: it.name.slice(0, -6), path: it.path, mtime: it.mtime, title: text.replace(/\s+/g, " ").trim(),
             messages, context, model: modelName(model) };
}

/* Folders that have conversations, most recent first: [{ cwd, mtime, count }].
   The real path comes from the "cwd" field of the newest conversation (the folder
   name under projects/ is lossy: every non-alphanumeric becomes "-"). */
async function listProjects(limit) {
    let root = configDir() + "/projects";
    let keys = (await Files.list(root, "standard::name")).map(i => i.get_name());
    let out = await _some(keys, Infinity, async key => {
        let all = await _conversations(root + "/" + key);
        if (!all.length) return null;
        // a conversation can move to another folder midway: keep the path whose
        // encoded form is this folder's name
        let d = _lines(await Files.readRange(all[0].path, 0, CHUNK), false)
            .find(l => l.cwd && l.cwd.replace(/[^A-Za-z0-9]/g, "-") === key);
        return d && await Files.exists(d.cwd) ? { cwd: d.cwd, mtime: all[0].mtime, count: all.length } : null;
    });
    return out.sort((a, b) => b.mtime - a.mtime).slice(0, limit || 40);
}

/* Messages of a conversation, for display: [{ who: "user"|"assistant"|"tool", text, attachments }]. */
async function loadSession(path) {
    let msgs = [];
    let cur = null;   // assistant text being gathered
    for (let d of _lines(await Files.readText(path), false)) {
        if (d.isSidechain || d.isMeta) continue;
        if (d.type === "user") {
            let text = userText(d.message), n = attachmentCount(d.message);
            if (text === null && !n) continue;   // tool results
            cur = null;
            msgs.push({ who: "user", text: text || "", attachments: n });
        } else if (d.type === "assistant") {
            let c = (d.message && d.message.content) || [];
            for (let b of (Array.isArray(c) ? c : [])) {
                if (b.type === "text" && b.text) {
                    if (!cur) { cur = { who: "assistant", text: "" }; msgs.push(cur); }
                    cur.text += (cur.text ? "\n\n" : "") + b.text;
                } else if (b.type === "tool_use") {
                    cur = null;
                    msgs.push({ who: "tool", name: b.name, input: b.input || {} });
                }
            }
        }
    }
    return msgs;
}

/* Move a conversation to the trash: its .jsonl and the folder Claude Code keeps
   beside it (sub-agents, large tool results), if any. */
async function deleteSession(path) {
    await Files.trash(path);
    if (path.endsWith(".jsonl")) await Files.trash(path.slice(0, -6)).catch(() => {});
}

var exports_ = { configuredModel, deleteSession, listProjects, listSessions, loadConfiguredModel,
                 loadSession, projectDir };
