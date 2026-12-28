/*
 * Atlas Meteo — translation. The texts in the code are in English; po/<language>.po provides the other languages.
 * The .po files are read directly: the language is chosen in the settings, independently of the system.
 */

const GLib = imports.gi.GLib;

let dict = {}, lang = "en";

function parsePo(text) {
    let out = {}, id = null, str = null, target = "", fuzzy = false, skip = false;
    let flush = () => { if (id && str && !skip) out[id] = str; };
    for (let line of text.split("\n")) {
        line = line.trim();
        if (line.startsWith("#,") && line.includes("fuzzy")) fuzzy = true;
        else if (line.startsWith("msgid ")) { flush(); skip = fuzzy; fuzzy = false; id = JSON.parse(line.slice(6)); str = null; target = "id"; }
        else if (line.startsWith("msgstr ")) { str = JSON.parse(line.slice(7)); target = "str"; }
        else if (line[0] === '"') { if (target === "id") id += JSON.parse(line); else str += JSON.parse(line); }
    }
    flush();
    return out;
}

// Looks for the requested language. pref: "auto" (system language) or a code; read(path) → Promise<text or null>
async function find(dir, pref, read) {
    let wanted = pref && pref !== "auto" ? [pref] : GLib.get_language_names();
    for (let name of wanted) {
        name = name.split(".")[0].split("@")[0];
        if (name === "C" || name.split("_")[0] === "en") break;
        for (let n of [name, name.split("_")[0]]) {
            let text = await read(dir + "/po/" + n + ".po");
            if (!text) continue;
            try {
                return { lang: n.split("_")[0], dict: parsePo(text) };
            } catch (e) { global.logError("atlas-meteo@fran: " + n + ".po " + e); }
        }
    }
    return { lang: "en", dict: {} };
}

function use(found) {
    dict = found.dict;
    lang = found.lang;
}

// _("… {x} …", { x: value })
function _(text, args) {
    let s = dict[text] || text;
    return args ? s.replace(/\{(\w+)\}/g, (m, k) => args[k] === undefined ? m : args[k]) : s;
}
// Marks a text that is translated later, when displayed. The catalogue's translation tool (xgettext) recognises this name.
const gettext = s => s;
const language = () => lang;

var exports_ = { find, use, parsePo, _, gettext, language };
