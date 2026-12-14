const Applet     = imports.ui.applet;
const PopupMenu  = imports.ui.popupMenu;
const Main       = imports.ui.main;
const Util       = imports.misc.util;
const Mainloop   = imports.mainloop;
const GLib       = imports.gi.GLib;
const Gio        = imports.gi.Gio;
const Pango      = imports.gi.Pango;
const ModalDialog = imports.ui.modalDialog;
const Gettext    = imports.gettext;

const UUID = "umlaut@sniemetz";

Gettext.bindtextdomain(UUID, GLib.get_home_dir() + "/.local/share/locale");
function _(str) {
  const t = Gettext.dgettext(UUID, str);
  return t !== str ? t : Gettext.gettext(str);
}

const POLL_SECONDS    = 3;
const MAX_ERROR_CHARS = 300;
const SERVICE         = "umlaut";
const SYSTEM_DIR      = "/usr/local/bin/umlaut-scripts";  // personal-repo install
const USER_CONFIG_DIR = GLib.get_home_dir() + "/.config/umlaut";
const UNIT_FILE       = GLib.get_home_dir() + "/.config/systemd/user/umlaut.service";
const UDEV_RULE       = "/etc/udev/rules.d/71-umlaut-uaccess.rules";
// pkexec exit codes: 126 = authorization dismissed/not obtained, 127 = could not authenticate
const PKEXEC_DISMISSED = 126;
const PKEXEC_FAILED    = 127;
const SETUP_UNSUPPORTED = 2;   // setup-root.sh: no apt

// Ported from applet/umlaut_applet.py (_STATE table). Per state: menu label,
// icon state, and which control items are shown / enabled.
const STATES = {
  active:   { label: _("🟢 Running"),           icon: "active",   start: [true,  false], stop: [true,  true],  restart: [true,  true]  },
  inactive: { label: _("⚪ Stopped"),            icon: "inactive", start: [true,  true],  stop: [true,  false], restart: [true,  false] },
  failed:   { label: _("🔴 Failed to start"),   icon: "error",    start: [true,  true],  stop: [false, false], restart: [false, false] },
  error:    { label: _("🔴 Error - check log"), icon: "error",    start: [true,  true],  stop: [false, false], restart: [false, false] },
  setup:    { label: _("⚙ Setup required"),     icon: "inactive", start: [false, false], stop: [false, false], restart: [false, false] },
  conflict: { label: _("⚠ Conflicts with system install"), icon: "error", start: [false, false], stop: [false, false], restart: [false, false] },
};

function toStr(x) {
  if (typeof x === "string") return x;
  try { return new TextDecoder().decode(x); } catch (e) { return String(x); }
}

// Run a command (no shell); cb(stdout, stderr, exitCode).
function run(cmd, cb) {
  Util.spawnCommandLineAsyncIO(cmd, (out, err, code) => cb(toStr(out).trim(), toStr(err).trim(), code));
}

// "2026-12-12 14:49:42,180 - umlaut - ERROR - msg" -> "msg", capped in length.
function cleanLogLine(line) {
  let m = line.replace(/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d,\d+ - \S+ - (ERROR|FATAL|CRITICAL|WARNING|INFO) - /, "");
  return m.length > MAX_ERROR_CHARS ? m.slice(0, MAX_ERROR_CHARS - 1) + "…" : m;
}

// Spices may install files without the exec bit; set it directly (no process spawn).
function makeExecutable(path) {
  try {
    Gio.File.new_for_path(path).set_attribute_uint32("unix::mode", 0o100755, Gio.FileQueryInfoFlags.NONE, null);
  } catch (e) {
    global.logError(`${UUID}: chmod ${path}: ${e.message}`);
  }
}

function readJson(path) {
  try {
    const [ok, bytes] = GLib.file_get_contents(path);
    return ok ? JSON.parse(toStr(bytes)) : null;
  } catch (e) {
    return null;
  }
}

class UmlautApplet extends Applet.IconApplet {
  constructor(metadata, orientation, panelHeight, instanceId) {
    super(orientation, panelHeight, instanceId);
    this.metadata = metadata;
    this.appletDir = metadata.path;
    // Bundled layout (see docs/cinnamon-applet.md): daemon files in daemon/, icons in icons/
    this.daemonDir = this.appletDir + "/daemon";
    this.iconDir = this.appletDir + "/icons";

    this.setAllowedLayout(Applet.AllowedLayout.BOTH);

    this.state = "inactive";
    this.expectedRunning = null;   // what we expect after the last Start/Stop
    this.configError = false;      // sticky failed state (stops polling)
    this.configErrorMsg = "";
    this.pollId = 0;
    this.destroyed = false;
    this.setupRunning = false;
    this.depsMissing = null;       // null = not checked yet, else bool

    this._buildMenu();
    this._applyState("inactive");
    this._firstTick = true;
    this._startPolling();
    this._tick();
  }

  // ── Menu ────────────────────────────────────────────────────────────────
  _buildMenu() {
    this.menuManager = new PopupMenu.PopupMenuManager(this);
    // Cinnamon stores the panel side as _orientation; `orientation` is undefined
    // and gives a popup anchored at 0,0 (NaN allocation).
    this.menu = new Applet.AppletPopupMenu(this, this._orientation);
    this.menuManager.addMenu(this.menu);

    // Info lines: not clickable, but still "reactive" so the theme does not
    // draw them in the dim insensitive colour (reactive:false did).
    const info = { reactive: true, activate: false, hover: false };
    this.statusItem = new PopupMenu.PopupMenuItem(_("Status: Checking..."), info);
    this.errorItem = new PopupMenu.PopupMenuItem("", info);
    // Long error lines wrap inside a bounded width instead of widening the menu
    this.errorItem.label.clutter_text.set_line_wrap(true);
    this.errorItem.label.clutter_text.set_line_wrap_mode(Pango.WrapMode.WORD_CHAR);
    this.errorItem.label.set_style("max-width: 24em;");
    this.setupItem = new PopupMenu.PopupMenuItem(_("Set up Ümlaut..."));
    this.startItem = new PopupMenu.PopupMenuItem(_("Start"));
    this.stopItem = new PopupMenu.PopupMenuItem(_("Stop"));
    this.restartItem = new PopupMenu.PopupMenuItem(_("Restart"));
    this.configureItem = new PopupMenu.PopupMenuItem(_("Configure..."));
    this.removeItem = new PopupMenu.PopupMenuItem(_("Remove setup..."));

    this.setupItem.connect("activate", () => this._onSetup());
    this.startItem.connect("activate", () => this._onControl("start", true));
    this.stopItem.connect("activate", () => this._onControl("stop", false));
    this.restartItem.connect("activate", () => this._onControl("restart", true));
    this.configureItem.connect("activate", () => this._onConfigure());
    this.removeItem.connect("activate", () => this._onRemove());

    this.menu.addMenuItem(this.statusItem);
    this.menu.addMenuItem(this.errorItem);
    this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
    this.menu.addMenuItem(this.setupItem);
    this.menu.addMenuItem(this.startItem);
    this.menu.addMenuItem(this.stopItem);
    this.menu.addMenuItem(this.restartItem);
    this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
    this.menu.addMenuItem(this.configureItem);
    this.menu.addMenuItem(this.removeItem);
  }

  on_applet_clicked() {
    this.menu.toggle();
  }

  // ── Icons ───────────────────────────────────────────────────────────────
  // icon_set is read from the daemon's settings file on every refresh so a
  // change in the config manager shows up without reloading the applet.
  _iconSet() {
    const s = readJson(USER_CONFIG_DIR + "/settings.config.json");
    return ((s && s.icon_set) || "default").toLowerCase();
  }

  _iconPath(iconState) {
    for (const set of [this._iconSet(), "default"]) {
      for (const dir of [USER_CONFIG_DIR + "/icons", this.iconDir]) {
        const p = `${dir}/${set}.${iconState}.png`;
        if (GLib.file_test(p, GLib.FileTest.EXISTS)) return p;
      }
    }
    return null;
  }

  _setIcon(iconState) {
    const p = this._iconPath(iconState);
    if (p) this.set_applet_icon_path(p);
    else this.set_applet_icon_symbolic_name(iconState === "error" ? "dialog-error-symbolic" : "input-keyboard-symbolic");
  }

  // ── State ───────────────────────────────────────────────────────────────
  _applyState(state) {
    this.state = state;
    const s = STATES[state];
    this.statusItem.label.set_text(s.label);
    this.set_applet_tooltip(_("Ümlaut: %s").format(s.label));
    this._setIcon(s.icon);

    const msg = (state === "failed" || state === "error") ? this.configErrorMsg :
                state === "conflict" ? _("Uninstall the system version first.") :
                state === "setup" ? _("Missing: %s").format(this._missing().join(", ")) : "";
    this.errorItem.label.set_text(msg);
    this.errorItem.actor.visible = msg !== "";

    this.setupItem.actor.visible = state === "setup";
    this.setupItem.setSensitive(!this.setupRunning);
    for (const [item, key] of [[this.startItem, "start"], [this.stopItem, "stop"], [this.restartItem, "restart"]]) {
      item.actor.visible = s[key][0];
      item.setSensitive(s[key][1]);
    }
    this.configureItem.setSensitive(state !== "conflict");
    this.removeItem.actor.visible = state !== "conflict";
    this.removeItem.setSensitive(!this.setupRunning);
  }

  // Refuse to run next to the personal-repo (system) install: both would write
  // the same ~/.config/systemd/user/umlaut.service. Re-checked on every poll so
  // the state clears itself once the system install is removed.
  _tick() {
    if (this.destroyed || this.setupRunning) return;
    if (GLib.file_test(SYSTEM_DIR + "/umlaut_daemon.py", GLib.FileTest.EXISTS)) {
      if (this.state !== "conflict") this._applyState("conflict");
      return;
    }
    // The tray process can outlive an uninstall; check it at load and while in conflict.
    if (this._firstTick || this.state === "conflict") {
      this._firstTick = false;
      run("pgrep -f umlaut_applet.py", (out, err, code) => {
        if (this.destroyed) return;
        if (code === 0 && out !== "") {
          if (this.state !== "conflict") this._applyState("conflict");
          return;
        }
        this._updateStatus();
      });
      return;
    }
    this._updateStatus();
  }

  _startPolling() {
    if (this.pollId) return;
    this.pollId = Mainloop.timeout_add_seconds(POLL_SECONDS, () => {
      if (this.configError) { this.pollId = 0; return false; }  // sticky failed: stop polling
      this._tick();
      return true;
    });
  }

  // What first-run setup would have to provide (empty = nothing to do).
  _missing() {
    const m = [];
    if (this.depsMissing) m.push(_("required packages"));
    if (!GLib.file_test(UDEV_RULE, GLib.FileTest.EXISTS)) m.push(_("device access rule"));
    if (!GLib.file_test(UNIT_FILE, GLib.FileTest.EXISTS)) m.push(_("daemon service"));
    return m;
  }

  // Packages: checked once at load and again after setup (not on every poll).
  _checkDeps(cb) {
    const noXdotool = GLib.find_program_in_path("xdotool") === null;
    run(`python3 -c "import evdev, gi; gi.require_version('Gtk', '3.0')"`, (out, err, code) => {
      if (this.destroyed) return;
      this.depsMissing = noXdotool || code !== 0;
      cb();
    });
  }

  _updateStatus() {
    if (this.depsMissing === null) {
      this._checkDeps(() => this._updateStatus());
      return;
    }
    if (this._missing().length > 0) {
      this._applyState("setup");
      return;
    }
    run(`systemctl --user show ${SERVICE} -p ActiveState -p SubState`, (out) => {
      if (this.destroyed) return;
      const p = {};
      for (const line of out.split("\n")) {
        const i = line.indexOf("=");
        if (i > 0) p[line.slice(0, i)] = line.slice(i + 1);
      }
      let raw;
      if (p.ActiveState === "active") raw = "active";
      // auto-restart = crashed and waiting for systemd's Restart= timer
      else if (p.ActiveState === "failed" || (p.ActiveState === "activating" && p.SubState === "auto-restart")) raw = "failed";
      else if (p.ActiveState === "activating" || p.ActiveState === "reloading") return;  // transient: keep current state
      else raw = "inactive";
      this._resolveState(raw);
    });
  }

  // Same transitions as the tray applet's _update_status.
  _resolveState(raw) {
    if (raw === "failed") {
      this.configError = true;
      if (!this.configErrorMsg) {
        run(`journalctl --user -u ${SERVICE} -n 20 --no-pager -o cat`, (out) => {
          if (this.destroyed) return;
          const lines = out.split("\n").filter((l) => l.trim() !== "");
          const errs = lines.filter((l) => l.includes("ERROR") || l.includes("FATAL"));
          this.configErrorMsg = cleanLogLine((errs.length ? errs[errs.length - 1] : lines[lines.length - 1]) || _("Daemon failed to start"));
          this._applyState("failed");
        });
      } else {
        this._applyState("failed");
      }
      return;
    }
    // After a failure stay in the failed UI until the daemon is really active
    if (this.configError && raw !== "active") {
      this._applyState("failed");
      return;
    }
    this.configError = false;
    this.configErrorMsg = "";

    if (this.expectedRunning === true && raw !== "active") {
      this.expectedRunning = null;
      this._applyState("error");
    } else if (this.expectedRunning === false && raw === "active") {
      this.expectedRunning = null;
      this._applyState("error");
    } else {
      this._applyState(raw);
    }
  }

  // ── Actions ─────────────────────────────────────────────────────────────
  _onControl(verb, expectRunning) {
    this.expectedRunning = expectRunning;
    run(`systemctl --user ${verb} ${SERVICE}`, (out, err, code) => {
      if (this.destroyed) return;
      if (code !== 0) {
        this._updateStatus();   // may flip to the sticky failed state
        if (!this.configError)
          Main.notifyError(_("Ümlaut"), _("Command failed: %s").format(err || _("unknown error")));
        this.expectedRunning = null;
        return;
      }
      if (expectRunning) {
        this.configError = false;
        this.configErrorMsg = "";
        this._startPolling();
      }
      this._updateStatus();
    });
  }

  _onConfigure() {
    // Single instance: close a running manager first, then launch.
    const script = this.daemonDir + "/umlaut_config_manager.py";
    run("pkill -f umlaut_config_manager.py", () => {
      if (this.destroyed) return;
      try {
        Util.spawn(["python3", script]);
      } catch (e) {
        Main.notifyError(_("Ümlaut"), _("Failed to open config manager: %s").format(e.message));
      }
    });
  }

  // First-run setup: privileged step (pkexec: packages + udev rule), then the
  // user step (configs + systemd unit + enable/start). Both scripts are idempotent.
  _onSetup() {
    global.log(`${UUID}: _onSetup clicked (setupRunning=${this.setupRunning}, depsMissing=${this.depsMissing})`);
    if (this.setupRunning) return;
    const dir = this.appletDir + "/scripts";
    const rootScript = dir + "/setup-root.sh";
    const userScript = dir + "/setup-user.sh";
    for (const f of [rootScript, userScript, this.daemonDir + "/umlaut_daemon.py"])
      if (GLib.file_test(f, GLib.FileTest.EXISTS)) makeExecutable(f);

    this.setupRunning = true;
    this.statusItem.label.set_text(_("⚙ Setting up..."));
    this.setupItem.setSensitive(false);

    const finish = (ok, msg) => {
      this.setupRunning = false;
      if (this.destroyed) return;
      if (ok) Main.notify(_("Ümlaut"), msg); else Main.notifyError(_("Ümlaut"), msg);
      this.depsMissing = null;       // re-check packages
      this.configError = false;
      this.configErrorMsg = "";
      this._startPolling();
      this._tick();
    };

    // Only fully-installed pieces are skipped; the root step is needed iff packages or the rule are missing.
    const needRoot = this.depsMissing !== false || !GLib.file_test(UDEV_RULE, GLib.FileTest.EXISTS);
    const runUser = () => {
      run(`bash ${GLib.shell_quote(userScript)}`, (out, err, code) => {
        if (code !== 0) return finish(false, _("Setup failed: %s").format(cleanLogLine(err || out || _("user step failed"))));
        this.expectedRunning = true;
        finish(true, _("Setup complete. Ümlaut is starting."));
      });
    };
    if (!needRoot) return runUser();

    global.log(`${UUID}: running pkexec ${rootScript}`);
    run(`pkexec ${GLib.shell_quote(rootScript)}`, (out, err, code) => {
      global.log(`${UUID}: pkexec exit ${code} out=[${out}] err=[${err}]`);
      if (this.destroyed) return;
      if (code === PKEXEC_DISMISSED) return finish(false, _("Setup cancelled: authorization was not given."));
      if (code === PKEXEC_FAILED) return finish(false, _("Setup failed: could not authenticate."));
      if (code === SETUP_UNSUPPORTED)
        return finish(false, _("Setup needs apt. Install manually: python3-evdev xdotool python3-gi gir1.2-gtk-3.0"));
      if (code !== 0) return finish(false, _("Setup failed: %s").format(cleanLogLine(err || out || _("privileged step failed"))));
      runUser();
    });
  }

  // Undo setup: stop + remove the user service, then (pkexec) remove the udev
  // rule and clear its ACLs. Keeps ~/.config/umlaut and installed packages.
  _onRemove() {
    if (this.setupRunning) return;
    const dlg = new ModalDialog.ConfirmDialog(
      _("Remove the Ümlaut setup?\n\nThis stops the daemon, removes its service and the device access rule (administrator password needed). Your settings in ~/.config/umlaut and installed packages are kept."),
      () => this._doRemove());
    dlg.open();
  }

  _doRemove() {
    const dir = this.appletDir + "/scripts";
    const userScript = dir + "/uninstall-user.sh";
    const rootScript = dir + "/uninstall-root.sh";
    for (const f of [userScript, rootScript])
      if (GLib.file_test(f, GLib.FileTest.EXISTS)) makeExecutable(f);

    this.setupRunning = true;
    this.statusItem.label.set_text(_("⚙ Removing setup..."));
    this.removeItem.setSensitive(false);
    this.setupItem.setSensitive(false);

    const finish = (ok, msg) => {
      this.setupRunning = false;
      if (this.destroyed) return;
      if (ok) Main.notify(_("Ümlaut"), msg); else Main.notifyError(_("Ümlaut"), msg);
      this.depsMissing = null;
      this.configError = false;
      this.configErrorMsg = "";
      this.expectedRunning = null;
      this._startPolling();
      this._tick();
    };

    run(`bash ${GLib.shell_quote(userScript)}`, (out, err, code) => {
      if (this.destroyed) return;
      if (code !== 0) return finish(false, _("Removal failed: %s").format(cleanLogLine(err || out || _("user step failed"))));
      run(`pkexec ${GLib.shell_quote(rootScript)}`, (out2, err2, code2) => {
        if (code2 === PKEXEC_DISMISSED) return finish(false, _("Service removed, but the device access rule is still installed (authorization not given). Run \"Remove setup\" again to finish."));
        if (code2 === PKEXEC_FAILED) return finish(false, _("Service removed, but could not authenticate to remove the device access rule."));
        if (code2 !== 0) return finish(false, _("Removal failed: %s").format(cleanLogLine(err2 || out2 || _("privileged step failed"))));
        finish(true, _("Setup removed."));
      });
    });
  }

  on_applet_removed_from_panel() {
    this.destroyed = true;
    if (this.pollId) {
      Mainloop.source_remove(this.pollId);
      this.pollId = 0;
    }
  }
}

function main(metadata, orientation, panelHeight, instanceId) {
  return new UmlautApplet(metadata, orientation, panelHeight, instanceId);
}
