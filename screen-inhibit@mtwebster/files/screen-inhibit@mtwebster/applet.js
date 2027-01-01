const Applet = imports.ui.applet;
const Lang = imports.lang;
const Util = imports.misc.util;
const Main = imports.ui.main;
const GLib = imports.gi.GLib;
const Gio = imports.gi.Gio;
const Settings = imports.ui.settings;
const { PopupSwitchMenuItem, PopupSeparatorMenuItem } = imports.ui.popupMenu;
const Extension = imports.ui.extension;

function _require(relPath) {
  if (Extension.getCurrentExtension) {
    var Me = Extension.getCurrentExtension();
    return Me.imports[relPath];
  } else {
    return require(relPath);
  }
}

var {find_program_in_path} = _require("./lib/findProgramInPath");
var Paths = {"cinnamon-screensaver-command": null};

var {
  timeout_add_seconds,
  setInterval,
  clearInterval,
  source_exists,
  source_remove,
  remove_all_sources
} = _require("./lib/mainloopTools");

const UUID = 'screen-inhibit@mtwebster';
const Gettext = imports.gettext;
const HOME_DIR = GLib.get_home_dir();
const USER_DATA_DIR = GLib.get_user_data_dir();
const APPLET_DIR = USER_DATA_DIR + "/cinnamon/applets/" + UUID;
const ICONS_DIR = APPLET_DIR + "/icons";

Gettext.bindtextdomain(UUID, USER_DATA_DIR + "/locale");

function _(str) {
  return Gettext.dgettext(UUID, str);
}

const INHIBIT_TT = _("Currently preventing screensaver");
const ALLOW_TT = _("Currently allowing screensaver");

const SessionManagerIface = '\
<node> \
    <interface name="org.gnome.SessionManager"> \
        <method name="Logout"> \
            <arg type="u" direction="in" /> \
        </method> \
        <method name="Shutdown" /> \
        <method name="CanShutdown"> \
            <arg type="b" direction="out" /> \
        </method> \
        <method name="Inhibit"> \
            <arg type="s" direction="in" /> \
            <arg type="u" direction="in" /> \
            <arg type="s" direction="in" /> \
            <arg type="u" direction="in" /> \
            <arg type="u" direction="out" /> \
        </method> \
        <method name="Uninhibit"> \
            <arg type="u" direction="in" /> \
        </method> \
    </interface> \
</node>';

var SessionManagerProxy = Gio.DBusProxy.makeProxyWrapper(SessionManagerIface);
function SessionManager(initCallback, cancellable) {
    return new SessionManagerProxy(Gio.DBus.session, 'org.gnome.SessionManager', '/org/gnome/SessionManager', initCallback, cancellable);
}

const versionCompare = (left, right) => {
    if (typeof left + typeof right != "stringstring")
        return false;

    let a = left.split(".");
    let b = right.split(".");
    let len = Math.min(a.length, b.length);

    for (let i = 0; i < len; i++) {
        let l = parseInt(a[i], 10);
        let r = parseInt(b[i], 10);
        if (isNaN(l) || isNaN(r))
            return false;
        if (l > r) {
            return 1;
        } else if (l < r) {
            return -1;
        }
    }

    return 0;
};

//~ const Cin_6dot4_or_more = versionCompare(GLib.getenv('CINNAMON_VERSION'), "6.4") >= 0;

const POWER_SCHEMA = "org.cinnamon.settings-daemon.plugins.power";
const POWER_SLEEP_DISPLAY_AC_KEY = "sleep-display-ac";
const POWER_SLEEP_INACTIVE_AC_TIMEOUT_KEY = "sleep-inactive-ac-timeout";

const SCREENSAVER_SCHEMA = "org.cinnamon.desktop.session";
const SCREENSAVER_IDLE_DELAY_KEY = "idle-delay";

//~ var POWER_SCHEMA2 = "org.cinnamon.settings-daemon.plugins.power";
//~ if (Cin_6dot4_or_more)
    //~ POWER_SCHEMA2 = "org.cinnamon.desktop.session";

//~ var SLEEP_DISPLAY_AC_KEY = "sleep-display-ac";
//~ if (Cin_6dot4_or_more)
    //~ SLEEP_DISPLAY_AC_KEY = "idle-delay";


var SCREENSAVER_COMMAND = () => { return Paths["cinnamon-screensaver-command"] };

class ScreenSaverInhibitor extends Applet.IconApplet {
    constructor(metadata, orientation, panel_height, instance_id) {
        super(orientation, panel_height, instance_id);
        this.uuid = UUID;

        this.icon_path_on = false;
        this.icon_path_off = false;

        this.power_settings = new Gio.Settings({ schema_id: POWER_SCHEMA });
        this.screensaver_settings = new Gio.Settings({ schema_id: SCREENSAVER_SCHEMA });

        try {
            this.settings = new Settings.AppletSettings(this, this.uuid, instance_id);
            this.settings.bind( "off-icon",
                                "off_icon",
                                this.on_settings_changed);
            this.settings.bind( "on-icon",
                                "on_icon",
                                this.on_settings_changed);
            this.settings.bind( "keybinding",
                                "keybinding",
                                this.on_settings_changed);
            this.settings.bind( "inhibit-at-startup",
                                "inhibit_at_startup",
                                this.on_inhibit_at_startup_changed);
            this.settings.bind( "seconds-after-startup",
                                "seconds_after_startup",
                                null);
            this.settings.bind( "end-timechooser",
                                "end_time",
                                this.on_endtime_changed);
            this.settings.bind( "end-type",
                                "end_type",
                                this.on_endtime_changed);
            this.settings.bind( "locktype",
                                "locktype",
                                this.loop);
            this.settings.bind( "lockinterval",
                                "lockinterval",
                                this.loop);
            this.settings.bind( "old-sleep-display-ac",
                                "old_sleep_display_ac");
            this.settings.bind( "old-sleep-inactive-ac-timeout",
                                "old_sleep_inactive_ac_timeout");
            this.settings.bind( "starting-time-in-minutes",
                                "starting_time_in_minutes");
            this.settings.bind( "old-idle-delay",
                                "old_idle_delay");
        } catch (e) {
            this.settings = null;
            this.off_icon = "screen-inhibit-symbolic";
            this.on_icon =  "screen-inhibit-active-symbolic";
            this.keybinding = null;
            this.icon_path_on = false;
            this.icon_path_off = false;
            this.locktype = "normal";
            this.lockinterval = 5;
            this.old_sleep_display_ac = this.sleep_display_ac;
            this.old_sleep_inactive_ac_timeout = this.sleep_inactive_ac_timeout;
            this.old_idle_delay = this.idle_delay;
        }

        try {
            this.set_applet_icon_symbolic_name(this.off_icon);
            this.set_applet_tooltip(ALLOW_TT);

            this._inhibit = undefined;
            this.inhibited = false;
            this._inhibitPending = false;
            this._removed = false;
            // Keep a recovery journal separate from the applet preferences.
            this._recoveryPath = GLib.build_filenamev([
                GLib.get_user_config_dir(), "cinnamon", "spices", UUID, UUID + "-restore.json"
            ]);

            //~ SessionManager(Lang.bind(this, function(obj, err) {
                //~ this._sessionProxy = obj;
            //~ }));
            SessionManager((obj, err) => {
                if (err) {
                    global.logError(err);
                    return;
                }
                this._sessionProxy = obj;
            });
        } catch (e) {
            global.logError(e);
        }

        this.screen_menu_item = new Applet.MenuItem(_("Screensaver settings"), 'system-run-symbolic',
                                                    () => { this._screen_menu() });
        this._applet_context_menu.addMenuItem(this.screen_menu_item);

        this.power_menu_item = new Applet.MenuItem(_("Power settings"), 'system-run-symbolic',
                                                    () => { this._power_menu() });
        this._applet_context_menu.addMenuItem(this.power_menu_item);

        this.startup_menu_item = new PopupSwitchMenuItem(_("Inhibit screensaver at startup"),
            this.inhibit_at_startup, null);
        this.startup_menu_item.connect("toggled", () => {
          this.inhibit_at_startup = !this.inhibit_at_startup;
        });
        this._applet_context_menu.addMenuItem(new PopupSeparatorMenuItem());
        this._applet_context_menu.addMenuItem(this.startup_menu_item);

        if (this.settings) {
            this.on_settings_changed();
        }

        this.loopId = null;
        this.loop();
    }

    loop() {
        if (source_exists(this.loopId)) {
            //~ Mainloop.source_remove(this.loopId);
            source_remove(this.loopId);
            this.loopId = null;
        }

        if (this.inhibited) {
            if (!this.is_end_time()) {
                switch (this.locktype) {
                    case "normal":
                        this.lockinterval = 1;
                        break;
                    case "aggressive1":
                        if (SCREENSAVER_COMMAND() != null)
                            Util.spawnCommandLineAsync(SCREENSAVER_COMMAND()+" -d");
                        break;
                    case "aggressive2":
                        if (SCREENSAVER_COMMAND() != null)
                            Util.spawnCommandLineAsync(SCREENSAVER_COMMAND()+" -e");
                }
            } else {
                this.starting_time_in_minutes = 0;
                this.end_type = 0;
                this.on_applet_clicked()
            }
        }

        //~ this.loopId = Mainloop.timeout_add(this.lockinterval * 60000, this.loop.bind(this));
        this.loopId = timeout_add_seconds(this.lockinterval * 60, this.loop.bind(this));
    }

    is_end_time() {
        if (this.end_type === 0)
            return false;
        const date = new Date;
        const hour = date.getHours();
        const minute = date.getMinutes();
        if (this.end_type === 2 && (hour*60+minute >= this.end_time.h*60+this.end_time.m))
            return true;
        if (this.end_type === 1 && (hour*60+minute - this.starting_time_in_minutes <= this.end_time.h*60+this.end_time.m))
            return true;
        return false;
    }

    on_endtime_changed() {
        const date = new Date;
        const hour = date.getHours();
        const minute = date.getMinutes();

        this.starting_time_in_minutes = hour*60+minute;
    }

    on_inhibit_at_startup_changed() {
        this.startup_menu_item._switch.setToggleState(this.inhibit_at_startup);
    }

    on_settings_changed() {
        if (this.keybinding != null)
            Main.keybindingManager.addHotKey(this.uuid, this.keybinding, () => { this.on_applet_clicked() });

        let on_file = Gio.file_new_for_path(this.on_icon);
        let off_file = Gio.file_new_for_path(this.off_icon);

        this.icon_path_on = on_file.query_exists(null);
        this.icon_path_off = off_file.query_exists(null);

        this.update_icon();
    }

    _screen_menu() {
        Util.spawn(['cinnamon-settings', 'screensaver']);
    }

    _power_menu() {
        Util.spawn(['cinnamon-settings', 'power']);
    }

    _saveRecovery() {
        // Preserve zero as well: it may be the user's actual preference.
        const snapshot = {
            sleep_display_ac: this.sleep_display_ac,
            sleep_inactive_ac_timeout: this.sleep_inactive_ac_timeout,
            idle_delay: this.idle_delay
        };
        if (GLib.file_test(this._recoveryPath, GLib.FileTest.EXISTS))
            throw new Error("An inhibition recovery journal already exists");
        if (!GLib.file_set_contents(this._recoveryPath, JSON.stringify(snapshot)))
            throw new Error("Unable to save inhibition recovery journal");
    }

    _restoreRecovery() {
        if (!GLib.file_test(this._recoveryPath, GLib.FileTest.EXISTS))
            return true;
        try {
            const [ok, bytes] = GLib.file_get_contents(this._recoveryPath);
            if (!ok)
                throw new Error("Unable to read inhibition recovery journal");
            const snapshot = JSON.parse(imports.byteArray.toString(bytes));
            const keys = ["sleep_display_ac", "sleep_inactive_ac_timeout", "idle_delay"];
            // Validate the entire journal before changing any setting.
            for (const key of keys) {
                if (!Number.isInteger(snapshot[key]) || snapshot[key] < 0 ||
                    snapshot[key] > 2147483647)
                    throw new Error("Invalid inhibition recovery journal");
            }
            for (const key of keys) {
                // Do not overwrite a nonzero value changed by the user meanwhile.
                if (this[key] === 0) {
                    this[key] = snapshot[key];
                    if (this[key] !== snapshot[key])
                        throw new Error("Unable to restore " + key);
                }
            }
            // Flush persistent GSettings writes before deleting the journal.
            Gio.Settings.sync();
            if (!Gio.file_new_for_path(this._recoveryPath).delete(null))
                throw new Error("Unable to delete inhibition recovery journal");
            return true;
        } catch (e) {
            global.logError(e);
            return false;
        }
    }

    _releaseCookie(cookie) {
        try {
            this._sessionProxy.UninhibitRemote(cookie, (result, error) => {
                if (error)
                    global.logError(error);
            });
        } catch (e) {
            global.logError(e);
        }
    }

    _startInhibit() {
        if (this._removed || this.inhibited || this._inhibitPending ||
            !this._sessionProxy)
            return;
        if (!this._restoreRecovery())
            return;

        this._inhibitPending = true;
        try {
            this._sessionProxy.InhibitRemote(
                "inhibitor-screen-inhibit@mtwebster",
                0,
                "inhibit mode",
                9,
                (result, error) => {
                    this._inhibitPending = false;
                    if (error || !result || !Number.isInteger(result[0])) {
                        global.logError(error || new Error("Invalid inhibition cookie"));
                        return;
                    }
                    const cookie = result[0];
                    // Removal may have occurred while the D-Bus request was pending.
                    if (this._removed) {
                        this._releaseCookie(cookie);
                        return;
                    }
                    let saved = false;
                    try {
                        this._saveRecovery();
                        saved = true;

                        this.sleep_display_ac = 0;
                        this.sleep_inactive_ac_timeout = 0;
                        this.idle_delay = 0;
                        if (this.sleep_display_ac !== 0 ||
                            this.sleep_inactive_ac_timeout !== 0 ||
                            this.idle_delay !== 0)
                            throw new Error("Unable to disable all idle settings");
                        Gio.Settings.sync();
                    } catch (e) {
                        global.logError(e);
                        if (saved)
                            this._restoreRecovery();
                        this._releaseCookie(cookie);
                        return;
                    }
                    this._inhibit = cookie;
                    this.inhibited = true;
                    this.set_applet_tooltip(INHIBIT_TT);
                    this.update_icon();
                    if (SCREENSAVER_COMMAND() != null)
                        Util.spawnCommandLineAsync(SCREENSAVER_COMMAND()+" -e");
                }
            );
        } catch (e) {
            this._inhibitPending = false;
            global.logError(e);
        }
    }

    _stopInhibit() {
        // If a setting cannot be restored, keep the journal for a retry.
        if (!this._restoreRecovery())
            return false;
        if (this._inhibit !== undefined)
            this._releaseCookie(this._inhibit);
        this._inhibit = undefined;
        this.inhibited = false;
        this.set_applet_tooltip(ALLOW_TT);
        this.update_icon();
        if (SCREENSAVER_COMMAND() != null)
            Util.spawnCommandLineAsync(SCREENSAVER_COMMAND()+" -a; "+SCREENSAVER_COMMAND()+" -d");
        return true;
    }

    on_applet_clicked(event) {
        if (this._removed || this._inhibitPending)
            return;
        if (this.inhibited)
            this._stopInhibit();
        else
            this._startInhibit();
    }

    update_icon() {
        if (this.inhibited) {
            if (this.icon_path_on) {
                this.set_applet_icon_path(this.on_icon)
            } else {
                if (this.on_icon.indexOf("symbolic") > -1)
                    this.set_applet_icon_symbolic_name(this.on_icon)
                else
                    this.set_applet_icon_name(this.on_icon)
            }
        } else {
            if (this.icon_path_off) {
                this.set_applet_icon_path(this.off_icon)
            } else {
                if (this.off_icon.indexOf("symbolic") > -1)
                    this.set_applet_icon_symbolic_name(this.off_icon)
                else
                    this.set_applet_icon_name(this.off_icon)
            }
        }
    }

    inhibit_screensaver() {
        this._startInhibit();
    }

    on_applet_added_to_panel() {
        // A previous session may have ended while inhibition was active.
        // Recover first, even when automatic inhibition is enabled.
        if (!this._restoreRecovery())
            return;

        if (this.inhibit_at_startup && !this.inhibited) {
            let id = setInterval ( () => {
                if (this._sessionProxy) { // Ensures that this._sessionProxy is defined.
                    clearInterval(id);
                    if (!this.inhibited)
                        this.on_applet_clicked();
                }
            }, (this.seconds_after_startup === 0) ? 300 : 1000 * this.seconds_after_startup);
        }
    }

    on_applet_removed_from_panel() {
        this._removed = true;
        if (this.inhibited && !this._stopInhibit()) {
            // The recovery journal remains available on the next startup.
            if (this._inhibit !== undefined)
                this._releaseCookie(this._inhibit);
        }
        if (source_exists(this.loopId)) {
            //~ Mainloop.source_remove(this.loopId);
            source_remove(this.loopId);
            this.loopId = null;
        }
        remove_all_sources();
    }

    reset_to_default_icons() {
        this.off_icon = ICONS_DIR + "/screen-inhibit-symbolic.svg";
        this.on_icon = ICONS_DIR + "/screen-inhibit-active-symbolic.svg";
        this.on_settings_changed();
    }

    get sleep_display_ac() {
        //~ return Math.abs(this.power_settings.get_value(POWER_SLEEP_DISPLAY_AC_KEY));
        var ret;
        try {
            ret = this.power_settings.get_int(POWER_SLEEP_DISPLAY_AC_KEY);
        } catch(e) {
            ret = this.power_settings.get_uint(POWER_SLEEP_DISPLAY_AC_KEY);
        }
        return ret;
    }

    set sleep_display_ac(value) {
        //~ this.power_settings.set_value(POWER_SLEEP_DISPLAY_AC_KEY, Math.abs(value));
        try {
            this.power_settings.set_int(POWER_SLEEP_DISPLAY_AC_KEY, Math.abs(value));
        } catch(e) {
            this.power_settings.set_uint(POWER_SLEEP_DISPLAY_AC_KEY, Math.abs(value));
        }
    }

    get sleep_inactive_ac_timeout() {
        return this.power_settings.get_int(POWER_SLEEP_INACTIVE_AC_TIMEOUT_KEY);
    }

    set sleep_inactive_ac_timeout(value) {
        this.power_settings.set_int(POWER_SLEEP_INACTIVE_AC_TIMEOUT_KEY, Math.abs(value));
    }

    get idle_delay() {
        var ret;
        try {
            ret = this.screensaver_settings.get_uint(SCREENSAVER_IDLE_DELAY_KEY);
        } catch(e) {
            ret = this.screensaver_settings.get_int(SCREENSAVER_IDLE_DELAY_KEY);
        }
        return ret;
    }

    set idle_delay(value) {
        try {
            this.screensaver_settings.set_uint(SCREENSAVER_IDLE_DELAY_KEY, Math.abs(value));
        } catch(e) {
            this.screensaver_settings.set_int(SCREENSAVER_IDLE_DELAY_KEY, Math.abs(value));
        }
    }
};

var populate_Paths = async function() {
  for (let program of Object.keys(Paths)) {
    await find_program_in_path(`${program}`)
    .then((result) => {Paths[`${program}`] = result})
    .catch(e => {global.log("find_program_in_path() error: " + e)});
  }
};

function main(metadata, orientation, panel_height, instance_id) {
    populate_Paths()
    .then( () => {
      //~ global.log("Paths:" + JSON.stringify(Paths, null, 2));
    } )
    .catch( e => {global.log("populate_Paths() error: " + e)} );
    return new ScreenSaverInhibitor(metadata, orientation, panel_height, instance_id);
}
