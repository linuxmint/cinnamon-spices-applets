/*
 * Enhanced Night Light
 * Copyright 2026 Michael Freeman (mfreeman72)
 *
 * Based on QRedshift (https://github.com/raphaelquintao/QRedshiftCinnamon),
 * Copyright 2019 Raphael Quintão, licensed under the Apache License, Version 2.0.
 * This file was changed from QRedshift for Enhanced Night Light.
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

const Applet = imports.ui.applet;
const PopupMenu = imports.ui.popupMenu;
const Util = imports.misc.util;
const GLib = imports.gi.GLib;
const Gio = imports.gi.Gio;
const Clutter = imports.gi.Clutter;
const Mainloop = imports.mainloop;
const Settings = imports.ui.settings;
const Main = imports.ui.main;
const Gettext = imports.gettext;

const UUID = "enhanced-night-light@mfreeman72";
const COLOR_SCHEMA = "org.cinnamon.settings-daemon.plugins.color";
const POWER_NAME = "org.cinnamon.SettingsDaemon.Power";
const POWER_PATH = "/org/cinnamon/SettingsDaemon/Power";
const POWER_SCREEN_IFACE = "org.cinnamon.SettingsDaemon.Power.Screen";
const GEOLOCATION_URL = "https://geolocation-db.com/json/";

Gettext.bindtextdomain(UUID, GLib.get_home_dir() + "/.local/share/locale");

function _(str) {
    return Gettext.dgettext(UUID, str);
}

const QUtils = require('./js/QUtils.js');
const Schedule = require('./js/schedule.js');

const qLOG = QUtils.qLOG;
const QIcon = QUtils.QIcon;
const QPopupHeader = QUtils.QPopupHeader;
const QPopupIconBar = QUtils.QPopupIconBar;
const QPopupSlider = QUtils.QPopupSlider;
const QPopupSwitch = QUtils.QPopupSwitch;

const ICON_ON = "/assets/light-on.svg";
const ICON_OFF = "/assets/light-off.svg";
const S_ICON_ON = "xsi-night-light-symbolic";
const S_ICON_OFF = "xsi-night-light-disabled-symbolic";

const HOTKEY_TOGGLE = "enhancedNightLight-toggle";
const HOTKEY_BRIGHTNESS_UP = "enhancedNightLight-brightness-up";
const HOTKEY_BRIGHTNESS_DOWN = "enhancedNightLight-brightness-down";
const HOTKEY_TEMP_UP = "enhancedNightLight-temp-up";
const HOTKEY_TEMP_DOWN = "enhancedNightLight-temp-down";

class EnhancedNightLight extends Applet.TextIconApplet {

    constructor(metadata, orientation, panel_height, instance_id) {
        super(orientation, panel_height, instance_id);
        this.metadata = metadata;

        this.opt = { period: '-' };

        this.timeout = undefined;
        this._removed = false;
        this.current_temp = 6500;

        this.minBrightness = 10;
        this.maxBrightness = 100;
        this.minColor = 1000;
        this.maxColor = 10000;
        this.colorStep = 50;

        this.nightLightAvailable = false;
        this.colorSettings = null;
        this._colorSignalId = null;

        this.brightnessAvailable = false;
        this._brightnessLastApplied = null;
        this._brightnessPending = null;
        this._brightnessCallInFlight = false;
        this._brightnessChecked = false;
        this._brightnessItemsAdded = false;
        this._brightnessInfoAdded = false;
        this._sessionBus = null;

        this._initSettings();

        this._initNightLight();
        this._initBrightness();
        this._syncInitialState();

        this.menuManager = new PopupMenu.PopupMenuManager(this);
        this.menu = new Applet.AppletPopupMenu(this, orientation);
        this.menuManager.addMenu(this.menu);
        this.createPopup();

        // Context menu: reload applet
        let reload_btn = new PopupMenu.PopupIconMenuItem(_("Reload Applet"),
            'view-refresh-symbolic', QIcon.SYMBOLIC, { hover: true });
        reload_btn.connect('activate', this.reloadApplet.bind(this));
        this._applet_context_menu.addMenuItem(reload_btn);

        this.actor.connect('scroll-event', this._onAppletScroll.bind(this));

        this.onKeyChanged();

        this.setIcon();
        this.updateTooltip(null);
        this.setInfo(null);

        // Start location update after the UI exists.
        this.maybeUpdateLocationOnStartup();

        this.doUpdate();

        qLOG("Enhanced Night Light", "Created");
    }

    _initSettings() {
        this.settings = new Settings.AppletSettings(this.opt, this.metadata.uuid, this.instance_id);

        this.settings.bind('enabled', 'enabled', this.onSettChange.bind(this));
        this.settings.bind('enableAtStartup', 'enableAtStartup');
        this.settings.bind('autoUpdate', 'autoUpdate', this.onSettChange.bind(this));
        this.settings.bind('autoUpdateInterval', 'autoUpdateInterval', this.onSettChange.bind(this));
        this.settings.bind('labelScrollAction', 'labelScrollAction');
        this.settings.bind('iconLabel', 'iconLabel', () => {
            if (this.enabledLabel) this.enabledLabel.setToggleState(this.opt.iconLabel);
            this.updateLabelVisibility();
        });
        this.settings.bind('symbolicIcon', 'symbolicIcon', () => this.setIcon());

        this.settings.bind('dayTemp', 'dayTemp', this.onSettChange.bind(this));
        this.settings.bind('dayBrightness', 'dayBrightness', this.onSettChange.bind(this));

        this.settings.bind('enabledNight', 'enabledNight', this.onSettChange.bind(this));
        this.settings.bind('manualNightTime', 'manualNightTime', this.onSettChange.bind(this));
        this.settings.bind('smoothTransition', 'smoothTransition', this.onSettChange.bind(this));
        this.settings.bind('transitionDuration', 'transitionDuration', this.onSettChange.bind(this));
        this.settings.bind('nightTemp', 'nightTemp', this.onSettChange.bind(this));
        this.settings.bind('nightBrightness', 'nightBrightness', this.onSettChange.bind(this));

        this.settings.bind('nightTimeStart', 'nightStart', this.doUpdate.bind(this));
        this.settings.bind('nightTimeEnd', 'nightEnd', this.doUpdate.bind(this));

        this.settings.bind('locationRemote', 'locationRemote');
        this.settings.bind('locationLatitude', 'locationLatitude', this.onLocationChanged.bind(this));
        this.settings.bind('locationLongitude', 'locationLongitude', this.onLocationChanged.bind(this));

        this.settings.bind('keyToggle', 'keyToggle', this.onKeyChanged.bind(this));
        this.settings.bind('keyBrightnessUp', 'keyBrightnessUp', this.onKeyChanged.bind(this));
        this.settings.bind('keyBrightnessDown', 'keyBrightnessDown', this.onKeyChanged.bind(this));
        this.settings.bind('keyTempUp', 'keyTempUp', this.onKeyChanged.bind(this));
        this.settings.bind('keyTempDown', 'keyTempDown', this.onKeyChanged.bind(this));

        this.settings.bind('nightLightSynced', 'nightLightSynced');
        this.settings.bind('brightnessInitialized', 'brightnessInitialized');
    }

    _initNightLight() {
        try {
            const source = Gio.SettingsSchemaSource.get_default();
            if (!source || !source.lookup(COLOR_SCHEMA, true)) {
                this.nightLightAvailable = false;
                qLOG("Enhanced Night Light", "Night Light schema is not available");
                return;
            }
            this.colorSettings = Gio.Settings.new(COLOR_SCHEMA);
            this.nightLightAvailable = true;
            this._colorSignalId = this.colorSettings.connect('changed::night-light-enabled',
                () => this._onExternalEnabledChanged());
        } catch (e) {
            this.nightLightAvailable = false;
            this.colorSettings = null;
            qLOG("Enhanced Night Light", "Could not initialize Night Light: " + e);
        }
    }

    _withSessionBus(callback) {
        if (this._sessionBus) {
            callback(this._sessionBus);
            return;
        }
        Gio.bus_get(Gio.BusType.SESSION, null, (source, res) => {
            if (this._removed) return;
            let bus = null;
            try {
                bus = Gio.bus_get_finish(res);
                this._sessionBus = bus;
            } catch (e) {
                qLOG("Enhanced Night Light", "Could not connect to session bus: " + e);
            }
            callback(bus);
        });
    }

    _getScreenBrightness(callback) {
        this._withSessionBus((bus) => {
            if (!bus) {
                callback(null);
                return;
            }
            bus.call(POWER_NAME, POWER_PATH, POWER_SCREEN_IFACE,
                'GetPercentage', null, null, Gio.DBusCallFlags.NONE, 1000, null,
                (connection, res) => {
                    if (this._removed) return;
                    try {
                        let unpacked = connection.call_finish(res).deep_unpack();
                        let value = Array.isArray(unpacked) ? unpacked[0] : unpacked;
                        if (typeof value !== 'number' || !isFinite(value) || value <= 0) {
                            callback(null);
                            return;
                        }
                        callback(Math.round(value));
                    } catch (e) {
                        qLOG("Enhanced Night Light", "Screen brightness is not available: " + e);
                        callback(null);
                    }
                });
        });
    }

    _initBrightness() {
        this._getScreenBrightness((percentage) => {
            if (this._removed) return;
            this._brightnessChecked = true;
            if (percentage === null) {
                this.brightnessAvailable = false;
                this._updateBrightnessUI();
                return;
            }
            this.brightnessAvailable = true;
            let current = Math.max(this.minBrightness, Math.min(this.maxBrightness, percentage));
            this._brightnessLastApplied = current;
            if (!this.opt.brightnessInitialized) {
                this.opt.dayBrightness = current;
                this.opt.nightBrightness = current;
                this.opt.brightnessInitialized = true;
                if (this.db_Slider && this.nb_Slider) {
                    this.db_Slider.setValue(current);
                    this.nb_Slider.setValue(current);
                }
            }
            this._updateBrightnessUI();
            this.doUpdate();
        });
    }

    _updateBrightnessUI() {
        if (!this.menu) return;
        if (this.brightnessAvailable && !this._brightnessItemsAdded) {
            this._brightnessItemsAdded = true;
            let items = this.menu._getMenuItems();
            let daySep = items.indexOf(this.dayNightSeparator);
            this.menu.addMenuItem(this.db_Slider, daySep > -1 ? daySep : undefined);
            items = this.menu._getMenuItems();
            let bottomSep = items.indexOf(this.bottomSeparator);
            this.menu.addMenuItem(this.nb_Slider, bottomSep > -1 ? bottomSep : undefined);
        } else if (!this.brightnessAvailable && this._brightnessChecked && !this._brightnessInfoAdded) {
            this._brightnessInfoAdded = true;
            let items = this.menu._getMenuItems();
            let daySep = items.indexOf(this.dayNightSeparator);
            this.menu.addMenuItem(this.db_Info, daySep > -1 ? daySep : undefined);
        }
    }

    _setScreenBrightness(percent) {
        if (!this.brightnessAvailable) return;
        percent = Math.round(Number(percent));
        if (!isFinite(percent)) return;
        percent = Math.max(this.minBrightness, Math.min(this.maxBrightness, percent));
        if (this._brightnessCallInFlight) {
            this._brightnessPending = percent;
            return;
        }
        if (this._brightnessLastApplied === percent) return;
        this._sendScreenBrightness(percent);
    }

    _sendScreenBrightness(percent) {
        this._brightnessCallInFlight = true;
        this._withSessionBus((bus) => {
            if (!bus) {
                this._brightnessCallInFlight = false;
                return;
            }
            let param = new GLib.Variant('(u)', [percent]);
            bus.call(POWER_NAME, POWER_PATH, POWER_SCREEN_IFACE,
                'SetPercentage', param, null, Gio.DBusCallFlags.NONE, 1000, null,
                (connection, res) => {
                    this._brightnessCallInFlight = false;
                    if (this._removed) return;
                    try {
                        connection.call_finish(res);
                        this._brightnessLastApplied = percent;
                    } catch (e) {
                        qLOG("Enhanced Night Light", "Could not set screen brightness: " + e);
                    }
                    if (this._brightnessPending !== null) {
                        let next = this._brightnessPending;
                        this._brightnessPending = null;
                        this._setScreenBrightness(next);
                    }
                });
        });
    }

    // First run: copy the existing Cinnamon Night Light configuration into the
    // applet settings so that installing the applet does not change the current
    // night light behaviour.
    _syncInitialState() {
        if (!this.nightLightAvailable || !this.colorSettings || this.opt.nightLightSynced)
            return;
        try {
            const enabled = this.colorSettings.get_boolean('night-light-enabled');
            const mode = this.colorSettings.get_string('night-light-schedule-mode');
            const temp = Schedule.clampTemperature(
                this.colorSettings.get_uint('night-light-temperature'));
            const from = this.colorSettings.get_double('night-light-schedule-from');
            const to = this.colorSettings.get_double('night-light-schedule-to');
            const coords = this.colorSettings.get_value('night-light-last-coordinates').deep_unpack();

            this.opt.enabled = enabled;
            if (mode === 'always') {
                this.opt.enabledNight = false;
                this.opt.dayTemp = temp;
            } else if (mode === 'manual') {
                this.opt.enabledNight = true;
                this.opt.manualNightTime = true;
                this.opt.nightTemp = temp;
                this.opt.nightStart = Schedule.fracToHMS(from);
                this.opt.nightEnd = Schedule.fracToHMS(to);
            } else if (mode === 'auto') {
                this.opt.enabledNight = true;
                this.opt.manualNightTime = false;
                this.opt.nightTemp = temp;
            }

            if (Array.isArray(coords) && coords.length >= 2) {
                let lat = Number(coords[0]);
                let lon = Number(coords[1]);
                if (this._validLocation(lat, lon)) {
                    this.opt.locationLatitude = `${lat}`;
                    this.opt.locationLongitude = `${lon}`;
                }
            }
            this.opt.nightLightSynced = true;
        } catch (e) {
            qLOG("Enhanced Night Light", "Could not read Night Light settings: " + e);
        }
    }

    _onExternalEnabledChanged() {
        if (!this.colorSettings || !this.nightLightAvailable) return;
        let enabled = this.colorSettings.get_boolean('night-light-enabled');
        if (enabled === this.opt.enabled) return;
        this.opt.enabled = enabled;
        if (this.enabledDay) this.enabledDay.setToggleState(enabled);
        this.doUpdate();
    }

    _validLocation(lat, lon) {
        return isFinite(lat) && isFinite(lon) &&
            Math.abs(lat) <= 90 && Math.abs(lon) <= 180;
    }

    _setColorBoolean(key, value) {
        if (!this.colorSettings) return;
        if (this.colorSettings.get_boolean(key) !== value)
            this.colorSettings.set_boolean(key, value);
    }

    _setColorUint(key, value) {
        if (!this.colorSettings) return;
        value = Math.max(0, Math.round(Number(value) || 0));
        if (this.colorSettings.get_uint(key) !== value)
            this.colorSettings.set_uint(key, value);
    }

    _setColorEnum(key, value) {
        if (!this.colorSettings) return;
        if (this.colorSettings.get_string(key) !== value)
            this.colorSettings.set_string(key, value);
    }

    syncCoordinates() {
        if (!this.colorSettings) return;
        let lat = parseFloat(this.opt.locationLatitude);
        let lon = parseFloat(this.opt.locationLongitude);
        if (!this._validLocation(lat, lon)) return;
        try {
            let current = this.colorSettings.get_value('night-light-last-coordinates').deep_unpack();
            if (!Array.isArray(current) ||
                Math.abs(Number(current[0]) - lat) > 1e-6 ||
                Math.abs(Number(current[1]) - lon) > 1e-6) {
                this.colorSettings.set_value('night-light-last-coordinates',
                    new GLib.Variant('(dd)', [lat, lon]));
            }
        } catch (e) {
            qLOG("Enhanced Night Light", "Could not sync coordinates: " + e);
        }
    }

    setLocation() {
        this.updateLocationFromRemote(true);
    }

    maybeUpdateLocationOnStartup() {
        if (!this.nightLightAvailable) return;
        this.syncCoordinates();
        if (this.opt.locationRemote) this.updateLocationFromRemote(false);
    }

    updateLocationFromRemote(notifyOnError) {
        if (this._removed) return;
        try {
            Util.spawn_async(['curl', '-sS', '--max-time', '10', GEOLOCATION_URL], (out) => {
                if (this._removed) return;
                try {
                    let data = JSON.parse(QUtils.byte_array_to_string(out));
                    let lat = parseFloat(data.latitude);
                    let lon = parseFloat(data.longitude);
                    if (!this._validLocation(lat, lon)) {
                        throw new Error("Invalid coordinates");
                    }
                    this.opt.locationLatitude = `${lat}`;
                    this.opt.locationLongitude = `${lon}`;
                    this.syncCoordinates();
                    this.doUpdate();
                } catch (e) {
                    qLOG("Enhanced Night Light", "Could not update location: " + e);
                    if (notifyOnError && !this._removed) {
                        QUtils.show_warning_notification(_("Could not update location"));
                    }
                }
            });
        } catch (e) {
            qLOG("Enhanced Night Light", "Could not start location update: " + e);
            if (notifyOnError) {
                QUtils.show_warning_notification(_("Could not update location"));
            }
        }
    }

    _periodLabel(period) {
        switch (period) {
            case 'transition_to_day': return _("Transition to day");
            case 'transition_to_night': return _("Transition to night");
            case 'night': return _("Night");
            case 'day': return _("Day");
            case 'always': return _("Always");
            default: return period != null ? `${period}` : '-';
        }
    }

    setIcon() {
        const symbolic = !!this.opt.symbolicIcon;
        const enabled = !!this.opt.enabled;
        const key = `${symbolic}:${enabled}`;
        if (this._iconKey === key) return;
        this._iconKey = key;
        if (symbolic) {
            this.set_applet_icon_symbolic_name(enabled ? S_ICON_ON : S_ICON_OFF);
        } else {
            this.set_applet_icon_symbolic_path(this.metadata.path + (enabled ? ICON_ON : ICON_OFF));
        }
    }

    _makeInfoItem(text) {
        let item = new PopupMenu.PopupMenuItem(text);
        item.setSensitive(false);
        return item;
    }

    createPopup() {
        this.headerIcon = new QPopupHeader({
            label: this.metadata.name,
            sub_label: this.metadata.version + "",
            iconPath: this.metadata.path + '/icon.png'
        });
        this.menu.addMenuItem(this.headerIcon);

        this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());

        // Day settings
        this.enabledDay = new QPopupSwitch({
            label: _("Enabled"),
            active: this.opt.enabled
        });
        this.enabledDay.connect('toggled', this.dayEnabledChange.bind(this));
        this.menu.addMenuItem(this.enabledDay);

        this.dc_Slider = new QPopupSlider({
            label: _("Temp:"), unit: 'K',
            value: Schedule.clampTemperature(this.opt.dayTemp),
            min: this.minColor, max: this.maxColor, step: this.colorStep
        });
        this.dc_Slider.connect('value-changed', this.dayColorChange.bind(this));
        this.dc_Slider.connect('right-click', (actor, value) => {
            actor._setValueEmit('6500');
        });
        this.menu.addMenuItem(this.dc_Slider);

        this.db_Slider = new QPopupSlider({
            label: _("Bright:"), unit: '%',
            value: this.opt.dayBrightness,
            min: this.minBrightness, max: this.maxBrightness, step: 1
        });
        this.db_Slider.connect('value-changed', this.dayBrightChange.bind(this));
        this.db_Slider.connect('right-click', (actor, value) => {
            actor._setValueEmit('100');
        });
        this.db_Info = this._makeInfoItem(_("Brightness is not available on this device"));
        this.dayNightSeparator = new PopupMenu.PopupSeparatorMenuItem();
        this.menu.addMenuItem(this.dayNightSeparator);

        // Night settings
        this.enabledNight = new QPopupSwitch({
            label: _("Night Enabled"),
            active: this.opt.enabledNight
        });
        this.enabledNight.connect('toggled', this.nightEnabledChange.bind(this));
        this.menu.addMenuItem(this.enabledNight);

        this.nc_Slider = new QPopupSlider({
            label: _("Temp:"), unit: 'K',
            value: Schedule.clampTemperature(this.opt.nightTemp),
            min: this.minColor, max: this.maxColor, step: this.colorStep
        });
        this.nc_Slider.connect('value-changed', this.nightColorChange.bind(this));
        this.nc_Slider.connect('right-click', (actor, value) => {
            actor._setValueEmit('6500');
        });
        this.menu.addMenuItem(this.nc_Slider);

        this.nb_Slider = new QPopupSlider({
            label: _("Bright:"), unit: '%',
            value: this.opt.nightBrightness,
            min: this.minBrightness, max: this.maxBrightness, step: 1
        });
        this.nb_Slider.connect('value-changed', this.nightBrightChange.bind(this));
        this.nb_Slider.connect('right-click', (actor, value) => {
            actor._setValueEmit('100');
        });
        this.bottomSeparator = new PopupMenu.PopupSeparatorMenuItem();
        this.menu.addMenuItem(this.bottomSeparator);

        // Bottom bar
        this.bottomBar = new QPopupIconBar();
        this.menu.addMenuItem(this.bottomBar);

        let configBtn = new QIcon({
            style_class: 'popup-menu-item',
            icon_name: 'system-run-symbolic',
            icon_size: 20,
            icon_type: QIcon.SYMBOLIC,
            reactive: true, activate: true, hover: true
        });
        configBtn.add_style_class_name('q-icon');
        configBtn.connect('activate', (actor, value) => {
            this.configureApplet();
            this.menu.close();
        });
        this.bottomBar.addOnRight(configBtn);

        this.enabledLabel = new QPopupSwitch({
            label: _("Show Label"),
            active: this.opt.iconLabel
        });
        this.enabledLabel.actor.add_style_class_name('q-icon');
        this.enabledLabel.connect('toggled', (switcher, value) => {
            this.opt.iconLabel = value;
            this.updateLabelVisibility();
        });
        this.bottomBar.addOnLeft(this.enabledLabel);
        this._updateBrightnessUI();
    }

    _onAppletScroll(actor, event) {
        let action = this.opt.labelScrollAction;
        if (!action || action === 'disabled') return Clutter.EVENT_PROPAGATE;

        if (action === 'on_off') {
            let direction = event.get_scroll_direction();
            if (direction === Clutter.ScrollDirection.UP && !this.opt.enabled) {
                this.opt.enabled = true;
                if (this.enabledDay) this.enabledDay.setToggleState(true);
                this.doUpdate();
            } else if (direction === Clutter.ScrollDirection.DOWN && this.opt.enabled) {
                this.opt.enabled = false;
                if (this.enabledDay) this.enabledDay.setToggleState(false);
                this.doUpdate();
            }
            return Clutter.EVENT_STOP;
        } else if (action === 'temp') {
            if (this.dc_Slider) this.dc_Slider._onScrollEvent(actor, event);
            return Clutter.EVENT_STOP;
        } else if (action === 'bright') {
            if (!this.brightnessAvailable) return Clutter.EVENT_STOP;
            if (this.db_Slider) this.db_Slider._onScrollEvent(actor, event);
            if (this.nb_Slider) this.nb_Slider._onScrollEvent(actor, event);
            return Clutter.EVENT_STOP;
        }
        return Clutter.EVENT_PROPAGATE;
    }

    onKeyChanged() {
        if (!Main.keybindingManager) return;
        const bind = (id, keybinding, callback) => {
            Main.keybindingManager.removeHotKey(id);
            if (keybinding) Main.keybindingManager.addHotKey(id, keybinding, callback);
        };

        bind(HOTKEY_BRIGHTNESS_UP, this.opt.keyBrightnessUp, () => {
            if (!this.brightnessAvailable || !this.db_Slider || !this.nb_Slider) return;
            this.db_Slider._setValueEmit(this.db_Slider.value + this.db_Slider.STEP);
            this.nb_Slider._setValueEmit(this.nb_Slider.value + this.nb_Slider.STEP);
        });

        bind(HOTKEY_BRIGHTNESS_DOWN, this.opt.keyBrightnessDown, () => {
            if (!this.brightnessAvailable || !this.db_Slider || !this.nb_Slider) return;
            this.db_Slider._setValueEmit(this.db_Slider.value - this.db_Slider.STEP);
            this.nb_Slider._setValueEmit(this.nb_Slider.value - this.nb_Slider.STEP);
        });

        bind(HOTKEY_TEMP_UP, this.opt.keyTempUp, () => {
            if (!this.dc_Slider || !this.nc_Slider) return;
            this.dc_Slider._setValueEmit(this.dc_Slider.value + this.dc_Slider.STEP);
            this.nc_Slider._setValueEmit(this.nc_Slider.value + this.nc_Slider.STEP);
        });

        bind(HOTKEY_TEMP_DOWN, this.opt.keyTempDown, () => {
            if (!this.dc_Slider || !this.nc_Slider) return;
            this.dc_Slider._setValueEmit(this.dc_Slider.value - this.dc_Slider.STEP);
            this.nc_Slider._setValueEmit(this.nc_Slider.value - this.nc_Slider.STEP);
        });

        bind(HOTKEY_TOGGLE, this.opt.keyToggle, () => {
            this.opt.enabled = !this.opt.enabled;
            if (this.enabledDay) this.enabledDay.setToggleState(this.opt.enabled);
            this.doUpdate();
        });
    }

    onSettChange() {
        if (this.enabledDay) {
            this.enabledDay.setToggleState(this.opt.enabled);
            this.dc_Slider.setValue(Schedule.clampTemperature(this.opt.dayTemp));
            this.db_Slider.setValue(this.opt.dayBrightness);
            this.enabledNight.setToggleState(this.opt.enabledNight);
            this.nc_Slider.setValue(Schedule.clampTemperature(this.opt.nightTemp));
            this.nb_Slider.setValue(this.opt.nightBrightness);
            if (this.enabledLabel) this.enabledLabel.setToggleState(this.opt.iconLabel);
        }
        this.doUpdate();
    }

    onLocationChanged() {
        this.syncCoordinates();
        this.doUpdate();
    }

    dayEnabledChange(switcher, value) {
        this.opt.enabled = value;
        this.doUpdate();
    }

    dayColorChange(slider, value) {
        this.opt.dayTemp = Schedule.clampTemperature(value);
        this.doUpdate();
    }

    dayBrightChange(slider, value) {
        this.opt.dayBrightness = Math.round(Number(value));
        this.doUpdate();
    }

    nightEnabledChange(switcher, value) {
        this.opt.enabledNight = value;
        this.doUpdate();
    }

    nightColorChange(slider, value) {
        this.opt.nightTemp = Schedule.clampTemperature(value);
        this.doUpdate();
    }

    nightBrightChange(slider, value) {
        this.opt.nightBrightness = Math.round(Number(value));
        this.doUpdate();
    }

    updateLabelVisibility() {
        if (!this._applet_label) return;
        const hide = !this.opt.iconLabel;
        if (this._applet_label.visible === !hide) return;
        this.hide_applet_label(hide);
    }

    doUpdate() {
        if (this.timeout) {
            Mainloop.source_remove(this.timeout);
            this.timeout = undefined;
        }

        this.applyNightLight();

        if (this.nightLightAvailable && this.opt.enabled &&
            this.opt.autoUpdate && this.opt.enabledNight) {
            let interval = Math.max(3, Math.round(Number(this.opt.autoUpdateInterval) || 5));
            this.timeout = Mainloop.timeout_add_seconds(interval, () => {
                this.applyNightLight();
                return GLib.SOURCE_CONTINUE;
            });
        }
    }

    getNightTimes() {
        if (!this.opt.manualNightTime) {
            let lat = parseFloat(this.opt.locationLatitude);
            let lon = parseFloat(this.opt.locationLongitude);
            let now = new Date();
            let key = `${now.getFullYear()}-${now.getMonth()}-${now.getDate()}-${now.getTimezoneOffset()}-${lat}-${lon}`;
            if (key !== this._sunKey) {
                this._sunKey = key;
                let ss = Schedule.getSunriseSunset(now, lat, lon);
                this._sunTimes = ss ? {
                    start: Schedule.fracToHMS(ss.sunset),
                    end: Schedule.fracToHMS(ss.sunrise),
                    automatic: true
                } : null;
            }
            if (this._sunTimes) return this._sunTimes;
        }
        return {
            start: this.opt.nightStart,
            end: this.opt.nightEnd,
            automatic: false
        };
    }

    applyNightLight() {
        this.setIcon();

        if (!this.nightLightAvailable || !this.colorSettings) {
            this.opt.period = '-';
            this.current_temp = Schedule.clampTemperature(this.opt.dayTemp);
            this.updateTooltip(null);
            this.setInfo(null);
            return;
        }

        if (!this.opt.enabled) {
            this._setColorBoolean('night-light-enabled', false);
            this.opt.period = '-';
            this.current_temp = Schedule.clampTemperature(this.opt.dayTemp);
            this.updateTooltip(null);
            this.setInfo(null);
            return;
        }

        const dayTemp = Schedule.clampTemperature(this.opt.dayTemp);
        const nightTemp = Schedule.clampTemperature(this.opt.nightTemp);
        let target;

        if (this.opt.enabledNight) {
            let times = this.getNightTimes();
            let opts = {
                enabledNight: true,
                dayTemp: dayTemp,
                nightTemp: nightTemp,
                smoothTransition: !!this.opt.smoothTransition,
                transitionDuration: Number(this.opt.transitionDuration) || 0
            };
            target = Schedule.getTargetTemperature(new Date(), opts, times.start, times.end);
        } else {
            target = { temperature: dayTemp, is_night: false, period: 'always', percent: 0 };
        }

        const temp = target.temperature;
        this.current_temp = temp;
        this.opt.period = target.period;

        // Set temperature and "always" mode before enabling Night Light so the
        // first applied temperature is the computed one.
        this._setColorUint('night-light-temperature', temp);
        this._setColorEnum('night-light-schedule-mode', 'always');
        this._setColorBoolean('night-light-enabled', true);

        if (this.brightnessAvailable) {
            let brightness = this.opt.dayBrightness;
            if (this.opt.enabledNight && target.is_night) {
                brightness = this.opt.nightBrightness;
            }
            this._setScreenBrightness(brightness);
        }

        this.updateTooltip(target);
        this.setInfo(target);
    }

    setInfo(prd) {
        if (!this.headerIcon) return;

        let status = '-';
        if (!this.nightLightAvailable) {
            status = _("Unavailable");
        } else if (this.opt.enabled && this.opt.enabledNight) {
            let period = prd ? prd.period : this.opt.period;
            status = this._periodLabel(period);
        }
        this.headerIcon.setStatus(status);
    }

    updateTooltip(prd) {
        let tooltiptext = `${this.metadata.name}: ${this.opt.enabled ? _("On") : _("Off")}`;

        if (this.opt.enabled) {
            let periodText = '-';
            if (!this.nightLightAvailable) {
                periodText = _("Unavailable");
            } else if (this.opt.enabledNight) {
                periodText = this._periodLabel(prd ? prd.period : this.opt.period);
            } else {
                periodText = _("Always");
            }

            tooltiptext += '\n' + periodText + '\n\n';

            if (this.opt.enabledNight) {
                tooltiptext += _("Day Temperature: %dK").format(this.opt.dayTemp) + '\n';
                if (this.brightnessAvailable) {
                    tooltiptext += _("Day Brightness: %d%%").format(this.opt.dayBrightness) + '\n';
                }
                tooltiptext += _("Night Temperature: %dK").format(this.opt.nightTemp) + '\n';
                if (this.brightnessAvailable) {
                    tooltiptext += _("Night Brightness: %d%%").format(this.opt.nightBrightness) + '\n';
                }
            } else {
                tooltiptext += _("Temperature: %dK").format(this.opt.dayTemp) + '\n';
                if (this.brightnessAvailable) {
                    tooltiptext += _("Brightness: %d%%").format(this.opt.dayBrightness) + '\n';
                }
            }
        }

        if (this._tooltipText !== tooltiptext) {
            this._tooltipText = tooltiptext;
            this.set_applet_tooltip(tooltiptext);
        }

        let labeltext = `${this.current_temp}k`;
        if (this.brightnessAvailable) {
            let brightness = this.opt.dayBrightness;
            if (this.opt.enabledNight && prd && prd.is_night) {
                brightness = this.opt.nightBrightness;
            }
            labeltext += ` - ${Math.round(brightness)}%`;
        }
        if (this._labelText !== labeltext) {
            this._labelText = labeltext;
            this.set_applet_label(labeltext);
        }
        this.updateLabelVisibility();
    }

    on_applet_added_to_panel() {
        qLOG("Enhanced Night Light", "ADDED TO PANEL");
        if (this.opt.enableAtStartup === true) {
            this.opt.enabled = true;
            if (this.enabledDay) this.enabledDay.setToggleState(true);
        }
        this.doUpdate();
    }

    on_applet_clicked(event) {
        this.doUpdate();
        this.menu.toggle();
    }

    on_applet_removed_from_panel() {
        qLOG("Enhanced Night Light", "REMOVED FROM PANEL");
        this._removed = true;

        if (this.timeout) {
            Mainloop.source_remove(this.timeout);
            this.timeout = undefined;
        }

        if (Main.keybindingManager) {
            for (let id of [HOTKEY_TOGGLE, HOTKEY_BRIGHTNESS_UP, HOTKEY_BRIGHTNESS_DOWN,
                HOTKEY_TEMP_UP, HOTKEY_TEMP_DOWN]) {
                Main.keybindingManager.removeHotKey(id);
            }
        }

        if (this.colorSettings) {
            if (this._colorSignalId) {
                this.colorSettings.disconnect(this._colorSignalId);
                this._colorSignalId = null;
            }
            if (this.opt.enabled) {
                try {
                    this.colorSettings.set_boolean('night-light-enabled', false);
                } catch (e) {}
            }
        }

        this.settings.finalize();
    }

    reloadApplet() {
        this._withSessionBus((bus) => {
            if (!bus) return;
            bus.call(
                'org.Cinnamon.LookingGlass',
                '/org/Cinnamon/LookingGlass',
                'org.Cinnamon.LookingGlass',
                'ReloadExtension',
                new GLib.Variant('(ss)', [this.metadata.uuid, 'APPLET']),
                null,
                Gio.DBusCallFlags.NONE,
                1000,
                null,
                (connection, res) => {
                    try {
                        connection.call_finish(res);
                    } catch (e) {
                        qLOG("Enhanced Night Light", "Could not reload applet: " + e);
                    }
                });
        });
    }
}

function main(metadata, orientation, panel_height, instance_id) {
    return new EnhancedNightLight(metadata, orientation, panel_height, instance_id);
}
