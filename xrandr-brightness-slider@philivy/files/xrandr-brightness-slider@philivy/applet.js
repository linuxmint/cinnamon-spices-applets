const Applet = imports.ui.applet;
const PopupMenu = imports.ui.popupMenu;
const GLib = imports.gi.GLib;
const Util = imports.misc.util;

class XrandrBrightnessApplet extends Applet.IconApplet {
    constructor(metadata, orientation, panel_height, instance_id) {
        super(orientation, panel_height, instance_id);

        this.set_applet_icon_symbolic_name("display-brightness-symbolic");
        this.set_applet_tooltip("Luminosité (xrandr)");

        this.menuManager = new PopupMenu.PopupMenuManager(this);
        this.menu = new Applet.AppletPopupMenu(this, orientation);
        this.menuManager.addMenu(this.menu);

        this._slider = new PopupMenu.PopupSliderMenuItem(1.0);
        this._slider.connect("value-changed", (slider, value) => {
            this._setBrightness(value);
        });
        this.menu.addMenuItem(this._slider);
    }

    _getConnectedOutputs() {
        let outputs = [];
        try {
            let [res, out] = GLib.spawn_command_line_sync("xrandr --query");
            if (res) {
                let lines = out.toString().split("\n");
                for (let line of lines) {
                    if (line.includes(" connected")) {
                        let parts = line.split(" ");
                        outputs.push(parts[0]);
                    }
                }
            }
        } catch (e) {
            global.logError(e);
        }
        return outputs;
    }

    _setBrightness(value) {
        let brightness = Math.max(0.2, Math.min(1.0, value));
        let outputs = this._getConnectedOutputs();

        for (let output of outputs) {
            Util.spawnCommandLine(`xrandr --output ${output} --brightness ${brightness.toFixed(2)}`);
        }
    }

    on_applet_clicked() {
        this.menu.toggle();
    }
}

function main(metadata, orientation, panel_height, instance_id) {
    return new XrandrBrightnessApplet(metadata, orientation, panel_height, instance_id);
}
