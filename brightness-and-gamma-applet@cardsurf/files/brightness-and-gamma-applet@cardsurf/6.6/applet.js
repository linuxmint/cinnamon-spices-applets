/**
  ____       _       _     _
 |  _ \     (_)     | |   | |
 | |_) |_ __ _  __ _| |__ | |_ _ __   ___  ___ ___
 |  _ <| '__| |/ _` | '_ \| __| '_ \ / _ \/ __/ __|
 | |_) | |  | | (_| | | | | |_| | | |  __/\__ \__ \
 |____/|_|  |_|\__, |_| |_|\__|_| |_|\___||___/___/
      | |       __/ |
   ___| |_ ___ |___/
  / _ \ __/ __|
 |  __/ || (__ _ _ _
  \___|\__\___(_|_|_)

*/

const Applet = imports.ui.applet;
const ModalDialog = imports.ui.modalDialog;
const St = imports.gi.St;
const Clutter = imports.gi.Clutter;
const Settings = imports.ui.settings;
const GLib = imports.gi.GLib;
const Gio = imports.gi.Gio;
const { Display } = imports.gi.Gdk;
const Main = imports.ui.main;
const Meta = imports.gi.Meta;
const Gettext = imports.gettext;
const PopupMenu = imports.ui.popupMenu;
const Util = imports.misc.util;
const windowTracker = imports.gi.Cinnamon.WindowTracker.get_default();
const ByteArray = imports.byteArray;
const ThemeManager = imports.ui.themeManager;
const Extension = imports.ui.extension;
function _require(relPath) {
    if (Extension.getCurrentExtension) {
        var Me = Extension.getCurrentExtension();
        return Me.imports[relPath];
    } else {
        return require(relPath);
    }
}

const uuid = "brightness-and-gamma-applet@cardsurf";

var { find_program_in_path } = _require('./lib/findProgramInPath');
var SunCalc = _require('./lib/cxSuncalc');
var AppletGui = _require('./lib/appletGui');
var AppletConstants = _require('./lib/appletConstants');
var Values = _require('./lib/values');
var TempValues = _require('./lib/tempValues');
var {
  timeout_add_seconds,
  setTimeout,
  clearTimeout,
  remove_all_sources
} = _require('./lib/mainloopTools');

const MinXrandrVersion = 1.4;
const MinRandrVersion = 1.2;

const SCRIPT_NUMBER_OF_MONITORS = GLib.get_user_data_dir() + "/cinnamon/applets/" + uuid + "/6.6/scripts/number-of-monitors.sh";
const SCRIPT_GEO = GLib.get_user_data_dir() + "/cinnamon/applets/" + uuid + "/6.6/scripts/geo.py";
const SCRIPT_DETECT_RESUME = GLib.get_user_data_dir() + "/cinnamon/applets/" + uuid + "/6.6/scripts/detect-resume.sh";

// Translation support
Gettext.bindtextdomain(uuid, GLib.get_user_data_dir() + "/locale")

function _(str) {
  return Gettext.dgettext(uuid, str);
}

const TR_BRIGHTNESS = _("Brightness");
const TR_RED = _("Red");
const TR_GREEN = _("Green");
const TR_BLUE = _("Blue");
const TR_SUNRISE = _("Sunrise");
const TR_SUNSET = _("Sunset");
const TR_TEMPERATURE = _("Temperature");
const TR_THEME = _("Theme");

let dummy = _("Standard values");
dummy = _("Day-time comfort");
dummy = _("Night-time comfort");
dummy = _("All values at maximum");

var MAX_TR_LENGTH = TR_TEMPERATURE.length;
for (let tr of [TR_BRIGHTNESS, TR_RED, TR_GREEN, TR_BLUE, TR_SUNRISE, TR_SUNSET, TR_THEME]) {
    if (tr.length > MAX_TR_LENGTH) MAX_TR_LENGTH = tr.length;
}

var Output = class Output {
    constructor(output_name, is_connected) {
        this.output_name = output_name;
        this.is_connected = is_connected;
    }
}

var BrightnessAndGamma = class BrightnessAndGamma extends Applet.IconApplet {
    constructor(metadata, orientation, panel_height, instance_id) {
        super(orientation, panel_height, instance_id);

        this.setAllowedLayout(Applet.AllowedLayout.BOTH);
        this.panel_orientation = orientation;
        this.applet_directory = this._get_applet_directory();
        this.is_running = true;

        this.themeManager = new ThemeManager.ThemeManager();

        this.suncalc = new SunCalc.sunCalc();

        this.baga_icon = "baga"; //"sun"; //"baga";
        this.set_applet_icon_name(this.baga_icon + "-on");
        this.settingsWindow = undefined;

        this.last_resume_date = "";
        this._last_period = "";

        this.isInFullscreenMode = false;


        this.last_values_string = "";
        this.last_values_string_temp = "";
        this.settings = new Settings.AppletSettings(this, metadata.uuid, instance_id);
        this.gsettings = Gio.Settings.new("org.cinnamon.settings-daemon.plugins.color");
        this._bind_settings();

        this.xsct_name = "xsct";
        this.xrandr_name = "xrandr";
        this.randr_name = "RandR";
        this.Paths = {};
        this.Paths[`${this.randr_name}`] = (this.paths_randr == "null") ? null : this.paths_randr;
        this.Paths[`${this.xrandr_name}`] = (this.paths_xrandr == "null") ? null : this.paths_xrandr;
        this.Paths[`${this.xsct_name}`] = (this.paths_xsct == "null") ? null : this.paths_xsct;
        this.populate_Paths().then(() => {
            this.paths_xrandr = "" + this.Paths[`${this.xrandr_name}`];
            this.paths_xsct = "" + this.Paths[`${this.xsct_name}`];
            this.paths_randr = "" + this.Paths[`${this.randr_name}`];
        }).catch(e => {global.log("populate_Paths() error: " + e)});

        this.on_gui_icon_changed();

        this._clipboard = St.Clipboard.get_default();

        this.bagaShortcuts = [];
        this.screen_outputs = {};
        this.menu_item_screen_position = 0;
        //~ this.menu_item_outputs_position = 1;
        this.menu_item_presets_position = 1; // 2;
        this.menu_item_configure_presets_position = 2 // 3;
        this.menu_item_reload_applet_position = 3 // 4;
        this.menu_item_toggle_applet_position = 4 // 5;
        this.menu_item_screen = null;
        this.menu_item_outputs = null;
        this.menu_sliders = null;
        this.file_schema = "file://";
        this.home_shortcut = "~";

        this.xrandr_regex = new RegExp(this.xrandr_name, "i");
        this.randr_regex = new RegExp(this.randr_name, "i");
        this.version_regex = new RegExp("[0-9]+[\.][0-9]+","i");
        this.screen_regex = new RegExp("screen.*:","i");
        this.number_regex = new RegExp("[0-9]+","");

        this.output_line_separator = " ";
        this.output_name_index = 0;
        this.output_status_index = 1;
        this.output_connected = "connected";
        this.output_disconnected = "disconnected";
        this.gamma_separator = ":";
        this.output_indexes_separator = "^";

        var defDisplay = Display.get_default();
        var defScreen = defDisplay.get_default_screen();
        this.defScreenName = String(defScreen.get_number());// defDisplay.get_name().split([":"])[1].trim();
        var nbOfMonitors = defDisplay.get_n_monitors();
        //~ this.defMonitor = defDisplay.get_monitor(defDisplay.get_name()).get_model();
        this.defMonitor = null;
        this._savedMonitor = null;
        this._monitorReady = false;
        this._monitorGeneration = 0;
        this._monitorValues = {};
        this._monitorMenuItems = {};
        // var defSeats = Util.getGObjectPropertyValues(defDisplay.list_seats());
        var defSeat = defDisplay.get_default_seat();
        //~ global.log("Default Screen Name: " + this.defScreenName);
        //~ global.log("Number of Monitors: " + nbOfMonitors);
        //~ global.log("Model of Monitor: " + this.defMonitor);
        //~ // global.log("List of Seats: " + JSON.stringify(defSeats, null, 2));
        //~ global.log("Default Seat: " + defSeat.get_display ().get_name());

        //~ this.default_screen_name = "";
        this.default_screen_name = "" + this.defScreenName;
        this.default_output_indexes = [];
        this.default_output_indexes.push("" + this.defMonitor);
        this.minimum_brightness = 10;
        this.maximum_brightness = 100;
        this.minimum_gamma = 10;
        this.maximum_gamma = 100;
        this.default_save_every = 60;


        this.screen_name = this.default_screen_name;
        this.output_indexes = this.default_output_indexes;
        this.brightness = this.maximum_brightness;
        this.gamma_red = this.maximum_gamma;
        this.gamma_green = this.maximum_gamma;
        this.gamma_blue = this.maximum_gamma;
        this.target_brightness = this.maximum_brightness;
        this.target_gamma_red = this.maximum_gamma;
        this.target_gamma_green = this.maximum_gamma;
        this.target_gamma_blue = this.maximum_gamma;
        this.target_temperature = 6500;
        this.save_every = this.default_save_every;
        this.update_scroll = true;
        this.scroll_step = 5;
        this.options_type = AppletConstants.OptionsType.ALL;
        this.apply_startup = true;
        this.apply_every = 0;
        this.apply_asynchronously = true;

        let _to = setTimeout(() => {
                clearTimeout(_to);
                this._init_dependencies_satisfied();
                this.sunrise_sunset();
            },
            1000
        );
    }

    on_geoip_button_clicked() {
        Util.spawnCommandLineAsyncIO(SCRIPT_GEO, (stdout, stderr, exitCode) => {
            if (exitCode == 0) {
                var [lat, lon] = stdout.trim().split(" ");
                this.geolat = "" + lat;
                this.geolon = "" + lon;
            }
        });
    }

    on_current_theme_as_day_button_pressed() {
        var old_theme_adjustable = this.theme_adjustable;
        this.theme_adjustable = false;
        var theme_name = this.get_current_theme_name();
        if (this.theme_exists(theme_name))
            this.theme_day = theme_name;
        else
            this.theme_day = "Mint-Y-Dark";
        let _idto = setTimeout( () => {
            clearTimeout(_idto);
            this.theme_adjustable = old_theme_adjustable;
        },
        0); // 0: next tick.
    }

    on_current_theme_as_night_button_pressed() {
        var old_theme_adjustable = this.theme_adjustable;
        this.theme_adjustable = false;
        var theme_name = this.get_current_theme_name();
        if (this.theme_exists(theme_name))
            this.theme_day = theme_name;
        else
            this.theme_day = "Mint-Y";
        this.theme_night = theme_name;
        let _idto = setTimeout( () => {
            clearTimeout(_idto);
            this.theme_adjustable = old_theme_adjustable;
        },
        0); // 0: next tick.
    }

    open_system_settings_themes() {
        Util.spawn_async(["cinnamon-settings", "themes", "-t", "1"]);
    }

    detect_resume() {
        if (this.resume_detect_method == null) return;
        if (this.last_resume_date == undefined) {
            this.last_resume_date = "";
            return
        }
        let method = this.resume_detect_method;
        if (method === "none")  return;
        Util.spawnCommandLineAsyncIO(SCRIPT_DETECT_RESUME + " " + method, (stdout, stderr, exitCode) => {
            if (exitCode == 0) {
                var _last_resume_date = "" + stdout;
                if (this.last_resume_date != _last_resume_date) {
                    this.last_resume_date = _last_resume_date;
                    this.on_preset_reload_button_clicked();
                }
            }
        });
    }

    sunrise_sunset() {
        var lat, lon;
        if (this.use_geoip_values) {
            lat = parseFloat(this.geolat);
            lon = parseFloat(this.geolon);
        } else {
            let schedule_mode = this.gsettings.get_string("night-light-schedule-mode");
            if (schedule_mode == "manual") {
                let _sunset = this.gsettings.get_value("night-light-schedule-from").unpack(); // type (d)
                let _sunrise = this.gsettings.get_value("night-light-schedule-to").unpack(); // type (d)
                this.sunrise = Math.round(_sunrise * 4)/4;
                this.sunset = Math.round(_sunset * 4)/4;
                return [this.sunrise, this.sunset];
            }
            [lat, lon] = this.gsettings.get_value("night-light-last-coordinates").unpack(); // type (dd)
            lat = lat.unpack(); // type (d)
            lon = lon.unpack(); // type (d)
        }

        if (  Math.round(lat) == 91 || Math.round(lon) == 181 ) {
          this.sunrise = 6;
          this.sunset = 20;
        } else {
          try {
            var times = this.suncalc.getTimes(new Date(), lat, lon);
            this.sunrise = parseInt(times.sunrise.getHours()) + parseInt(times.sunrise.getMinutes()) / 60;
            this.sunset = parseInt(times.sunset.getHours()) + parseInt(times.sunset.getMinutes()) / 60;
            //~ global.log("this.sunrise: " + this.sunrise + " - this.sunset: " + this.sunset);
          } catch(e) {
            global.logError("cxSuncalc library doesn't work!!! " + e);
            let _sunset = this.gsettings.get_value("night-light-schedule-from").unpack(); // type (d)
            let _sunrise = this.gsettings.get_value("night-light-schedule-to").unpack(); // type (d)
            this.sunrise = Math.round(_sunrise * 4)/4;
            this.sunset = Math.round(_sunset * 4)/4;
            return [this.sunrise, this.sunset];
          }
        }
        this.sunrise = Math.round(this.sunrise * 4)/4;
        this.sunset = Math.round(this.sunset * 4)/4;
        return [this.sunrise, this.sunset];
    }

    frac_to_h_m(fraction) {
        let hours = Math.trunc(fraction);
        let minutes = Math.trunc((fraction - hours) * 60);
        if (hours < 10)
            hours = "0" + hours.toString();
        else
            hours = hours.toString();
        if (minutes < 10)
            minutes = "0" + minutes.toString();
        else
            minutes = minutes.toString();
        return hours + ":" + minutes;
    }

    _get_applet_directory() {
        let directory = GLib.get_user_data_dir() + "/cinnamon/applets/" + uuid + "/";
        return directory;
    }

    _init_dependencies_satisfied() {
        let satisfied = this._check_dependencies();
        if(satisfied) {
            this._run_dependencies_satisfied();
        }
    }

    _check_dependencies() {
        return this._check_xrandr() && this._check_randr() && this._check_xsct();
    }

    _check_xrandr() {
        let xrandr_satisfied = this._xrandr_available();
        return xrandr_satisfied;
    }

    _xrandr_available() {
        return this.Paths[`${this.xrandr_name}`] != null;
    }

    _check_xsct() {
        if (this.gamma_or_temp != "temp") return true;
        let xsct_satisfied = this._xsct_available();
        if (!xsct_satisfied) {
            let dependencies = this._get_dependencies(this.xsct_name, "");
            this._show_dialog_dependencies(dependencies);
            return false;
        }
        return true;
    }

    _xsct_available() {
        if (this.gamma_or_temp != "temp") return true;
        return this.Paths[`${this.xsct_name}`] != null;
    }

    get_line_or_empty_string(lines, regex) {
        for(let line of lines) {
            if(regex.test(line)) {
                return line;
            }
        }
        return "";
    }

    _get_dependencies(dependency, min_version) {
        return ">= " + dependency + " " + min_version;
    }

    _show_dialog_dependencies(dependencies) {
        let dialog_message = uuid + "\n\n" + _("The following packages were not found:") + "\n\n" +
                             dependencies + "\n\n" + _("Please install the above packages to use the applet");
        let dialog = new ModalDialog.NotifyDialog(dialog_message);
        dialog.open();
    }

    _check_randr() {
        return this.Paths[`${this.randr_name}`] != null || this.Paths[`${this.xrandr_name}`] != null;
    }

    _run_dependencies_satisfied() {
        this._connect_signals();
        this._init_values();
        this._init_screen_outputs();
        this._init_screen_output();
        this._init_context_menu();
        this._update_at_startup();
        this._init_menu_sliders();
        this._init_gui();

        if (this.useScreenTemp)
            this._needed_updates();
        else
            this._refresh_monitor_controls();

        this.run();
    }

    _bind_settings() {
        for(let [property_name, callback] of [
                        ["paths_xsct", null],
                        ["paths_xrandr", null],
                        ["paths_randr", null],
                        ["xsct_is_present", null],
                        ["disable_nightmode", this._run_apply_values_running],
                        ["smooth_duration", null],
                        ["apply_startup", null],
                        ["apply_every", null],
                        ["all100OnFullscreen", null],
                        ["apply_changing_monitors", null],
                        ["save_every", null],
                        ["update_scroll", null],
                        ["scroll_step", null],
                        ["geolon", this.sunrise_sunset],
                        ["geolat", this.sunrise_sunset],
                        ["use_geoip_values", this.sunrise_sunset],
                        ["brightness_up_shortcut", this.on_shortcut_changed],
                        ["brightness_down_shortcut", this.on_shortcut_changed],
                        ["toggle_on_off_shortcut", this.on_shortcut_changed],
                        ["way_to_set_off", null],
                        ["minimum_brightness", this.on_brightness_range_changed],
                        ["maximum_brightness", this.on_brightness_range_changed],
                        ["screen_temp", null],
                        ["last_resume_date", null],
                        ["gamma_or_temp", this._check_xsct],
                        ["minimum_gamma", this.on_gamma_range_changed],
                        ["maximum_gamma", this.on_gamma_range_changed],
                        ["minimum_temp", this.on_temp_range_changed],
                        ["maximum_temp", this.on_temp_range_changed],
                        ["options_type", this.on_options_type_changed],
                        ["preset_list", this.on_preset_list_changed],
                        ["preset_list_temp", this.on_preset_list_changed],
                        ["preset_selected_keybind", null],
                        ["baga_icon", this.on_gui_icon_changed],
                        ["resume_detect_method", null],
                        ["show_shortcuts_in_menu", null],
                        ["last_values_string_temp", null],
                        ["last_values_string", null],
                        ["theme_adjustable", null],
                        ["theme_day_doesnt_exist", null],
                        ["theme_night_doesnt_exist", null],
                        ["theme_day", this.check_theme_day],
                        ["theme_night", this.check_theme_night]
                    ]) {
                this.settings.bind(property_name, property_name, callback, null);
                this.old_preset_list = this.preset_list;
                this.old_preset_list_temp = this.preset_list_temp;
        }
        if (this.theme_day.length === 0)
            this.on_current_theme_as_day_button_pressed();
        if (this.theme_night.length === 0)
            this.on_current_theme_as_night_button_pressed();
        if (this.geolat === "91.0" || this.geolon === "181.0")
            this.on_geoip_button_clicked();
        this.sunrise_sunset();
    }

    on_preset_list_changed() {
        this._translate_preset_names();
        this._init_menu_item_presets();
    }

    on_disable_nightmode_changed() {
        if (this.disable_nightmode) {
            let gsettings = Gio.Settings.new("org.cinnamon.settings-daemon.plugins.color");
            let nightmode_is_enabled = gsettings.get_boolean("night-light-enabled");
            if (nightmode_is_enabled)
                gsettings.set_boolean("night-light-enabled", false);
        }
    }

    on_brightness_range_changed() {
        let value = this.get_range_value(this.minimum_brightness, this.maximum_brightness, this.brightness);
        let outside = this.brightness != value;
        this.brightness = value;
        if (this.menu_sliders == null)
            this._init_menu_sliders();
        this.menu_sliders.update_items_brightness();
        this.update_brightness_active(outside);
    }

    get_range_value(min_value, max_value, value) {
        if(value < min_value) {
            return min_value;
        }
        if(value > max_value) {
            return max_value;
        }
        return value;
    }

    update_brightness_active(outside) {
        let active = this.is_brightness_active();
        if(active) {
            this.update_xrandr_outside(outside);
        }
    }

    is_brightness_active() {
        return this.options_type == AppletConstants.OptionsType.ALL ||
               this.options_type == AppletConstants.OptionsType.BRIGHTNESS;
    }

    update_xrandr_outside(outside) {
        if(outside) {
            this.update_xrandr();
        }
    }

    on_temp_range_changed() {
        let value = this.get_range_value(this.minimum_temp, this.maximum_temp, this.screen_temp);
        if (this.screen_temp != value) {
            this.screen_temp = value;
        }
    }

    on_gamma_range_changed() {
        let outside = false;
        outside = this.on_gamma_red_range_changed() || outside;
        outside = this.on_gamma_green_range_changed() || outside;
        outside = this.on_gamma_blue_range_changed() || outside;
        this.update_gamma_active(outside);
    }

    on_gamma_red_range_changed() {
        let value = this.get_range_value(this.minimum_gamma, this.maximum_gamma, this.gamma_red);
        let outside = this.gamma_red != value;
        this.gamma_red = value;
        if (this.menu_sliders == null)
            this._init_menu_sliders();
        this.menu_sliders.update_items_gamma_red();
        return outside;
    }

    on_gamma_green_range_changed() {
        let value = this.get_range_value(this.minimum_gamma, this.maximum_gamma, this.gamma_green);
        let outside = this.gamma_green != value;
        this.gamma_green = value;
        if (this.menu_sliders == null)
            this._init_menu_sliders();
        this.menu_sliders.update_items_gamma_green();
        return outside;
    }

    on_gamma_blue_range_changed() {
        let value = this.get_range_value(this.minimum_gamma, this.maximum_gamma, this.gamma_blue);
        let outside = this.gamma_blue != value;
        this.gamma_blue = value;
        if (this.menu_sliders == null)
            this._init_menu_sliders();
        this.menu_sliders.update_items_gamma_blue();
        return outside;
    }

    update_gamma_active(outside) {
        let active = this.is_gamma_active();
        if(active) {
            this.update_xrandr_outside(outside);
        }
    }

    is_gamma_active() {
        return this.options_type == AppletConstants.OptionsType.ALL ||
               this.options_type == AppletConstants.OptionsType.GAMMA;
    }

    on_options_type_changed() {
        this._init_menu_sliders();
        this.set_MAX_TR_LENGTH();
        this.update_tooltip();
    }

    set_MAX_TR_LENGTH() {
        var TR_MYTHEME = this.theme_day;
        if (this.theme_night.length > TR_MYTHEME.length)
            TR_MYTHEME = this.theme_night;
        if (this.options_type == 2) {
            MAX_TR_LENGTH = TR_RED.length;
            for (let tr of [TR_GREEN, TR_BLUE, TR_SUNRISE, TR_SUNSET, TR_TEMPERATURE, TR_THEME, TR_MYTHEME]) {
                if (tr.length > MAX_TR_LENGTH) MAX_TR_LENGTH = tr.length;
            }
        } else {
            MAX_TR_LENGTH = TR_BRIGHTNESS.length;
            for (let tr of [TR_RED, TR_GREEN, TR_BLUE, TR_SUNRISE, TR_SUNSET, TR_TEMPERATURE, TR_THEME, TR_MYTHEME]) {
                if (tr.length > MAX_TR_LENGTH) MAX_TR_LENGTH = tr.length;
            }
        }
        MAX_TR_LENGTH += 4;
    }

    on_gui_icon_changed() {
        this.set_gui_icon();
    }

    set_gui_icon() {
        if (this.baga_icon === "yaru")
            this.set_applet_icon_symbolic_name(this.baga_icon + "-on");
        else
            this.set_applet_icon_name(this.baga_icon + "-on");
        if (!this.is_running && this.way_to_set_off != null) {
            if (this.way_to_set_off === "nochange") {
                if (this.baga_icon === "yaru")
                    this.set_applet_icon_symbolic_name(this.baga_icon + "-off");
                else
                    this.set_applet_icon_name(this.baga_icon + "-off");
            } else {
                if (this.baga_icon === "yaru")
                    this.set_applet_icon_symbolic_name(this.baga_icon + "-full");
                else
                    this.set_applet_icon_name(this.baga_icon + "-full");
            }
        }
    }

    remove_file_schema(path) {
        path = path.replace(this.file_schema, "");
        return path;
    }

    replace_tilde_with_home_directory(path) {
        let home_directory = GLib.get_home_dir();
        path = path.replace(this.home_shortcut, home_directory);
        return path;
    }

    file_exists(path) {
        return GLib.file_test(path, GLib.FileTest.EXISTS);
    }

    _connect_signals() {
        try {
            this.actor.connect('scroll-event', (actor, event) => { this.on_mouse_scroll(actor, event) });
        }
        catch(e) {
            global.log("Error while connecting signals: " + e);
        }
    }

    on_mouse_scroll(actor, event) {
        if(this.update_scroll) {
            let direction = event.get_scroll_direction();
            if (direction === Clutter.ScrollDirection.UP) {
                this.increase_brightness_scroll();
            }
            else if (direction === Clutter.ScrollDirection.DOWN) {
                this.decrease_brightness_scroll();
            }
        }
    }

    update_brightness_scroll(value) {
        let _value = this.get_range_value(this.minimum_brightness, this.maximum_brightness, value);
        if(_value != this.brightness) {
            this.update_brightness(_value);
            if (this.menu_sliders == null)
                this._init_menu_sliders();
            this.menu_sliders.update_items_brightness();
        }
    }

    increase_brightness_scroll() {
        let value = this.brightness + this.scroll_step;
        this.update_brightness_scroll(value);
    }

    decrease_brightness_scroll() {
        let value = this.brightness - this.scroll_step;
        this.update_brightness_scroll(value);
    }

    toggle_on_off_applet() {
        if (this.is_running) {
            switch (this.way_to_set_off) {
                case "nochange":
                    this.is_running = false;
                    this.set_applet_icon_name(this.baga_icon + "-off");
                    if (this.useScreenTemp)
                        this.update_xsct();
                    else
                        this.update_xrandr();
                    break;
                case "all100":
                    this.is_running = false;
                    this.set_applet_icon_name(this.baga_icon + "-full");
                    this.brightness = 100;
                    if (this.useScreenTemp) {
                        this.screen_temp = 6500;
                        this.update_xsct();
                    } else {
                        this.gamma_red = 100;
                        this.gamma_green = 100;
                        this.gamma_blue = 100;
                        this.update_xrandr();
                    }
                    this.save_last_values();
            }
        } else {
            this.is_running = true;
            this.set_applet_icon_name(this.baga_icon + "-on");
            this.on_applet_added_to_panel();
        }
        this.update_tooltip()
    }

    /** Keybinding
   */
    on_shortcut_changed() {
        try{
            Main.keybindingManager.removeHotKey("brightnessUp");
            Main.keybindingManager.removeHotKey("brightnessDn");
            Main.keybindingManager.removeHotKey("toggleDnOff");
        } catch(e) {}
        if (this.brightness_up_shortcut != null) {
            Main.keybindingManager.addHotKey("brightnessUp", this.brightness_up_shortcut, (event) => this.increase_brightness_scroll())
        }
        if (this.brightness_down_shortcut != null) {
            Main.keybindingManager.addHotKey("brightnessDn", this.brightness_down_shortcut, (event) => this.decrease_brightness_scroll())
        }
        if (this.toggle_on_off_shortcut != null) {
            Main.keybindingManager.addHotKey("toggleDnOff", this.toggle_on_off_shortcut, (event) => this.toggle_on_off_applet())
        }
    }


    // Override
    on_applet_clicked(event) {
        if (this.menu_sliders == null)
            this._init_menu_sliders();
        this.menu_sliders._init_items_presets();
        this.menu_sliders.toggle();
    }

    on_applet_middle_clicked(event) {
        this.toggle_on_off_applet()
    }

    _check_fullscreen_mode() {
        if (!this.all100OnFullscreen) return;
        let fullscreen = this.is_fullscreen();
        if (fullscreen === this.isInFullscreenMode) return;
        if (fullscreen === true) {
            this.brightness = 100;
            if (this.useScreenTemp) {
                this.screen_temp = 6500;
                this.update_xsct();
            } else {
                this.gamma_red = 100;
                this.gamma_green = 100;
                this.gamma_blue = 100;
                this.update_xrandr();
            }
            this.isInFullscreenMode = true;
            this.save_last_values();
        } else {
            this.is_running = true;
            this.isInFullscreenMode = false;
            this.on_applet_added_to_panel();
        }
    }

    // Override
    on_applet_added_to_panel() {
        this._last_period = "";
        if (this.last_resume_date == undefined)
            this.last_resume_date = "";
        this._translate_preset_names();
        this.on_shortcut_changed();
        this.on_disable_nightmode_changed();
        this.set_MAX_TR_LENGTH();
        this._applet_tooltip._tooltip.set_style('font-family: monospace;');
        var _to = setTimeout(() => {
                clearTimeout(_to);
                this._check_sunrise_sunset(true);
                this.update_tooltip();
            },
            600
        );
        timeout_add_seconds(5, () => { this._check_fullscreen_mode(); return this.is_running; });
        timeout_add_seconds(30, () => { this.detect_resume(); return this.is_running; });
        timeout_add_seconds(60, () => { this._check_sunrise_sunset(); return this.is_running; });
        Main.layoutManager.connect('monitors-changed', () => { if (this.apply_changing_monitors) this.on_preset_reload_button_clicked(); });
    }

    // Override
    on_applet_removed_from_panel() {
        this.save_last_values();
        try{
            Main.keybindingManager.removeHotKey("brightnessUp");
            Main.keybindingManager.removeHotKey("brightnessDn");
            while (this.bagaShortcuts.length > 0) {
                Main.keybindingManager.removeHotKey(this.bagaShortcuts.pop());
            }
        } catch(e) {}
        this.is_running = false;
        remove_all_sources();
    }

    _init_gui() {
        this.set_gui_icon();
    }

    _init_screen_outputs() {
        let lines = this.list_screen_outputs();
        lines =  lines.split('\n');

        for(let i = 0; i < lines.length; ++i) {
            let line = lines[i];
            if(this._is_screen_line(line)) {
                let screen_name = this._parse_screen_name(line);
                let start_index = i + 1;
                let outputs = this._parse_outputs(lines, start_index);
                this.screen_outputs[screen_name] = outputs;
                i += outputs.length;
            }
        }
    }

    list_screen_outputs() {
        let [success, output_content, error_content] = GLib.spawn_sync(null, [this.xrandr_name, "--query"], null, GLib.SpawnFlags.SEARCH_PATH, null);
        let output = "" + ByteArray.toString(output_content)
        return output;
    }

    _is_screen_line(line) {
        return this.screen_regex.test(line);
    }

    _parse_screen_name(line) {
        let matches = line.match(this.screen_regex);
        let screen_name = matches[0];
        let last_character_index = screen_name.length - 1;
        screen_name = screen_name.substring(0, last_character_index);
        return screen_name;
    }

    _parse_outputs(lines, start_index) {
        let outputs = [];
        for(let i = start_index; i < lines.length; ++i) {
            let line = lines[i];
            if(this._is_output_line(line)) {
                let output = this._parse_output(line);
                outputs.push(output);
            }
            else if(this._is_screen_line(line)) {
                break;
            }
        }
        return outputs;
    }

    _is_output_line(line) {
        let strings = line.split(this.output_line_separator);
        return strings.length >= 2 && (strings[this.output_status_index] == this.output_connected ||
                                       strings[this.output_status_index] == this.output_disconnected);
    }

    _parse_output(line) {
        let strings = line.split(this.output_line_separator);
        let output_name = strings[this.output_name_index];
        let is_connected = strings[this.output_status_index] == this.output_connected ? true : false;
        let output = new Output(output_name, is_connected);
        return output;
    }

    _init_screen_output() {
        //~ let is_default = this.is_screen_output_default();
        //~ if(is_default) {
            //~ this.set_connected_screen();
        //~ }
        const states = this._read_monitor_states();
        const names = Object.keys(states);
        const restored = this._savedMonitor && Object.prototype.hasOwnProperty.call(states, this._savedMonitor);
        this.defMonitor = restored ? this._savedMonitor
            : names.find(name => states[name].primary) || names[0] || null;
        this.screen_name = "Screen " + this.defScreenName;
        this._set_monitor_index();
        if (this.defMonitor && (!restored || !this.apply_startup))
            this._load_monitor_values(this.defMonitor, states[this.defMonitor]);
        this._monitorReady = true;
    }

    _set_monitor_index() {
        const outputs = this.screen_outputs[this.screen_name] || [];
        const index = outputs.findIndex(output => output.output_name === this.defMonitor);
        this.output_indexes = index >= 0 ? [index] : [];
    }

    _read_monitor_states() {
        const states = Object.create(null);
        try {
            const env = GLib.environ_setenv(GLib.get_environ(), "LC_ALL", "C", true);
            const [ok, stdout, stderr, status] = GLib.spawn_sync(null,
                [this.xrandr_name, "--verbose"], env, GLib.SpawnFlags.SEARCH_PATH, null);
            if (!ok || status !== 0) return states;
            let current = null;
            for (const line of ByteArray.toString(stdout).split("\n")) {
                if (/^\S/.test(line)) {
                    const match = line.match(/^([A-Za-z0-9_.-]+) connected(?: primary)? \d+x\d+[+-]\d+[+-]\d+/);
                    current = match ? {brightness: 100, gamma_red: 100, gamma_green: 100, gamma_blue: 100} : null;
                    if (current) {
                        current.primary = / connected primary /.test(line);
                        states[match[1]] = current;
                    }
                } else if (current) {
                    const brightness = line.match(/^\s+Brightness:\s+([\d.]+)/);
                    const gamma = line.match(/^\s+Gamma:\s+([\d.]+):([\d.]+):([\d.]+)/);
                    if (brightness) current.brightness = Math.round(Number(brightness[1]) * 100);
                    if (gamma) {
                        // xrandr reports reciprocal, rounded gamma.
                        for (const [i, key] of ["gamma_red", "gamma_green", "gamma_blue"].entries()) {
                            const value = Number(gamma[i + 1]);
                            if (value > 0) current[key] = Math.round(100 / value);
                        }
                    }
                }
            }
        } catch (e) {
            global.log("Brightness and gamma: " + e);
        }
        return states;
    }

    _load_monitor_values(name, state) {
        const cached = this._monitorValues[name];
        const same = cached && Math.abs(cached.brightness - state.brightness) <= 1 &&
            ["gamma_red", "gamma_green", "gamma_blue"].every(key =>
                Math.abs(cached[key] - state[key]) <= Math.max(3, cached[key] * 0.06));
        const values = same ? cached : state;
        this.brightness = this.get_range_value(this.minimum_brightness, this.maximum_brightness, values.brightness);
        for (const key of ["gamma_red", "gamma_green", "gamma_blue"])
            this[key] = this.get_range_value(this.minimum_gamma, this.maximum_gamma, values[key]);
        this.target_brightness = this.brightness;
        this.target_gamma_red = this.gamma_red;
        this.target_gamma_green = this.gamma_green;
        this.target_gamma_blue = this.gamma_blue;
    }

    is_screen_output_default() {
        return (this.screen_name == this.default_screen_name) && (this.output_indexes == this.default_output_indexes);
    }

    _monitor_label(name) {
        return name || _("No active output");
    }

    _refresh_monitor_controls() {
        if (this.menu_sliders) {
            this.menu_sliders.update_items_brightness();
            this.menu_sliders.update_items_gamma_red();
            this.menu_sliders.update_items_gamma_green();
            this.menu_sliders.update_items_gamma_blue();
            this.menu_sliders.update_preset_ornaments();
        }
        this.update_tooltip();
        this._init_menu_item_presets();
    }

    _select_monitor(name) {
        if (this.useScreenTemp || name === this.defMonitor) return;
        const state = this._read_monitor_states()[name];
        if (!state) return;
        ++this._monitorGeneration;
        this.defMonitor = name;
        this._set_monitor_index();
        this._load_monitor_values(name, state);
        this._update_monitor_ornaments();
        this._refresh_monitor_controls();
        this.save_last_values();
    }

    _update_monitor_ornaments() {
        this.menu_item_screen.label.set_text(_("Monitor") + ": " + this._monitor_label(this.defMonitor));
        for (const name of Object.keys(this._monitorMenuItems))
            this._monitorMenuItems[name].setOrnament(PopupMenu.OrnamentType.DOT, name === this.defMonitor);
    }

    _refresh_monitor_menu() {
        const names = Object.keys(this._read_monitor_states());
        this.menu_item_screen.menu.removeAll();
        this._monitorMenuItems = {};
        for (const name of names) {
            this._monitorMenuItems[name] = this.menu_item_screen.menu.addAction(
                this._monitor_label(name), () => this._select_monitor(name));
        }
        this._update_monitor_ornaments();
    }

    set_connected_screen() {
        for(let screen_name in this.screen_outputs) {
            let outputs = this.screen_outputs[screen_name];
            if(this.set_connected_outputs(outputs)) {
                this.screen_name = screen_name;
                return true;
            }
        }
        return false;
    }

    set_connected_outputs(outputs) {
        let found = false;
        for(let i = 0; i < outputs.length; ++i) {
            let output = outputs[i];
            if(output.is_connected) {
                this.output_indexes.push(i);
                found = true;
            }
        }
        return found;
    }

    _init_values() {
        this.load_last_values();
    }

    load_last_values() {
        try {
            if (this.useScreenTemp) {
                if(this.last_values_string_temp.length > 0) {
                    let row = TempValues.to_last_values_row_temp(this.last_values_string_temp);
                    this.screen_name = row.screen_name;
                    let output_indexes = row.output_indexes_string.split(this.output_indexes_separator);
                    this.output_indexes = output_indexes.map(function(output_index) { return parseInt(output_index); });
                    this.brightness = row.brightness;
                    this.screen_temp = row.temperature;
                }
            } else {
                if(this.last_values_string.length > 0) {
                    let row = Values.to_last_values_row(this.last_values_string);
                    if (row.output_indexes_string && row.output_indexes_string.startsWith("output:"))
                        this._savedMonitor = row.output_indexes_string.slice(7);
                    this.screen_name = row.screen_name;
                    let output_indexes = row.output_indexes_string.split(this.output_indexes_separator);
                    this.output_indexes = output_indexes.map(function(output_index) { return parseInt(output_index); });
                    this.brightness = row.brightness;
                    this.gamma_red = row.gamma_red;
                    this.gamma_green = row.gamma_green;
                    this.gamma_blue = row.gamma_blue;
                }
            }
        }
        catch(e) {
            global.log("Error while loading last values: " + e);
        }
    }

    _init_context_menu() {
        this._init_menu_item_screen();
        //~ this._init_menu_item_outputs();
        this._init_menu_item_presets();
        this._init_menu_item_configure_presets();
        this._init_menu_item_configure_themes();
        this._init_menu_item_reload_applet();
        this._init_menu_item_toggle_applet();
    }

    _init_menu_item_toggle_applet() {
        if (this.menu_item_toggle_applet) {
            let children = this._applet_context_menu._getMenuItems();
            children[this.menu_item_toggle_applet_position].destroy();
        }
        this.menu_item_toggle_applet = this._applet_context_menu.addAction(_("Toggle On / Off"), () => {
            this.toggle_on_off_applet();
        });
    }

    _init_menu_item_reload_applet() {
        if (this.menu_item_reload_applet) {
            let children = this._applet_context_menu._getMenuItems();
            children[this.menu_item_reload_applet_position].destroy();
        }
        this.menu_item_reload_applet = this._applet_context_menu.addAction(_("Reload"), () => {
            this.on_preset_reload_button_clicked();
        });
    }

    _init_menu_item_configure_presets() {
        if (this.menu_item_configure_presets) {
            let children = this._applet_context_menu._getMenuItems();
            children[this.menu_item_configure_presets_position].destroy();
        }
        this.menu_item_configure_presets = this._applet_context_menu.addAction(_("Configure Presets"), () => {
            this.configureApplet(1);
        });
    }

    _init_menu_item_configure_themes() {
        if (this.menu_item_configure_themes) {
            let children = this._applet_context_menu._getMenuItems();
            children[this.menu_item_configure_themes_position].destroy();
        }
        this.menu_item_configure_themes = this._applet_context_menu.addAction(_("Configure Adjustable Themes"), () => {
            this.configureApplet(2);
        });
    }

    _up_to_preset(preset, menuItem) {
        if (!this.is_running) return;
        let _interval;
        if (this.useScreenTemp) {
            this.target_brightness = Math.max(preset["brightness"], this.minimum_brightness);
            this.target_temperature = Math.max(preset["temperature"], this.minimum_temp);
            _interval = setInterval( () => {
                if (this.target_brightness === this.brightness &&
                    this.target_temperature ===  this.screen_temp
                ) {
                    clearInterval(_interval);
                    return
                }

                this.brightness = (this.smooth_duration == 0) ? this.target_brightness : this.brightness + Math.sign(this.target_brightness - this.brightness);

                if (this.smooth_duration === 0) {
                    this.screen_temp = this.target_temperature;
                } else {
                    let diff_temp = this.target_temperature - this.screen_temp;
                    if (Math.abs(diff_temp) < 10)
                        this.screen_temp += Math.sign(diff_temp);
                    else if (Math.abs(diff_temp) < 100)
                        this.screen_temp += 10 * Math.sign(diff_temp);
                    else if (Math.abs(diff_temp) < 1000)
                        this.screen_temp += 100 * Math.sign(diff_temp);
                    else
                        this.screen_temp += 1000 * Math.sign(diff_temp);
                }

                if (menuItem && menuItem.setOrnament) {
                    menuItem.setOrnament(
                        PopupMenu.OrnamentType.DOT,
                        this.brightness == preset["brightness"] && this.screen_temp ===  preset["temperature"]
                    );
                }
                this._needed_updates();
            }, this.smooth_duration);
        } else {
            this.target_brightness = Math.max(preset["brightness"], this.minimum_brightness);
            this.target_gamma_red = Math.max(preset["gamma_red"], this.minimum_gamma);
            this.target_gamma_green = Math.max(preset["gamma_green"], this.minimum_gamma);
            this.target_gamma_blue = Math.max(preset["gamma_blue"], this.minimum_gamma);
            const monitorGeneration = this._monitorGeneration;
            _interval = setInterval( () => {
                if (monitorGeneration !== this._monitorGeneration) {
                    clearInterval(_interval);
                    return;
                }
                if (this.target_brightness === this.brightness &&
                    this.target_gamma_red ===  this.gamma_red &&
                    this.target_gamma_green === this.gamma_green &&
                    this.target_gamma_blue === this.gamma_blue
                ) {
                    clearInterval(_interval);
                    return
                }

                this.brightness = (this.smooth_duration == 0) ? this.target_brightness : this.brightness + Math.sign(this.target_brightness - this.brightness);
                this.gamma_red = (this.smooth_duration == 0) ? this.target_gamma_red : this.gamma_red + Math.sign(this.target_gamma_red - this.gamma_red);
                this.gamma_green = (this.smooth_duration == 0) ? this.target_gamma_green : this.gamma_green + Math.sign(this.target_gamma_green - this.gamma_green);
                this.gamma_blue = (this.smooth_duration == 0) ? this.target_gamma_blue : this.gamma_blue + Math.sign(this.target_gamma_blue - this.gamma_blue);


                if (menuItem && menuItem.setOrnament) {
                    menuItem.setOrnament(
                        PopupMenu.OrnamentType.DOT,
                        (this.brightness == preset["brightness"] &&
                        this.gamma_red == preset["gamma_red"] &&
                        this.gamma_green == preset["gamma_green"] &&
                        this.gamma_blue == preset["gamma_blue"])
                    );
                }
                this._needed_updates();
            }, this.smooth_duration);
        }
    }

    _translate_preset_names() {
        var new_preset_list = this.preset_list;
        for (let i=0; i < new_preset_list.length; i++) {
            let preset = new_preset_list[i];
            let name = preset["name"];
            if (name.length > 0 && name != _(name)) {
                new_preset_list[i]["name"] = _(name);
            }
        }
        this.preset_list = new_preset_list;
        new_preset_list = this.preset_list_temp;
        for (let i=0; i < new_preset_list.length; i++) {
            let preset = new_preset_list[i];
            let name = preset["name"];
            if (name.length > 0 && name != _(name)) {
                new_preset_list[i]["name"] = _(name);
            }
        }
        this.preset_list_temp = new_preset_list;
    }

    _init_menu_item_presets() {
        if (this.menu_item_presets) {
            let children = this._applet_context_menu._getMenuItems();
            children[this.menu_item_presets_position].destroy();
        }
        this.menu_item_presets = new PopupMenu.PopupSubMenuMenuItem(_("Presets"));
        var counterShortcut = -1;
        if (this.useScreenTemp) {
            for (let preset of this.preset_list_temp) {
                counterShortcut++;
                if (preset.show) {
                    let menuItem = this.menu_item_presets.menu.addAction(preset["name"], () => {
                        this._up_to_preset(preset, menuItem);
                    });
                    if (preset["shortcut"] != null && preset["shortcut"].length > 2) {
                        let nameShortcut = "baga-" + this.instance_id + "-" + counterShortcut;
                        Main.keybindingManager.addHotKey(nameShortcut, preset["shortcut"], () => {
                            this._up_to_preset(preset, menuItem);
                        });
                        this.bagaShortcuts.push(nameShortcut);
                    }
                    if (menuItem && menuItem.setOrnament) {
                        menuItem.setOrnament(
                            PopupMenu.OrnamentType.DOT,
                            this.brightness == preset["brightness"] && this.screen_temp == preset["temperature"]
                        );
                    }
                }
            }
        } else {
            for (let preset of this.preset_list) {
                counterShortcut++;
                if (preset.show) {
                    let menuItem = this.menu_item_presets.menu.addAction(preset["name"], () => {
                        this._up_to_preset(preset, menuItem);
                    });
                    if (preset["shortcut"] != null && preset["shortcut"].length > 2) {
                        let nameShortcut = "baga-" + this.instance_id + "-" + counterShortcut;
                        Main.keybindingManager.addHotKey(nameShortcut, preset["shortcut"], () => {
                            this._up_to_preset(preset, menuItem);
                        });
                        this.bagaShortcuts.push(nameShortcut);
                    }
                    if (this.brightness == preset["brightness"] &&
                        this.gamma_red == preset["gamma_red"] &&
                        this.gamma_green == preset["gamma_green"] &&
                        this.gamma_blue == preset["gamma_blue"]) {
                            if (menuItem && menuItem.setOrnament)
                                menuItem.setOrnament(PopupMenu.OrnamentType.DOT, true);
                    } else {
                        if (menuItem && menuItem.setOrnament)
                            menuItem.setOrnament(PopupMenu.OrnamentType.DOT, false);
                    }
                }
            }
        }

        this._applet_context_menu.addMenuItem(this.menu_item_presets, this.menu_item_presets_position);
    }

    _init_menu_item_screen() {
        //~ this.menu_item_screen = new PopupMenu.PopupMenuItem(
            //~ _("Screen") + " " +
            //~ this.default_screen_name + " " +
            //~ this.defMonitor
        //~ );
        if (this.useScreenTemp) {
            this.menu_item_screen = new PopupMenu.PopupMenuItem(_("Monitor") + ": " + _("All (temperature)"), {reactive: false});
        } else {
            this.menu_item_screen = new PopupMenu.PopupSubMenuMenuItem(_("Monitor") + ": " + this._monitor_label(this.defMonitor));
            this._refresh_monitor_menu();
            this.menu_item_screen.menu.connect("open-state-changed", (menu, open) => {
                if (open) this._refresh_monitor_menu();
            });
        }
        this._applet_context_menu.addMenuItem(this.menu_item_screen, this.menu_item_screen_position);

        //~ let screen_names = this.get_screen_names();
        //~ this.menu_item_screen = new AppletGui.RadioMenuItem(_("Screen"), screen_names);
        //~ this.menu_item_screen.set_callback_option_clicked(this, this.on_menu_item_screen_clicked);
        //~ this.set_menu_item_screen_option();
        //~ this._applet_context_menu.addMenuItem(this.menu_item_screen, this.menu_item_screen_position);
    }

    get_screen_names() {
        let screen_names = [];
        for(let screen_name in this.screen_outputs) {
            screen_names.push(screen_name);
        }
        return screen_names;
    }

    on_menu_item_screen_clicked(option_name, option_index) {
        if(this.screen_name != option_name) {
            this.screen_name = option_name;
            this.reload_outputs();
            this.reload_menu_item_outputs();
            this.update_xrandr();
        }
    }

    set_menu_item_screen_option() {
        let valid = this.is_screen_valid();
        if(valid) {
            this.menu_item_screen.set_active_option_name(this.screen_name);
        }
    }

    is_screen_valid() {
        return this.dictionary_contains(this.screen_outputs, this.screen_name);
    }

    dictionary_contains(dictionary, key) {
        return key in dictionary;
    }

    reload_outputs() {
        let outputs = this.screen_outputs[this.screen_name];
        this.output_indexes = [];
        this.set_connected_outputs(outputs);
    }

    reload_menu_item_outputs() {
        let names = this.get_output_names();
        let checked = this.get_output_checked();
        this.menu_item_outputs.reload_options(names, checked);
    }

    get_output_names() {
        let valid = this.is_screen_valid();
        if(valid) {
            let outputs = this.screen_outputs[this.screen_name];
            return outputs.map(function(output) { return output.output_name; });
        }
        return [];
    }

    get_output_checked() {
        let valid = this.is_screen_valid();
        if(valid) {
            let result = this.get_output_checked_valid();
            return result;
        }
        return [];
    }

    get_output_checked_valid() {
        let checked = [];
        let outputs = this.screen_outputs[this.screen_name];
        let index = 0;
        for(let i = 0; i < outputs.length; ++i) {
            let output_checked = index < this.output_indexes.length && i == this.output_indexes[index];
            checked[i] = index < this.output_indexes.length && i == this.output_indexes[index];
            if(output_checked) {
                ++index;
            }
        }
        return checked;
    }

    _init_menu_item_outputs() {
        //~ this.menu_item_outputs = new AppletGui.CheckboxMenuItem(_("Outputs"));
        //~ this.menu_item_outputs.set_callback_option_toggled(this, this.on_menu_item_outputs_toggled);
        //~ this.reload_menu_item_outputs();
        //~ this._applet_context_menu.addMenuItem(this.menu_item_outputs, this.menu_item_outputs_position);
    }

    on_menu_item_outputs_toggled(option_index, option_name, checked) {
        let array_index = this.output_indexes.indexOf(option_index);
        let contains = array_index > -1;
        if(contains) {
            this.array_remove(this.output_indexes, array_index);
        }
        else {
            this.array_insert(this.output_indexes, option_index);
            this.update_xrandr();
        }
    }

    array_remove(array, index) {
        array.splice(index, 1);
    }

    array_insert(array, number) {
        let index = this.find_insert_index(array, number);
        array.splice(index, 0, number);
    }

    find_insert_index(array, number) {
          let middle = 0;
          let lower = 0;
          let upper = array.length - 1;
          while (lower <= upper) {
              middle = Math.floor((lower + upper) / 2);
              if (number < array[middle]) {
                  upper = middle - 1;
              } else if (number > array[middle]) {
                  lower = middle + 1;
              } else {
                  return middle;
              }
          }
          return lower == array.length ? array.length : middle;
    }

    _init_menu_sliders() {
        this.menu_sliders = new AppletGui.MenuSliders(this, this.panel_orientation);
    }

    update_tooltip() {
        let tips = [];
        if (this.options_type != AppletConstants.OptionsType.GAMMA) { // != 2
            let s_brightness = "" + this.brightness;
            if (this.brightness < 100) s_brightness = " " + s_brightness;
            if (this.brightness < 10 ) s_brightness = " " + s_brightness;
            if (this.useScreenTemp)
                tips.push(" ".repeat(MAX_TR_LENGTH - TR_BRIGHTNESS.length - 3) + `${TR_BRIGHTNESS}    <b>${s_brightness}</b>`);
            else
                tips.push(" ".repeat(MAX_TR_LENGTH - TR_BRIGHTNESS.length) + `${TR_BRIGHTNESS} <b>${s_brightness}</b>`);
        }
        if (this.options_type != AppletConstants.OptionsType.BRIGHTNESS) { // != 1
            if (this.useScreenTemp) {
                var s_temperature = "" + this.screen_temp + "   ";
                for (let v of [100000, 10000, 1000])
                    if (this.screen_temp < v) s_temperature = " " + s_temperature;
                tips.push(" ".repeat(MAX_TR_LENGTH - TR_TEMPERATURE.length) + `${TR_TEMPERATURE} <b>${s_temperature}</b>`);
            } else {
                let s_gamma_red = "" + this.gamma_red;
                if (this.gamma_red < 100) s_gamma_red = " " + s_gamma_red;
                if (this.gamma_red < 10 ) s_gamma_red = " " + s_gamma_red;
                tips.push(" ".repeat(MAX_TR_LENGTH - TR_RED.length) + `${TR_RED} <b>${s_gamma_red}</b>`);
                let s_gamma_green = "" + this.gamma_green;
                if (this.gamma_green < 100) s_gamma_green = " " + s_gamma_green;
                if (this.gamma_green < 10 ) s_gamma_green = " " + s_gamma_green;
                tips.push(" ".repeat(MAX_TR_LENGTH - TR_GREEN.length) + `${TR_GREEN} <b>${s_gamma_green}</b>`);
                let s_gamma_blue = "" + this.gamma_blue;
                if (this.gamma_blue < 100) s_gamma_blue = " " + s_gamma_blue;
                if (this.gamma_blue < 10 ) s_gamma_blue = " " + s_gamma_blue;
                tips.push(" ".repeat(MAX_TR_LENGTH - TR_BLUE.length) + `${TR_BLUE} <b>${s_gamma_blue}</b>`);
            }
        }
        tips.push("—".repeat(MAX_TR_LENGTH + 6));
        let str_sunrise = _("Sunrise") + " " + this.frac_to_h_m(this.sunrise);
        tips.push(" ".repeat(MAX_TR_LENGTH - TR_SUNRISE.length) + str_sunrise);
        let str_sunset = _("Sunset") + " " + this.frac_to_h_m(this.sunset);
        tips.push(" ".repeat(MAX_TR_LENGTH - TR_SUNSET.length) + str_sunset);

        if (this.useScreenTemp) {
            for (let preset of this.preset_list_temp) {
                if (this.brightness == preset["brightness"] &&
                    this.screen_temp == preset["temperature"]
                ) {
                    tips.unshift("—".repeat(MAX_TR_LENGTH + 6));
                    tips.unshift(preset["name"]);
                }
            }
        } else {
            for (let preset of this.preset_list) {
                if (this.brightness == preset["brightness"] &&
                    this.gamma_red == preset["gamma_red"] &&
                    this.gamma_green == preset["gamma_green"] &&
                    this.gamma_blue == preset["gamma_blue"]
                ) {
                    tips.unshift("—".repeat(MAX_TR_LENGTH + 6));
                    tips.unshift(preset["name"]);
                }
            }
        }
        tips.push("—".repeat(MAX_TR_LENGTH + 6));
        var lineForTheme = " ".repeat(Math.trunc(Math.max(MAX_TR_LENGTH - TR_THEME.length - 2, 0) / 2));
        tips.push(lineForTheme + TR_THEME);
        var theme_name = this.get_current_theme_name();
        var str_theme_name = " ".repeat(Math.max(MAX_TR_LENGTH - theme_name.length, 0)) + theme_name;
        tips.push(str_theme_name);
        this.set_applet_tooltip(tips.join("\n"), true);
    }

    get_current_theme_name() {
        var theme_gsettings = Gio.Settings.new("org.cinnamon.theme");
        var theme_name = theme_gsettings.get_string("name");
        return theme_name;
    }

    theme_exists(name) {
        var found = false;
        var theme_path = this.themeManager._findTheme(name);
        return theme_path != null;
    }

    check_theme_day() {
        this.theme_day_doesnt_exist = !this.theme_exists(this.theme_day);
    }

    check_theme_night() {
        this.theme_night_doesnt_exist = !this.theme_exists(this.theme_night);
    }

    update_temperature(value) {
        this.screen_temp = value;
        this.update_xsct();
        this.update_tooltip();
        this._init_menu_item_presets();
    }

    update_brightness(value) {
        this.brightness = value;
        if (this.useScreenTemp)
            this.update_xsct();
        else
            this.update_xrandr();
        this.update_tooltip();
        this._init_menu_item_presets();
    }

    update_gamma_red(value) {
        this.gamma_red = value;
        this.update_xrandr();
        this.update_tooltip();
        this._init_menu_item_presets();
    }

    update_gamma_green(value) {
        this.gamma_green = value;
        this.update_xrandr();
        this.update_tooltip();
        this._init_menu_item_presets();
    }

    update_gamma_blue(value) {
        this.gamma_blue = value;
        this.update_xrandr();
        this.update_tooltip();
        this._init_menu_item_presets();
    }

    _update_at_startup() {
        if(!this.apply_startup) return;
        if (this.useScreenTemp)
            this.update_xsct();
        else
            this.update_xrandr();
    }

    update_xrandr() {
        if (!this._monitorReady || !this.defMonitor || this.useScreenTemp) return;
        this._monitorValues[this.defMonitor] = {
            brightness: this.brightness, gamma_red: this.gamma_red,
            gamma_green: this.gamma_green, gamma_blue: this.gamma_blue
        };
        let argv =  [this.xrandr_name, "--screen", this.defScreenName,
                                      "--output", this.defMonitor,
                                      "--brightness", this._get_brightness_parameter(),
                                      "--gamma", this._get_gamma_parameter()
                    ];
        this.spawn_xrandr_process(argv);

        //~ for(let output_index of this.output_indexes) {
            //~ let valid = this.is_screen_output_valid(output_index);
            //~ if(valid) {
                //~ this.update_xrandr_output(output_index);
            //~ }
        //~ }
    }

    update_xsct() {
        let xsct_temp = this.screen_temp;
        let xsct_brightness = Math.min(this.brightness / 100, 1.0);
        Util.spawn_async([`${this.xsct_name}`, `${xsct_temp}`, `${xsct_brightness}`]);
    }

    is_screen_output_valid(output_index) {
        return this.is_screen_valid() && this.is_output_valid(output_index);
    }

    is_output_valid(output_index) {
        return output_index >= 0 && output_index < this.screen_outputs[this.screen_name].length;
    }

    update_xrandr_output(output_index) {
        let argv = this.get_xrandr_argv(output_index);
        this.spawn_xrandr_process(argv);
    }

    get_xrandr_argv(output_index) {
        let screen_parameter = this._get_screen_parameter();
        let output_parameter = this._get_output_parameter(output_index);
        let brightness_parameter = this._get_brightness_parameter();
        let gamma_parameter = this._get_gamma_parameter();

        let argv = [this.xrandr_name, "--screen", screen_parameter,
                                      "--output", output_parameter,
                                      "--brightness", brightness_parameter,
                                      "--gamma", gamma_parameter];
        return argv;
    }

    _get_screen_parameter() {
        let matches = this.number_regex.test(this.screen_name) ? this.screen_name.match(this.number_regex) : ["0"];
        let screen_index = matches.length > 0 ? ""+matches[0] : "0";
        return screen_index;
    }

    _get_output_parameter(output_index) {
        let output = this.get_active_output(output_index);
        let parameter = output.output_name;
        return parameter;
    }

    get_active_output(output_index) {
        let outputs = this.screen_outputs[this.screen_name];
        let output = outputs[output_index];
        return output;
    }

    _get_brightness_parameter() {
        return this._get_scaled_parameter(this.brightness);
    }

    _get_scaled_parameter(number) {
        number = number / 100;
        let parameter = number.toString();
        return parameter;
    }

    _get_number_of_monitors() {
        let nMonitors = Main.layoutManager.monitors.length;
        return nMonitors;
    }

    _get_gamma_parameter() {
        let parameter_red = this._get_scaled_parameter(this.gamma_red);
        let parameter_green = this._get_scaled_parameter(this.gamma_green);
        let parameter_blue = this._get_scaled_parameter(this.gamma_blue);
        let parameter = parameter_red + this.gamma_separator + parameter_green + this.gamma_separator + parameter_blue;
        return parameter;
    }

    is_fullscreen() {
        return global.display.get_monitor_in_fullscreen(this.panel.monitorIndex);
    }

    spawn_xrandr_process(argv) {
        if(this.apply_asynchronously) {
            this.spawn_xrandr_process_async(argv);
        }
        else {
            this.spawn_xrandr_process_sync(argv);
        }
    }

    spawn_xrandr_process_async(argv) {
        if (argv.length === 0) return;
        let command = argv.join(" ");
        Util.spawnCommandLineAsync(command);
    }

    on_xrandr_async_finished(xrandr_process, pid, status) {
        let error = xrandr_process.get_standard_error_content();
        if(error.length > 0) {
            let error_message = "Error while updating brightness and gamma asynchronously: " + error;
            this.log_process_error(error_message, xrandr_process.command_argv);
        }
    }

    log_process_error(error_message, argv) {
        let text = error_message + ". Command line arguments: " + argv;
        global.log(text);
    }

    spawn_xrandr_process_sync(argv) {
        if (argv.length === 0) return;
        let command = argv.join(" ");
        Util.spawnCommandLine(command);
    }






    run() {
        this._run_apply_values_running();
        this._run_save_last_values_running();
    }

    _run_apply_values_running() {
        if(this.is_running) {
            this.on_disable_nightmode_changed();
            this._apply_values();
        }
    }

    _apply_values() {
        this.xsct_is_present = this._xsct_available();
        if(this.apply_every > 0) {
            this.update_xrandr();
            timeout_add_seconds(this.apply_every, () => { this._run_apply_values_running() });
        }
        else {
            timeout_add_seconds(1, () => { this._run_apply_values_running() });
        }
    }

    _run_save_last_values_running() {
        if(this.is_running) {
            this._run_save_last_values();
        }
    }

    _run_save_last_values() {
        if(this.save_every > 0) {
            this.save_last_values();
            timeout_add_seconds(this.save_every, () => { this._run_save_last_values_running() });
        }
    }

    save_last_values() {
        try {
            //~ let output_indexes_string = this.output_indexes.join(this.output_indexes_separator);
            if (!this._monitorReady) return;
            let output_indexes_string = this.useScreenTemp
                ? this.output_indexes.join(this.output_indexes_separator)
                : "output:" + this.defMonitor;
            let row;
            if (this.useScreenTemp) {
                row = new TempValues.TempLastValuesRow(this.screen_name, output_indexes_string, this.brightness, this.screen_temp);
                this.last_values_string_temp = TempValues.to_csv_string_temp(row);
            } else {
                row = new Values.LastValuesRow(this.screen_name, output_indexes_string, this.brightness,
                                                   this.gamma_red, this.gamma_green, this.gamma_blue);
                this.last_values_string = Values.to_csv_string(row);
            }
        }
        catch(e) {
            global.log("Error while saving last values: " + e);
        }
    }

    _check_sunrise_sunset(starting=false) {
        let d = new Date();
        let fraction = d.getHours() + d.getMinutes() / 60;
        let period = (fraction >= this.sunrise && fraction < this.sunset) ? "day" : "night";
        if (starting === true || period !== this._last_period || this._last_period.length === 0) {
            if (period === "day")
                this._use_first_sunrise_preset();
            else
                this._use_first_sunset_preset();
        }
        if (this.theme_adjustable) {
            var old_theme_name = this.get_current_theme_name();
            var theme_name = this[`theme_${period}`];
            if (!this.theme_exists(theme_name)) {
                theme_name = (period === "day") ? "Mint-Y-Dark" : "Mint-Y";
                this[`theme_${period}`] = theme_name;
            }
            var theme_gsettings = Gio.Settings.new("org.cinnamon.theme");
            if (theme_name.length > 0) {
                try {
                    theme_gsettings.set_string("name", theme_name);
                } catch(e) {
                    theme_gsettings.set_string("name", old_theme_name);
                } finally {
                    let _idto = setTimeout( () => {
                        clearTimeout(_idto);
                        Main.loadTheme();
                    },
                    0); // 0: next tick.
                }
            }
            this.update_tooltip();
        }
    }

    _use_first_sunrise_preset() {
        if (!this.is_running) return;
        if (this.useScreenTemp) {
            for (let preset of this.preset_list_temp) {
                if (preset.show && preset.start_at_sunrise) {
                    this.target_brightness = preset.brightness;
                    this.target_temperature = preset.temperature;

                    let _interval = setInterval( () => {
                        if (this.target_brightness === this.brightness &&
                            this.target_temperature ===  this.screen_temp
                        ) {
                            clearInterval(_interval);
                            return
                        }

                        this.brightness = (this.smooth_duration == 0) ? this.target_brightness : this.brightness + Math.sign(this.target_brightness - this.brightness);

                        if (this.smooth_duration === 0) {
                            this.screen_temp = this.target_temperature;
                        } else {
                            let diff_temp = this.target_temperature - this.screen_temp;
                            if (Math.abs(diff_temp) < 10)
                                this.screen_temp += Math.sign(diff_temp);
                            else if (Math.abs(diff_temp) < 100)
                                this.screen_temp += 10 * Math.sign(diff_temp);
                            else if (Math.abs(diff_temp) < 1000)
                                this.screen_temp += 100 * Math.sign(diff_temp);
                            else
                                this.screen_temp += 1000 * Math.sign(diff_temp);
                        }

                        this._needed_updates();
                    }, this.smooth_duration);
                    break;
                }
            }
        } else {
            for (let preset of this.preset_list) {
                if (preset.show && preset.start_at_sunrise) {
                    this.target_brightness = preset.brightness;
                    this.target_gamma_blue = preset.gamma_blue;
                    this.target_gamma_green = preset.gamma_green;
                    this.target_gamma_red = preset.gamma_red;

                    const monitorGeneration = this._monitorGeneration;
                    let _interval = setInterval( () => {
                        if (monitorGeneration !== this._monitorGeneration) {
                            clearInterval(_interval);
                            return;
                        }
                        if (this.target_brightness === this.brightness &&
                            this.target_gamma_red ===  this.gamma_red &&
                            this.target_gamma_green === this.gamma_green &&
                            this.target_gamma_blue === this.gamma_blue
                        ) {
                            clearInterval(_interval);
                            return
                        }

                        this.brightness = (this.smooth_duration == 0) ? this.target_brightness : this.brightness + Math.sign(this.target_brightness - this.brightness);
                        this.gamma_red = (this.smooth_duration == 0) ? this.target_gamma_red : this.gamma_red + Math.sign(this.target_gamma_red - this.gamma_red);
                        this.gamma_green = (this.smooth_duration == 0) ? this.target_gamma_green : this.gamma_green + Math.sign(this.target_gamma_green - this.gamma_green);
                        this.gamma_blue = (this.smooth_duration == 0) ? this.target_gamma_blue : this.gamma_blue + Math.sign(this.target_gamma_blue - this.gamma_blue);

                        this._needed_updates();
                    }, this.smooth_duration);
                    break;
                }
            }
        }
        this._last_period = "day";
    }

    _use_first_sunset_preset() {
        if (!this.is_running) return;
        if (this.useScreenTemp) {
            for (let preset of this.preset_list_temp) {
                if (preset.show && preset.start_at_sunset) {
                    this.target_brightness = preset.brightness;
                    this.target_temperature = preset.temperature;

                    let _interval = setInterval( () => {
                        if (this.target_brightness === this.brightness &&
                            this.target_temperature ===  this.screen_temp
                        ) {
                            clearInterval(_interval);
                            return
                        }

                        this.brightness = (this.smooth_duration == 0) ? this.target_brightness : this.brightness + Math.sign(this.target_brightness - this.brightness);

                        if (this.smooth_duration === 0) {
                            this.screen_temp = this.target_temperature;
                        } else {
                            let diff_temp = this.target_temperature - this.screen_temp;
                            if (Math.abs(diff_temp) < 10)
                                this.screen_temp += Math.sign(diff_temp);
                            else if (Math.abs(diff_temp) < 100)
                                this.screen_temp += 10 * Math.sign(diff_temp);
                            else if (Math.abs(diff_temp) < 1000)
                                this.screen_temp += 100 * Math.sign(diff_temp);
                            else
                                this.screen_temp += 1000 * Math.sign(diff_temp);
                        }

                        this._needed_updates();
                    }, this.smooth_duration);
                    break;
                }
            }
        } else {
            for (let preset of this.preset_list) {
                if (preset.show && preset.start_at_sunset) {
                    this.target_brightness = preset.brightness;
                    this.target_gamma_blue = preset.gamma_blue;
                    this.target_gamma_green = preset.gamma_green;
                    this.target_gamma_red = preset.gamma_red;

                    const monitorGeneration = this._monitorGeneration;
                    let _interval = setInterval( () => {
                        if (monitorGeneration !== this._monitorGeneration) {
                            clearInterval(_interval);
                            return;
                        }
                        if (this.target_brightness === this.brightness &&
                            this.target_gamma_red ===  this.gamma_red &&
                            this.target_gamma_green === this.gamma_green &&
                            this.target_gamma_blue === this.gamma_blue
                        ) {
                            clearInterval(_interval);
                            return
                        }

                        this.brightness = (this.smooth_duration == 0) ? this.target_brightness : this.brightness + Math.sign(this.target_brightness - this.brightness);
                        this.gamma_red = (this.smooth_duration == 0) ? this.target_gamma_red : this.gamma_red + Math.sign(this.target_gamma_red - this.gamma_red);
                        this.gamma_green = (this.smooth_duration == 0) ? this.target_gamma_green : this.gamma_green + Math.sign(this.target_gamma_green - this.gamma_green);
                        this.gamma_blue = (this.smooth_duration == 0) ? this.target_gamma_blue : this.gamma_blue + Math.sign(this.target_gamma_blue - this.gamma_blue);

                        this._needed_updates();
                    }, this.smooth_duration);
                    break;
                }
            }
        }
        this._last_period = "night";
    }

    _needed_updates() {
        if (this.menu_sliders == null) return;
        this.menu_sliders.update_items_brightness();
        if (this.useScreenTemp) {
            this.menu_sliders.update_items_temperature();
            this.update_xsct();
        } else {
            this.menu_sliders.update_items_gamma_red();
            this.menu_sliders.update_items_gamma_green();
            this.menu_sliders.update_items_gamma_blue();
            this.update_xrandr();
        }
        this.update_tooltip();
        this._init_menu_item_presets();
        this.menu_sliders.update_preset_ornaments();
    }

    on_preset_copy_shortcut() {
        this._clipboard.set_text(St.ClipboardType.CLIPBOARD, this.preset_selected_keybind);
    }

    on_preset_sunrise_sunset_button_clicked() {
        Util.spawnCommandLineAsync("cinnamon-settings nightlight");
    }

    on_preset_reload_button_clicked() {
        let to = setTimeout(() => {
            clearTimeout(to);
            Extension.reloadExtension(uuid, Extension.Type.APPLET);
        }, 1000);
    }

    on_values_reload_button_clicked() {
        let to = setTimeout(() => {
            clearTimeout(to);
            this.toggle_on_off_applet();
            this.toggle_on_off_applet();
            Extension.reloadExtension(uuid, Extension.Type.APPLET);
        }, 1000);
    }

    closeSettingsWindow() {
        if (this.settingsWindow != undefined) {
            try {
                this.settingsWindow.delete(300);
            } catch(e) {}
        }
        this.settingsWindow = undefined;
    }

    configureApplet(tab=0) {
        const maximize_vertically = true;
        const VERTICAL = 2;
        this._applet_context_menu.close(false);

        this.closeSettingsWindow();

        let pid = Util.spawnCommandLine(`xlet-settings -i ${this.instance_id} -t ${tab} applet ${uuid}`);

        if (maximize_vertically) {
          var app = null;
          var intervalId = null;
          intervalId = setTimeout(() => {
                clearTimeout(intervalId);
                app = windowTracker.get_app_from_pid(pid);
                if (app != null) {
                    let window = app.get_windows()[0];
                    this.settingsTab = tab;

                    window.maximize(VERTICAL);
                    window.activate(300);
                    this.settingsWindow = window;
                    app.connect("windows-changed", () => { this.settingsWindow = undefined; });
                    this._removeEnlightenment();
                }
            }, 600);
        }
        // Returns the pid:
        return pid;
    }

    _removeEnlightenment() {
        this.highlight(false);
    }

    get useScreenTemp() {
        return this.gamma_or_temp == "temp";
    }

    async populate_Paths() {
        for (let program of [this.xrandr_name, this.xsct_name, this.randr_name]) {
            await find_program_in_path(program).then((result) => {this.Paths[program] = result});
        }
    }
};








function main(metadata, orientation, panel_height, instance_id) {
    return new BrightnessAndGamma(metadata, orientation, panel_height, instance_id);
}



