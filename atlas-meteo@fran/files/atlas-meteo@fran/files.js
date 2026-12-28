/*
 * Atlas Meteo — reads files without blocking Cinnamon.
 * load() reads in the background and keeps the text in memory; json() and text() then use it.
 */

const Gio = imports.gi.Gio;

const texts = new Map(), parsed = new Map();

// Text of the file, or null if it does not exist or cannot be read
function load(path) {
    if (texts.has(path)) return Promise.resolve(texts.get(path));
    if (parsed.has(path)) return Promise.resolve("");
    return new Promise(resolve => {
        Gio.File.new_for_path(path).load_contents_async(null, (file, res) => {
            let text = null;
            try { text = new TextDecoder().decode(file.load_contents_finish(res)[1]); } catch (e) { }
            texts.set(path, text);
            resolve(text);
        });
    });
}

function text(path) { return texts.get(path) || ""; }

// JSON content of a file already loaded, or null; parsed on first use
function json(path) {
    if (!parsed.has(path)) {
        let t = texts.get(path);
        if (!t) return null;
        parsed.set(path, JSON.parse(t));
        texts.delete(path);
    }
    return parsed.get(path);
}

var exports_ = { load, text, json };
