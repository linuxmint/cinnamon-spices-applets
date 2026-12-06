const GLib    = imports.gi.GLib;
const Gettext = imports.gettext;

const uuid    = "gpaste-reloaded@feuerfuchs.eu";

Gettext.bindtextdomain(uuid, GLib.get_home_dir() + "/.local/share/locale");

function _(str){
    return Gettext.dgettext(uuid, str);
}

/*
 * A GType name not registered yet. Reloading the applet (after an update, for example) evaluates the
 * dialogs again, and registering a name twice fails with "Type name ... is already registered".
 */
function uniqueTypeName(name) {
    const GObject = imports.gi.GObject;
    let candidate = name;
    for (let i = 2; GObject.type_from_name(candidate) != null; ++i) {
        candidate = name + i;
    }
    return candidate;
}
