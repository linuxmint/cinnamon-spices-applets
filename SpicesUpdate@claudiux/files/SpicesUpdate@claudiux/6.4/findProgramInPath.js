const GLib = imports.gi.GLib;
const Cinnamon = imports.gi.Cinnamon;
const Extension = imports.ui.extension;

function find_program_in_path(program) {
    return new Promise((resolve) => {
        if (Cinnamon.find_program_in_path) {
            Cinnamon.find_program_in_path(program, (path) => resolve(path));
        } else {
            resolve(GLib.find_program_in_path(program));
        }
    });
}

if (!Extension.getCurrentExtension) {
    module.exports = { find_program_in_path };
}

