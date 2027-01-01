const Applet = imports.ui.applet;
const GLib = imports.gi.GLib;
const Gtk = imports.gi.Gtk;
const Lang = imports.lang;
const Mainloop = imports.mainloop;
const PopupMenu = imports.ui.popupMenu;
const St = imports.gi.St;
const Settings = imports.ui.settings;
const Util = imports.misc.util;
const Gettext = imports.gettext;
const Main = imports.ui.main;
const UUID = "bash-sensors@pkkk";

Gettext.bindtextdomain(UUID, GLib.get_home_dir() + "/.local/share/locale")

function _(str) {
    return Gettext.dgettext(UUID, str);
}

function MyApplet(metadata, orientation, panelHeight, instance_id) {
    this._init(metadata, orientation, panelHeight, instance_id);
};

MyApplet.prototype = {
    __proto__: Applet.TextIconApplet.prototype,

    _init: function (metadata, orientation, panelHeight, instance_id) {
        Applet.TextIconApplet.prototype._init.call(this, orientation, panelHeight, instance_id);

        try {
            this.path = metadata.path;
            this.settings = new Settings.AppletSettings(this, UUID, instance_id);

            this.menuManager = new PopupMenu.PopupMenuManager(this);
            this.menu = new Applet.AppletPopupMenu(this, orientation);
            let section = new PopupMenu.PopupMenuSection('PopupMenuSection');
            let item = new PopupMenu.PopupMenuItem('');
            this.menuLabel = new St.Label({text: '<init>'});

            this.bind_settings();

            this.wait_for_clicked_cmd = false;
            this.wait_for_label_cmd = [false, false];
            this.wait_for_icon_cmd = false;
            this.wait_for_tooltip_cmd = false;
            this.wait_for_startup_cmd = false;
            this.labels = ['', '',]

            if (this.startupScript && this.startupScript.trim()) {
                this.wait_for_startup_cmd = true;
                Util.spawnCommandLineAsyncIO('', this.update_started.bind(this), { argv:  [this.shell, '-c', this.startupScript] });
            }

            this.autoupdate();

            item.addActor(this.menuLabel);
            section.addMenuItem(item);

            this.menu.addMenuItem(section);
            this.menuManager.addMenu(this.menu);

            this.initialized = true;
        }
        catch (e) {
            global.logError(e);
        }
    },

    on_applet_clicked: function (event) {
        if (!this.menu.isOpen) {
            if(this.menu.setCustomStyleClass) {
                this.menu.setCustomStyleClass("click");
            }
            else if(this.menu.actor.add_style_class_name) {
                this.menu.actor.add_style_class_name("click");
            }
            if (!this.wait_for_clicked_cmd) {
                this.wait_for_clicked_cmd = true;
            let cmd = (this.menuScript && this.menuScript.trim()) ? this.menuScript : this.script1;
                Util.spawnCommandLineAsyncIO('', this.update_clicked.bind(this), { argv:  [this.shell, '-c', cmd] });
            } else {
                this.menuLabel.set_text(_("Error: Still waiting for command to finish!"));
            }
        }

        this.update();
    },

    update_clicked: function (cmd_output, cmd_error, cmd_exit_code) {
        if(cmd_exit_code != 0) {
            global.logError("[bash-sensors@pkkk]: update_clicked: command failed with error:\n" + cmd_error);
        } else {
            if (this.menuScriptDisplay) {
                Main.notify(this.title, cmd_output.toString().trimRight());
            }
        }
        this.wait_for_clicked_cmd = false;
        this.update();
    },

    update_cmd1: function (cmd_output, cmd_error, cmd_exit_code) {
        if(cmd_exit_code != 0) {
            global.logError("[bash-sensors@pkkk]: update_cmd1: command failed with error:\n" + cmd_error);
            this.labels[0] = "Error!";
        } else {
            this.labels[0] = cmd_output.toString().replace(/\n/g, "").substring(0, 50).trimRight();
        }
        if (this.script2 && this.script2.trim() && this.enableScript2) {
            this.set_applet_label(this.labels.join('\n'));
        } else {
            this.set_applet_label(this.labels[0].replace(/\f/g, "\n"));
        }
        this.wait_for_label_cmd[0] = false;
    },

    update_cmd2: function (cmd_output, cmd_error, cmd_exit_code) {
        if(cmd_exit_code != 0) {
            global.logError("[bash-sensors@pkkk]: update_cmd2: command failed with error:\n" + cmd_error);
            this.labels[1] = "Error!";
        } else {
            this.labels[1] = cmd_output.toString().replace(/\n/g, "").substring(0, 50).trimRight();
        }
        this.set_applet_label(this.labels.join('\n'));
        this.wait_for_label_cmd[1] = false;
    },

    update_icon: function (cmd_output, cmd_error, cmd_exit_code) {
        let icon = undefined;
        if(cmd_exit_code != 0) {
            global.logError("[bash-sensors@pkkk]: update_icon: command failed with error:\n" + cmd_error);
        } else {
            icon = cmd_output.toString().trim();
        }
        if (icon) {
            // from placesCenter@scollins
            if (Gtk.IconTheme.get_default().has_icon(icon)) {
                if (icon.search("-symbolic") != -1) {
                    this.set_applet_icon_symbolic_name(icon);
                } else {
                    this.set_applet_icon_name(icon);
                }
            } else {
                this.set_applet_icon_path(icon);
            }
        } else {
            this.hide_applet_icon();
        }
        this.wait_for_icon_cmd = false;
    },

    update_tooltip: function (cmd_output, cmd_error, cmd_exit_code) {
        if(cmd_exit_code != 0) {
            global.logError("[bash-sensors@pkkk]: update_tooltip: command failed with error:\n" + cmd_error);
        } else {
            this.set_applet_tooltip(cmd_output.toString().trim());
        }
        this.wait_for_tooltip_cmd = false;
    },

    update_text_color: function (cmd_output, cmd_error, cmd_exit_code) {
        if(cmd_exit_code != 0) {
            global.logError("[bash-sensors@pkkk]: update_text_color: command failed with error:\n" + cmd_error);
            this.textColor = "white";
        } else {
            this.textColor = cmd_output.toString().trim();
        }
        this.apply_colors();
    },

    update_icon_color: function (cmd_output, cmd_error, cmd_exit_code) {
        if(cmd_exit_code != 0) {
            global.logError("[bash-sensors@pkkk]: update_icon_color: command failed with error:\n" + cmd_error);
            this.iconColor = "white";
        } else {
            this.iconColor = cmd_output.toString().trim();
        }
        this.apply_colors();
    },

    update_background_color: function (cmd_output, cmd_error, cmd_exit_code) {
        if(cmd_exit_code != 0) {
            global.logError("[bash-sensors@pkkk]: update_background_color: command failed with error:\n" + cmd_error);
            this.backgroundColor = "transparent";
        } else {
            this.backgroundColor = cmd_output.toString().trim();
        }
        this.apply_colors();
    },

    apply_colors: function () {
        this.asyncColorUpdates--;
        if (this.asyncColorUpdates) return;

        let backgroundColorString = this.backgroundColor ? `background-color: ${this.backgroundColor};` : '';

        this.actor.set_style(`color: ${this.iconColor || "white"}; ${backgroundColorString}`);
        this.actor.get_label_actor().set_style(`color: ${this.textColor || "white"};`);
    },

    update_started: function (cmd_output, cmd_error, cmd_exit_code) {
        if(cmd_exit_code != 0) {
            global.logError("[bash-sensors@pkkk]: update_started: command failed with error:\n" + cmd_error);
        }
        this.wait_for_startup_cmd = false;
        this.update();
    },

    update: function () {
        if (this.customColors) {
            this.asyncColorUpdates = 3;

            if (this.dynamicTextColor) {
                Util.spawnCommandLineAsyncIO('', this.update_text_color.bind(this), { argv:  [this.shell, '-c', this.textColorScript] });
            } else {
                this.update_text_color(this.textColorScript, null, 0);
            }
            if (this.dynamicIconColor) {
                Util.spawnCommandLineAsyncIO('', this.update_icon_color.bind(this), { argv:  [this.shell, '-c', this.iconColorScript] });
            } else {
                this.update_icon_color(this.iconColorScript, null, 0);
            }
            if (this.dynamicBackgroundColor) {
                Util.spawnCommandLineAsyncIO('', this.update_background_color.bind(this), { argv:  [this.shell, '-c', this.backgroundColorScript] });
            } else {
                this.update_background_color(this.backgroundColorScript, null, 0);
            }
        } else {
            this.actor.set_style("");
            this.actor.get_label_actor().set_style("");
        }

        if (this.dynamicTooltip) {
            if (!this.wait_for_tooltip_cmd) {
                this.wait_for_tooltip_cmd = true;
            let cmd = (this.tooltipScript && this.tooltipScript.trim()) ? this.tooltipScript : this.script1;
                Util.spawnCommandLineAsyncIO('', this.update_tooltip.bind(this), { argv:  [this.shell, '-c', cmd] });
            }
        } else {
            this.set_applet_tooltip(this.tooltipScript.trim());
        }

        if (this.monospace && !this.actor.has_style_class_name('monospace')) {
          this.actor.add_style_class_name('monospace');
        } else if (!this.monospace && this.actor.has_style_class_name('monospace')) {
          this.actor.remove_style_class_name('monospace');
        }

        if (this.script1 && this.script1.trim() && !this.wait_for_label_cmd[0]) {
            this.wait_for_label_cmd[0] = true;
            Util.spawnCommandLineAsyncIO('', this.update_cmd1.bind(this), { argv:  [this.shell, '-c', this.script1] });
        }

        if (this.script2 && this.script2.trim() && this.enableScript2 && !this.wait_for_label_cmd[1]) {
            this.wait_for_label_cmd[1] = true;
            Util.spawnCommandLineAsyncIO('', this.update_cmd2.bind(this), { argv:  [this.shell, '-c', this.script2] });
        }

        if (this.iconScript && this.iconScript.trim()) {
            if (this.dynamicIcon) {
                if (!this.wait_for_icon_cmd) {
                    this.wait_for_icon_cmd = true;
                    Util.spawnCommandLineAsyncIO('', this.update_icon.bind(this), { argv:  [this.shell, '-c', this.iconScript] });
                }
            } else {
                this.set_applet_icon_path(this.iconScript);
            }
        } else {
            this.hide_applet_icon();
        }
    },

    autoupdate: function () {
        // Wait for startup command to finish
        if (!this.wait_for_startup_cmd) {
            this.update();
        }

        if (this.refreshInterval && !this.interval) {
            this.interval = Util.setInterval(() => {
                this.autoupdate();
            }, this.refreshInterval * 1000);
        }
    },

    on_applet_removed_from_panel: function () {
        Util.clearInterval(this.interval);
        this.settings.finalize();
    },

    refresh_settings: function () {
        for (let setting of Object.keys(this).filter(x => x.startsWith("_setting_"))) {
            this[setting.substring(9)] = this[setting];
        }

        if (this.initialized) {
            Util.clearInterval(this.interval);
            this.interval = null;

            this.autoupdate();
        }
    },

    bind_settings: function () {
        for (let str of ["title", "refreshInterval", "shell",
                         "script1", "enableScript2", "script2",
                         "monospace",
                         "dynamicIcon", "iconScript",
                         "dynamicTooltip", "tooltipScript",
                         "customColors",
                         "dynamicTextColor", "textColorScript",
                         "dynamicIconColor", "iconColorScript",
                         "dynamicBackgroundColor", "backgroundColorScript",
                         "menuScript", "menuScriptDisplay",
                         "startupScript"]) {
            this.settings.bind(str, `_setting_${str}`, null, null);
        }

        this.refresh_settings();
    }
};

function main(metadata, orientation, panelHeight, instance_id) {
    let myApplet = new MyApplet(metadata, orientation, panelHeight, instance_id);
    return myApplet;
}
