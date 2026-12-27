/*
 * Clinnamon — translation. The texts in the code are in English; po/<language>.po holds
 * the other languages. These files are read directly, so the language can be chosen in the
 * applet's settings, whatever the system's, and nothing has to be compiled.
 */

const GLib = imports.gi.GLib;
// The applet's own files: the way of Cinnamon 6.8, or the older one that 6.6 still needs.
const Extension = imports.ui.extension;
const Me = Extension.getCurrentExtension ? Extension.getCurrentExtension().imports : null;
const local = name => (Me ? Me[name] : require("./" + name + ".js")).exports_;
const Files = local("files");

let dict = {}, rtl = false, asked = 0, locale;   // locale: undefined = the system's own formats

function parsePo(text) {
    let out = {}, id = null, str = null, inStr = false, fuzzy = false, skip = false;
    let flush = () => { if (id && str && !skip) out[id] = str; };
    for (let line of text.split("\n")) {
        line = line.trim();
        if (line.startsWith("#,") && line.includes("fuzzy")) fuzzy = true;
        else if (line.startsWith("msgid ")) { flush(); skip = fuzzy; fuzzy = false; id = JSON.parse(line.slice(6)); str = ""; inStr = false; }
        else if (line.startsWith("msgstr ")) { str = JSON.parse(line.slice(7)); inStr = true; }
        else if (line[0] === '"') { if (inStr) str += JSON.parse(line); else id += JSON.parse(line); }
    }
    flush();
    return out;
}

/* pref: "auto" (the system's language) or the name of a file in po/, or "en". */
async function setLanguage(dir, pref) {
    let auto = !pref || pref === "auto", mine = ++asked;
    let found = {}, lang = "en";
    for (let name of auto ? GLib.get_language_names() : [pref]) {
        name = name.split(".")[0].split("@")[0];
        if (name === "C" || name.split("_")[0] === "en") break;
        for (let n of new Set([name, name.split("_")[0]])) {
            let text = await Files.readText(dir + "/po/" + n + ".po").catch(() => null);   // no such translation
            if (text === null) continue;
            try { found = parsePo(text); lang = n; break; }
            catch (e) { global.logError("clinnamon@fran: " + n + ".po: " + e); }
        }
        if (lang !== "en") break;
    }
    if (mine !== asked) return;   // another language was chosen meanwhile
    dict = found;
    rtl = lang === "ar";
    locale = auto ? undefined : { en: "en-GB", pt: "pt-BR", ar: "ar-u-nu-latn" }[pref] || pref.replace("_", "-");
}

function _(s) { return dict[s] || s; }
function getLocale() { return locale; }

/* Lays an actor out in the direction of the language; what is added to it later follows. */
function setDirection(actor) {
    const { TextDirection } = imports.gi.Clutter;
    actor.set_text_direction(rtl ? TextDirection.RTL : TextDirection.LTR);
}
function isRtl() { return rtl; }

var exports_ = { _, getLocale, isRtl, setDirection, setLanguage };
