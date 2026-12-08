const Applet = imports.ui.applet;
const GLib = imports.gi.GLib;
const Gettext = imports.gettext;
const Gio = imports.gi.Gio;
const Lang = imports.lang;
const Main = imports.ui.main;
const PopupMenu = imports.ui.popupMenu;
const Settings = imports.ui.settings;
const St = imports.gi.St;
const Clutter = imports.gi.Clutter;

const SCROLL_DELAY = 350; // ms

// l10n/translation support
const UUID = "power-profiles@rcalixte";
Gettext.bindtextdomain(UUID, GLib.get_home_dir() + "/.local/share/locale");

function _(str) {
  return Gettext.dgettext(UUID, str);
}

// DBus
const BUS_NAMES = [
  "org.freedesktop.UPower.PowerProfiles",
  "net.hadess.PowerProfiles"
];

const POWER_PROFILES = {
  "power-saver": _("Power Saver"),
  "balanced": _("Balanced"),
  "performance": _("Performance")
};

const powerProfilesInterface = name => `<node>
  <interface name="${name}">
    <property name="ActiveProfile" type="s" access="readwrite" />
    <property name="PerformanceDegraded" type="s" access="read" />
    <property name="Profiles" type="aa{sv}" access="read" />
    <property name="ActiveProfileHolds" type="aa{sv}" access="read" />
  </interface>
</node>`;

const PROFILE_ICON_LEVELS = {
  "power-saver": 0,
  "balanced": 50,
  "performance": 100
};

function PowerProfilesApplet(metadata, orientation, panel_height, instance_id) {
  this._init(metadata, orientation, panel_height, instance_id);
}

PowerProfilesApplet.prototype = {
  __proto__: Applet.TextIconApplet.prototype,

  _init: function (metadata, orientation, panel_height, instance_id) {
    Applet.TextIconApplet.prototype._init.call(this, orientation, panel_height, instance_id);

    this.setAllowedLayout(Applet.AllowedLayout.BOTH);

    this.metadata = metadata;
    this._profilesProxy = null;
    this._proxySignals = [];
    this._pending = false;
    this._removed = false;
    this._switchFailed = false;
    this.Profiles = [];

    this.settings = new Settings.AppletSettings(this, UUID, instance_id);
    this.settings.bind("previousProfileKey", "previousProfileKey", this._setKeybinding);
    this.settings.bind("nextProfileKey", "nextProfileKey", this._setKeybinding);
    this.settings.bind("cycleProfiles", "cycleProfiles");
    this.settings.bind("showOSD", "showOSD");
    this.settings.bind("iconStyle", "iconStyle", () => this._update());
    this.settings.bind("showProfileLabel", "showProfileLabel", () => this._update());
    this.settings.bind("scrollBehavior", "scrollBehavior");

    this.menuManager = new PopupMenu.PopupMenuManager(this);
    this.menu = new Applet.AppletPopupMenu(this, orientation);
    this.menuManager.addMenu(this.menu);

    this._lastScrollDirection = null;
    this._lastScrollTime = 0;

    this._scrollEventId = this.actor.connect('scroll-event', Lang.bind(this, this._onScrollEvent));

    this._connectToDaemon();
    this.set_show_label_in_vertical_panels(false);
    this._setKeybinding();
  },

  _connectToDaemon(index = 0) {
    if (this._removed || this._connecting)
      return;

    const name = BUS_NAMES[index];
    const Proxy = Gio.DBusProxy.makeProxyWrapper(powerProfilesInterface(name));
    this._connecting = true;
    new Proxy(Gio.DBus.system, name, "/" + name.replace(/\./g, "/"), (proxy, error) => {
      if (this._removed)
        return;

      this._connecting = false;
      if (error || !proxy.ActiveProfile) {
        if (index + 1 < BUS_NAMES.length) {
          this._connectToDaemon(index + 1);
          return;
        }
      } else {
        this._profilesProxy = proxy;
        this._proxySignals = [
          proxy.connect("g-properties-changed", () => this._update()),
          proxy.connect("notify::g-name-owner", () => this._update())
        ];
      }
      this._update();
    });
    this._update();
  },

  _profileIcon(profile) {
    const level = PROFILE_ICON_LEVELS[profile] ?? 50;
    return this.metadata.path + `/../icons/${this.iconStyle}/profile-${level}-symbolic.svg`;
  },

  _update() {
    if (!this.menu)
      return;

    this.menu.removeAll();
    const proxy = this._profilesProxy;
    this.ActiveProfile = proxy?.ActiveProfile;
    const available = (proxy?.Profiles ?? []).map(info => info.Profile.unpack());
    this.Profiles = Object.keys(POWER_PROFILES).filter(profile => available.includes(profile));
    this.profileIndex = this.Profiles.indexOf(this.ActiveProfile);
    if (this.profileIndex < 0) {
      this.set_applet_icon_symbolic_name("dialog-warning-symbolic");
      this.set_applet_label("");
      const status = this._connecting ? _("Connecting to the power profiles service…") :
        _("Power profiles are unavailable");
      this.set_applet_tooltip(status);
      this.menu.addMenuItem(new PopupMenu.PopupMenuItem(status, { reactive: false }));
      return;
    }

    const profileLabel = POWER_PROFILES[this.ActiveProfile];
    this.set_applet_icon_path(this._profileIcon(this.ActiveProfile));
    this.set_applet_label(this.showProfileLabel ? profileLabel : "");
    this.set_applet_tooltip(_("Current Profile:") + ` ${profileLabel}`);

    if (this._switchFailed) {
      this.menu.addMenuItem(new PopupMenu.PopupIconMenuItem(_("Could not change the power profile"),
        "dialog-warning-symbolic", St.IconType.SYMBOLIC, { reactive: false }));
      this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
    }

    this.PerformanceDegraded = proxy.PerformanceDegraded;
    this.ActiveProfileHolds = proxy.ActiveProfileHolds ?? [];

    if (this.PerformanceDegraded) {
      let perfText = _("Performance Degraded:") + ` ${this.PerformanceDegraded}`;
      let perfItem = new PopupMenu.PopupIconMenuItem(perfText, "dialog-warning-symbolic",
        St.IconType.SYMBOLIC, { reactive: false });
      this.menu.addMenuItem(perfItem);

      this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
    }

    if (this.ActiveProfileHolds.length > 0) {
      let holdAppId = this.ActiveProfileHolds[0].ApplicationId.unpack();
      let holdReason = this.ActiveProfileHolds[0].Reason.unpack();
      let activeText = _("Active Profile Holds:");
      let activeItem = new PopupMenu.PopupMenuItem(activeText, { reactive: false });
      this.menu.addMenuItem(activeItem);

      let reasonText = `${holdAppId}\n${holdReason}`;
      let reasonItem = new PopupMenu.PopupIconMenuItem(reasonText, "dialog-information-symbolic",
        St.IconType.SYMBOLIC, { reactive: false });
      this.menu.addMenuItem(reasonItem);

      this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
    }

    for (const profile of this.Profiles) {
      const active = profile === this.ActiveProfile;
      const item = new PopupMenu.PopupMenuItem(POWER_PROFILES[profile],
        { reactive: active || !this._pending });
      item.actor.set_style("padding-left: 2.125em; padding-right: 2.125em;");
      item.setShowDot(active);
      if (active)
        item.label.set_style("font-weight: bold;");
      if (!active && !this._pending)
        item.connect("activate", () => this._changeProfile(profile));
      this.menu.addMenuItem(item);
    }
  },

  _changeProfile(newProfile, showOSD) {
    const proxy = this._profilesProxy;
    if (this._pending || this.profileIndex < 0 || !this.Profiles.includes(newProfile))
      return;

    this._pending = true;
    this._switchFailed = false;
    this._update();

    Gio.DBus.system.call(proxy.g_name, proxy.g_object_path, "org.freedesktop.DBus.Properties",
      "Set", new GLib.Variant("(ssv)", [proxy.g_interface_name, "ActiveProfile",
        new GLib.Variant("s", newProfile)]), null, Gio.DBusCallFlags.NONE, 5000, null,
      (connection, result) => {
        let success = false;
        try {
          connection.call_finish(result);
          success = true;
        } catch (error) {
          if (!this._removed)
            global.logError(error);
        }

        if (this._removed)
          return;

        this._pending = false;
        this._switchFailed = !success;
        this._update();
        if (success && showOSD)
          this._showProfileOSD(newProfile);
      });
  },

  _showProfileOSD(profile) {
    Main.osdWindowManager.show(-1, Gio.Icon.new_for_string(this._profileIcon(profile)));
  },

  _setKeybinding() {
    this._unsetKeybinding();
    Main.keybindingManager.addHotKey("power-profiles-previous-" + this.instance_id,
      this.previousProfileKey,
      () => this._previousProfile(this.showOSD));
    Main.keybindingManager.addHotKey("power-profiles-next-" + this.instance_id,
      this.nextProfileKey,
      () => this._nextProfile(this.showOSD));
  },

  _unsetKeybinding() {
    Main.keybindingManager.removeHotKey("power-profiles-previous-" + this.instance_id);
    Main.keybindingManager.removeHotKey("power-profiles-next-" + this.instance_id);
  },

  _switchToProfileByIndex(newIndex, showOSD) {
    if (this._pending || this.profileIndex < 0)
      return;

    if (newIndex !== this.profileIndex)
      this._changeProfile(this.Profiles[newIndex], showOSD);
    else if (showOSD)
      this._showProfileOSD(this.ActiveProfile);
  },

  _previousProfile(showOSD) {
    let nextIndex = this.profileIndex - 1 < 0 ?
      (this.cycleProfiles ? this.Profiles.length - 1 : this.profileIndex) :
      this.profileIndex - 1;
    this._switchToProfileByIndex(nextIndex, showOSD);
  },

  _nextProfile(showOSD) {
    let nextIndex = this.profileIndex + 1 >= this.Profiles.length ?
      (this.cycleProfiles ? 0 : this.profileIndex) :
      this.profileIndex + 1;
    this._switchToProfileByIndex(nextIndex, showOSD);
  },

  on_applet_removed_from_panel() {
    this._removed = true;
    this._unsetKeybinding();

    if (this._scrollEventId)
      this.actor.disconnect(this._scrollEventId);

    for (const signal of this._proxySignals)
      this._profilesProxy.disconnect(signal);
  },

  on_applet_clicked(event) {
    if (!this._profilesProxy && !this.menu.isOpen)
      this._connectToDaemon();
    this.menu.toggle();
  },

  _onScrollEvent(actor, event) {
      if (this.scrollBehavior == "nothing") {
          return GLib.SOURCE_CONTINUE;
      }

      const direction = event.get_scroll_direction();

      if (direction == Clutter.ScrollDirection.SMOOTH) {
          return GLib.SOURCE_CONTINUE;
      }

      const time = event.get_time();

      if (time > (this._lastScrollTime + SCROLL_DELAY) ||
          direction !== this._lastScrollDirection) {

          if (!((direction == Clutter.ScrollDirection.UP) ^ (this.scrollBehavior == "normal")))
              this._previousProfile(false);
          else
              this._nextProfile(false);

          this._lastScrollDirection = direction;
          this._lastScrollTime = time;
      }

      return GLib.SOURCE_CONTINUE;
  }
};

function main(metadata, orientation, panel_height, instance_id) {
  return new PowerProfilesApplet(metadata, orientation, panel_height, instance_id);
}
