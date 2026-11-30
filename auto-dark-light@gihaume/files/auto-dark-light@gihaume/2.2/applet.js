const { IconApplet } = imports.ui.applet;
const Gettext = imports.gettext;
const { GLib } = imports.gi;
const Main = imports.ui.main;

const _MIN_CINNAMON_VERSION = "5.8";

function main(metadata, orientation, panel_height, instance_id) {
    const { uuid, name } = metadata;

    Gettext.bindtextdomain(uuid, GLib.get_user_data_dir() + "/locale");
    const _ = function (text) {
        return Gettext.dgettext(uuid, text);
    };

    const message = _(
        "Critical error: this applet requires Cinnamon %s or later.",
    ).format(_MIN_CINNAMON_VERSION);

    const applet = new IconApplet(orientation, panel_height, instance_id);
    applet.set_applet_icon_symbolic_name("on-error-symbolic");
    applet.set_applet_tooltip(message);
    Main.criticalNotify(name, message);

    applet.on_applet_clicked = function () {
        void Main.criticalNotify(name, message);
    };

    return applet;
}
