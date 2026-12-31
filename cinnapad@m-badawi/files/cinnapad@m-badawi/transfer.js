// Saving all settings to one file, and reading them back.
const GLib = imports.gi.GLib;

const {getCurrentExtension} = imports.ui.extension; // Cinnamon 6.8 and newer; before that, require()
const load = name => getCurrentExtension ? getCurrentExtension().imports[name] : require('./' + name);
const {_} = load('i18n');
const {inDataDir, readJson, writeJson} = load('store');

const FORMAT = 'cinnapad-settings';
const VERSION = 1;
const ICON_KEYS = ['panel-icon', 'dock-icon'];
const CUSTOM_ICONS = 'custom-icons';
const MAX_ICON_BYTES = 2 * 1024 * 1024;

const isSetting = def => def && def.value !== undefined && def.type !== 'button' && def.type !== 'layout';

function collect(settings, layout) {
    const values = {}, files = {};
    Object.entries(settings.settingsData).forEach(([key, def]) => {
        if (isSetting(def))
            values[key] = def.value;
    });
    // custom icons travel inside the file, so they also work on another computer
    const paths = new Set([...ICON_KEYS.map(key => values[key]), ...values[CUSTOM_ICONS]]);
    paths.forEach(path => {
        if (path.startsWith('/') && GLib.file_test(path, GLib.FileTest.IS_REGULAR)) {
            const [, bytes] = GLib.file_get_contents(path);
            if (bytes.length <= MAX_ICON_BYTES)
                files[path] = GLib.base64_encode(bytes);
        }
    });
    return {format: FORMAT, version: VERSION, settings: values, layout, files};
}

function acceptable(def, value) {
    switch (def.type) {
    case 'combobox':
        return Object.values(def.options).includes(value);
    case 'spinbutton':
    case 'scale':
        return typeof value === 'number' && value >= def.min && value <= def.max;
    case 'generic':
        if (Array.isArray(def.default))
            return Array.isArray(value) && value.every(x => typeof x === 'string');
        // falls through
    default:
        return typeof value === typeof def.default;
    }
}

// Saves the icons from an exported file, and makes the settings point to them.
function unpackIcons(data, values) {
    const files = {...(data.files || {})};
    const places = {};
    Object.entries(files).forEach(([path, text], i) => {
        if (typeof text !== 'string' || !path.startsWith('/'))
            return;
        if (GLib.file_test(path, GLib.FileTest.IS_REGULAR) &&
                GLib.base64_encode(GLib.file_get_contents(path)[1]) === text) {
            places[path] = path; // it's still here
            return;
        }
        const [, name, symbolic, extension] = /([^/]*?)(-symbolic)?(\.(?:svg|png|jpe?g|webp|ico|xpm))?$/i.exec(path);
        // a new name each time, because Cinnamon caches pictures by name
        const target = inDataDir(`icons/${name || 'icon'}-${Date.now()}${i}${symbolic || ''}${extension || '.png'}`);
        GLib.mkdir_with_parents(GLib.path_get_dirname(target), 0o755);
        GLib.file_set_contents(target, GLib.base64_decode(text));
        places[path] = target;
    });
    ICON_KEYS.forEach(key => {
        if (places[values[key]])
            values[key] = places[values[key]];
    });
    if (values[CUSTOM_ICONS]) {
        values[CUSTOM_ICONS] = values[CUSTOM_ICONS].map(icon => places[icon] || icon)
            .filter(icon => !icon.startsWith('/') || GLib.file_test(icon, GLib.FileTest.EXISTS));
    }
}

// Reads an exported file. Throws if it isn't one; leaves out values that don't fit.
function parse(path, settings) {
    const data = readJson(path);
    if (!data || data.format !== FORMAT)
        throw new Error(_('This is not a CinnaPad settings file.'));
    if (data.version > VERSION)
        throw new Error(_('This file was made by a newer version of CinnaPad.'));
    const values = {};
    Object.entries(data.settings || {}).forEach(([key, value]) => {
        const def = settings.settingsData[key];
        if (isSetting(def) && acceptable(def, value))
            values[key] = value;
    });
    unpackIcons(data, values);
    return {values, layout: data.layout};
}

function exportTo(path, settings, layout) {
    writeJson(path, collect(settings, layout));
}
