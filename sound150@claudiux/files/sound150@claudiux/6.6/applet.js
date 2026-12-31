//!/usr/bin/cjs
/**
 *
 *   ______       _                              _
 *  |  ____|     | |                            | |
 *  | |__   _ __ | |__   __ _ _ __   ___ ___  __| |
 *  |  __| | '_ \| '_ \ / _` | '_ \ / __/ _ \/ _` |
 *  | |____| | | | | | | (_| | | | | (_|  __/ (_| |
 *  |______|_|_|_|_| |_|\__,_|_| |_|\___\___|\__,_|
 *         / ____|                     | |
 *        | (___   ___  _   _ _ __   __| |
 *         \___ \ / _ \| | | | '_ \ / _` |
 *         ____) | (_) | |_| | | | | (_| |
 *        |_____/ \___/ \__,_|_| |_|\__,_|
 *
 */
const Applet = imports.ui.applet;
const Gio = imports.gi.Gio;
const Interfaces = imports.misc.interfaces;
const Util = imports.misc.util;
const Cinnamon = imports.gi.Cinnamon;
const Clutter = imports.gi.Clutter;
const St = imports.gi.St;
const PopupMenu = imports.ui.popupMenu;
const GLib = imports.gi.GLib;
const Cogl = imports.gi.Cogl;
const Gdk = imports.gi.Gdk;
const Gtk = imports.gi.Gtk;
imports.gi.versions.GdkPixbuf = '2.0';
const GdkPixbuf = imports.gi.GdkPixbuf;
var { PixelFormat } = imports.gi.Cogl; //Cogl
const Cvc = imports.gi.Cvc;
const Main = imports.ui.main;
const Settings = imports.ui.settings;
const Gettext = imports.gettext;
const Extension = imports.ui.extension;
const Pango = imports.gi.Pango;
const ModalDialog = imports.ui.modalDialog;
const Signals = imports.signals;

function _require(relPath) {
    if (Extension.getCurrentExtension) {
        var Me = Extension.getCurrentExtension();
        return Me.imports[relPath];
    } else {
        return require(relPath);
    }
}

var { find_program_in_path } = _require("./lib/findProgramInPath");
var Paths = {};
var Programs = ["playerctl", "convert", "identify", "cava"];
for (let program of Programs) Paths[`${program}`] = null;

var {
    xml2json
} = _require("./lib/xml2json.min");
var {
    timeout_add_seconds,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    source_exists,
    source_remove,
    remove_all_sources
} = _require("./lib/mainloopTools");
var { del_song_arts } = _require("./lib/del_song_arts");

var { getRealScale } = _require("./lib/get-real-scale");

var { VolumeSlider } = _require("./lib/volumeSlider");
var { BalanceSlider } = _require("./lib/balanceSlider");
var { ControlButton } = _require("./lib/controlButton");
var { StreamMenuSection, Player, MediaPlayerLauncher, Seeker } = _require("./lib/s150PopupMenu");
var { AudioSpectrum } = _require("./lib/audioSpectrum");


const UUID = "sound150@claudiux";
const EXTENSION_UUID = "OSD150@claudiux";
const HOME_DIR = GLib.get_home_dir();
const USER_DATA_DIR = GLib.get_user_data_dir();
const APPLET_DIR = USER_DATA_DIR + "/cinnamon/applets/" + UUID;
const PATH2SCRIPTS = APPLET_DIR + "/scripts";
const APPLET_ICONS_DIR = APPLET_DIR + "/6.6/icons";

const XDG_RUNTIME_DIR = GLib.getenv("XDG_RUNTIME_DIR");
const TMP_ALBUMART_DIR = XDG_RUNTIME_DIR + "/AlbumArt";
const ALBUMART_ON = TMP_ALBUMART_DIR + "/ON";
const ALBUMART_PICS_DIR = TMP_ALBUMART_DIR + "/song-art";
const ALBUMART_TITLE_FILE = TMP_ALBUMART_DIR + "/title.txt";
const ARTDIR = XDG_RUNTIME_DIR + "/sound150/arts";
const ICONDIR = XDG_RUNTIME_DIR + "/sound150/icons";

const MPV_RADIO_PID = XDG_RUNTIME_DIR + "/mpv_radio_PID";

const DESKLET_UUID = "AlbumArt3.0@claudiux";
const DESKLET_DIR = USER_DATA_DIR + "/cinnamon/desklets/" + DESKLET_UUID;
const ENABLED_DESKLETS_KEY = 'enabled-desklets';

var SHOW_MEDIA_OPTICAL = true;


const ENABLED_APPLETS_KEY = "enabled-applets";
const ENABLED_EXTENSIONS_KEY = "enabled-extensions";

// From Cinnamon 6.4, the /org/cinnamon/show-media-keys-osd key
// becomes a boolean, no longer a character string!
const SHOW_MEDIA_KEYS_OSD_KEY = "show-media-keys-osd";

const RUNTIME_DIR = GLib.get_user_runtime_dir();
const R30MPVSOCKET = RUNTIME_DIR + "/mpvradiosocket";

const IS_OSD150_ENABLED = () => {
    var enabled = false;
    const enabledExtensions = global.settings.get_strv(ENABLED_EXTENSIONS_KEY);
    for (let i = 0; i < enabledExtensions.length; i++) {
        if (enabledExtensions[i] == EXTENSION_UUID) {
            enabled = true;
            break;
        }
    }
    return enabled;
}

const IS_OSD150_INSTALLED = () => {
    const OSD150_DIR = USER_DATA_DIR + "/cinnamon/extensions/" + EXTENSION_UUID;
    return GLib.file_test(OSD150_DIR, GLib.FileTest.EXISTS);
}

function run_playerctld() {
    Util.spawnCommandLineAsync("/usr/bin/env bash -C '" + PATH2SCRIPTS + "/run_playerctld.sh'");
}

function kill_playerctld() {
    Util.spawnCommandLineAsync("/usr/bin/env bash -C '" + PATH2SCRIPTS + "/kill_playerctld.sh'");
}

const superRND = (2**31-1)**2;

function randomIntegerInInterval(min, max) {
    return Math.floor(Math.random() * (max - min)) + min;
}

/**
 * DEBUG:
 * Returns whether or not the DEBUG file is present in this applet directory ($ touch DEBUG)
 * Used by the log function above.
 */

function DEBUG() {
    var _debug = Gio.file_new_for_path(USER_DATA_DIR + "/cinnamon/applets/" + UUID + "/DEBUG");
    return _debug.query_exists(null);
};

/**
 * _:
 * @str: string to try to translate.
 * Try firstly with UUID domain, secondly with "cinnamon" domain, then with general domain.
 */
Gettext.bindtextdomain(UUID, USER_DATA_DIR + "/locale");
Gettext.bindtextdomain("cinnamon", "/usr/share/locale");
function _(str) {
    var customTrans = Gettext.dgettext(UUID, str);
    if (customTrans.length > 0 && customTrans !== str)
        return customTrans;
    customTrans = Gettext.dgettext("cinnamon", str);
    if (customTrans.length > 0 && customTrans !== str)
        return customTrans;
    return Gettext.gettext(str);
}

const MSG_RELOAD = _("Reload this applet");
var bidon = _("Package needed!");
bidon = _("Please install: playerctl");
bidon = _("Please install: imagemagick");
bidon = _("Please install: cava");
bidon = "";

// Logging
function log(message, always = false) {
    if (DEBUG() || always)
        global.log("[" + UUID + "]: " + message);
}

function logDebug(message) {
    log(message, true);
}

function logError(error) {
    global.logError("[" + UUID + "]: " + error)
}



/* global values */
const original_players_without_seek_support = [
    "telegram desktop", "totem",
    "xplayer", "gnome-mplayer", "pithos"
]; // Removed: "smplayer"
const original_players_with_seek_support = [
    "clementine", "banshee", "rhythmbox",
    "rhythmbox3", "pragha", "quodlibet",
    "amarok", "xnoise", "gmusicbrowser",
    "vlc", "qmmp", "deadbeef",
    "audacious", "celluloid", "spotify", "mpv", "smplayer",
    "LibreWolf", "Strawberry"
]; // Added: "smplayer", "LibreWolf", "Strawberry"
var players_without_seek_support = original_players_without_seek_support;
var players_with_seek_support = original_players_with_seek_support;

/* dummy vars for translation */
var x = _("Playing");
x = _("Paused");
x = _("Stopped");

const CINNAMON_DESKTOP_SOUNDS = "org.cinnamon.desktop.sound";
const SYSTEM_SOUND_SETTINGS = new Gio.Settings({
    schema_id: CINNAMON_DESKTOP_SOUNDS
});
const OVERAMPLIFICATION_KEY = "allow-amplified-volume";
const VOLUME_SOUND_ENABLED_KEY = "volume-sound-enabled";
const VOLUME_SOUND_FILE_KEY = "volume-sound-file";

var Sound150Applet =
class Sound150Applet extends Applet.TextIconApplet {
    constructor(metadata, orientation, panel_height, instanceId) {
        super(orientation, panel_height, instanceId);

        Util.spawnCommandLine("/usr/bin/env bash -c 'cd %s && chmod 755 *.sh *.py'".format(PATH2SCRIPTS));
        Util.spawnCommandLine("/usr/bin/env bash -c '[[ -d %s ]] || mkdir -p %s'".format(ALBUMART_PICS_DIR, ALBUMART_PICS_DIR));
        Util.spawnCommandLine("/usr/bin/env bash -c '[[ -d %s ]] || mkdir -p %s'".format(ICONDIR, ICONDIR));
        Util.spawnCommandLine("/usr/bin/env bash -c '[[ -d %s ]] || mkdir -p %s'".format(ARTDIR, ARTDIR));
        Util.spawnCommandLine("/usr/bin/env bash -C '" + PATH2SCRIPTS + "/rm_tmp_files.sh'");

        this.orientation = orientation;
        this.isHorizontal = !(this.orientation == St.Side.LEFT || this.orientation == St.Side.RIGHT);
        this.setAllowedLayout(Applet.AllowedLayout.BOTH);

        this.metadata = metadata;
        this.instanceId = instanceId;

        this.identify_path = null;
        this.convert_path = null;
        this.playerctl_path = null;
        var _playerctl = this._playerctl;
        var _imagemagick = this._imagemagick;
        var _cava = this._cava;

        this.themeNode = null;

        this.alreadyCalledBysetAppletTooltip = false;

        this._appVolumeSection = new PopupMenu.PopupMenuSection();
        this._appVolumeSection.actor.clip_to_allocation = true;

        this.real_ui_scale = 1.0;
        this.menuWidth = 450;
        Gio.DBus.session.call(
            'org.cinnamon.Muffin.DisplayConfig',
            '/org/cinnamon/Muffin/DisplayConfig',
            'org.cinnamon.Muffin.DisplayConfig',
            'GetCurrentState',
            null,
            null,
            Gio.DBusCallFlags.NONE,
            -1,
            null,
            (connection, result) => {
                try {
                    const [, physical_monitors, logical_monitors] = connection.call_finish(result).deep_unpack();
                    var scale = 1.0;
                    outer: for (const [, , lm_scale, , , linked_monitors_info] of logical_monitors) {
                        for (const [linked_connector] of linked_monitors_info) {
                            for (const [monitor_info, monitor_modes] of physical_monitors) {
                                if (monitor_info[0] === linked_connector) {
                                    for (const [, , , , , , mode_props] of monitor_modes) {
                                        if (mode_props['is-current']) {
                                            scale = lm_scale;
                                            break outer;
                                        }
                                    }
                                }
                            }
                        }
                    }
                    this.real_ui_scale = scale;
                    this.menuWidth = Math.round(450 * this.real_ui_scale);
                } catch(e) {
                    global.logError("sound150@claudiux: Error getting real UI scale via DBus: " + e);
                }
            });

        this.players_without_seek_support = original_players_without_seek_support;
        this.players_with_seek_support = original_players_with_seek_support;
        this.PERCENT_CHAR = _("%");

        this.gesturesManager = Main.gesturesManager;

        this.oldPlayerIcon0 = null;
        this._ownerChangedId = null;

        this.allowChangeArt = true;

        this.title_text = "";
        this.tooltipForAdvDetection = "";
        this.tooltipForAdvDetectionOLD = "";

        this.startingUp = true;

        this.context_menu_item_configDesklet = null;
        this.context_menu_item_showDesklet = null;
        this.context_menu_item_easyEffects = null;
        this.context_menu_item_pulseEffects = null;
        this.commands_menu_item = null;
        this.context_menu_item_configDesklet = null;
        this.context_menu_item_showDesklet = null;
        this.context_menu_item_showAudioSpectrum = null;
        this._selectOutputDeviceItem = null;
        this._selectInputDeviceItem = null;
        this._launchPlayerItem = null;
        this._chooseActivePlayerItem = null;
        this.mute_out_switch = null;
        this.mute_in_switch = null;
        this._remove_OsdWithNumberATJosephMcc_button = null;

        this.constructor_continuation();
    }

    async constructor_continuation() {
        // Mixer control:
        this._control = new Cvc.MixerControl({
            name: "Sound150 Volume Control"
        });

        // The launch player list
        this._launchPlayerItem = new PopupMenu.PopupSubMenuMenuItem(_("Launch player"));
        // The list to use when switching between active players
        this._chooseActivePlayerItem = new PopupMenu.PopupSubMenuMenuItem(_("Choose player controls"));

        this.settings = new Settings.AppletSettings(this, UUID, this.instanceId);

        this.settings.bind("userMenuWidth", "popup_width");
        this.settings.bind("userMenuHeight", "popup_height");

        this.settings.bind("ignoredInputDevices", "ignoredInputDevices", () => {this._on_reload_this_applet_pressed();});
        this.settings.bind("ignoredOutputDevices", "ignoredOutputDevices", () => {this._on_reload_this_applet_pressed();});
        this.settings.bind("runAsync", "runAsync");
        this.settings.bind("shortenArtistTitle", "shortenArtistTitle");
        this.settings.bind("playerControl", "playerControl", () => {
            this._on_reload_this_applet_pressed();
        });
        this.settings.bind("doNotUsePlayerctld", "doNotUsePlayerctld", () => {
            //~ this._showFixedElements.bind(this);
            this._on_reload_this_applet_pressed();
        });
        if (this._playerctl)
            run_playerctld();
        else
            kill_playerctld();
        this.settings.bind("showMediaOptical", "showMediaOptical", () => {
            SHOW_MEDIA_OPTICAL = this.showMediaOptical;
            this._on_reload_this_applet_pressed();
        });
        this.settings.bind("dontShowAnyImageInMenu", "dontShowAnyImageInMenu", (value) => {
            if (value === true)
                this.showMediaOptical = false;
            SHOW_MEDIA_OPTICAL = this.showMediaOptical;
            this._on_reload_this_applet_pressed();
        });
        SHOW_MEDIA_OPTICAL = this.showMediaOptical;

        this.settings.bind("viewFullAlbumArt", "viewFullAlbumArt", () => {
            this._on_reload_this_applet_pressed();
        });

        this.settings.bind("showBalanceBar", "showBalanceBar", this._showFixedElements.bind(this));

        this.settings.bind("keepAppListOpen", "keepAppListOpen");
        this.settings.bind("appsNotToDisplay", "appsNotToDisplay", () => {
            this._on_reload_this_applet_pressed();
        });
        this.settings.bind("keepOutputListOpen", "keepOutputListOpen");
        this.settings.bind("keepInputListOpen", "keepInputListOpen");
        this.settings.bind("keepCommandListOpen", "keepCommandListOpen");

        this.settings.bind("muteSoundOnClosing", "muteSoundOnClosing");
        this.settings.bind("startupVolume", "startupVolume");
        this.settings.bind("showOSDonFullscreen", "showOSDonFullscreen");
        this.settings.bind("showOSDonStartup", "showOSDonStartup");
        this.settings.bind("showPercent", "showPercent", () => {
            this.PERCENT_CHAR = (this.showPercent) ? _("%") : "";
        });
        this.PERCENT_CHAR = (this.showPercent) ? _("%") : "";

        this.settings.bind("showBarLevel", "showBarLevel");
        this.settings.bind("showOSD150SettingsBtn", "showOSD150SettingsBtn");
        this.settings.bind("showVolumeValue", "showVolumeValue");

        this.settings.bind("OSDhorizontal", "OSDhorizontal",
            () => {
                this.on_OSDhorizontal_changed();
            }
        );
        this.on_OSDhorizontal_changed();

        this.seekerTooltipDelay = 500;
        this.settings.bind("soundATcinnamonDOTorg_is_loaded", "soundATcinnamonDOTorg_is_loaded");
        this.settings.bind("OsdWithNumberATJosephMcc_is_loaded", "OsdWithNumberATJosephMcc_is_loaded");
        this.settings.bind("showplayername", "showplayername", () => {
            this.on_settings_changed()
        });
        this.settings.bind("showtrack", "showtrack", () => {
            this.on_settings_changed()
        });
        this.settings.bind("middleClickAction", "middleClickAction");
        this.settings.bind("middleShiftClickAction", "middleShiftClickAction");
        this.settings.bind("horizontalScroll", "horizontalScroll");

        this.settings.bind("audioSpectrumEnabled", "audioSpectrumEnabled", this.on_spectrum_settings_changed.bind(this));
        this.settings.bind("audioSpectrumBars", "audioSpectrumBars", this.on_spectrum_settings_changed.bind(this));
        this.settings.bind("audioSpectrumBarWidth", "audioSpectrumBarWidth", this.on_spectrum_settings_changed.bind(this));
        this.settings.bind("audioSpectrumFramerate", "audioSpectrumFramerate", this.on_spectrum_settings_changed.bind(this));
        this.settings.bind("audioSpectrumSeparator", "audioSpectrumSeparator", this.on_spectrum_settings_changed.bind(this));
        this.settings.bind("audioSpectrumSensitivity", "audioSpectrumSensitivity", this.on_spectrum_settings_changed.bind(this));
        this.settings.bind("audioSpectrumSkin", "audioSpectrumSkin", this.on_spectrum_settings_changed.bind(this));
        this.settings.bind("showalbum", "showalbum", () => {
            this.on_settings_changed()
        });
        this.settings.bind("keepAlbumArtIcon", "keepAlbumArtIcon", (value) => {
            this.on_settings_changed();
            if (value)
                this._on_reload_this_applet_pressed();
        });
        this.settings.bind("showalbumButForSites", "showalbumButForSites");
        this.settings.bind("truncatetext", "truncatetext", () => {
            this.on_settings_changed()
        });
        this.settings.bind("singleline", "singleline", () => {
            this.on_settings_changed()
        });
        this.settings.bind("toolongchars", "toolongchars", () => {
            this.on_settings_changed()
        });
        this.settings.bind("appletLabelFontSize", "appletLabelFontSize", this.on_LabelFontSize_changed.bind(this));
        this.keepAlbumAspectRatio = true; //forced.
        this.settings.bind("hideSystray", "hideSystray", () => {
            if (this.hideSystray) this.registerSystrayIcons();
            else this.unregisterSystrayIcons();
        });

        this.settings.bind("extendedPlayerControl", "extendedPlayerControl", () => {
            for (let i in this._players)
                this._players[i].onSettingsChanged();
        });
        this.settings.bind("avoidTwice", "avoidTwice", this._updatePlayerMenuItems);


        this.settings.bind("_knownPlayers", "_knownPlayers");
        if (this.hideSystray) this.registerSystrayIcons();

        this.settings.bind("keyOpen", "keyOpen", () => {
            this._setKeybinding()
        });
        this.settings.bind("keySwitchPlayer", "keySwitchPlayer", () => {
            this._setKeybinding()
        });
        this.settings.bind("keyBalanceLeft", "keyBalanceLeft", () => {
            this._setKeybinding()
        });
        this.settings.bind("keyBalanceRight", "keyBalanceRight", () => {
            this._setKeybinding()
        });
        this.settings.bind("keyBalanceCenter", "keyBalanceCenter", () => {
            this._setKeybinding()
        });

        this.settings.bind("magneticOn", "magneticOn", () => this._on_sound_settings_change());
        this.settings.bind("magnetic25On", "magnetic25On", () => this._on_sound_settings_change());

        this.settings.bind("adaptColor", "adaptColor", () => this._on_sound_settings_change());
        this.settings.bind("color0_100", "color0_100", () => this._on_sound_settings_change());
        this.settings.bind("color101_115", "color101_115", () => this._on_sound_settings_change());
        this.settings.bind("color116_130", "color116_130", () => this._on_sound_settings_change());
        this.settings.bind("color131_150", "color131_150", () => this._on_sound_settings_change());
        this.settings.bind("reverseScrolling", "reverseScrolling");
        this.settings.bind("reverseScrollingTouchpad", "reverseScrollingTouchpad");


        this.settings.bind("tooltipShowVolume", "tooltipShowVolume", () => {
            this.on_settings_changed()
        });
        this.settings.bind("tooltipShowPlayer", "tooltipShowPlayer", () => {
            this.on_settings_changed()
        });
        this.settings.bind("tooltipShowArtistTitle", "tooltipShowArtistTitle", () => {
            this.on_settings_changed()
        });

        this.settings.bind("alwaysCanChangeMic", "alwaysCanChangeMic", () => {
            this.on_settings_changed()
        });

        this.settings.setValue("volumeSoundFile", SYSTEM_SOUND_SETTINGS.get_string(VOLUME_SOUND_FILE_KEY));
        this.settings.bind("volumeSoundFile", "volumeSoundFile", this.on_volumeSoundFile_changed);
        this.settings.setValue("volumeSoundEnabled", SYSTEM_SOUND_SETTINGS.get_boolean(VOLUME_SOUND_ENABLED_KEY));
        this.settings.bind("volumeSoundEnabled", "volumeSoundEnabled", this.on_volumeSoundEnabled_changed);
        this.settings.bind("maxVolume", "maxVolume", (value) => this._on_maxVolume_changed(value));
        this.settings.bind("balance", "balance");
        this.settings.bind("volume", "volume");

        this.old_volume = this.volume;
        this.settings.setValue("showMediaKeysOSD", global.settings.get_boolean(SHOW_MEDIA_KEYS_OSD_KEY));
        this.settings.bind("showMediaKeysOSD", "showMediaKeysOSD", () => {
            this.on_showMediaKeysOSD_changed()
        });

        this.settings.bind("mic-level", "mic_level");
        this.settings.bind("showVolumeLevelNearIcon", "showVolumeLevelNearIcon", () => {
            this.volume_near_icon("settings: showVolumeLevelNearIcon")
        });
        this.settings.bind("showMicMutedOnIcon", "showMicMutedOnIcon", () => {
            this._on_sound_settings_change()
        });
        this.settings.bind("showMicUnmutedOnIcon", "showMicUnmutedOnIcon", () => {
            this._on_sound_settings_change()
        });
        this.settings.bind("redefine-volume-keybindings", "redefine_volume_keybindings", () => {
            this._setKeybinding()
        });
        this.settings.bind("audio-stop", "audio_stop", () => {
            this._setKeybinding()
        });
        this.settings.bind("pause-on-off", "pause_on_off", () => {
            this._setKeybinding()
        });
        this.settings.bind("volume-mute", "volume_mute", () => {
            this._setKeybinding()
        });
        this.settings.bind("volume-up", "volume_up", () => {
            this._setKeybinding()
        });
        this.settings.bind("volume-down", "volume_down", () => {
            this._setKeybinding()
        });
        this.settings.bind("audio-next", "audio_next", () => {
            this._setKeybinding()
        });
        this.settings.bind("audio-prev", "audio_prev", () => {
            this._setKeybinding()
        });
        this.settings.bind("mic-mute", "mic_mute", () => {
            this._setKeybinding()
        });

        this.settings.bind("VOLUME_ADJUSTMENT_STEP", "VOLUME_ADJUSTMENT_STEP");

        this.settings.bind("stepVolume", "stepVolume", () => {
            var sv = this.settings.getValue("stepVolume");
            var vu = this.settings.getValue("volume-up");
            var old_VAS = Math.round(this.VOLUME_ADJUSTMENT_STEP * 100);
            this.VOLUME_ADJUSTMENT_STEP = sv / 100;
            if (old_VAS == 5 && sv != 5 && vu.length <= 2) {
                this.settings.setValue("redefine-volume-keybindings", true);
                this._set_shortcuts_as_default();
                this._setKeybinding();
            }
        });
        this.VOLUME_ADJUSTMENT_STEP = this.settings.getValue("stepVolume") / 100;

        // Custom commands:
        this.settings.bind("custom-commands-list", "custom_commands");

        // Whether sound@cinnamon.org is loaded:
        var enabledApplets = global.settings.get_strv(ENABLED_APPLETS_KEY);
        var _soundATcinnamonDOTorg_is_loaded = false;
        for (let appData of enabledApplets) {
            if (appData.toString().split(":")[3] === "sound@cinnamon.org") {
                _soundATcinnamonDOTorg_is_loaded = true;
                break;
            }
        }
        this.settings.setValue("soundATcinnamonDOTorg_is_loaded", _soundATcinnamonDOTorg_is_loaded);

        // Whether OsdWithNumber@JosephMcc is loaded:
        this.OsdWithNumberATJosephMcc_is_loaded = this.OsdWithNumberATJosephMcc_is_loaded_internal;

        // Advertisements:
        this.settings.bind("adv_avoid", "adv_avoid");
        this.settings.bind("adv_volume", "adv_volume");
        this.settings.bind("adv_old_volume", "adv_old_volume");
        this.settings.bind("adv_icon", "adv_icon");
        this.adv_icon = this.adv_icon.replace("~/", HOME_DIR + "/");
        this.settings.bind("adv_list", "adv_list");

        Main.themeManager.connect("theme-set", () => {
            this._theme_set()
        });

        this.menuManager = new PopupMenu.PopupMenuManager(this);
        this.menu = new Applet.AppletPopupMenu(this, this.orientation);
        this.menu.box.clip_to_allocation = true;
        this.menuManager.addMenu(this.menu);
        this._resizer = new Applet.PopupResizeHandler(
            this.menu.actor,
            () => this.orientation,
            (w,h) => this._onBoxResized(Math.max(w, 300 * this.real_ui_scale), h),
            () => this.popup_width * this.real_ui_scale,
            () => this.popup_height * this.real_ui_scale
        );

        this.set_applet_icon_symbolic_name("audio-x-generic");

        this.mute_out_switch = new PopupMenu.PopupSwitchIconMenuItem(_("Mute output"), false, "audio-volume-muted-symbolic", St.IconType.SYMBOLIC);
        this.mute_in_switch = new PopupMenu.PopupSwitchIconMenuItem(_("Mute input"), false, "microphone-sensitivity-muted-symbolic", St.IconType.SYMBOLIC);
        this._applet_context_menu.addMenuItem(this.mute_out_switch);
        this._applet_context_menu.addMenuItem(this.mute_in_switch);
        if (this.alwaysCanChangeMic)
            this.mute_in_switch.actor.show();
        else
            this.mute_in_switch.actor.hide();

        this._applet_context_menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());

        this._players = {};
        this._playerItems = [];
        this._activePlayer = null;

        if (this.playerControl) {
            Interfaces.getDBusAsync((proxy, error) => {
                if (error) {
                    // ?? what else should we do if we fail completely here?
                    throw error;
                }

                this._dbus = proxy;

                // player DBus name pattern
                var name_regex = /^org\.mpris\.MediaPlayer2\./;
                // load players
                this._dbus.ListNamesRemote((names) => {
                    for (let n in names[0]) {
                        var name = names[0][n];
                        if (name_regex.test(name) && !this._ignorePlayerName(name)) {
                            this._dbus.GetNameOwnerRemote(name, (owner) => this._addPlayer(name, owner[0]));
                        }
                    }
                });

                // watch players
                this._ownerChangedId = this._dbus.connectSignal("NameOwnerChanged",
                    (proxy, sender, [name, old_owner, new_owner]) => {
                        if (name_regex.test(name) && !this._ignorePlayerName(name)) {
                            if (new_owner && !old_owner) {
                                this._addPlayer(name, new_owner);
                            } else if (old_owner && !new_owner) {
                                this._removePlayer(name, old_owner);
                            } else {
                                this._changePlayerOwner(name, old_owner, new_owner);
                            }
                        }
                    }
                );
            });
        }

        // Mixer control signals:
        this._control.connect("state-changed", (...args) => this._onControlStateChanged(...args));

        this._control.connect("output-added", (...args) => this._onDeviceAdded(...args, "output"));
        this._control.connect("output-removed", (...args) => this._onDeviceRemoved(...args, "output"));
        this._control.connect("active-output-update", (...args) => this._onDeviceUpdate(...args, "output"));

        this._control.connect("input-added", (...args) => this._onDeviceAdded(...args, "input"));
        this._control.connect("input-removed", (...args) => this._onDeviceRemoved(...args, "input"));
        this._control.connect("active-input-update", (...args) => this._onDeviceUpdate(...args, "input"));

        this._control.connect("stream-added", (...args) => this._onStreamAdded(...args));
        this._control.connect("stream-removed", (...args) => this._onStreamRemoved(...args));

        this._volumeNorm = this._control.get_vol_max_norm();
        this._volumeMax = this._volumeNorm;

        this._streams = [];
        this._devices = [];
        this._recordingAppsNum = 0;

        this._output = null;
        this._outputMutedId = null;
        this._outputIcon = "audio-volume-muted-symbolic";
        this._playerIcon = [null, false];

        this._channelMap = null;

        this._input = null;
        this._inputMutedId = null;

        this._icon_name = '';
        this._icon_path = null;
        this._iconTimeoutId = null;
        this._artDirChangedId = null;
        this._loopArtFetchedForTitle = null;
        this._loopArtSongArtKey = null;
        this._iconLooping = true;

        this.scrollEventId = this.actor.connect("scroll-event", (...args) => this._onScrollEvent(...args));
        this.keypressEventId = this.actor.connect("key-press-event", (...args) => this._onKeyPressEvent(...args));
        this.enterEventId = this.actor.connect("enter-event", (actor, event) => this.on_enter_event(actor, event));
        this.leaveEventId = this.actor.connect("leave-event", (actor, event) => this.on_leave_event(actor, event));

        this._outputApplicationsMenu = new PopupMenu.PopupSubMenuMenuItem(_("Applications"));
        this._selectOutputDeviceItem = new PopupMenu.PopupSubMenuMenuItem(_("Output device"));
        this._appVolumeSection.addMenuItem(this._outputApplicationsMenu);
        this._appVolumeSection.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
        this._applet_context_menu.addMenuItem(this._selectOutputDeviceItem);
        this._outputApplicationsMenu.actor.hide();
        this._appVolumeSection.actor.hide();
        this._selectOutputDeviceItem.actor.hide();

        this._inputSection = new PopupMenu.PopupMenuSection();
        this._inputVolumeSection = new VolumeSlider(this, null, _("Microphone"), null);
        this._inputVolumeSection.connect("values-changed", (...args) => this._inputValuesChanged(...args));
        this._selectInputDeviceItem = new PopupMenu.PopupSubMenuMenuItem(_("Input device"));
        //this._inputSection.addMenuItem(this._inputVolumeSection);
        this._inputSection.addMenuItem(this._selectInputDeviceItem);
        this._applet_context_menu.addMenuItem(this._inputSection);

        this._selectInputDeviceItem.actor.show(); //.hide();
        this._inputSection.actor.show(); //.hide();

        this._applet_context_menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());

        var easy_effects = this.get_effects("Easy Effects");
        if (easy_effects) {
            this.context_menu_item_easyEffects = new PopupMenu.PopupIconMenuItem(_("Easy Effects"), "easyeffects", St.IconType.SYMBOLIC);
            this.context_menu_item_easyEffects.connect("activate", async () => {
                Util.spawnCommandLine("%s".format(easy_effects))
            });
            this._applet_context_menu.addMenuItem(this.context_menu_item_easyEffects);
        }

        var pulse_effects = this.get_effects("PulseEffects");
        if (pulse_effects) {
            this.context_menu_item_pulseEffects = new PopupMenu.PopupIconMenuItem(_("Pulse Effects"), "pulseeffects", St.IconType.SYMBOLIC);
            this.context_menu_item_pulseEffects.connect("activate", async () => {
                Util.spawnCommandLine("%s".format(pulse_effects))
            });
            this._applet_context_menu.addMenuItem(this.context_menu_item_pulseEffects);
        }

        // Custom commands:
        if (this.custom_commands.length > 0) {
            this.commands_menu_item = new PopupMenu.PopupSubMenuMenuItem(_("Commands"));
            for (let c of this.custom_commands) {
                this.commands_menu_item.menu.addAction(c["title"], () => {
                    if (this.runAsync)
                        Util.spawnCommandLineAsync(`${c["command"]}`);
                    else
                        Util.spawnCommandLine(`${c["command"]}`);
                });
            }
            this._applet_context_menu.addMenuItem(this.commands_menu_item);
        }

        if (this.context_menu_item_configDesklet == null) { // 'Album Art desklet settings'
            this.context_menu_item_configDesklet = new PopupMenu.PopupIconMenuItem(_("Album Art desklet settings"), "system-run", St.IconType.SYMBOLIC);
            this.context_menu_item_configDesklet.connect('activate', () => {
                this.on_desklet_open_settings_button_clicked()
            });
        }

        if (this.context_menu_item_showDesklet == null) { // switch 'Show AlbumArt3.0 desklet'
            this.context_menu_item_showDesklet = new PopupMenu.PopupSwitchMenuItem(_("Show Album Art on desktop"),
                this.show_desklet,
                null);
            this.context_menu_item_showDesklet.connect("toggled", () => {
                this._on_context_menu_item_showDesklet_toggled();
            });
        }
        this._applet_context_menu.addMenuItem(this.context_menu_item_showDesklet);
        this._applet_context_menu.addMenuItem(this.context_menu_item_configDesklet);

        // button Show Audio Spectrum
        await find_program_in_path("cava").then( (result) => {
            Paths["cava"] = result;
            if (Paths["cava"] != null && this.context_menu_item_showAudioSpectrum == null) {
                this._applet_context_menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
                this.context_menu_item_showAudioSpectrum = new PopupMenu.PopupSwitchMenuItem(_("Show Audio Spectrum"), //"xsi-network-cellular-signal-excellent-symbolic", St.IconType.SYMBOLIC);
                    this.audioSpectrumEnabled,
                    null);
                this.context_menu_item_showAudioSpectrum.connect("toggled", () => {
                    this._on_context_menu_item_showAudioSpectrum_toggled();
                });
                this._applet_context_menu.addMenuItem(this.context_menu_item_showAudioSpectrum);
            }
        }).catch(e => {});

        // button Reload this applet
        this._applet_context_menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
        var _reload_button = new PopupMenu.PopupIconMenuItem(MSG_RELOAD, "restart", St.IconType.SYMBOLIC);
        _reload_button.connect("activate", (event) => this._on_reload_this_applet_pressed());
        this._applet_context_menu.addMenuItem(_reload_button);

        this._showFixedElements();

        this.mute_out_switch.connect("toggled", () => this._toggle_out_mute());
        this.mute_in_switch.connect("toggled", () => this._toggle_in_mute());

        this._control.open();

        this._volumeControlShown = false;

        this.set_show_label_in_vertical_panels(false);

        var appsys = Cinnamon.AppSystem.get_default();
        appsys.connect("installed-changed", () => this._updateLaunchPlayer());

        SYSTEM_SOUND_SETTINGS.connect("changed::" + OVERAMPLIFICATION_KEY, () => this._on_sound_settings_change());

        var mv = 1 * this.maxVolume;
        this._on_maxVolume_changed(mv);
    }

    is_fullscreen() {
        if (this.showOSDonFullscreen) return false;
        return global.display.get_monitor_in_fullscreen(this.panel.monitorIndex);
    }

    _onBoxResized(width, height) {
        this.menu.actor.set_width(width);
        this.menu.actor.set_height(height);
        if (!this._resizer.resizingInProgress) {
           this.popup_width = Math.max( Math.round(width / this.real_ui_scale), 450 );
           this.popup_height = Math.round(height / this.real_ui_scale);
        }
    }

    monitor_icon_dir() {
        this.unmonitor_icon_dir();
        const icon_dir = Gio.file_new_for_path(ICONDIR);
        this.iconsMonitor = icon_dir.monitor_directory(Gio.FileMonitorFlags.WATCH_MOVES, new Gio.Cancellable());
        this.iconsMonitorId = this.iconsMonitor.connect("changed", () => { this.on_icon_dir_changed() });
    }

    unmonitor_icon_dir() {
        if (this.iconsMonitor == null || this.iconsMonitorId == null || this.iconsMonitor.is_cancelled()) return;

        this.iconsMonitor.disconnect(this.iconsMonitorId);
        if (! this.iconsMonitor.is_cancelled() )
            this.iconsMonitor.cancel();
        this.iconsMonitor = null;
        this.iconsMonitorId = null;
    }

    monitor_art_dir() {
        this.unmonitor_art_dir();
        const icon_dir = Gio.file_new_for_path(ICONDIR);
        const art_dir = Gio.file_new_for_path(ARTDIR);

        this.artsMonitor = art_dir.monitor_directory(Gio.FileMonitorFlags.WATCH_MOVES, new Gio.Cancellable());
        this.artsMonitorId = this.artsMonitor.connect("changed", () => { this.on_art_dir_changed() });
    }

     unmonitor_art_dir() {
        if (this._artDirChangedId != null) {
            clearTimeout(this._artDirChangedId);
            this._artDirChangedId = null;
        }

        if (this.artsMonitor == null || this.artsMonitorId == null || this.artsMonitor.is_cancelled()) return;

        this.artsMonitor.disconnect(this.artsMonitorId);
        if (! this.artsMonitor.is_cancelled() )
            this.artsMonitor.cancel();
        this.artsMonitor = null;
        this.artsMonitorId = null;
    }

    on_icon_dir_changed() {
        if (!this.showalbum) return;
        const icon_dir = Gio.file_new_for_path(ICONDIR);
        var children = icon_dir.enumerate_children("standard::*", Gio.FileQueryInfoFlags.NONE, null);
        var icon = children.next_file(null);
        if (icon != null) {
            var name = icon.get_name();
            var _icon_path = ICONDIR + "/" + name;
            var _albumart_path = ALBUMART_PICS_DIR + "/" + name;
            if (this._players[this._activePlayer]) {
                if (GLib.file_test(_albumart_path, GLib.FileTest.EXISTS)) {
                    this._players[this._activePlayer]._showCover(_albumart_path);
                } else {
                    _albumart_path = ARTDIR + "/" + name;
                    if (GLib.file_test(_albumart_path, GLib.FileTest.EXISTS)) {
                        this._players[this._activePlayer]._showCover(_albumart_path);
                    }
                }

            }
            var idto = setTimeout( () => {
                    if (idto && source_exists(idto))
                        clearTimeout(idto);
                    if (this._playerIcon && this._playerIcon[0]) {
                        this._playerIcon[0] = _icon_path;
                        this._icon_path = _icon_path;
                        this.setAppletIcon(true, true);
                    }
                },
                300
            );
        }
        children.close(null);
    }

    on_art_dir_changed() {
        if (this._artDirChangedId != null)
            clearTimeout(this._artDirChangedId);
        this._artDirChangedId = setTimeout(() => {
            this._artDirChangedId = null;
            this._on_art_dir_changed_real();
        }, 500);
    }

    _on_art_dir_changed_real() {
        const icon_dir = Gio.file_new_for_path(ICONDIR);
        const art_dir = Gio.file_new_for_path(ARTDIR);
        const make_icon_script = `${PATH2SCRIPTS}/make_icon.sh`;
        var children_icon = icon_dir.enumerate_children("standard::*", Gio.FileQueryInfoFlags.NONE, null);
        var children_art = art_dir.enumerate_children("standard::*", Gio.FileQueryInfoFlags.NONE, null);

        var art = children_art.next_file(null);
        if (art == null) {
            children_art.close(null);
            children_icon.close(null);
            return
        }

        var name = art.get_name();
        var _art_path = ARTDIR + "/" + name;
        var _art = Gio.File.new_for_path(_art_path);
        var _icon_path = ICONDIR + "/" + name;
        var _icon = Gio.File.new_for_path(_icon_path);
        if (! GLib.file_test(_icon_path, GLib.FileTest.EXISTS)) {
            _art_path = _art_path.replace("file://", "");
            Util.spawnCommandLineAsync(`${make_icon_script} "${_art_path}"`);
        }

        children_art.close(null);
        children_icon.close(null);
    }

    on_enter_event(actor, event) {
        this.isActorEntered = true;
        this.highlight(false);
        if (IS_OSD150_ENABLED() && GLib.file_test(USER_DATA_DIR + "/cinnamon/extensions/OSD150@claudiux/settings-schema.json", GLib.FileTest.EXISTS)) {
            if (!this.showOSD150SettingsBtn)
                this.showOSD150SettingsBtn = true;
        } else {
            if (this.showOSD150SettingsBtn)
                this.showOSD150SettingsBtn = false;
        }
        this.on_icon_dir_changed();
        if (this.context_menu_item_configDesklet != null)
            this.context_menu_item_configDesklet.actor.visible = this.show_desklet;
        if (this.context_menu_item_showDesklet != null)
            this.context_menu_item_showDesklet._switch.setToggleState(this.show_desklet);
        if (this._outputApplicationsMenu != null && this._outputApplicationsMenu.menu != null) {
            if (this._outputApplicationsMenu.menu.numMenuItems === 0)
                this._outputApplicationsMenu.actor.hide();
            else
                this._outputApplicationsMenu.actor.show();
            if (this.keepAppListOpen)
                this._outputApplicationsMenu.menu.open();
            else
                this._outputApplicationsMenu.menu.close();
        }
        if (this.commands_menu_item != null && this.commands_menu_item.menu != null) {
            if (this.keepCommandListOpen)
                this.commands_menu_item.menu.open();
            else
                this.commands_menu_item.menu.close();
        }
        if (this._selectOutputDeviceItem != null && this._selectOutputDeviceItem.menu != null) {
            if (this.keepOutputListOpen)
                this._selectOutputDeviceItem.menu.open();
            else
                this._selectOutputDeviceItem.menu.close();
        }
        if (this._selectInputDeviceItem != null && this._selectInputDeviceItem.menu != null) {
            if (this.keepInputListOpen)
                this._selectInputDeviceItem.menu.open();
            else
                this._selectInputDeviceItem.menu.close();
        }
        if (this.onEnterEventInterval) {
            clearInterval(this.onEnterEventInterval);
            this.onEnterEventInterval = null;
        }
        this.onEnterEventInterval = setInterval( () => {
                // The leave-event is lost while another applet's menu holds the grab,
                // so check where the pointer really is.
                var [x, y] = global.get_pointer();
                var [ax, ay] = this.actor.get_transformed_position();
                var [w, h] = this.actor.get_transformed_size();
                if (x < ax || x >= ax + w || y < ay || y >= ay + h) {
                    clearInterval(this.onEnterEventInterval);
                    this.onEnterEventInterval = null;
                    this.isActorEntered = false;
                    if (this._applet_tooltip)
                        this._applet_tooltip.hide();
                    return;
                }
                this.setAppletTooltip();
                this._applet_tooltip.show();
            },
            3000
        );
    }

    on_leave_event(actor, event) {
        this.isActorEntered = false;
        this.highlight(false);
        if (this._activePlayer && this._players[this._activePlayer])
            this.setAppletTextIcon(this._players[this._activePlayer], true);
        else
            this.setAppletTextIcon();


        if (this.onEnterEventInterval != null) {
            clearInterval(this.onEnterEventInterval);
            this.onEnterEventInterval = false;
        }
        this.isActorEntered = false;

        var _to = setTimeout( () => {
            this.isActorEntered = false;
            if (_to && source_exists(_to))
                clearTimeout(_to);
            if (this._applet_tooltip)
                this._applet_tooltip.hide();
        }, 3000);
    }

    _on_context_menu_item_showAudioSpectrum_toggled() {
        this.audioSpectrumEnabled = !this.audioSpectrumEnabled;
        this._applet_context_menu.close();
        this.on_spectrum_settings_changed();
    }

    _on_context_menu_item_showDesklet_toggled() {
        this._is_desklet_activated();
        if (!this.show_desklet) {
            Util.spawn(["touch", ALBUMART_ON]);
            if (!this.desklet_is_activated) {
                var command, Button1, Button2, summary, body;
                if (!GLib.file_test(DESKLET_DIR + "/metadata.json", GLib.FileTest.EXISTS)) {
                    // The 'Album Art 3.0' desklet wasn't installed.
                    this._applet_context_menu.close();
                    summary = _("You need the 'Album Art 3.0' desklet");
                    body = _("You can install it by clicking on the first button and then searching for Album.");
                    Button1 = _("Desklets");
                    Button2 = _("Cancel");
                    command = `notify-send -u critical --icon="cs-desklets-symbolic" --action="opt1=${Button1}" --action="opt2=${Button2}" "${summary}" "${body}"`;
                    Util.spawnCommandLineAsyncIO(
                        command,
                        (stdout, stderr, exitCode) => {
                        if (exitCode === 0) {
                            if (stdout.startsWith("opt1")) {
                                Util.spawn(["cinnamon-settings", "desklets", "-t", "1"]);
                            }
                        }
                    }
                  );
                } else {
                    // The 'Album Art 3.0' desklet is installed but wasn't activated.
                    this._applet_context_menu.close();
                    summary = _("You need to activate the 'Album Art 3.0' desklet");
                    body = _("You can activate it by clicking on the first button, then searching for Album and adding it with button [+].");
                    Button1 = _("Desklets");
                    Button2 = _("Cancel");
                    command = `notify-send -u critical --icon="cs-desklets-symbolic" --action="opt1=${Button1}" --action="opt2=${Button2}" "${summary}" "${body}"`;
                    Util.spawnCommandLineAsyncIO(
                        command,
                        (stdout, stderr, exitCode) => {
                            if (exitCode === 0) {
                                if (stdout.startsWith("opt1")) {
                                    Util.spawn(["cinnamon-settings", "desklets"]);
                                }
                            }
                        }
                    );
                }
            }
        } else {
            Util.spawn(["rm", "-f", ALBUMART_ON]);
        }
        var _to = setTimeout( () => {
            if (_to && source_exists(_to))
                clearTimeout(_to);
            if (this.context_menu_item_configDesklet != null)
                this.context_menu_item_configDesklet.actor.visible = this.show_desklet;
            if (this.context_menu_item_showDesklet != null && this.context_menu_item_showDesklet._switch != null)
                this.context_menu_item_showDesklet._switch.setToggleState(this.show_desklet);
        }, 300);
    } // End of _on_context_menu_item_showDesklet_toggled

    on_OSDhorizontal_changed() {
        if (!this.OSDhorizontal) return;
        if (IS_OSD150_ENABLED()) {
            return;
        } else {
            const Button2 = _("Cancel");
            const summary = _("Enhanced Sound applet");
            var Button1, body;
            if (IS_OSD150_INSTALLED()) {
                Button1 = _("Enable the OSD150 extension");
                body = _("To obtain an horizontal OSD, you need to enable the OSD150 extension.");
                Util.spawnCommandLineAsyncIO(
                    `notify-send -u critical --icon="audio-volume-overamplified-symbolic" --action="opt1=${Button1}" --action="opt2=${Button2}" "${summary}" "${body}"`,
                    (stdout, stderr, exitCode) => {
                        if (exitCode === 0) {
                            if (stdout.startsWith("opt1")) {
                                this.install_OSD150();
                            } else {
                                this.OSDhorizontal = false;
                            }
                        } else {
                            this.OSDhorizontal = false;
                        }
                    }, {}
                );
            } else {
                Button1 = _("Download the OSD150 extension");
                body = _("To obtain an horizontal OSD, you need to download the OSD150 extension.\nClick on the Download button then search for OSD150 and select the ⬇ button.");
                Util.spawnCommandLineAsyncIO(
                    `notify-send -u critical --icon="audio-volume-overamplified-symbolic" --action="opt1=${Button1}" --action="opt2=${Button2}" "${summary}" "${body}"`,
                    (stdout, stderr, exitCode) => {
                        if (exitCode === 0) {
                            //~ logDebug("stdout: " + stdout + " " + typeof stdout);
                            if (stdout.startsWith("opt1")) {
                                Util.spawnCommandLineAsync("cinnamon-settings extensions -t 1");
                            } else {
                                this.OSDhorizontal = false;
                            }
                        } else {
                            this.OSDhorizontal = false;
                        }
                    }, {}
                );
            }
        }
    }

    on_volumeSoundFile_changed() {
        SYSTEM_SOUND_SETTINGS.set_string(VOLUME_SOUND_FILE_KEY, this.volumeSoundFile);
    }

    on_volumeSoundEnabled_changed() {
        SYSTEM_SOUND_SETTINGS.set_boolean(VOLUME_SOUND_ENABLED_KEY, this.volumeSoundEnabled);
    }

    on_showMediaKeysOSD_changed() {
        global.settings.set_boolean(SHOW_MEDIA_KEYS_OSD_KEY, this.showMediaKeysOSD);
    }

    _on_remove_OsdWithNumber_from_extensions() {
        const TO_REMOVE = "OsdWithNumber@JosephMcc";
        var dialog = new ModalDialog.ConfirmDialog(
            _("Are you sure you want to remove '%s'?").format(TO_REMOVE),
            () => {
                Extension.unloadExtension(TO_REMOVE, Extension.Type.EXTENSION, false, false);

                var oldList = global.settings.get_strv(ENABLED_EXTENSIONS_KEY);
                var newList = [];

                for (let i = 0; i < oldList.length; i++) {
                    var info = oldList[i];
                    if (info != TO_REMOVE) {
                        newList.push(oldList[i]);
                    }
                }
                global.settings.set_strv(ENABLED_EXTENSIONS_KEY, newList);
                this.settings.setValue("OsdWithNumberATJosephMcc_is_loaded", false);
            }
        );
        dialog.open();
    }

    _on_remove_soundATcinnamonDOTorg_from_panels() {
        const TO_REMOVE = "sound@cinnamon.org";
        var dialog = new ModalDialog.ConfirmDialog(
            _("Are you sure you want to remove '%s'?").format(TO_REMOVE),
            () => {
                Extension.unloadExtension(TO_REMOVE, Extension.Type.APPLET, false, false);

                var oldList = global.settings.get_strv(ENABLED_APPLETS_KEY);
                var newList = [];

                for (let i = 0; i < oldList.length; i++) {
                    var info = oldList[i].split(":");
                    if (info[3] != TO_REMOVE) {
                        newList.push(oldList[i]);
                    }
                }
                global.settings.set_strv(ENABLED_APPLETS_KEY, newList);
                this.settings.setValue("soundATcinnamonDOTorg_is_loaded", false);
                this._on_reload_this_applet_pressed();
            }
        );
        dialog.open();
    }

    get_effects(name) {
        var commandline = null;
        var appsys = Cinnamon.AppSystem.get_default();
        const dirs = [];
        const iter = appsys.get_tree().get_root_directory().iter();
        const CMenu = imports.gi.CMenu;

        var nextType;
        while ((nextType = iter.next()) !== CMenu.TreeItemType.INVALID) {
            if (nextType === CMenu.TreeItemType.DIRECTORY) {
                dirs.push(iter.get_directory());
            }

            dirs.forEach(dir => {
                if (!dir.get_is_nodisplay()) {
                    const dirId = dir.get_menu_id();
                    if (dirId === "Multimedia") {
                        const dirIter = dir.iter();
                        var nextTypeDir;
                        while ((nextTypeDir = dirIter.next()) !== CMenu.TreeItemType.INVALID) {
                            const entry = dirIter.get_entry();
                            if (entry == null) continue;
                            const appInfo = entry.get_app_info();
                            if (appInfo && !appInfo.get_nodisplay()) {
                                const id = entry.get_desktop_file_id();
                                const app = appsys.lookup_app(id);
                                if (app.get_name() == name) {
                                    commandline = appInfo.get_commandline();
                                    break;
                                }
                            }
                        }
                    }
                }
            });
        }
        return commandline;
    }

    _balanceLeft() {
        var bal = this.balance;
        this.balance = Math.max(
            0,
            bal - 0.05
        );
        if (this._channelMap)
            this._channelMap.set_balance(2 * this.balance - 1);
    }

    _balanceRight() {
        var bal = this.balance;
        this.balance = Math.min(
            1,
            bal + 0.05
        );
        if (this._channelMap)
            this._channelMap.set_balance(2 * this.balance - 1);
    }

    _balanceCenter() {
        this.balance = 0.5;
        if (this._channelMap)
            this._channelMap.set_balance(0);
    }

    _setKeybinding() {
        Main.keybindingManager.addHotKey("balance-left-" + this.instance_id, this.keyBalanceLeft, () => {
            this._balanceLeft()
        });
        Main.keybindingManager.addHotKey("balance-right-" + this.instance_id, this.keyBalanceRight, () => {
            this._balanceRight()
        });
        Main.keybindingManager.addHotKey("balance-center-" + this.instance_id, this.keyBalanceCenter, () => {
            this._balanceCenter()
        });
        Main.keybindingManager.addHotKey("sound-open-" + this.instance_id, this.keyOpen, () => {
            this._openMenu()
        });
        if (this.playerControl) {
            Main.keybindingManager.addHotKey("switch-player-" + this.instance_id, this.keySwitchPlayer, () => {
                this._switchToNextPlayer()
            });
        }

        Main.keybindingManager.addHotKey("raise-volume-" + this.instance_id, "AudioRaiseVolume", () => {
            this._volumeChange(Clutter.ScrollDirection.UP);
            this.setAppletTooltip();
        });
        Main.keybindingManager.addHotKey("lower-volume-" + this.instance_id, "AudioLowerVolume", () => {
            this._volumeChange(Clutter.ScrollDirection.DOWN);
            this.setAppletTooltip();
        });
        Main.keybindingManager.addHotKey("volume-mute-" + this.instance_id, "AudioMute", () => this._toggle_out_mute());
        if (this.playerControl) {
            Main.keybindingManager.addHotKey("pause-" + this.instance_id, "AudioPlay",
                () => this._sendPlayerCommand("PlayPause"));

            Main.keybindingManager.addHotKey("audio-next-" + this.instance_id, "AudioNext",
                () => this._sendPlayerCommand("Next"));
            Main.keybindingManager.addHotKey("audio-prev-" + this.instance_id, "AudioPrev",
                () => this._sendPlayerCommand("Previous"));
            Main.keybindingManager.addHotKey("audio-stop-" + this.instance_id, "AudioStop",
                () => this._sendPlayerCommand("Stop"));
        }

        if (!this.redefine_volume_keybindings) return;

        try {
            Main.keybindingManager.removeHotKey("media-keys-4");
            Main.keybindingManager.removeHotKey("media-keys-2");
        } catch (e) {
            logError("Unable to removeHotKey media-keys: " + e)
        }

        Main.keybindingManager.removeHotKey("raise-volume");
        Main.keybindingManager.removeHotKey("lower-volume");
        Main.keybindingManager.removeHotKey("volume-mute");
        Main.keybindingManager.removeHotKey("volume-up");
        Main.keybindingManager.removeHotKey("volume-down");
        if (this.playerControl) {
            Main.keybindingManager.removeHotKey("pause");
            Main.keybindingManager.removeHotKey("audio-stop");
            Main.keybindingManager.removeHotKey("audio-next");
            Main.keybindingManager.removeHotKey("audio-prev");
        }
        Main.keybindingManager.removeHotKey("mic-mute");

        if (this.playerControl && this.audio_stop.length > 2)
            Main.keybindingManager.addHotKey("audio-stop", this.audio_stop,
                () => this._sendPlayerCommand("Stop"));

        if (this.playerControl && this.pause_on_off.length > 2)
            Main.keybindingManager.addHotKey("pause", this.pause_on_off,
                () => this._sendPlayerCommand("PlayPause"));
        if (this.volume_mute.length > 2)
            Main.keybindingManager.addHotKey("volume-mute", this.volume_mute, () => this._toggle_out_mute()); //(...args) => this._mutedChanged(...args, "_output"));
        if (this.volume_up.length > 2)
            Main.keybindingManager.addHotKey("volume-up", this.volume_up, () => this._volumeChange(Clutter.ScrollDirection.UP));
        if (this.volume_down.length > 2)
            Main.keybindingManager.addHotKey("volume-down", this.volume_down, () => this._volumeChange(Clutter.ScrollDirection.DOWN));
        if (this.playerControl && this.audio_next.length > 2)
            Main.keybindingManager.addHotKey("audio-next", this.audio_next,
                () => this._sendPlayerCommand("Next"));

        if (this.playerControl && this.audio_prev.length > 2)
            Main.keybindingManager.addHotKey("audio-prev", this.audio_prev,
                () => this._sendPlayerCommand("Previous"));
        if (this.mic_mute.length > 2)
            Main.keybindingManager.addHotKey("mic-mute", this.mic_mute, () => {
                this._toggle_in_mute()
            });
    } // End of _setKeybinding

    _sendPlayerCommand(command) {
        var player = this._players[this._activePlayer];
        if (!player || !player._mediaServerPlayer) return;

        var remoteCommand = player._mediaServerPlayer[command + "Remote"];
        if (!remoteCommand) return;

        var sendRemoteCommand = () => {
            try { remoteCommand.call(player._mediaServerPlayer); } catch(e) { logError(e); }
        };

        if (player._name.toLowerCase() !== "mpv" || command === "PlayPause") {
            sendRemoteCommand();
            return;
        }

        var socket = Gio.File.new_for_path(R30MPVSOCKET);
        socket.query_info_async(Gio.FILE_ATTRIBUTE_STANDARD_TYPE, Gio.FileQueryInfoFlags.NONE, GLib.PRIORITY_DEFAULT, null, (file, result) => {
            try {
                file.query_info_finish(result);
            } catch (e) {
                if (!e.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND))
                    logError(e);
                sendRemoteCommand();
                return;
            }

            var commandFile = Gio.File.new_for_path(RUNTIME_DIR + "/R30" + command);
            var bytes = new GLib.Bytes(new TextEncoder().encode(""));
            commandFile.replace_contents_bytes_async(bytes, null, false, Gio.FileCreateFlags.REPLACE_DESTINATION, null, (file, result) => {
                try {
                    file.replace_contents_finish(result);
                } catch (e) {
                    logError(e);
                    sendRemoteCommand();
                }
            });
        });
    }

    _on_maxVolume_changed(value) {
        if (value > 100) {
            SYSTEM_SOUND_SETTINGS.set_boolean(OVERAMPLIFICATION_KEY, true);
        } else {
            SYSTEM_SOUND_SETTINGS.set_boolean(OVERAMPLIFICATION_KEY, false);
        }
        if (this.maxVolume != value)
            this.maxVolume = value;
        this._on_sound_settings_change();
    }

    _on_open_OSD150_settings() {
        Util.spawnCommandLineAsync("xlet-settings extension OSD150@claudiux");
    }

    _on_sound_settings_change() {
        if (!SYSTEM_SOUND_SETTINGS.get_boolean(OVERAMPLIFICATION_KEY) && this.maxVolume > 100) {
            SYSTEM_SOUND_SETTINGS.set_boolean(OVERAMPLIFICATION_KEY, true);
            // this.maxVolume = 100;
        }

        if (! this.showalbum) {
            this.keepAlbumArtIcon = false;
        }
        this._iconLooping = this.showalbum;

        this._volumeMax = this.maxVolume / 100 * this._volumeNorm;
        if (this.maxVolume > 100) {
            if (this._outputVolumeSection)
                this._outputVolumeSection.set_mark(100 / this.maxVolume);
        } else {
            if (this._outputVolumeSection)
                this._outputVolumeSection.set_mark(0);
            if (this.maxVolume === 100)
                this._volumeMax = this._volumeNorm;
        }
        if (parseInt(this.volume.slice(0, -1)) > this.maxVolume) {
            this.volume = "" + this.maxVolume + "%";
            this._volumeChange(Clutter.ScrollDirection.DOWN);
            this._volumeChange(Clutter.ScrollDirection.UP);
        }
        if (this._outputVolumeSection)
            this._outputVolumeSection._update();
    }

    on_orientation_changed() {
        this.orientation = orientation;
        this.isHorizontal = !(this.orientation == St.Side.LEFT || this.orientation == St.Side.RIGHT);
    }

    on_panel_height_changed() {
        this.on_settings_changed();
    }

    on_spectrum_settings_changed() {
        this._showFixedElements();
        if (this.audioSpectrumEnabled && this._cava) {
            if (this.audioSpectrum == null) {
                this.audioSpectrum = new AudioSpectrum(this);
            }
            this.audioSpectrum._restartCava();
        } else {
            if (this.audioSpectrum != null) {
                this.actor.remove_child(this.audioSpectrum._drawingArea);
                this.audioSpectrum._removed = true;
                this.audioSpectrum._stopCava();
            }
        }
    }

    on_LabelFontSize_changed() {
        this._applet_label.set_style(`font-size: ${this.appletLabelFontSize}; `);
        this._applet_label.set_important(true);
    }

    on_settings_changed() {
        if (this.playerControl && this._activePlayer)
            this.setAppletTextIcon(this._players[this._activePlayer], true);
        else
            this.setAppletTextIcon();

        if (this.alwaysCanChangeMic)
            if (this.mute_in_switch)
                this.mute_in_switch.actor.show();
            else if (this._recordingAppsNum === 0)
                if (this.mute_in_switch)
                    this.mute_in_switch.actor.hide();

        this._changeActivePlayer(this._activePlayer);
        this.setIcon();
    }

    on_applet_added_to_panel() {
        this.on_LabelFontSize_changed();
        var _playerctl = this._playerctl;
        var _imagemagick = this._imagemagick;
        var _cava = this._cava;
        var _to = setTimeout(() => {
                if (_to && source_exists(_to))
                    clearTimeout(_to);
                this.themeNode = null;
                this._setMenuWidth();
                this.title_text_old = "";
                this.startingUp = true;
                if (this._playerctl)
                    kill_playerctld();
                this.players_without_seek_support = original_players_without_seek_support;
                this.players_with_seek_support = original_players_with_seek_support;

                if (this._playerctl) {
                    for (let pl of this.players_without_seek_support) {
                        this.players_with_seek_support.push(pl);
                    }
                    this.players_without_seek_support = [];
                }

                var color = this.color0_100;
                try {
                    if (this.themeNode == null && this.actor.get_stage() != null && this.actor.get_theme_node != null) {
                        this.themeNode = this.actor.get_theme_node();
                        var defaultColor = this.themeNode.get_foreground_color();
                        color = "rgba(" + defaultColor.red + "," + defaultColor.green + "," + defaultColor.blue + "," + defaultColor.alpha + ")";
                    }
                } catch(e) {
                    color = this.color0_100;
                }
                this.color0_100 = color;

                this._iconLooping = this.showalbum;

                if (this._output && this._output.is_muted) {
                    this.old_volume = this.volume;
                    this._toggle_out_mute();
                    this.volume = this.old_volume;
                }

                this._on_sound_settings_change();

                this._loopArtId = null;
                this._loopArtFetchedForTitle = null;
                this._loopArtSongArtKey = null;
                this._artLooping = this.showalbum;
                this._loopArtId = timeout_add_seconds(10, () => {
                    this.loopArt();
                });

                this.iconsMonitor = null;
                this.iconsMonitorId = null;
                this.monitor_icon_dir();
                this.artsMonitor = null;
                this.artsMonitorId = null;
                this.monitor_art_dir();

                this.volume_near_icon("on_applet_added_to_panel()");

                this._setKeybinding();
                this.on_LabelFontSize_changed();

                if (this.audioSpectrumEnabled && this._cava)
                    this.audioSpectrum = new AudioSpectrum(this);

            },
            2100
        );

        var _to2 = setTimeout(() => {
                if (_to2 && source_exists(_to2))
                    clearTimeout(_to2);
                this.startingUp = false;
            },
            (this.actor.get_stage() != null) ? 2100 : 20000
        );
    }

    //~ on_applet_reloaded(deleteConfig) {
        //~ this.on_settings_changed();
    //~ }

    on_applet_removed_from_panel(deleteConfig) {
        this.unmonitor_icon_dir();
        this.unmonitor_art_dir();
        this._iconLooping = false;
        this._artLooping = false;
        this._loopArtId = null;
        if (this._artDirChangedId != null) {
            clearTimeout(this._artDirChangedId);
            this._artDirChangedId = null;
        }
        this.startingUp = true;
        if (this.actor && (this.actor.get_stage() != null) && this._control && (this._control.get_state() != Cvc.MixerControlState.CLOSED)) {
            try {
                this._control.close();
            } catch (e) {
                logError("CAN'T CLOSE control!")
            };
        }

        var old_volume = this.volume;
        if (this.muteSoundOnClosing && this._output && !this._output.is_muted) {
            this.old_volume = this.volume;
            this._toggle_out_mute();
            this.volume = this.old_volume;
        }

        Main.keybindingManager.removeHotKey("balance-left-" + this.instance_id);
        Main.keybindingManager.removeHotKey("balance-right-" + this.instance_id);
        Main.keybindingManager.removeHotKey("balance-center-" + this.instance_id);
        Main.keybindingManager.removeHotKey("sound-open-" + this.instance_id);
        Main.keybindingManager.removeHotKey("switch-player-" + this.instance_id);
        try {
            Main.keybindingManager.removeHotKey("raise-volume-" + this.instance_id);
            Main.keybindingManager.removeHotKey("lower-volume-" + this.instance_id);
            Main.keybindingManager.removeHotKey("volume-mute-" + this.instance_id);
            Main.keybindingManager.removeHotKey("pause-" + this.instance_id);
            Main.keybindingManager.removeHotKey("audio-next-" + this.instance_id);
            Main.keybindingManager.removeHotKey("audio-prev-" + this.instance_id);
        } catch (e) {}

        if (this.redefine_volume_keybindings) {
            try {
                Main.keybindingManager.removeHotKey("volume-mute");
                Main.keybindingManager.removeHotKey("volume-up");
                Main.keybindingManager.removeHotKey("volume-down");
                Main.keybindingManager.removeHotKey("pause");
                Main.keybindingManager.removeHotKey("audio-next");
                Main.keybindingManager.removeHotKey("audio-prev");
            } catch (e) {}
        }

        if (this.hideSystray) {
            this.unregisterSystrayIcons();
        }

        this._removeAllStreams();

        if (this._ownerChangedId && this._dbus) {
            this._dbus.disconnectSignal(this._ownerChangedId);
            this._ownerChangedId = null;
        }

        for (let i in this._players) {
            if (this._players[i]) {
                try { this._players[i].destroy() } catch(e) {}
            }
        }

        if (this._control)
            this._control.close();

        kill_playerctld();

        if (this.scrollEventId)
            this.actor.disconnect(this.scrollEventId);
        if (this.keypressEventId)
            this.actor.disconnect(this.keypressEventId);
        if (this.enterEventId)
            this.actor.disconnect(this.enterEventId);
        if (this.leaveEventId)
            this.actor.disconnect(this.leaveEventId);
        this.scrollEventId = null;
        this.keypressEventId = null;
        this.enterEventId = null;
        this.leaveEventId = null;

        this.settings.setValue("volume", old_volume);
        remove_all_sources();
        this._loopArtId = null;

        if (!GLib.file_test(MPV_RADIO_PID, GLib.FileTest.EXISTS)) { // Radio3.0 is not running.
            del_song_arts();
        }
    }

    on_applet_clicked(event) {
        this._openMenu();
        if (!this.menu.isOpen) return;
        var kplo = this.settings.getValue("keepPlayerListOpen");
        if (this._chooseActivePlayerItem != null && !this._chooseActivePlayerItemActorIsHidden && this.settings.getValue("keepChoosePlayerOpen"))
            this._chooseActivePlayerItem.menu.open();
        if (this._launchPlayerItem != null && !this._launchPlayerItemActorIsHidden && kplo)
            this._launchPlayerItem.menu.open();
        if (this.OsdWithNumberATJosephMcc_is_loaded_internal)
            this._remove_OsdWithNumberATJosephMcc_button.actor.show();
        else
            this._remove_OsdWithNumberATJosephMcc_button.actor.hide();
        if (this.showBalanceBar)
            this._balanceSection._onValueInit();
        this._setMenuWidth();
    }

    _openMenu() {
        this._setMenuWidth();
        this.menu.toggle(true);
    }

    _setMenuWidth() {
        this.menu.actor.set_width(Math.round(Math.max(this.popup_width, 300) * this.real_ui_scale));
    }

    _toggle_out_mute() {
        // logDebug("_toggle_out_mute()");
        if (!this._output || this.actor.get_stage() == null)
            return;

        var iconName = "audio-volume-";
        var icon, icon_file, volume;
        var _bar_level, _volume_str;
        var _maxLevel = Math.round(this._volumeMax / this._volumeNorm * 100) / 100;

        if (this._output && this._output.is_muted) {
            this._output.change_is_muted(false);
            if (this.mute_out_switch)
                this.mute_out_switch.setToggleState(false);

            volume = Math.round(this._output.volume / this._volumeNorm * 100);
            if (volume < 1)
                iconName += "muted";
            else if (volume < 33)
                iconName += "low";
            else if (volume < 67)
                iconName += "medium";
            else if (volume <= 100)
                iconName += "high";
            else
                iconName += "overamplified";

            if (this.showMicMutedOnIcon && (!this.mute_in_switch || this.mute_in_switch.state)) iconName += "-with-mic-disabled";
            else if (this.showMicUnmutedOnIcon && (this.mute_in_switch && !this.mute_in_switch.state)) iconName += "-with-mic-enabled";

            iconName += "-symbolic";
            //~ global.log("iconName: " + iconName);
            this._outputIcon = iconName;

            if (this.showMediaKeysOSD && !this.is_fullscreen()) {
                icon_file = APPLET_ICONS_DIR + "/" + this._outputIcon + ".svg";
                //~ global.log("_toggle_out_mute() - icon_file: " + icon_file);
                icon = Gio.Icon.new_for_string(icon_file);
                _bar_level = null;
                _volume_str = "";
                if (this.showVolumeValue === true)
                    _volume_str = "" + volume + this.PERCENT_CHAR;
                if (this.showBarLevel === true)
                    _bar_level = volume;

                if (IS_OSD150_ENABLED())
                    Main.osdWindowManager.show(-1, icon, _volume_str, _bar_level, _maxLevel, this.OSDhorizontal);
                else
                    Main.osdWindowManager.show(-1, icon, _volume_str, _bar_level);
            }
        } else {
            if (this._output)
                this._output.change_is_muted(true);
            if (this.mute_out_switch)
                this.mute_out_switch.setToggleState(true);
            iconName = "audio-volume-muted";

            if (this.showMicMutedOnIcon && (!this.mute_in_switch || this.mute_in_switch.state)) iconName += "-with-mic-disabled";
            else if (this.showMicUnmutedOnIcon && (this.mute_in_switch && !this.mute_in_switch.state)) iconName += "-with-mic-enabled";

            iconName += "-symbolic";
            this._outputIcon = iconName;
            if (this.actor && this.actor.get_stage() != null)
                this.set_applet_icon_symbolic_name(this._outputIcon);
            if (this.showMediaKeysOSD && !this.is_fullscreen()) {
                icon_file = APPLET_ICONS_DIR + "/" + this._outputIcon + ".svg";
                //~ global.log("_toggle_out_mute() - icon_file: " + icon_file);
                icon = Gio.Icon.new_for_string(icon_file);
                if (typeof(this.volume) == "string") {
                    if (this.volume.endsWith("%"))
                        volume = parseInt(this.volume.slice(0, -1));
                    else
                        volume = parseInt(this.volume);
                } else {
                    volume = this.volume;
                }
                _bar_level = null;
                _volume_str = "";
                if (this.showVolumeValue === true)
                    _volume_str = "" + volume + this.PERCENT_CHAR;
                if (this.showBarLevel === true)
                    _bar_level = volume;
                if (IS_OSD150_ENABLED())
                    Main.osdWindowManager.show(-1, icon, _volume_str, _bar_level, _maxLevel, this.OSDhorizontal);
                else
                    Main.osdWindowManager.show(-1, icon, _volume_str, _bar_level);
            }
        }
    }

    _toggle_in_mute() {
        if (!this._input) {
            this._volumeChange(null);
            return;
        }

        var newStatus = !this._input.is_muted;
        this._input.change_is_muted(newStatus);
        if (this.mute_in_switch) this.mute_in_switch.setToggleState(newStatus);
        this._volumeChange(null);
    }

    _onScrollEvent(actor, event) {
        var _event = event;
        var _event_type = _event.type();
        var touchpad_used = false;
        var device = event.get_source_device();
        if (device) {
            var deviceType = device.get_device_type();
            var deviceName = device.get_device_name().toLowerCase();

            // Vérifier s'il s'agit d'un pavé tactile
            if (deviceType === Clutter.InputDeviceType.TOUCHPAD_DEVICE ||
                deviceName.includes('touchpad') ||
                deviceName.includes('synaptics')) {
                touchpad_used = true;
            }
        }
        var modifiers = Cinnamon.get_event_state(event);
        var shiftPressed = (modifiers & Clutter.ModifierType.SHIFT_MASK);
        var ctrlPressed = (modifiers & Clutter.ModifierType.CONTROL_MASK);
        if (ctrlPressed || shiftPressed) {
            this._inputVolumeSection._onScrollEvent(this._inputVolumeSection.actor, _event);
            return
        }
        var direction = event.get_scroll_direction();
        var reverseScrolling = touchpad_used ? this.reverseScrollingTouchpad : this.reverseScrolling;
        if (reverseScrolling) {
            if (direction == Clutter.ScrollDirection.DOWN)
                direction = Clutter.ScrollDirection.UP;
            else if (direction == Clutter.ScrollDirection.UP)
                direction = Clutter.ScrollDirection.DOWN;
        }

        if (direction == Clutter.ScrollDirection.SMOOTH) {
            return Clutter.EVENT_PROPAGATE;
        }

        this._volumeChange(direction);
    }

    _volumeChange(direction) {
        if (this._output == null) return;
        //~ logDebug("_volumeChange(" + direction + ")");
        if (SYSTEM_SOUND_SETTINGS) {
            this.volumeSoundEnabled = SYSTEM_SOUND_SETTINGS.get_boolean(VOLUME_SOUND_ENABLED_KEY);
            this.volumeSoundFile = SYSTEM_SOUND_SETTINGS.get_string(VOLUME_SOUND_FILE_KEY);
        }
        var currentVolume = this._output.volume;
        var volumeChange = (direction === null) ? true : false;
        var player = this._players[this._activePlayer];
        var icon_file;


        if (direction !== null) {
            if (direction == Clutter.ScrollDirection.DOWN) {
                var prev_muted = this._output.is_muted;
                this._output.volume = Math.max(0, currentVolume - this._volumeNorm * this.VOLUME_ADJUSTMENT_STEP);
                if (this._output.volume < 1) {
                    this._output.volume = 0;
                    if (!prev_muted)
                        this._output.change_is_muted(true);
                    this._outputIcon = "audio-volume-muted-symbolic";
                    if (! this.keepAlbumArtIcon)
                        this.set_applet_icon_symbolic_name(this._outputIcon);
                } else {
                    // 100% is magnetic:
                    if (this.magneticOn === true && this._output.volume != this._volumeNorm && this._output.volume > this._volumeNorm * (1 - this.VOLUME_ADJUSTMENT_STEP / 2) && this._output.volume < this._volumeNorm * (1 + this.VOLUME_ADJUSTMENT_STEP / 2))
                        this._output.volume = this._volumeNorm;

                    if (this.magneticOn === true && this.magnetic25On === true) {
                        for (let i = 0.25; i < 1.5; i += 0.25) {
                            if (i == 1) continue;
                            if (this._output.volume != i * this._volumeNorm && this._output.volume > this._volumeNorm * (i - this.VOLUME_ADJUSTMENT_STEP / 2) && this._output.volume < this._volumeNorm * (i + this.VOLUME_ADJUSTMENT_STEP / 2))
                                this._output.volume = i * this._volumeNorm;
                        }
                    }
                }

                volumeChange = true;
            } else if (direction == Clutter.ScrollDirection.UP) {
                this._output.volume = Math.min(this._volumeMax, currentVolume + this._volumeNorm * this.VOLUME_ADJUSTMENT_STEP);
                // 100% is magnetic:
                if (this.magneticOn === true && this._output.volume != this._volumeNorm && this._output.volume > this._volumeNorm * (1 - this.VOLUME_ADJUSTMENT_STEP / 2) && this._output.volume < this._volumeNorm * (1 + this.VOLUME_ADJUSTMENT_STEP / 2))
                    this._output.volume = this._volumeNorm;

                if (this.magneticOn === true && this.magnetic25On === true) {
                    for (let i = 0.25; i < 1.5; i += 0.25) {
                        if (i == 1) continue;
                        if (this._output.volume != i * this._volumeNorm && this._output.volume > this._volumeNorm * (i - this.VOLUME_ADJUSTMENT_STEP / 2) && this._output.volume < this._volumeNorm * (i + this.VOLUME_ADJUSTMENT_STEP / 2))
                            this._output.volume = i * this._volumeNorm;
                    }
                }

                this._output.change_is_muted(false);
                volumeChange = true;
            } else if (this.horizontalScroll && player !== null && player._playerStatus !== "Stopped") {
                if (direction == Clutter.ScrollDirection.LEFT) {
                    this._sendPlayerCommand("Previous");
                } else if (direction == Clutter.ScrollDirection.RIGHT) {
                    this._sendPlayerCommand("Next");
                }
            }
        }

        if (volumeChange) {
            this._output.push_volume();
            this._notifyVolumeChange(this._output);
            this.setAppletTooltip();
            var volume = parseInt(this.volume.slice(0, -1));
            var icon_name = "audio-volume";
            if (volume > 100) icon_name += "-overamplified";
            else if (volume < 1) {
                icon_name += "-muted";
                volume = 0;
                this.volume = "0%";
            } else if (volume < 33) icon_name += "-low";
            else if (volume < 67) icon_name += "-medium";
            else icon_name += "-high";
            if (this.showMicMutedOnIcon &&
                (!this.mute_in_switch || this.mute_in_switch.state)
            )
                icon_name += "-with-mic-disabled";
            else if (this.showMicUnmutedOnIcon &&
                (this.mute_in_switch && !this.mute_in_switch.state)
            )
                icon_name += "-with-mic-enabled";
            icon_name += "-symbolic";
            this._outputIcon = icon_name;
            icon_file = APPLET_ICONS_DIR + "/" + this._outputIcon + ".svg";
            //~ global.log("_volumeChange() - icon_file: " + icon_file);
            var icon = Gio.Icon.new_for_string(icon_file);
            if (! this.keepAlbumArtIcon) // Is it enough????
                this.set_applet_icon_symbolic_name(icon_name);
            var _bar_level = null;
            var _volume_str = "";
            if (this.showVolumeValue === true)
                _volume_str = "" + volume + this.PERCENT_CHAR;
            if (this.showBarLevel === true)
                _bar_level = volume;
            var _maxLevel = Math.round(this._volumeMax / this._volumeNorm * 100) / 100;
            if (this.showOSD && !this.is_fullscreen() && (this.showOSDonStartup || volume != parseInt(this.old_volume.slice(0, -1)))) {
                try {
                    if (IS_OSD150_ENABLED())
                        Main.osdWindowManager.show(-1, icon, _volume_str, _bar_level, _maxLevel, this.OSDhorizontal);
                    else
                        Main.osdWindowManager.show(-1, icon, _volume_str, _bar_level);
                } catch (e) {}
            }
            this.old_volume = "" + volume + "%";
            var intervalId = null;

            this.allowChangeArt = false;

            intervalId = setTimeout(() => {
                if (intervalId && source_exists(intervalId))
                    clearTimeout(intervalId);
                this.allowChangeArt = true;
                if (this.playerControl && this._activePlayer && this._players)  {
                    var dir = Gio.file_new_for_path(ALBUMART_PICS_DIR);
                    var dir_children = dir.enumerate_children("standard::name,standard::type,standard::icon,time::modified", Gio.FileQueryInfoFlags.NONE, null);
                    var file = dir_children.next_file(null);
                    var dir2 = Gio.file_new_for_path(ARTDIR);
                    var dir2_children = dir2.enumerate_children("standard::name,standard::type,standard::icon,time::modified", Gio.FileQueryInfoFlags.NONE, null);
                    var file2 = dir2_children.next_file(null);
                    if (file != null) {
                        this.setAppletTextIcon(this._players[this._activePlayer], ALBUMART_PICS_DIR + "/" + file.get_name());
                    } else if (file2 != null) {
                        this.setAppletTextIcon(this._players[this._activePlayer], ARTDIR + "/" + file2.get_name());
                    } else {
                        this.setAppletTextIcon(this._players[this._activePlayer], true);
                    }
                    dir_children.close(null);
                    dir2_children.close(null);
                } else {
                    this.setAppletTextIcon();
                }
            }, 0);
        }

        this.volume_near_icon("_volumeChange()");
        this.setAppletTooltip();
    }

    _onButtonPressEvent(actor, event) {
        var buttonId = event.get_button();
        var modifiers = Cinnamon.get_event_state(event);
        var shiftPressed = (modifiers & Clutter.ModifierType.SHIFT_MASK);
        var ctrlPressed = (modifiers & Clutter.ModifierType.CONTROL_MASK);

        // mute or play / pause players on middle click
        if (buttonId === 2) {
            if (shiftPressed || ctrlPressed) {
                if (this.middleShiftClickAction === "mute") {
                    if (this._input && this._output && this._output.is_muted === this._input.is_muted)
                        this._toggle_in_mute();
                    this._toggle_out_mute();
                } else if (this.middleShiftClickAction === "out_mute")
                    this._toggle_out_mute();
                else if (this.middleShiftClickAction === "in_mute")
                    this._toggle_in_mute();
                else if (this.middleShiftClickAction === "player")
                    this._sendPlayerCommand("PlayPause");
            } else {
                if (this.middleClickAction === "mute") {
                    if (this._input && this._output && this._output.is_muted === this._input.is_muted)
                        this._toggle_in_mute();
                    this._toggle_out_mute();
                } else if (this.middleClickAction === "out_mute")
                    this._toggle_out_mute();
                else if (this.middleClickAction === "in_mute")
                    this._toggle_in_mute();
                else if (this.middleClickAction === "player")
                    this._sendPlayerCommand("PlayPause");
            }
        } else if (buttonId === 8) { // previous and next track on mouse buttons 4 and 5 (8 and 9 by X11 numbering)
            this._sendPlayerCommand("Previous");
        } else if (buttonId === 9) {
            this._sendPlayerCommand("Next");
        } else {
            return Applet.Applet.prototype._onButtonPressEvent.call(this, actor, event);
        }
        return Clutter.EVENT_STOP;
    }

    _onKeyPressEvent(actor, event) {
        var key = event.get_key_symbol();
        if (key == Clutter.KEY_Right ||
            key == Clutter.KEY_Left ||
            key == Clutter.KEY_AudioRaiseVolume ||
            key == Clutter.KEY_AudioLowerVolume) {
            return this._outputVolumeSection._onKeyPressEvent(this._outputVolumeSection.actor, event);
        }
        return false;
    }

    setIcon(icon, source, force=false) {
        // save the icon
        if (source) {
            if (source === "output")
                this._outputIcon = icon;
            else
                this._playerIcon = [icon, source === "player-path"];
        }

        if (! this.showalbum) {
            this.keepAlbumArtIcon = false;
            this._iconLooping = false;
        }

        if (this.playerControl && this._activePlayer && this._playerIcon && this._playerIcon[0]) {
            if (source === "output" || (this._output && this._output.is_muted)) {
                // if we have an active player, but are changing the volume, show the output icon and after three seconds change back to the player icon
                if (! this.keepAlbumArtIcon) {
                    if (! this.showalbum) {
                        this.set_applet_icon_symbolic_name(this._outputIcon);
                    }
                    if (this._output && !this._output.is_muted) {
                        if (this._iconTimeoutId != null) source_remove(this._iconTimeoutId);
                        this._iconTimeoutId = timeout_add_seconds(0, () => {
                            this.setIcon();
                            return false;
                        });
                    }
                } else {
                    return false;
                }
            } else {
                // if we have an active player and want to change the icon, change it immediately
                if (this._playerIcon && this._playerIcon[1]) {
                    //CHANGE the icon!
                    if (this._playerIcon[0] != this.oldPlayerIcon0 || !this._iconTimeoutId || force) {
                        //CHANGE the icon!
                        this.set_applet_icon_path(this._playerIcon[0]);
                        this.oldPlayerIcon0 = this._playerIcon[0];
                        //~ logDebug("this.oldPlayerIcon0: " + this.oldPlayerIcon0);

                        // Copy the icon to the correct location to prevent it from disappearing when changing the volume:
                        const baseName = this.oldPlayerIcon0.split("/").pop();
                        if (! baseName.startsWith("R3SongArt")) {
                            const source = Gio.File.new_for_path(this.oldPlayerIcon0);
                            const target = Gio.File.new_for_path(ICONDIR + "/R3SongArt" + baseName);
                            //~ const target2 = Gio.File.new_for_path(ALBUMART_PICS_DIR + "/R3SongArt" + baseName);
                            const target2 = Gio.File.new_for_path(ARTDIR + "/R3SongArt" + baseName);
                            if (!target.query_exists(null)) {
                                try { source.copy(target, Gio.FileCopyFlags.NONE, null, null); } catch(e) { /* copy may fail if source is gone or dir full; icon is non-critical */ }
                            }
                            if (!target2.query_exists(null)) {
                                try { source.copy(target2, Gio.FileCopyFlags.NONE, null, null); } catch(e) { /* copy may fail if source is gone or dir full; icon is non-critical */ }
                            }
                        }
                    }
                } else {
                    //DON'T change the icon:
                    if (this._playerIcon && this._playerIcon[0] != this.oldPlayerIcon0 || !this._iconTimeoutId) {
                        if (! this.keepAlbumArtIcon) this.set_applet_icon_symbolic_name(this._playerIcon[0]);
                        this.oldPlayerIcon0 = this._playerIcon[0];
                    }
                }
            }
        } else {
            // if we have no active player show the output icon
            this.set_applet_icon_symbolic_name(this._outputIcon);
        }
        this.volume_near_icon("setIcon")
    }

    set_applet_icon_path(icon_path) {
        //~ this._ensureIcon();
        try {
            //~ var icon_path2 = icon_path.replace("AlbumArt/song-art", "sound150/icons");
            var icon_path2 = icon_path.replace("AlbumArt/song-art", "sound150/arts");
            var file;
            if (GLib.file_test(icon_path2, GLib.FileTest.EXISTS))
                file = Gio.file_new_for_path(icon_path2);
            else
                file = Gio.file_new_for_path(icon_path);
            this._applet_icon.set_gicon(new Gio.FileIcon({
                file: file
            }));
            this._applet_icon.set_icon_type(St.IconType.SYMBOLIC);
            this._setStyle();
            this._applet_icon.actor.style = "object-fit: fill; ";
        } catch (e) {
            // global.log(e);
        }
    }

    is_empty(path) {
        var dir = Gio.file_new_for_path(path);
        var children = dir.enumerate_children("standard::*", Gio.FileQueryInfoFlags.NONE, null);
        var file = children.next_file(null);
        children.close(null);
        return (file == null);
    }

    _albumArtSongKey() {
        if (!GLib.file_test(ALBUMART_PICS_DIR, GLib.FileTest.IS_DIR))
            return null;

        let dir = Gio.file_new_for_path(ALBUMART_PICS_DIR);
        let children = dir.enumerate_children("standard::name,time::modified", Gio.FileQueryInfoFlags.NONE, null);
        let parts = [];
        let file = children.next_file(null);
        while (file != null) {
            let modified = file.get_modification_date_time();
            let stamp = modified != null ? modified.to_unix() : 0;
            parts.push(file.get_name() + ":" + stamp);
            file = children.next_file(null);
        }
        children.close(null);
        if (parts.length == 0)
            return null;
        parts.sort();
        return parts.join("|");
    }

    loopArt() {
        if (this._loopArtId != null) source_remove(this._loopArtId);
        this._loopArtId = null;
        if (!this._artLooping) return;

        //~ if (this._playerctl && this._imagemagick && this.is_empty(ALBUMART_PICS_DIR)) {
        // Fetch a missing cover once per title. setAppletText() updates
        // title_text_old before this loop runs, so the title-change spawn
        // below is usually skipped. Radio3.0 can drop a cover into
        // AlbumArt/song-art after that first fetch, so fetch again when that
        // directory's contents change. Retrying whenever song-art stays
        // non-empty would respawn get_album_art.sh every 10 seconds if the
        // copy into ARTDIR fails.
        let currentTitle = "";
        if (this._activePlayer && this._players && this._players[this._activePlayer])
            currentTitle = this._players[this._activePlayer]._title || "";
        let songArtKey = this._albumArtSongKey();
        let titleChanged = this._loopArtFetchedForTitle !== currentTitle;
        let lateCover = songArtKey != null && songArtKey !== this._loopArtSongArtKey;
        if (this._playerctl && this._imagemagick && this.is_empty(ARTDIR) &&
            (titleChanged || lateCover)) {
            this._loopArtFetchedForTitle = currentTitle;
            this._loopArtSongArtKey = songArtKey;
            if (this.runAsync) {
                Util.spawnCommandLineAsync("/usr/bin/env bash -c %s/get_album_art.sh".format(PATH2SCRIPTS));
            } else {
                Util.spawnCommandLine("/usr/bin/env bash -c %s/get_album_art.sh".format(PATH2SCRIPTS));
            }
        }

        if (this.title_text_old == this.title_text) {
            this._loopArtId = timeout_add_seconds(10, () => {
                this.loopArt();
            });
            return
        }

        var subProcess = Util.spawnCommandLineAsyncIO("/usr/bin/env bash -c %s/get_album_art.sh".format(PATH2SCRIPTS), (stdout, stderr, exitCode) => {
            if (exitCode === 0) {
                this._trackCoverFile = "file://" + stdout;
                var cover_path = decodeURIComponent(this._trackCoverFile);
                cover_path = cover_path.replace("file://", "");
                const file = Gio.File.new_for_path(cover_path);
                try {
                    const fileInfo = file.query_info("standard::*,unix::uid",
                        Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, null);
                    const size = fileInfo.get_size();
                    if (size > 0) {
                        this._icon_path = cover_path;
                        this.setAppletIcon(true, true);
                    } else {
                        this._icon_path = null;
                        this._trackCoverFile = null;
                    }
                } catch (e) {
                    this._icon_path = null;
                    this._trackCoverFile = null;
                }
            }
            subProcess.send_signal(9);
        });
        this._loopArtId = timeout_add_seconds(10, () => {
            this.loopArt();
        });
    }

    get sitesNotDisplayingAlbumArt() {
        var sites = [];
        for (let s of this.showalbumButForSites) {
            if (s.active && s["id"].length > 0)
                sites.push(s["id"].toLowerCase());
        }
        return sites;
    }

    get iconsWhenNotDisplayingAlbumArt() {
        var icons = {};
        for (let s of this.showalbumButForSites) {
            icons[s["id"].toLowerCase()] = s["icon"].replace(/^~\//, HOME_DIR + "/").replace("file://", "");
        }
        return icons;
    }

    setAppletIcon(player, path) {
        if (this.volume === "0%") {
            this.setIcon("audio-volume-muted-symbolic", "player-name");
            return
        }
        if (path != null) {
            if (path === true) {
                // Restore the icon path from the saved path.
                path = this._icon_path;
            } else {
                this._icon_path = path;
            }
        } else {
            // This track has no art, erase the saved path.
            this._icon_path = null;
            path = null;
        }

        if ((this.old_player === player &&
            (typeof(this.old_path) === "string" && typeof(path) === "string" && this.old_path.split("/").pop() === path.split("/").pop())))
                return;
        this.old_player = player;
        this.old_path = path;
        //~ logDebug("setAppletIcon(" + player + ", " + path +")");

        if (!this.allowChangeArt) return;

        if (player && (player === true || player._playerStatus == 'Playing') && this.showalbum && path) {
            this.setIcon(path, "player-path");
            //~ // Something is playing
            //~ if (this.showalbum) {
                //~ if (path) {
                    //~ this.setIcon(path, "player-path");
                //~ } else {
                    //~ if (this.showMicMutedOnIcon && (!this.mute_in_switch || this.mute_in_switch.state))
                        //~ this.setIcon("media-optical-cd-audio-with-mic-disabled", "player-name");
                    //~ else if (this.showMicUnmutedOnIcon && (this.mute_in_switch && !this.mute_in_switch.state))
                        //~ this.setIcon("media-optical-cd-audio-with-mic-enabled", "player-name");
                    //~ else
                        //~ this.setIcon("media-optical-cd-audio", "player-name");
                //~ }
            //~ } else {
                //~ if (this.showMicMutedOnIcon && (!this.mute_in_switch || this.mute_in_switch.state))
                    //~ this.setIcon("audio-x-generic-with-mic-disabled", "player-name");
                //~ else if (this.showMicUnmutedOnIcon && (this.mute_in_switch && !this.mute_in_switch.state))
                    //~ this.setIcon("audio-x-generic-with-mic-enabled", "player-name");
                //~ else
                    //~ this.setIcon("audio-x-generic", "player-name");
            //~ }
        } else {
            // Nothing is playing - clear player icon and show volume icon
            this._playerIcon = [null, false];
            this.setIcon(this._outputIcon);
        }
    }

    setAppletText(player) {
        //~ if (player)
            //~ logDebug("setAppletText(player):" + "\n_playerStatus: " + player._playerStatus);
        this.title_text = "";
        if (this.isHorizontal && this.showtrack && player && player._playerStatus && player._playerStatus != "Stopped") {
            var _playerName = "";
            if (player._name && this.showplayername) _playerName = player._name + ' - ';
            var _playerArtist = _("Unknown Artist");
            if (player._artist) _playerArtist = player._artist;
            var _playerTitle = _("Unknown Title");
            if (player._title) _playerTitle = player._title;
            if (_playerArtist == _("Unknown Artist")) {
                this.title_text = this._truncate(_playerTitle);
            } else {
                if (this._panelHeight >= 40 && !this.singleline)
                    this.title_text = this._truncate(_playerName + _playerArtist) + "\n" + this._truncate(_playerTitle);
                else
                    this.title_text = this._truncate(_playerName + _playerTitle + ' - ' + _playerArtist);
            }
        }
        if (this.title_text_old != this.title_text) {
            del_song_arts();
        }
        this.title_text_old = this.title_text;
    }

    _truncate(text) {
        const glyphs = Util.splitByGlyph(text);
        if (glyphs.length > this.truncatetext) {
            return glyphs.slice(0, this.truncatetext - this.toolongchars.length).join("") + this.toolongchars;
        }
        return text;
    }

    setAppletTextIcon(player=null, icon=null) {
        this.player = player;
        if (player && player._owner != this._activePlayer)
            return;
        this.setAppletIcon(player, icon);
        this.setAppletTooltip();
    }

    setAppletTooltip() {
        var tooltips = [];
        if (this.tooltipShowVolume) {
            tooltips.push(_("Volume") + ": " + this.volume);
        }
        if (this.player && this.player._owner == this._activePlayer) {
            if (this.tooltipShowPlayer) {
                if (tooltips.length != 0) tooltips.push("");
                tooltips.push(this.player._name + " - " + _(this.player._playerStatus));
            }

            var _title = this.player._title.replace(/\&/g, "&amp;").replace(/\"/g, "");
            this.tooltipForAdvDetectionOLD = this.tooltipForAdvDetection;
            this.tooltipForAdvDetection = this._clean_str(_title);
            if (this.adv_avoid && this.adv_list.length > 0) {
                // Manage advertising:
                var advList = [];
                for (let a of this.adv_list) {
                    var adv = a["adv"]
                    if (adv.length > 0)
                        advList.push(adv);
                }
                //~ logDebug("advList: " + advList);
                var wasAdv = false;
                var isAdv = false;
                for (let a of advList) {
                    if (this.tooltipForAdvDetectionOLD.includes(a)) {
                        wasAdv = true;
                    }
                    if (this.tooltipForAdvDetection.includes(a)) {
                        isAdv = true;
                    }
                }
                if (!wasAdv && isAdv) {
                    // Advert is coming!
                    this.adv_old_volume = this.volume;
                    this.volume = this.adv_volume;
                    this._output.volume = (parseInt(this.volume) / 100) * this._volumeNorm;
                    this._output.push_volume();
                    if (GLib.file_test(this.adv_icon, GLib.FileTest.EXISTS))
                        this.set_applet_icon_path(this.adv_icon);
                }
                if (wasAdv && !isAdv) {
                    // Advert is gone!
                    this.volume = this.adv_old_volume;
                    this._output.volume = (parseInt(this.volume) / 100) * this._volumeNorm;
                    this._output.push_volume();
                    this.setIcon();
                }
            }

            if (this.tooltipShowArtistTitle) {
                if (tooltips.length != 0) tooltips.push("");
                if (!this.player._artist) {
                    tooltips.push(_("Unknown Artist"));
                } else {
                    if (this.player._artist != _("Unknown Artist")) {
                        tooltips.push("<b>" + this.player._artist.replace(/\&/g, "&amp;").replace(/\"/g, "") + "</b>");
                    }
                }
                if (this.player._title != _("Unknown Title")) {
                    tooltips.push(this.player._title.replace(/\&/g, "&amp;").replace(/\"/g, ""));
                }
            }
            this.setAppletText(this.player);
        }
        if (this.playerControl && !this.doNotUsePlayerctld && !this._playerctl) {
            if (tooltips.length != 0) tooltips.push("");
            tooltips.push(_("The 'playerctl' package is required!"));
            tooltips.push(_("Please select 'Install playerctl' in this menu"));
        }
        if (!this._imagemagick) {
            if (tooltips.length != 0) tooltips.push("");
            tooltips.push(_("The 'imagemagick' package is required!"));
            tooltips.push(_("Please select 'Install imagemagick' in this menu"));
        }
        if (this.audioSpectrumEnabled && !this._cava) {
            if (tooltips.length != 0) tooltips.push("");
            tooltips.push(_("The 'cava' package is required!"));
            tooltips.push(_("Please select 'Install cava' in this menu"));
        }

        //~ this._applet_tooltip.preventShow = false;

        this.volume_near_icon("setAppletTooltip()");
        this.set_applet_tooltip(this._clean_str(tooltips.join("\n")), true);
    }

    _clean_str(str) {
        //log("_clean_str");
        var ret = str.replace(/\\'/gi, "'");
        ret = ret.replace(/\\"/gi, '"');

        // Support &amp;, &quot;, &apos;, &lt; and &gt;, escape all other
        // occurrences of '&'.
        ret = ret.replace(/&(?!amp;|quot;|apos;|lt;|gt;)/g, '&amp;');

        // Support <b>, <i>, and <u>, escape anything else
        // so it displays as raw markup.
        ret = ret.replace(/<(?!\/?[biu]>)/g, '&lt;');

        try {
            Pango.parse_markup(ret, -1, "");
            return ret;
        } catch (e) {
            logError(e);
            return GLib.markup_escape_text(ret, -1);
        }
    }

    _isInstance(busName) {
        // MPRIS instances are in the form
        //   org.mpris.MediaPlayer2.name.instanceXXXX
        // ...except for VLC, which to this day uses
        //   org.mpris.MediaPlayer2.name-XXXX
        return busName.split(".").length > 4 ||
            /^org\.mpris\.MediaPlayer2\.vlc-\d+$/.test(busName);
    }

    _ignorePlayerName(busName) {
        return busName === "org.mpris.MediaPlayer2.playerctld";
    }

    _addPlayer(busName, owner) {
        if (!this.playerControl || this._ignorePlayerName(busName)) return;

        if (this._players[owner]) {
            var prevName = this._players[owner]._busName;
            // HAVE: ADDING: ACTION:
            // master master reject, cannot happen
            // master instance upgrade to instance
            // instance master reject, duplicate
            // instance instance reject, cannot happen
            if (this._isInstance(busName) && !this._isInstance(prevName))
                this._players[owner]._busName = busName;
            else
                return;
        } else if (owner) {
            var player = new Player(this, busName, owner);

            // Add the player to the list of active players in GUI.
            // We don't have the org.mpris.MediaPlayer2 interface set up at this point,
            // add the player's busName as a placeholder until we can get its Identity.
            var item = new PopupMenu.PopupMenuItem(busName);
            item.activate = () => this._switchPlayer(player._owner);
            if (this._chooseActivePlayerItem)
                this._chooseActivePlayerItem.menu.addMenuItem(item);

            this._players[owner] = player;
            this._playerItems.push({
                player: player,
                item: item
            });

            this._changeActivePlayer(owner);
            this._updatePlayerMenuItems();
            this.setAppletTextIcon(this._players[this._activePlayer], true);
        }
    }

    _switchPlayer(owner) {
        if (this._players[owner]) {
            // The player exists, switch to it
            this._changeActivePlayer(owner);
            this._updatePlayerMenuItems();
            this.setAppletTextIcon(this._players[this._activePlayer], true);
        } else {
            // The player doesn't seem to exist. Remove it from the players list
            this._removePlayerItem(owner);
            this._updatePlayerMenuItems();
        }
    }

    _switchToNextPlayer() {
        if (this._playerItems.length <= 1 || !this._activePlayer) return;

        for (let i = 0, l = this._playerItems.length; i < l; ++i) {
            var playerItem = this._playerItems[i];
            if (playerItem.player._owner === this._activePlayer) {
                var selected = (i + 1) % l;
                this._switchPlayer(this._playerItems[selected].player._owner);
                return
            }
        }
    }

    _removePlayerItem(owner) {
        // Remove the player from the player switching list
        for (let i = 0, l = this._playerItems.length; i < l; ++i) {
            var playerItem = this._playerItems[i];
            if (playerItem.player._owner === owner) {
                try { playerItem.item.destroy() } catch(e) {};
                this._playerItems.splice(i, 1);
                break;
            }
        }
    }

    _removePlayer(busName, owner) {
        if (this._players[owner] && this._players[owner]._busName == busName) {
            this._removePlayerItem(owner);

            try {
                this._players[owner].destroy();
            } catch (e) {
                logError("Error trying destroy player");
            }
            try {
                delete this._players[owner];
            } catch (e) {
                logError("Error trying delete player");
            }

            if (this._activePlayer == owner) {
                // set _activePlayer to null if we have none now, or to the first value in the players list
                this._activePlayer = null;
                for (let i in this._players) {
                    this._changeActivePlayer(i);
                    break;
                }
            }
            this._updatePlayerMenuItems();
            this.setAppletTextIcon(this._players[this._activePlayer], true);
        }
    }

    _changePlayerOwner(busName, oldOwner, newOwner) {
        if (this._players[oldOwner] && busName == this._players[oldOwner]._busName) {
            this._players[newOwner] = this._players[oldOwner];
            this._players[newOwner]._owner = newOwner;
            delete this._players[oldOwner];
            if (this._activePlayer == oldOwner)
                this._activePlayer = newOwner;
        }
    }

    // will be called by an instance of #Player
    passDesktopEntry(entry) {
        if (entry == null) return;
        // do we know already this player?
        for (let i = 0, l = this._knownPlayers.length; i < l; ++i) {
            if (this._knownPlayers[i] === entry)
                return;
        }
        // No, save it to _knownPlayers and update player list
        this._knownPlayers.push(entry);
        this._knownPlayers.save();
        this._updateLaunchPlayer();
    }

    _showFixedElements() {
        // The launch player list
        var position = 1;
        this.menu.addMenuItem(this._launchPlayerItem, position);
        this._updateLaunchPlayer();

        // The list to use when switching between active players
        position += 1;
        this.menu.addMenuItem(this._chooseActivePlayerItem, position);
        this._chooseActivePlayerItem.actor.hide();
        this._chooseActivePlayerItemActorIsHidden = true;

        // between these two separators will be the player MenuSection (position 3)
        position += 1;
        this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem(), position);
        this._outputVolumeSection = new VolumeSlider(this, null, _("Volume"), null);
        this._outputVolumeSection.connect("values-changed", (...args) => this._outputValuesChanged(...args));

        // Applications, output and input volume sections:
        this._appVolumeSection.actor.show();
        this._outputApplicationsMenu.actor.show();
        this._outputApplicationsMenu.menu.open();
        position += 1;
        this.menu.addMenuItem(this._appVolumeSection, position);

        position += 1;
        this.menu.addMenuItem(this._outputVolumeSection, position);
        position += 1;
        this.menu.addMenuItem(this._inputVolumeSection, position);

        //~ this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());

        position += 1;
        if (this.showBalanceBar) {
            if (this._balanceSection == null) {
                this._balanceSection = new BalanceSlider(this);
                this.menu.addMenuItem(this._balanceSection, position);
                position += 1;
            }
            this._balanceSection.actor.show();
        } else if (this._balanceSection != null) {
            this._balanceSection.actor.hide()
        }

        if (!this.soundSettingsAlreadyInMenu) {
            this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
            this.menu.addSettingsAction(_("Sound Settings"), "sound");
            this.soundSettingsAlreadyInMenu = true;
        }

        this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());

        // button "remove_soundATcinnamonDOTorg"
        if (this.soundATcinnamonDOTorg_is_loaded) {
            var _remove_soundATcinnamonDOTorg_button = new PopupMenu.PopupIconMenuItem(_("Remove sound applet"), "edit-delete", St.IconType.SYMBOLIC);
            _remove_soundATcinnamonDOTorg_button.connect("activate", (event) => {
                this._on_remove_soundATcinnamonDOTorg_from_panels()
            });
            this.menu.addMenuItem(_remove_soundATcinnamonDOTorg_button);
        }

        // button "remove_OsdWithNumber"
        this._remove_OsdWithNumberATJosephMcc_button = new PopupMenu.PopupIconMenuItem(_("Remove the OsdWithNumber extension"), "edit-delete", St.IconType.SYMBOLIC);
        this._remove_OsdWithNumberATJosephMcc_button.connect("activate", (event) => {
            this._on_remove_OsdWithNumber_from_extensions()
        });
        this.menu.addMenuItem(this._remove_OsdWithNumberATJosephMcc_button);
        if (this.OsdWithNumberATJosephMcc_is_loaded_internal)
            this._remove_OsdWithNumberATJosephMcc_button.actor.show();
        else
            this._remove_OsdWithNumberATJosephMcc_button.actor.hide();

        //button Install playerctl (when it isn't installed)
        var _to = setTimeout( () => {
            clearTimeout(_to);
            if (this.playerControl && !this._playerctl && !this.doNotUsePlayerctld && !this._install_playerctl_button) {
                this._install_playerctl_button = this.menu.addAction(_("Install playerctl"), () => {
                    Util.spawnCommandLineAsync("/usr/bin/env bash -C '%s/install_playerctl.sh'".format(PATH2SCRIPTS));
                });
            }
            if (this.doNotUsePlayerctld) {
                if (this._install_playerctl_button) this._install_playerctl_button.actor.hide();
            }
            if (!this._imagemagick && !this._install_imagemagick_button) {
                this._install_imagemagick_button = this.menu.addAction(_("Install imagemagick"), () => {
                    Util.spawnCommandLineAsync("/usr/bin/env bash -C '%s/install_imagemagick.sh'".format(PATH2SCRIPTS));
                });
            } else {
                if (this._install_imagemagick_button) this._install_imagemagick_button.actor.hide();
            }
            if (this.audioSpectrumEnabled && !this._cava && !this._install_cava_button) {
                this._install_cava_button = this.menu.addAction(_("Install cava"), () => {
                    Util.spawnCommandLineAsync("/usr/bin/env bash -C '%s/install_cava.sh'".format(PATH2SCRIPTS));
                });
            } else {
                if (this._install_cava_button) this._install_cava_button.actor.hide();
            }
        }, 2100);
    }

    _updateLaunchPlayer() {
        var availablePlayers = [];

        var appsys = Cinnamon.AppSystem.get_default();
        //_knownPlayers is an array containing the paths of desktop files
        for (let i = 0, l = this._knownPlayers.length; i < l; ++i) {
            var app = appsys.lookup_app(this._knownPlayers[i] + ".desktop");
            if (app)
                availablePlayers.push(app);
        }

        this._launchPlayerItem.menu.removeAll();

        if (availablePlayers.length > 0) {
            for (var p = 0; p < availablePlayers.length; p++) {
                var playerApp = availablePlayers[p];
                var menuItem = new MediaPlayerLauncher(playerApp, this._launchPlayerItem.menu);
                this._launchPlayerItem.menu.addMenuItem(menuItem);
            }
        }

        if (!this.playerControl || !availablePlayers.length) {
            this._launchPlayerItem.actor.hide();
            this._launchPlayerItemActorIsHidden = true;
        }
    }

    _updatePlayerMenuItems() {
        var names = [];

        if (this.playerControl && this._activePlayer) {
            this._launchPlayerItem.actor.show();
            this._launchPlayerItemActorIsHidden = false;
            this._chooseActivePlayerItem.actor.show();
            this._chooseActivePlayerItemActorIsHidden = false;

            // Show a dot on the active player in the switching menu
            for (let i = 0, l = this._playerItems.length; i < l; ++i) {
                var playerItem = this._playerItems[i];

                if (!this.avoidTwice || (this.avoidTwice && names.indexOf(playerItem.player._name) < 0)) {
                    playerItem.item.setLabel(playerItem.player._name);
                    playerItem.item.setShowDot(playerItem.player._owner === this._activePlayer);
                    names.push(playerItem.player._name);
                } else {
                    this._removePlayerItem(playerItem.player._owner);
                }
            }

            // Hide the switching menu if we only have at most one active player
            if (this._chooseActivePlayerItem.menu.numMenuItems <= 1) {
                this._chooseActivePlayerItem.actor.hide();
                this._chooseActivePlayerItemActorIsHidden = true;
            }
        } else {
            if (this.playerControl && this._launchPlayerItem.menu.numMenuItems) {
                this._launchPlayerItem.actor.show();
                this._launchPlayerItemActorIsHidden = false;
            } else {
                this._launchPlayerItem.actor.hide();
                this._launchPlayerItemActorIsHidden = true;
                this._chooseActivePlayerItem.actor.hide();
                this._chooseActivePlayerItemActorIsHidden = true;
            }
        }
    }

    _changeActivePlayer(player) {
        if (this._activePlayer && this._players[this._activePlayer])
            this.menu.box.remove_actor(this._players[this._activePlayer].actor);

        this._activePlayer = player;
        if (this.playerControl && this._activePlayer != null) {
            var menuItem = this._players[player];
            this.menu.addMenuItem(menuItem, 2);
            this._icon_path = menuItem._cover_path || null;
        } else {
            this._icon_path = null;
        }

        this._updatePlayerMenuItems();
    }

    _notifyVolumeChange(stream) {
        if (this.volumeSoundEnabled) {
            var volume;
            if (typeof(this.volume) == "string") {
                if (this.volume.endsWith("%"))
                    volume = parseInt(this.volume.slice(0, -1));
                else
                    volume = parseInt(this.volume);
            } else {
                volume = this.volume;
            }
            if (volume > 0 && volume < this.maxVolume)
                Main.soundManager.play("volume");
        }
    }

    _mutedChanged(object, param_spec, property) {
        if (property == "_output") {
            if (this.mute_out_switch)
                this.mute_out_switch.setToggleState(this._output.is_muted);
        } else if (property == "_input") {
            if (this.mute_in_switch)
                this.mute_in_switch.setToggleState(this._input.is_muted);
            this._volumeChange(null);
        }
    }

    _theme_set() {
        //~ logDebug("_theme_set()");
        var color = this.color0_100;
        try {
            if (!this.themeNode && this.actor.get_stage() != null && this.actor.get_theme_node != null) {
                //~ logDebug("this.themeNode was not defined.");
                this.themeNode = this.actor.get_theme_node();
                var defaultColor = this.themeNode.get_foreground_color();
                //~ logDebug("defaultColor: "+defaultColor.to_string());
                color = defaultColor.to_string();
            }
        } catch(e) {
            color = this.color0_100;
        }
        this.color0_100 = color;
        var _style = `color: ${color};`;
        //~ logDebug("_style: "+_style);

        //~ this.actor.style = _style;
        this.actor.style = null;
        this._setStyle();
        this._applet_icon.actor.style = "object-fit: fill; ";
    }

    _outputValuesChanged(actor, iconName, percentage) {
        this.setIcon(iconName, "output", true);
        if (this.mute_out_switch)
            this.mute_out_switch.setIconSymbolicName(iconName);
        this.volume = percentage;
        this.setAppletTooltip();

        var color = this.color0_100;
        var changeColor = false;

        try {
            if (!this.themeNode && this.actor.get_stage() != null && this.actor.get_theme_node != null) {
                this.themeNode = this.actor.get_theme_node();
                var defaultColor = this.themeNode.get_foreground_color();
                color = "rgba(" + defaultColor.red + "," + defaultColor.green + "," + defaultColor.blue + "," + defaultColor.alpha + ")";
            }
        } catch(e) {
            color = this.color0_100;
            changeColor = true;
        }
        color = this.color0_100;
        changeColor = true;

        if (this.adaptColor) {
            var pc = Math.round(percentage.split("%")[0]);
            if (pc > 130) {
                color = this.color131_150; //Default is "red";
                changeColor = true;
            } else if (pc > 115) {
                color = this.color116_130; //Default is "orange";
                changeColor = true;
            } else if (pc > 100) {
                color = this.color101_115; //Default is "yellow";
                changeColor = true;
            } else {
                color = this.color0_100; //Default is "#e4e4e4";
                changeColor = true;
            }
        }
        var _style = `color: ${color};`;
        if (color == this.color0_100)
            _style = null;

        try {
            this.actor.style = _style;

            if (changeColor) {
                if (this._outputVolumeSection && this._outputVolumeSection.icon)
                    this._outputVolumeSection.icon.style = _style;
            } else {
                if (this._inputVolumeSection && this._inputVolumeSection.icon)
                    this._outputVolumeSection.icon.style = this._inputVolumeSection.icon.style
            }
        } catch (e) {
            logError("Problem changing color!!!: " + e)
        }
    }

    _inputValuesChanged(actor, iconName, percentage) {
        if (this.mute_in_switch) this.mute_in_switch.setIconSymbolicName(iconName);
        this.mic_level = percentage;
    }

    _onControlStateChanged() {
        if (this._control.get_state() == Cvc.MixerControlState.READY) {
            this._readOutput();
            this._readInput();
            this.actor.show();
        } else {
            this.actor.hide();
        }
    }

    _readOutput() {
        if (this._outputMutedId) {
            this._output.disconnect(this._outputMutedId);
            this._outputMutedId = null;
        }
        this._output = this._control.get_default_sink();
        if (this._output) {
            this._channelMap = this._output.get_channel_map();
            this._outputVolumeSection.connectWithStream(this._output);
            this._outputMutedId = this._output.connect("notify::is-muted", (...args) => this._mutedChanged(...args, "_output"));
            this._mutedChanged(null, null, "_output");

            if (this.startupVolume > -1) {
                this.volume = "" + Math.round(this.startupVolume).toString() + "%";
                this.old_volume = this.volume;

                this._output.volume = Math.round(this.startupVolume) / 100 * this._volumeNorm;
                this._output.push_volume();
                this._volumeChange(Clutter.ScrollDirection.UP);
                this._volumeChange(Clutter.ScrollDirection.DOWN);
            }
        } else {
            this.setIcon("audio-volume-muted-symbolic", "output");
        }
    }

    _readInput() {
        if (this._inputMutedId) {
            this._input.disconnect(this._inputMutedId);
            this._inputMutedId = null;
        }
        this._input = this._control.get_default_source();
        if (this._input) {
            this._inputVolumeSection.connectWithStream(this._input);
            this._inputMutedId = this._input.connect("notify::is-muted", (...args) => this._mutedChanged(...args, "_input"));
            this._mutedChanged(null, null, "_input");
            this._inputSection.actor.show(); // Added
        } else {
            this._inputSection.actor.hide();
        }
    }

    _onDeviceAdded(control, id, type) {
        var device = this._control["lookup_" + type + "_id"](id);
        //~ logDebug("_onDeviceAdded: " + device.description);
        var isUnwanted = false;
        var ignoredDevices;
        if (type === "output") {
            ignoredDevices = this.ignoredOutputDevices;
        } else {
            ignoredDevices = this.ignoredInputDevices;
        }
        for (let part of ignoredDevices) {
            if (device.description.includes(part["partOfName"])) {
                isUnwanted = true;
                break;
            }
        }
        var item = new PopupMenu.PopupMenuItem(device.description);
        item.activate = () => this._control["change_" + type](device);

        var bin = new St.Bin({
            x_align: St.Align.END,
            style_class: "popup-inactive-menu-item"
        });
        var label = new St.Label({
            text: device.origin
        });
        bin.add_actor(label);
        try {
            item.addActor(bin, {
                expand: true,
                span: -1,
                align: St.Align.END
            });
        } catch (e) {
            logError("Unable to add actor bin to item!: " + e)
        }

        var selectItem = this["_select" + type[0].toUpperCase() + type.slice(1) + "DeviceItem"];
        selectItem.menu.addMenuItem(item);
        // show the menu if we have more than two devices
        if (selectItem.menu.numMenuItems >= 1)
            selectItem.actor.show();

        this._devices.push({
            id: id,
            type: type,
            item: item
        });

        if (isUnwanted) this._onDeviceRemoved(control, id, type);
    }

    _onDeviceRemoved(control, id, type) {
        for (let i = 0, l = this._devices.length; i < l; ++i) {
            if (this._devices[i].type === type && this._devices[i].id === id) {
                var device = this._devices[i];
                if (device.item) {
                    try { device.item.destroy() } catch(e) {}
                }

                // hide submenu if showing them is unnecessary
                var selectItem = this["_select" + type[0].toUpperCase() + type.slice(1) + "DeviceItem"];
                if (selectItem.menu.numMenuItems < 1)
                    selectItem.actor.hide();

                this._devices.splice(i, 1);
                break;
            }
        }
    }

    _onDeviceUpdate(control, id, type) {
        this["_read" + type[0].toUpperCase() + type.slice(1)]();

        for (let i = 0, l = this._devices.length; i < l; ++i) {
            if (this._devices[i].type === type)
                this._devices[i].item.setShowDot(id === this._devices[i].id);
        }
    }

    _onStreamAdded(control, id) {
        var stream = this._control.lookup_stream_id(id);
        var appId = stream.application_id;
        var name = stream.name;

        var unwanted = [];
        for (let u of this.appsNotToDisplay) {
            if (u["appMenu"] === true && u["partOfName"].length > 0)
                unwanted.push(u["partOfName"].toLowerCase());
        }

        var isUnwanted = false;
        for (let n of unwanted) {
            if (name && name.toLowerCase().includes(n)) {
                isUnwanted = true;
                break
            }
        }

        if (stream.is_virtual ||
            appId === "org.freedesktop.libcanberra" ||
            isUnwanted
        ) {
            // sort out unwanted streams
            return;
        }

        if (stream instanceof Cvc.MixerSinkInput) {
            // for sink inputs, add a menuitem to the application submenu
            var item = new StreamMenuSection(this, stream);
            this._outputApplicationsMenu.menu.addMenuItem(item);
            this._appVolumeSection.actor.show();
            this._outputApplicationsMenu.actor.show();
            this._streams.push({
                id: id,
                type: "SinkInput",
                item: item
            });
        } else if (stream instanceof Cvc.MixerSourceOutput) {
            // for source outputs, only show the input section
            this._streams.push({
                id: id,
                type: "SourceOutput"
            });
            if (this._recordingAppsNum++ === 0) {
                this._inputSection.actor.show();
                if (this.mute_in_switch) this.mute_in_switch.actor.show();
                if (this._playerctl)
                    run_playerctld();
            }
        }
    }

    _onStreamRemoved(control, id) {
        for (let i = 0, l = this._streams.length; i < l; ++i) {
            if (this._streams[i].id === id) {
                var stream = this._streams[i];
                if (stream.item) {
                    try { stream.item.destroy() } catch(e) {}
                }

                // hide submenus or sections if showing them is unnecessary
                if (stream.type === "SinkInput") {
                    if (this._outputApplicationsMenu.menu.numMenuItems === 0) {
                        this._outputApplicationsMenu.menu.close();
                        this._outputApplicationsMenu.actor.hide();
                        this._appVolumeSection.actor.hide();
                    }
                } else if (stream.type === "SourceOutput") {
                    if (--this._recordingAppsNum === 0) {
                        this._inputSection.actor.hide();
                        this.mute_in_switch.actor.hide();
                    }

                    if (this.alwaysCanChangeMic) {
                        this._inputSection.actor.show();
                        if (this.mute_in_switch) this.mute_in_switch.actor.show();
                    }
                    kill_playerctld();
                }
                if (this._seeker) {
                    try { this._seeker.destroy() } catch(e) {}
                }
                this._seeker = null;
                kill_playerctld();
                this._streams.splice(i, 1);
                break;
            }
        }
    }

    _removeAllStreams() {
        for (let i = 0, l = this._streams.length; i < l; ++i) {
            var stream = this._streams[i];
            if (! stream) continue;
            if (stream.item) {
                try { stream.item.destroy() } catch(e) {}
            }

            // hide submenus or sections if showing them is unnecessary
            if (stream.type === "SinkInput") {
                if (this._outputApplicationsMenu.menu.numMenuItems === 0) {
                    this._appVolumeSection.actor.hide();
                    this._outputApplicationsMenu.menu.close();
                    this._outputApplicationsMenu.actor.hide();
                }
            } else if (stream.type === "SourceOutput") {
                if (--this._recordingAppsNum === 0) {
                    this._inputSection.actor.hide();
                    this.mute_in_switch.actor.hide();
                }

                if (this.alwaysCanChangeMic) {
                    this._inputSection.actor.show();
                    if (this.mute_in_switch) this.mute_in_switch.actor.show();
                }
            }
            this._streams.splice(i, 1);
        }
        if (this._seeker) {
            try { this._seeker.destroy() } catch(e) {}
        }
        this._seeker = null;
        kill_playerctld();
        if (!GLib.file_test(MPV_RADIO_PID, GLib.FileTest.EXISTS)) { // Radio3.0 is not running.
            del_song_arts();
        }
    }

    registerSystrayIcons() {
        for (let i = 0; i < this.players_with_seek_support.length; i++) {
            Main.systrayManager.registerTrayIconReplacement(this.players_with_seek_support[i], UUID);
        }
        for (let i = 0; i < this.players_without_seek_support.length; i++) {
            Main.systrayManager.registerTrayIconReplacement(this.players_without_seek_support[i], UUID);
        }
    }

    unregisterSystrayIcons() {
        Main.systrayManager.unregisterTrayIconReplacement(UUID);
    }

    _on_reload_this_applet_pressed() {
        kill_playerctld();
        // Reload this applet:
        Extension.reloadExtension(UUID, Extension.Type.APPLET);
    }

    _onSystemSoundSettingsPressed() {
        Util.spawnCommandLineAsync("cinnamon-settings sound");
    }

    volume_near_icon(comesFrom="") {
        if (!this.actor || this.actor.get_stage() == null) return;

        var icon_file;

        //~ logDebug("volume_near_icon(comesFrom="+ comesFrom +")");
        if (this.showMediaKeysOSD && !this.is_fullscreen() &&
            this.alreadyCalledBysetAppletTooltip &&
            comesFrom === "setAppletTooltip()" &&
            this.volume !== this.old_volume
        ) {
                this.old_volume = this.volume;
                var iconName = "audio-volume-";
                var icon, volume;
                var _bar_level, _volume_str;
                var _maxLevel = Math.round(this._volumeMax / this._volumeNorm * 100) / 100;
                volume = Math.round(this._output.volume / this._volumeNorm * 100);
                if (volume < 1)
                    iconName += "muted";
                else if (volume < 33)
                    iconName += "low";
                else if (volume < 67)
                    iconName += "medium";
                else if (volume <= 100)
                    iconName += "high";
                else
                    iconName += "overamplified";

                if (this.showMicMutedOnIcon && (!this.mute_in_switch || this.mute_in_switch.state)) iconName += "-with-mic-disabled";
                else if (this.showMicUnmutedOnIcon && (this.mute_in_switch && !this.mute_in_switch.state)) iconName += "-with-mic-enabled";

                iconName += "-symbolic";
                this._outputIcon = iconName;
                icon_file = APPLET_ICONS_DIR + "/" + this._outputIcon + ".svg";
                //~ global.log("volume_near_icon() - icon_file: " + icon_file);
                icon = Gio.Icon.new_for_string(icon_file);
                _bar_level = null;
                _volume_str = "";
                if (this.showVolumeValue === true)
                    _volume_str = "" + volume + this.PERCENT_CHAR;
                if (this.showBarLevel === true)
                    _bar_level = volume;

                if (IS_OSD150_ENABLED())
                    Main.osdWindowManager.show(-1, icon, _volume_str, _bar_level, _maxLevel, this.OSDhorizontal);
                else
                    Main.osdWindowManager.show(-1, icon, _volume_str, _bar_level);
                this.setIcon(); //???
            //~ logDebug("this.volume: " + this.volume);
            //~ logDebug("this.old_volume: " + this.old_volume);
        }
        this.alreadyCalledBysetAppletTooltip = comesFrom == "setAppletTooltip()";
        var label = "";
        if (this.showVolumeLevelNearIcon) {
            label = "" + this.volume;
            if (this._seeker && this._seeker.status == "Paused") label = "⏸ " + this.volume;
            if (this.isHorizontal) {
                if (this.title_text.length > 0) {
                    if (this._panelHeight >= 60 && !this.singleline)
                        label += "\n" + this.title_text;
                    else
                        label += " - " + this.title_text;
                }
            }
        } else {
            if (this.title_text.length > 0 && this.isHorizontal)
                label = "" + this.title_text;
            if (this._seeker && this._seeker.status == "Paused") label = "⏸ " + label;
        }
        try {
            this.set_applet_label(label);
        } catch (e) {
            logError("Can't set applet label: " + e);
        }
        try {
            this.hide_applet_label(label.length === 0);
        } catch (e) {
            logError("Can't hide applet label: " + e);
        }
    }

    _reset_colors() {
        this.color0_100 = "#ebebeb" // "#e4e4e4";
        this.color101_115 = "yellow";
        this.color116_130 = "orange";
        this.color131_150 = "red";
        this._on_sound_settings_change()
    }

    _set_shortcuts_as_default() {
        const schema = "org.cinnamon.desktop.keybindings.media-keys";
        const s = new Gio.Settings({
            schema_id: schema
        });

        const pause_on_off = s.get_strv("pause");
        this.pause_on_off = pause_on_off.join("::");

        const audio_stop = s.get_strv("stop");
        this.audio_stop = audio_stop.join("::");

        const volume_mute = s.get_strv("volume-mute");
        this.volume_mute = volume_mute.join("::");

        const volume_up = s.get_strv("volume-up");
        this.volume_up = volume_up.join("::");

        const volume_down = s.get_strv("volume-down");
        this.volume_down = volume_down.join("::");

        const audio_next = s.get_strv("next");
        this.audio_next = audio_next.join("::");

        const audio_prev = s.get_strv("previous");
        this.audio_prev = audio_prev.join("::");

        const mic_mute = s.get_strv("mic-mute");
        this.mic_mute = mic_mute.join("::");
    }

    install_OSD150() {
        // Installs the OSD150 extension.

        // First, install the '.json' config file:
        // There is no config file to install!

        // enabledExtensions will contain all desklets:
        var enabledExtensions = global.settings.get_strv(ENABLED_EXTENSIONS_KEY);
        var extensionEEKline = "";
        for (let i = 0; i < enabledExtensions.length; i++) {
            var name = enabledExtensions[i];
            if (name == EXTENSION_UUID) {
                extensionEEKline = "" + enabledExtensions[i];
                break;
            }
        }

        if (extensionEEKline.length === 0) {
            // OSD150 must be installed.
            enabledExtensions.push(EXTENSION_UUID);
            global.settings.set_strv(ENABLED_EXTENSIONS_KEY, enabledExtensions);
        }
    }

    on_desklet_open_settings_button_clicked() {
        Util.spawnCommandLineAsync("xlet-settings desklet " + DESKLET_UUID);
    }

    _is_desklet_activated() {
        var enabledDesklets = global.settings.get_strv(ENABLED_DESKLETS_KEY);
        var ret = false;
        for (let i = 0; i < enabledDesklets.length; i++) {
            var name = enabledDesklets[i].split(":")[0];
            if (name == DESKLET_UUID) {
                ret = true;
                break;
            }
        }
        this.desklet_is_activated = ret;
        if (this.context_menu_item_showDesklet) {
            this.context_menu_item_showDesklet._switch.setToggleState(this.show_desklet);
        }
        return ret;
    }

    get _playerctl() {
        this.playerctl_path = Paths["playerctl"];
        find_program_in_path("playerctl", (result) => {
            this.playerctl_path = result;
            Paths["playerctl"] = result;
        });
        return this.playerControl && !this.doNotUsePlayerctld && this.playerctl_path != null;
    }

    get _imagemagick() {
        this.convert_path = Paths["convert"];
        this.identify_path = Paths["identify"];
        find_program_in_path("convert", (result) => {
            this.convert_path = result;
            Paths["convert"] = result;
        });
        find_program_in_path("identify", (result) => {
            this.identify_path = result;
            Paths["identify"] = result;
        });
        return this.convert_path != null && this.identify_path != null;
    }

    get _cava() {
        this.cava_path = Paths["cava"];
        find_program_in_path("cava", (result) => {
            this.cava_path = result;
            Paths["cava"] = result;
        });
        return this.cava_path != null;
    }

    get showOSD() {
        if (!this.showMediaKeysOSD) {
            return false;
        } else {
            if (this.startingUp) {
                return this.showOSDonStartup;
            } else {
                return true;
            }
        }
    }

    get OsdWithNumberATJosephMcc_is_loaded_internal() {
        var enabledExtensions = global.settings.get_strv(ENABLED_EXTENSIONS_KEY);
        var _OsdWithNumberATJosephMcc_is_loaded = false;
        for (let extData of enabledExtensions) {
            if (extData === "OsdWithNumber@JosephMcc") {
                _OsdWithNumberATJosephMcc_is_loaded = true;
                break;
            }
        }
        this.settings.setValue("OsdWithNumberATJosephMcc_is_loaded", _OsdWithNumberATJosephMcc_is_loaded);
        return _OsdWithNumberATJosephMcc_is_loaded;
    }

    get show_desklet() {
        return GLib.file_test(ALBUMART_ON, GLib.FileTest.EXISTS);
    }
}
Signals.addSignalMethods(Sound150Applet.prototype);

var populate_Paths = async function() {
  for (let program of Programs) {
    await find_program_in_path(`${program}`)
    .then((result) => {Paths[`${program}`] = result})
    .catch(e => {global.log("find_program_in_path() error: " + e)});
  }
}


function main(metadata, orientation, panel_height, instanceId) {
    populate_Paths()
    .then( () => {
        //~ global.log("Paths:" + JSON.stringify(Paths, null, 2))
    } )
    .catch( e => {global.log("populate_Paths() error: " + e)} );

    return new Sound150Applet(metadata, orientation, panel_height, instanceId);
}
