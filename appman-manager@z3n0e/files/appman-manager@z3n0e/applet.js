/*
 * AppMan Manager — Cinnamon applet for AppMan / AM (https://github.com/ivan-hc/AM)
 *
 * Power design:
 *  - No polling. A single one-shot timer fires at the next scheduled check.
 *  - Missed checks (machine off/asleep) are caught up after login/resume,
 *    driven by the logind PrepareForSleep signal.
 *  - Automatic work waits for AC power and an unmetered network. UPower and
 *    GNetworkMonitor signals resume it, so nothing is polled.
 *  - The installed-app list comes from a ~10 ms helper that reads the app
 *    folders, never "appman -f" (which runs du on every app). Menu rows are
 *    rebuilt only when that list or the check results changed.
 *  - Update checks run under nice/ionice with limited parallelism and timeouts.
 *  - Operations report completion through a stamp file watched with inotify
 *    only while the operation runs.
 *  - The search database loads on first keystroke and is freed when the menu
 *    closes. The installed-app rows are built only when that submenu opens.
 *  - All file I/O is asynchronous, and the applet does no synchronous PATH
 *    lookups: helper.sh resolves appman and applies nice/ionice itself.
 */

const Applet = imports.ui.applet;
const PopupMenu = imports.ui.popupMenu;
const Settings = imports.ui.settings;
const Main = imports.ui.main;
const MessageTray = imports.ui.messageTray;
const ModalDialog = imports.ui.modalDialog;
const Tooltips = imports.ui.tooltips;
const Gettext = imports.gettext;
const { Gio, GLib, Gtk, St, Clutter, Pango, Cinnamon } = imports.gi;

let UUID = 'appman-manager@z3n0e';   // replaced by metadata.uuid in main()
let CACHE_DIR, STATE_FILE, STAMP_FILE, OUTPUT_FILE, LOG_FILE;

const HOME = GLib.get_home_dir();
const LIST_STALE_SECS = 30;
const RETRY_SECS = 1800;
const OP_START_GRACE_SECS = 30;
const OP_WATCHDOG_SECS = 4 * 3600;
const MAX_UPDATE_ROWS = 6;
const ANSI_RE = /\x1b\[[0-9;?]*[A-Za-z]|\x1b\][^\x07]*\x07/g;
const DB_ARCHES = ['x86_64', 'aarch64', 'i686', 'armv7l'];
// Panel icon frames while checking or while an operation runs: top, right, left face lit.
const BUSY_FRAMES = ['appman-busy-1-symbolic', 'appman-busy-2-symbolic', 'appman-busy-3-symbolic'];
const BUSY_FRAME_MS = 400;

const decoder = new TextDecoder('utf-8');
const encoder = new TextEncoder();

function _(str) {
    return Gettext.dgettext(UUID, str);
}

function setupPaths(uuid) {
    UUID = uuid;
    Gettext.bindtextdomain(UUID, GLib.build_filenamev([HOME, '.local', 'share', 'locale']));
    CACHE_DIR = GLib.build_filenamev([GLib.get_user_cache_dir(), UUID]);
    STATE_FILE = GLib.build_filenamev([CACHE_DIR, 'state.json']);
    STAMP_FILE = GLib.build_filenamev([CACHE_DIR, 'operation']);
    OUTPUT_FILE = GLib.build_filenamev([CACHE_DIR, 'operation-output']);
    LOG_FILE = GLib.build_filenamev([CACHE_DIR, 'last-operation.log']);
}

function nowSecs() {
    return Math.floor(Date.now() / 1000);
}

/* ------------------------------------------------------------ async files */

function loadText(path, cb) {
    Gio.File.new_for_path(path).load_contents_async(null, (file, res) => {
        let text = null;
        try {
            let [ok, bytes] = file.load_contents_finish(res);
            if (ok)
                text = decoder.decode(bytes);
        } catch (e) {
            // missing file: text stays null
        }
        cb(text);
    });
}

function saveText(path, text, cb = null) {
    let bytes = new GLib.Bytes(encoder.encode(text));
    Gio.File.new_for_path(path).replace_contents_bytes_async(bytes, null, false,
        Gio.FileCreateFlags.REPLACE_DESTINATION, null, (file, res) => {
            try {
                file.replace_contents_finish(res);
            } catch (e) {
                global.logError(`${UUID}: cannot write ${path}: ${e.message}`);
            }
            if (cb)
                cb();
        });
}

function ensureCacheDir(cb) {
    Gio.File.new_for_path(CACHE_DIR).make_directory_async(GLib.PRIORITY_DEFAULT, null, (file, res) => {
        try {
            file.make_directory_finish(res);
        } catch (e) {
            if (!e.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.EXISTS))
                global.logError(`${UUID}: cannot create ${CACHE_DIR}: ${e.message}`);
        }
        cb();
    });
}

/* ---------------------------------------------------------------- helpers */

function fmtTime(ts) {
    if (!ts)
        return _("never");
    let dt = GLib.DateTime.new_from_unix_local(ts);
    let now = GLib.DateTime.new_now_local();
    let midnight = d => GLib.DateTime.new_local(d.get_year(), d.get_month(), d.get_day_of_month(), 0, 0, 0).to_unix();
    let days = Math.round((midnight(dt) - midnight(now)) / 86400);
    let hm = dt.format('%H:%M');
    if (days === 0)
        return hm;
    if (days === 1)
        return _("tomorrow %s").format(hm);
    if (days === -1)
        return _("yesterday %s").format(hm);
    if (Math.abs(days) < 7)
        return dt.format('%a %H:%M');
    return dt.format('%d %b %H:%M');
}

function detailText(code) {
    switch (code) {
    case 'no-updater': return _("no AM-updater script");
    case 'nonstandard': return _("non-standard updater script");
    case 'unsafe': return _("updater script does more than a version lookup");
    case 'failed': return _("lookup failed or timed out");
    case 'empty': return _("empty response");
    case 'ratelimit': return _("GitHub API limit reached");
    default: return code || '';
    }
}

// 'nightly', 'pre-release' or '', from the full version (usually a download
// URL, of which only the release and the file name count).
function preRelease(app, full) {
    let text = full.toLowerCase().split('/').slice(-2).join('/').replaceAll(app.name, '');
    if (/(^|[^a-z])(nightly|canary|snapshot)([^a-z]|$)/.test(text))
        return _("nightly");
    if (/(^|[^a-z])(alpha|beta|rc|pre|preview|prerelease|dev)([^a-z]|$)/.test(text))
        return _("pre-release");
    return '';
}

// Symbolic icon names. The xsi-* icons (xapp-symbolic-icons) come with
// Cinnamon 6.6; older versions get the standard names of the icon theme.
const SYM_FALLBACK = { 'applications-preferences': 'preferences-system' };
let haveXsi = null;

function sym(name) {
    if (haveXsi === null)
        haveXsi = Gtk.IconTheme.get_default().lookup_icon('xsi-view-refresh-symbolic', 16, 0) !== null;
    return haveXsi ? `xsi-${name}` : SYM_FALLBACK[name] || name;
}

function makeIcon(name, size = 16) {
    return new St.Icon({ icon_name: name, icon_type: St.IconType.SYMBOLIC, icon_size: size });
}

/* ------------------------------------------------------------------- rows */

class IconButton {
    constructor(iconName, tip, cb, danger = false) {
        this.actor = new St.Button({
            style_class: 'appman-icon-button' + (danger ? ' appman-icon-button-danger' : ''),
            child: makeIcon(iconName, 16),
            can_focus: true,
            reactive: true,
            track_hover: true,
        });
        this._tip = new Tooltips.Tooltip(this.actor, tip);
        this.actor.connect('clicked', () => cb());
    }
}

/* A menu item laid out as one full-width row. Cinnamon aligns columns across
 * all items of a menu; opting out keeps wide rows from shifting the icons of
 * the standard items (and vice versa). */
class FlatItem extends PopupMenu.PopupBaseMenuItem {
    constructor(params) {
        super(params);
        this.row = new St.BoxLayout({ x_expand: true, style: 'spacing: 10px;' });
        this.addActor(this.row, { span: -1, expand: true });
    }

    getColumnWidths() {
        return [];
    }

    setColumnWidths() {
        this._columnWidths = null;
    }
}

/* One installed app or one available update. */
class AppRow extends FlatItem {
    constructor(applet, app, opts) {
        super();
        let icon = applet.appIcon(app, 22);
        icon.y_align = Clutter.ActorAlign.CENTER;
        this.row.add_child(icon);

        let box = new St.BoxLayout({ vertical: true, x_expand: true, y_align: Clutter.ActorAlign.CENTER });
        box.add_child(new St.Label({ text: app.name }));
        let sub = new St.BoxLayout({ style: 'spacing: 6px;' });
        let addBadge = (text) => {
            if (text)
                sub.add_child(new St.Label({ text, style_class: 'appman-badge' }));
        };
        let update = opts.result && opts.result.status === 'update' ? opts.result : null;
        let installedPre = preRelease(app, app.full);
        let updatePre = update ? preRelease(app, update.full) : '';
        if (opts.kind === 'checksum') {
            sub.add_child(new St.Label({ text: app.version, style_class: 'appman-dim' }));
            sub.add_child(new St.Label({ text: _("checksum does not match"), style_class: 'appman-badge' }));
        } else if (opts.kind === 'update') {
            sub.add_child(new St.Label({ text: `${app.version}  →`, style_class: 'appman-dim' }));
            sub.add_child(new St.Label({ text: applet.latestText(app), style_class: 'appman-version-new' }));
            addBadge(updatePre);
        } else {
            sub.add_child(new St.Label({ text: app.version, style_class: 'appman-dim' }));
            addBadge(installedPre);
            if (app.state === 'locked')
                sub.add_child(new St.Label({ text: _("locked"), style_class: 'appman-badge' }));
            else if (app.state === 'self')
                sub.add_child(new St.Label({ text: _("self-updating"), style_class: 'appman-badge' }));
            if (app.verify === 'fail')
                sub.add_child(new St.Label({ text: _("checksum does not match"), style_class: 'appman-badge' }));
            if (opts.result && app.state === 'updatable') {
                if (opts.result.status === 'update')
                    sub.add_child(new St.Label({ text: `→ ${applet.latestText(app)}`, style_class: 'appman-version-new' }));
                else if (opts.result.detail)
                    sub.add_child(new St.Label({ text: `(${detailText(opts.result.detail)})`, style_class: 'appman-dim' }));
            }
        }
        box.add_child(sub);
        this.row.add_child(box);

        let buttons = new St.BoxLayout({ style_class: 'appman-row-buttons', y_align: Clutter.ActorAlign.CENTER });
        let add = (iconName, tip, cb, danger) => buttons.add_child(new IconButton(iconName, tip, () => {
            applet.menu.close();
            cb();
        }, danger).actor);

        // Only where the updater takes pre-releases too, and one is in sight.
        if (app.state === 'updatable' && app.releases === 'any' && (installedPre || updatePre) && opts.kind !== 'checksum')
            add(sym('security-high'), _("Use stable releases only"), () => applet.useStable(app.name));
        if (opts.kind === 'checksum') {
            if (app.state === 'updatable')
                add(sym('folder-download'), _("Download again"), () => applet.redownloadApps([app.name]));
            add(sym('view-refresh'), _("Reinstall"), () => applet.reinstallApp(app.name));
            add(sym('window-close'), _("Ignore until the next version"), () => applet.ignoreChecksum(app));
        } else if (opts.kind === 'update') {
            add(sym('changes-prevent'), _("Keep the current version (lock)"), () => applet.lockApp(app.name, true));
        } else {
            if (app.state === 'updatable')
                add(sym('document-save'), _("Update now"), () => applet.updateApps([app.name]));
            add(sym('view-refresh'), _("Reinstall"), () => applet.reinstallApp(app.name));
            if (app.state === 'locked')
                add(sym('changes-allow'), _("Unlock updates"), () => applet.lockApp(app.name, false));
            else if (app.state === 'updatable')
                add(sym('changes-prevent'), _("Lock at the current version"), () => applet.lockApp(app.name, true));
            add(sym('user-trash'), _("Remove"), () => applet.removeApp(app.name), true);
        }
        this.row.add_child(buttons);

        this.connect('activate', () => {
            if (opts.kind === 'checksum' && app.state === 'updatable')
                applet.redownloadApps([app.name]);
            else if (opts.kind === 'checksum')
                applet.reinstallApp(app.name);
            else if (opts.kind === 'update')
                applet.updateApps([app.name]);
            else
                applet.launchApp(app);
        });
    }
}

/* A warning with its own action buttons. */
class NoticeRow extends FlatItem {
    constructor(applet, text) {
        super();
        this._applet = applet;
        let icon = makeIcon(sym('dialog-warning'), 16);
        icon.y_align = Clutter.ActorAlign.CENTER;
        this.row.add_child(icon);
        let label = new St.Label({ text, x_expand: true, y_align: Clutter.ActorAlign.CENTER });
        label.clutter_text.line_wrap = true;
        this.row.add_child(label);
        this._buttons = new St.BoxLayout({ style_class: 'appman-row-buttons', y_align: Clutter.ActorAlign.CENTER });
        this.row.add_child(this._buttons);
    }

    addButton(iconName, tip, cb) {
        this._buttons.add_child(new IconButton(iconName, tip, () => {
            this._applet.menu.close();
            cb();
        }).actor);
    }
}

/* A search hit from the AppMan database: {name, desc}. */
class ResultRow extends FlatItem {
    constructor(applet, entry, installed) {
        super();
        let box = new St.BoxLayout({ vertical: true, x_expand: true });
        let top = new St.BoxLayout({ style: 'spacing: 6px;' });
        top.add_child(new St.Label({ text: entry.name }));
        if (installed)
            top.add_child(new St.Label({ text: _("installed"), style_class: 'appman-badge' }));
        box.add_child(top);
        let desc = new St.Label({ text: entry.desc, style_class: 'appman-desc' });
        desc.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        box.add_child(desc);
        let icon = makeIcon(installed ? sym('emblem-ok') : sym('list-add'), 16);
        icon.y_align = Clutter.ActorAlign.CENTER;
        this.row.add_child(icon);
        this.row.add_child(box);
        this.connect('activate', () => {
            if (installed)
                applet.reinstallApp(entry.name);
            else
                applet.installApp(entry.name, entry.desc);
        });
    }
}

/* ----------------------------------------------------------------- applet */

class AppManApplet extends Applet.TextIconApplet {
    constructor(metadata, orientation, panelHeight, instanceId) {
        super(orientation, panelHeight, instanceId);
        this.setAllowedLayout(Applet.AllowedLayout.BOTH);
        this._dir = metadata.path;
        this._helper = GLib.build_filenamev([this._dir, 'helper.sh']);

        this._apps = [];          // [{name, version, state, icon, path, verify, full, releases}]
        this._amVersion = '';
        this._appsPath = '';
        this._appmanPath = '';    // resolved by helper.sh (list header)
        this._listTime = 0;
        this._results = {};       // name -> {status, latest, detail, full}
        this._lastCheck = 0;
        this._rateLimitReset = 0;  // when GitHub's API quota resets (Unix time)
        this._direct = [];        // apps updated by direct download (see helper.sh)
        this._stable = [];        // apps switched to stable releases only
        this._ignored = {};       // name -> version whose checksum mismatch is ignored
        this._lost = [];          // apps that an operation left uninstalled
        this._notified = [];
        this._nextDue = 0;
        this._lastAttempt = 0;
        this._failedChecks = 0;   // full checks in a row that got no answer
        this._checking = false;
        this._checkProc = null;
        this._checkCancel = null;
        this._op = null;          // running operation
        this._lastOp = null;      // {title, ok, time, log}
        this._lastOpSeen = true;
        this._pendingAuto = false;
        this._postponedWhy = '';
        this._installedDirty = true;
        this._shown = '';         // what the menu rows were built from
        this._db = null;
        this._dbLoading = false;
        this._timers = {};
        this._source = null;
        this._saveQueued = false;
        this._destroyed = false;

        this._bindSettings(instanceId, metadata.uuid);
        this._buildMenu(orientation);
        this._updatePanel();
        this._connectSystemSignals();
        // "tomorrow" and "yesterday" in the tooltip depend on the current day.
        this.actor.connect('enter-event', () => {
            this._updatePanel();
            return Clutter.EVENT_PROPAGATE;
        });

        // Defer all work until the session has settled. The list is cheap;
        // the check only runs if one is due.
        ensureCacheDir(() => this._loadState(() => {
            if (this._destroyed)
                return;
            this._resumeOp(this._savedOp);
            this._savedOp = null;
            this._setTimer('startup', 8, () => {
                this._refreshList(() => {
                    this._rebuildDynamic();
                    this._scheduleNext(true);
                    this._scheduleLimited();
                });
            });
        }));
    }

    /* ---------------- settings ---------------- */

    _bindSettings(instanceId, uuid) {
        this.settings = new Settings.AppletSettings(this, uuid, instanceId);
        const schedule = () => this._scheduleNext(false);
        const panel = () => this._updatePanel();
        const conditions = () => this._onConditionsChanged();
        const bind = (key, prop, cb) => this.settings.bind(key, prop, cb || null);
        bind('check-mode', 'checkMode', schedule);
        bind('check-interval', 'checkInterval', schedule);
        bind('check-time', 'checkTime', schedule);
        bind('check-weekday', 'checkWeekday', schedule);
        bind('check-weekly-time', 'checkWeeklyTime', schedule);
        bind('check-at-login', 'checkAtLogin');
        bind('login-delay', 'loginDelay');
        bind('skip-on-battery', 'skipOnBattery', conditions);
        bind('skip-on-metered', 'skipOnMetered', conditions);
        bind('on-updates', 'onUpdates');
        bind('update-all-syncs', 'updateAllSyncs');
        bind('use-terminal', 'useTerminal');
        bind('terminal-command', 'terminalCommand');
        bind('appman-path', 'appmanPath', () => this._refreshList(() => this._rebuildDynamic()));
        bind('check-jobs', 'checkJobs');
        bind('check-timeout', 'checkTimeout');
        bind('show-count', 'showCount', panel);
        bind('max-search-results', 'maxSearchResults');
    }

    checkNowFromSettings() {
        this.runCheck({ manual: true });
    }

    /* ---------------- state ---------------- */

    _loadState(done) {
        loadText(STATE_FILE, (txt) => {
            if (txt) {
                try {
                    let s = JSON.parse(txt);
                    this._lastCheck = s.lastCheck || 0;
                    this._results = s.results || {};
                    this._notified = s.notified || [];
                    this._lastOp = s.lastOp || null;
                    this._lastOpSeen = s.lastOpSeen !== false;
                    this._rateLimitReset = s.rateLimitReset || 0;
                    this._direct = Array.isArray(s.direct) ? s.direct : [];
                    this._stable = Array.isArray(s.stable) ? s.stable : [];
                    this._ignored = s.ignored || {};
                    this._lost = Array.isArray(s.lost) ? s.lost : [];
                    this._savedOp = s.op || null;
                } catch (e) {
                    global.logWarning(`${UUID}: ignoring a corrupt state file`);
                }
            }
            done();
        });
    }

    // Coalesces several changes into one asynchronous write.
    _saveState() {
        if (this._saveQueued)
            return;
        this._saveQueued = true;
        this._timers.save = GLib.idle_add(GLib.PRIORITY_LOW, () => {
            delete this._timers.save;
            this._writeState();
            return GLib.SOURCE_REMOVE;
        });
    }

    _writeState() {
        this._saveQueued = false;
        let op = this._op;
        saveText(STATE_FILE, JSON.stringify({
            lastCheck: this._lastCheck,
            results: this._results,
            notified: this._notified,
            lastOp: this._lastOp,
            lastOpSeen: this._lastOpSeen,
            rateLimitReset: this._rateLimitReset,
            direct: this._direct,
            stable: this._stable,
            ignored: this._ignored,
            lost: this._lost,
            // The running operation, for an instance started while it runs.
            op: op && op.before !== undefined ? {
                id: op.id, kind: op.kind, title: op.title, apps: op.apps || null, args: op.args,
                background: op.background, quiet: !!op.quiet, pid: op.pid || null, startedAt: op.startedAt,
                before: op.before ? [...op.before] : null,
            } : null,
        }));
    }

    /* ---------------- timers ---------------- */

    _setTimer(name, secs, fn) {
        this._clearTimer(name);
        this._timers[name] = GLib.timeout_add_seconds(GLib.PRIORITY_LOW, Math.max(1, Math.round(secs)), () => {
            delete this._timers[name];
            fn();
            return GLib.SOURCE_REMOVE;
        });
    }

    // Millisecond variant, used only for the search-as-you-type debounce.
    _setTimerMs(name, ms, fn) {
        this._clearTimer(name);
        this._timers[name] = GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
            delete this._timers[name];
            fn();
            return GLib.SOURCE_REMOVE;
        });
    }

    _clearTimer(name) {
        if (this._timers[name]) {
            GLib.source_remove(this._timers[name]);
            delete this._timers[name];
        }
    }

    /* ---------------- schedule ---------------- */

    _computeNextDue(from) {
        if (!from)
            return 0;
        switch (this.checkMode) {
        case 'interval':
            return from + Math.max(1, this.checkInterval) * 3600;
        case 'daily':
        case 'weekly': {
            let t = this.checkMode === 'daily' ? this.checkTime : this.checkWeeklyTime;
            let h = (t && t.h) || 0, m = (t && t.m) || 0;
            let d = GLib.DateTime.new_from_unix_local(from);
            let c = GLib.DateTime.new_local(d.get_year(), d.get_month(), d.get_day_of_month(), h, m, 0);
            if (this.checkMode === 'daily') {
                if (c.to_unix() <= from)
                    c = c.add_days(1);
            } else {
                let want = this.checkWeekday === 0 ? 7 : this.checkWeekday; // GLib: 1=Mon..7=Sun
                c = c.add_days((want - c.get_day_of_week() + 7) % 7);
                if (c.to_unix() <= from)
                    c = c.add_days(7);
            }
            return c.to_unix();
        }
        default:
            return 0;
        }
    }

    // afterWake: called at login/resume, when the network may not be up yet.
    _scheduleNext(afterWake) {
        this._clearTimer('check');
        // A postponed check is overdue, so it is scheduled again below. If it
        // is not (new settings, or a manual check meanwhile), forget it.
        this._clearTimer('pending');
        this._pendingAuto = false;
        this._postponedWhy = '';
        if (this.checkMode === 'manual') {
            this._clearTimer('limited');
            this._nextDue = 0;
            this._updatePanel();
            return;
        }
        let now = nowSecs();
        let due = this._computeNextDue(this._lastCheck);
        let delay;
        if (due <= now) {
            if (afterWake && !this.checkAtLogin && this._lastCheck) {
                // No catch-up wanted: skip to the next slot.
                due = this._computeNextDue(now);
                delay = due - now;
            } else if (afterWake) {
                delay = Math.max(1, this.loginDelay) * 60;
                due = now + delay;
            } else {
                // Overdue: check soon, but retry failed checks only after 30
                // minutes, then 1, 2, 4 and at most 8 hours.
                let wait = RETRY_SECS * 2 ** Math.min(Math.max(this._failedChecks - 1, 0), 4);
                delay = Math.max(2, this._lastAttempt + wait - now);
                due = now + delay;
            }
        } else {
            delay = due - now;
        }
        this._nextDue = due;
        // Monotonic timers stop during suspend; resume is handled via logind.
        // Cap at a day so clock changes (DST, NTP) can't push us far off.
        this._setTimer('check', Math.min(delay, 86400), () => {
            if (nowSecs() + 30 < this._nextDue)
                this._scheduleNext(false);
            else
                this._autoCheck();
        });
        this._updatePanel();
    }

    // Apps left out because the GitHub quota was used up: check just those once
    // it is available again, instead of waiting for the next full check.
    _scheduleLimited() {
        this._clearTimer('limited');
        let wait = this._rateLimitReset - nowSecs();
        if (this.checkMode === 'manual' || wait <= 0 || !this._rateLimited().length)
            return;
        this._setTimer('limited', wait + 30, () => {
            let names = this._rateLimited().map(a => a.name);
            if (names.length && !this._checking && !this._op && this._autoBlockedReason() === '')
                this.runCheck({ auto: true, apps: names });
        });
    }

    /* ---------------- power / network / sleep (event-driven) ---------------- */

    _connectSystemSignals() {
        this._netMon = Gio.NetworkMonitor.get_default();
        this._netSig = this._netMon.connect('network-changed', () => this._onConditionsChanged());

        Gio.DBusProxy.new_for_bus(Gio.BusType.SYSTEM, Gio.DBusProxyFlags.DO_NOT_AUTO_START, null,
            'org.freedesktop.UPower', '/org/freedesktop/UPower', 'org.freedesktop.UPower', null,
            (o, res) => {
                try {
                    this._upower = Gio.DBusProxy.new_for_bus_finish(res);
                    if (this._destroyed)
                        return;
                    this._upowerSig = this._upower.connect('g-properties-changed', () => this._onConditionsChanged());
                } catch (e) {
                    this._upower = null;
                }
            });

        this._sleepSub = Gio.DBus.system.signal_subscribe('org.freedesktop.login1',
            'org.freedesktop.login1.Manager', 'PrepareForSleep', '/org/freedesktop/login1', null,
            Gio.DBusSignalFlags.NONE, (c, s, p, i, sig, params) => {
                let [sleeping] = params.deep_unpack();
                if (!sleeping)
                    this._scheduleNext(true);
            });
    }

    _onBattery() {
        let v = this._upower ? this._upower.get_cached_property('OnBattery') : null;
        return v ? v.unpack() : false;
    }

    // Returns '' when automatic work may run, otherwise the reason it can't.
    _autoBlockedReason() {
        let link = this._netMon.connectivity;
        if (!this._netMon.network_available || link === Gio.NetworkConnectivity.LOCAL ||
            link === Gio.NetworkConnectivity.PORTAL)
            return _("offline");
        if (this.skipOnMetered && this._netMon.network_metered)
            return _("metered connection");
        if (this.skipOnBattery && this._onBattery())
            return _("on battery");
        return '';
    }

    _onConditionsChanged() {
        if (!this._pendingAuto)
            return;
        if (this._autoBlockedReason() === '') {
            // Give the network a moment to settle after (re)connecting.
            this._setTimer('pending', 20, () => this._autoCheck());
        }
    }

    _autoCheck() {
        if (this._checking || this._op) {
            this._pendingAuto = true;
            return;
        }
        let why = this._autoBlockedReason();
        if (why) {
            this._pendingAuto = true;
            this._postponedWhy = why;
            this._updatePanel();
            return;
        }
        this._pendingAuto = false;
        this._postponedWhy = '';
        this.runCheck({ auto: true });
    }

    /* ---------------- processes ---------------- */

    _launcher(flags) {
        let l = new Gio.SubprocessLauncher({ flags });
        l.set_cwd(HOME);
        let localBin = GLib.build_filenamev([HOME, '.local', 'bin']);
        let path = GLib.getenv('PATH') || '/usr/bin:/bin';
        if (!path.split(':').includes(localBin))
            l.setenv('PATH', `${localBin}:${path}`, true);
        l.setenv('APPMAN_SETTING', (this.appmanPath || '').trim(), true);
        l.setenv('APPMAN_APPLET_JOBS', String(this.checkJobs || 4), true);
        l.setenv('APPMAN_APPLET_TIMEOUT', String(this.checkTimeout || 45), true);
        return l;
    }

    // Run argv asynchronously, collect stdout+stderr, call cb(output, exitStatus).
    _capture(argv, cb, cancellable = null) {
        let proc;
        try {
            proc = this._launcher(Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_MERGE).spawnv(argv);
        } catch (e) {
            global.logError(`${UUID}: cannot run ${argv.join(' ')}: ${e.message}`);
            cb(null, -1);
            return null;
        }
        // Read raw bytes and decode leniently: communicate_utf8 throws on any
        // invalid UTF-8 (AppMan can print some), which would lose the output
        // and the exit status of a command that did run.
        proc.communicate_async(null, cancellable, (p, res) => {
            let out;
            try {
                let [, bytes] = p.communicate_finish(res);
                out = bytes ? decoder.decode(bytes.toArray()) : '';
            } catch (e) {
                if (!e.matches || !e.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                    global.logError(`${UUID}: reading output of ${argv.join(' ')}: ${e.message}`);
                cb(null, -1);
                return;
            }
            cb(out, p.get_if_exited() ? p.get_exit_status() : -1);
        });
        return proc;
    }

    /* ---------------- data ---------------- */

    // fresh: done() needs a list read after this call, not one already being
    // read (operations compare the apps before and after the command).
    _refreshList(done, fresh = false) {
        if (this._listing && fresh) {
            (this._listNext = this._listNext || []).push(done);
            return;
        }
        if (done)
            (this._listWaiters = this._listWaiters || []).push(done);
        if (this._listing)
            return;
        this._listing = true;
        this._capture(['bash', this._helper, 'list'], (out, status) => {
            this._listing = false;
            if (this._destroyed)
                return;
            // A list without its header line, or without an apps folder, is
            // not trusted: operations would take every app for removed.
            this._listOk = false;
            if (out !== null && status === 0 && out.startsWith('#\t')) {
                let apps = [];
                for (let line of out.split('\n')) {
                    if (!line)
                        continue;
                    let f = line.split('\t');
                    if (f[0] === '#') {
                        this._amVersion = f[1] || '';
                        this._appsPath = f[2] || '';
                        this._appmanPath = f[3] || '';
                        continue;
                    }
                    if (f.length >= 5)
                        apps.push({ name: f[0], version: f[1], state: f[2], icon: f[3], path: f[4],
                            verify: f[5] || '', full: f[6] || '', releases: f[7] || '' });
                }
                this._listOk = this._appsPath !== '';
                this._apps = apps;
                this._listTime = nowSecs();
                this._pruneResults();
            }
            let waiters = this._listWaiters || [];
            this._listWaiters = [];
            waiters.forEach(w => w());
            let next = this._listNext || [];
            this._listNext = [];
            if (next.length && !this._destroyed)
                this._refreshList(() => next.forEach(w => w()));
        });
    }

    // Bring the saved state in line with a fresh app list: drop results for
    // removed apps and for apps updated outside the applet, and remember the
    // apps whose download failed the checksum, so that from now on they are
    // updated by direct download (see _direct_downloads in helper.sh).
    _pruneResults() {
        let byName = new Map(this._apps.map(a => [a.name, a]));
        let changed = false;
        for (let n of Object.keys(this._results)) {
            let app = byName.get(n);
            let r = this._results[n];
            // Compare full versions: a nightly build can be new and still have
            // the same short version. (Results saved by older versions of the
            // applet have no full version.)
            if (!app || (r.status === 'update' && (r.full ? app.full === r.full : app.version === r.latest))) {
                delete this._results[n];
                changed = true;
            }
        }
        let direct = this._direct.filter(n => byName.has(n));
        for (let a of this._apps) {
            if (a.verify === 'fail' && a.state === 'updatable' && !direct.includes(a.name))
                direct.push(a.name);
        }
        if (direct.length !== this._direct.length || direct.some((n, i) => n !== this._direct[i])) {
            this._direct = direct;
            changed = true;
        }
        let stable = this._stable.filter(n => byName.has(n));
        if (stable.length !== this._stable.length) {
            this._stable = stable;
            changed = true;
        }
        let lost = this._lost.filter(n => !byName.has(n));
        if (lost.length !== this._lost.length) {
            this._lost = lost;
            changed = true;
        }
        // An ignored mismatch counts only for the version it was ignored at.
        for (let n of Object.keys(this._ignored)) {
            let app = byName.get(n);
            if (!app || app.verify !== 'fail' || app.version !== this._ignored[n]) {
                delete this._ignored[n];
                changed = true;
            }
        }
        if (changed)
            this._saveState();
    }

    _updates() {
        return this._apps.filter(a => a.state === 'updatable' &&
            this._results[a.name] && this._results[a.name].status === 'update');
    }

    // The new version of an app that has an update.
    latestText(app) {
        let latest = this._results[app.name].latest;
        if (latest !== app.version)
            return latest || '?';
        return preRelease(app, app.full) && !preRelease(app, this._results[app.name].full)
            ? _("stable release") : _("new build");
    }

    _errors() {
        return this._apps.filter(a => a.state === 'updatable' &&
            this._results[a.name] && this._results[a.name].status === 'error');
    }

    // Apps whose last download did not match the checksum published upstream,
    // except locked ones (kept as they are on purpose) and ignored ones.
    _checksumFailed() {
        return this._apps.filter(a => a.verify === 'fail' && a.state !== 'locked' &&
            this._ignored[a.name] !== a.version);
    }

    ignoreChecksum(app) {
        this._ignored[app.name] = app.version;
        this._saveState();
        this._rebuildDynamic();
    }

    // Downloads the app again, directly (not with appimageupdatetool). AppMan
    // itself forces the download when the last checksum failed.
    redownloadApps(names) {
        if (!names.length)
            return;
        for (let n of names) {
            if (!this._direct.includes(n))
                this._direct.push(n);
        }
        this._saveState();
        this._runAppman(['-u'].concat(names), {
            title: names.length === 1 ? _("Download %s again").format(names[0])
                : _("Download %d apps again").format(names.length),
            apps: names, kind: 'redownload',
        });
    }

    // Apps not checked because the GitHub API quota was used up.
    _rateLimited() {
        return this._errors().filter(a => this._results[a.name].detail === 'ratelimit');
    }

    _rateLimitText() {
        let reset = this._rateLimitReset > nowSecs() ? fmtTime(this._rateLimitReset) : '';
        return reset ? _("GitHub API limit reached (resets at %s)").format(reset)
            : _("GitHub API limit was reached");
    }

    /* ---------------- update check ---------------- */

    // opts: {manual, auto, apps: check only these}
    runCheck(opts = {}) {
        if (this._checking || this._destroyed)
            return;
        if (this._op) {
            // It would look at apps that are being replaced.
            if (opts.manual)
                this._notifyBusy();
            return;
        }
        this._checking = true;
        if (!opts.apps)
            this._lastAttempt = nowSecs();
        this._updatePanel();
        this._updateHeader();

        // helper.sh lowers its own CPU and I/O priority.
        let argv = ['bash', this._helper, 'check'].concat(opts.apps || []);
        this._checkCancel = new Gio.Cancellable();
        this._checkProc = this._capture(argv, (out, status) => {
            this._checking = false;
            this._checkProc = null;
            if (this._destroyed)
                return;
            let fresh = null, reset = 0;
            if (out !== null && status === 0) {
                fresh = {};
                for (let line of out.split('\n')) {
                    let f = line.split('\t');
                    if (f[0] === '#ratelimit')
                        reset = parseInt(f[1]) || 0;
                    else if (f.length >= 2 && f[0] && f[0][0] !== '#')
                        fresh[f[0]] = { status: f[1], latest: f[2] || '', detail: f[3] || '', full: f[4] || '' };
                }
            } else {
                global.logError(`${UUID}: update check failed (exit status ${status}): ${(out || '').slice(-300)}`);
            }

            // No answer for any app: most likely the network is down, even if
            // it looks available. Keep the previous results and try again
            // later. The third time in a row, take it as the real result.
            let failed = fresh === null;
            if (fresh && !opts.apps) {
                let tried = Object.values(fresh).filter(r => r.status !== 'unsupported');
                failed = tried.length > 0 && (opts.manual || this._failedChecks < 2) &&
                    tried.every(r => r.status === 'error' && r.detail !== 'ratelimit');
            }
            if (!opts.apps)
                this._failedChecks = failed ? this._failedChecks + 1 : 0;

            if (!failed) {
                // A lookup that failed now does not undo an update found before.
                for (let [name, r] of Object.entries(fresh)) {
                    let before = this._results[name];
                    if (r.status === 'error' && before && before.status === 'update')
                        fresh[name] = before;
                }
                if (opts.apps) {
                    Object.assign(this._results, fresh);
                } else {
                    this._results = fresh;
                    this._lastCheck = nowSecs();
                }
                if (reset || !opts.apps)
                    this._rateLimitReset = reset;
                this._saveState();
            }
            this._refreshList(() => {
                this._rebuildDynamic();
                if (!failed)
                    this._afterCheck(opts);
                else if (opts.manual)
                    this._notify(_("Could not check for updates"), _("No app could be checked. Is the network working?"));
                if (!opts.apps)
                    this._scheduleNext(false);
                this._scheduleLimited();
                if (this._pendingAuto && !this._op)
                    this._autoCheck();
            });
        }, this._checkCancel);
    }

    _afterCheck(opts) {
        let updates = this._updates().map(a => a.name);
        let newOnes = updates.filter(n => !this._notified.includes(n));
        this._notified = updates;
        this._saveState();

        if (opts.manual && this._rateLimited().length) {
            this._notify(this._rateLimitText(),
                _("Could not check %d apps. Set a GitHub token (AppMan tools → Set GitHub token) to raise the limit.")
                    .format(this._rateLimited().length));
            if (updates.length === 0)
                return;
        }
        if (opts.manual && updates.length === 0) {
            let errs = this._errors().length;
            let checked = this._apps.filter(a => a.state === 'updatable' &&
                this._results[a.name] && this._results[a.name].status === 'current').length;
            if (errs)
                this._notify(_("No updates found"), _("Apps checked: %d. Could not check: %d.").format(checked, errs));
            else
                this._notify(_("All AppImages are up to date"), _("Apps checked: %d.").format(checked));
            return;
        }
        if (!opts.manual && (!opts.auto || newOnes.length === 0))
            return;
        if (opts.auto && this.onUpdates === 'install') {
            if (!this._op)
                this.updateApps(updates, { background: true, auto: true });
        } else if (opts.manual || this.onUpdates === 'notify') {
            let lines = this._updates().map(a => `${a.name}  ${a.version} → ${this.latestText(a)}`);
            let body = lines.slice(0, 8).join('\n');
            if (lines.length > 8)
                body += '\n' + _("… and %d more").format(lines.length - 8);
            this._notify(_("AppImage updates available: %d").format(updates.length), body,
                [{ id: 'update', label: _("Update now"), cb: () => this.updateApps(this._updates().map(a => a.name)) }]);
        }
    }

    /* ---------------- operations ---------------- */

    _terminalArgv() {
        let custom = (this.terminalCommand || '').trim();
        if (custom) {
            try {
                return GLib.shell_parse_argv(custom)[1];
            } catch (e) {
                global.logError(`${UUID}: invalid terminal command: ${e.message}`);
            }
        }
        let exec = 'x-terminal-emulator', arg = '-e';
        try {
            let s = new Gio.Settings({ schema_id: 'org.cinnamon.desktop.default-applications.terminal' });
            exec = s.get_string('exec') || exec;
            arg = s.get_string('exec-arg') || arg;
        } catch (e) {
            // keep the defaults
        }

        // Program names are resolved by GSubprocess at spawn time.
        let base = GLib.path_get_basename(exec);
        // Ghostty wrappers (e.g. "ghostty-here") may not forward -e: call ghostty itself.
        if (/ghostty/.test(base))
            return ['ghostty', '-e'];

        const table = {
            // Debian policy: x-terminal-emulator must accept "-e command args".
            'x-terminal-emulator': ['-e'],
            'gnome-terminal': ['--'], 'kgx': ['--'], 'ptyxis': ['--'],
            'xfce4-terminal': ['-x'], 'mate-terminal': ['-x'], 'terminator': ['-x'],
            'kitty': [], 'foot': [], 'footclient': [],
            'wezterm': ['start', '--'],
            'konsole': ['-e'], 'tilix': ['-e'], 'alacritty': ['-e'], 'xterm': ['-e'],
            'uxterm': ['-e'], 'lxterminal': ['-e'], 'qterminal': ['-e'], 'terminology': ['-e'],
        };
        return [exec].concat(table[base] || [arg]);
    }

    _notifyBusy() {
        this._notify(_("AppMan is busy"), _("Wait for \"%s\" to finish.").format(this._op.title));
    }

    // args: appman arguments (without -y). opts: {title, background, apps, kind, auto, quiet}
    _runAppman(args, opts) {
        if (this._op) {
            this._notifyBusy();
            return;
        }
        if (!this._appmanPath && !this._listTime) {
            // Called before the first list refresh: resolve appman, then retry.
            this._refreshList(() => {
                if (this._listTime)
                    this._runAppman(args, opts);
            });
            return;
        }
        let bin = this._appmanPath;
        if (!bin) {
            this._notify(_("AppMan not found"), _("Set the path to appman in the applet settings."));
            return;
        }
        // opts.terminal: the command is interactive and always needs a terminal.
        let background = !opts.terminal && (opts.background || !this.useTerminal);
        let op = Object.assign({ id: String(Date.now()), started: false, background, startedAt: nowSecs(), args }, opts);
        this._op = op;
        this._updatePanel();
        this._updateHeader();
        this._setTimer('watchdog', OP_WATCHDOG_SECS, () => this._finishOp(op, null, -1));

        // Snapshot the apps right before the command, to find out afterwards
        // what it really did: AppMan exits 0 even when an installation fails
        // (and then deletes the app), and terminals report no exit status.
        this._refreshList(() => {
            if (this._op !== op || this._destroyed)
                return;
            op.before = this._listOk ? new Map(this._apps.map(a => [a.name, a.verify])) : null;
            this._startOp(op, bin, background);
            this._saveState();
        }, true);
    }

    _startOp(op, bin, background) {
        let args = op.args;
        let direct = this._direct.join(',') || '-';
        let command = [bin].concat(background ? ['-y'] : [], args);
        if (op.kind === 'stable')
            command = ['bash', this._helper, 'stable', bin].concat(op.apps);
        if (background) {
            // No tty: give appman's tput/fold a terminal type and a width.
            // helper.sh lowers the priority (idle I/O for automatic updates), then runs appman.
            try {
                let l = this._launcher(Gio.SubprocessFlags.STDOUT_SILENCE | Gio.SubprocessFlags.STDERR_SILENCE);
                l.setenv('TERM', 'dumb', true);
                l.setenv('COLUMNS', '100', true);
                let proc = l.spawnv(['bash', this._helper, 'bg', STAMP_FILE, op.id, OUTPUT_FILE,
                    op.auto ? 'auto' : 'user', direct].concat(command));
                op.pid = proc.get_identifier();
                proc.wait_async(null, (p, res) => {
                    p.wait_finish(res);
                    this._readOutput(op, p.get_if_exited() ? p.get_exit_status() : -1);
                });
            } catch (e) {
                global.logError(`${UUID}: cannot run ${this._helper}: ${e.message}`);
                this._finishOp(op, null, -1);
            }
            return;
        }

        // Terminal: completion comes back through the stamp file (inotify).
        try {
            this._watchStamp(op);
            // "env bash" rather than "bash": some terminals (e.g. Ghostty)
            // inject shell integration flags when the command is bash itself.
            let argv = this._terminalArgv().concat(['env', 'bash', this._helper, 'run', STAMP_FILE, op.id, direct]).concat(command);
            // GSubprocess reaps the child by itself; nothing to wait for.
            this._launcher(Gio.SubprocessFlags.STDOUT_SILENCE | Gio.SubprocessFlags.STDERR_SILENCE).spawnv(argv);
        } catch (e) {
            this._finishOp(op, null, -1);
            this._notify(_("Could not open a terminal"), op.terminal
                ? _("This action needs a terminal. Check \"Terminal command\" in the applet settings.")
                : _("Check the terminal setting, or turn off \"Run menu actions in a terminal window\"."));
            return;
        }
        this._awaitStart(op, () => this._notify(_("The terminal did not start the command"),
            _("Check \"Terminal command\" in the applet settings (for example \"gnome-terminal --\" or \"ghostty -e\").")));
    }

    _watchStamp(op) {
        this._stampMon = Gio.File.new_for_path(STAMP_FILE).monitor_file(Gio.FileMonitorFlags.NONE, null);
        this._stampMon.connect('changed', (m, f, o, ev) => {
            if (ev === Gio.FileMonitorEvent.CHANGES_DONE_HINT || ev === Gio.FileMonitorEvent.CREATED)
                this._readStamp(op);
        });
    }

    // An operation saved by a previous instance of the applet (reloaded or
    // Cinnamon restarted while AppMan was running): wait for it to end, then
    // check its outcome as usual, so that an app it removed is still reported.
    _resumeOp(saved) {
        if (!saved || !saved.id || this._op)
            return;
        let op = Object.assign({}, saved, {
            before: Array.isArray(saved.before) ? new Map(saved.before) : null,
            started: !!saved.background,
        });
        this._op = op;
        this._updatePanel();
        let left = OP_WATCHDOG_SECS - (nowSecs() - (op.startedAt || 0));
        if (left <= 0) {
            this._finishOp(op, null, -1);
            return;
        }
        this._setTimer('watchdog', left, () => this._finishOp(op, null, -1));
        // The stamp file says how far it got, and when it ends.
        this._watchStamp(op);
        this._readStamp(op, () => {
            if (op.background)
                this._checkAlive(op);
            else if (this._op === op && !op.started)
                this._awaitStart(op, () => {});
        });
    }

    // A background operation that is gone without having written its exit code
    // (killed, or the session ended) was interrupted.
    _checkAlive(op) {
        if (this._op !== op || op.ended)
            return;
        loadText(`/proc/${op.pid}/cmdline`, (cmd) => {
            if (cmd && cmd.includes(op.id))
                return;
            // It may have ended just now: the stamp file has the last word.
            this._readStamp(op, () => {
                if (!op.ended)
                    this._readOutput(op, -1);
            });
        });
    }

    // Without a stamp in time, the terminal never started the command.
    _awaitStart(op, onFail) {
        let left = op.startedAt + OP_START_GRACE_SECS - nowSecs();
        this._setTimer('opstart', left, () => this._readStamp(op, () => {
            if (this._op === op && !op.started) {
                this._finishOp(op, null, -1);
                onFail();
            }
        }));
    }

    _readStamp(op, then = null) {
        loadText(STAMP_FILE, (txt) => {
            if (this._op === op) {
                let s = (txt || '').trim().split(/\s+/);
                if (s[1] === op.id) {
                    op.started = true;
                    if (s[0] === 'done') {
                        let status = parseInt(s[2]);
                        if (op.background)
                            this._readOutput(op, status);
                        else
                            this._finishOp(op, null, status);
                    }
                }
            }
            if (then)
                then();
        });
    }

    // A background operation ended: read what it printed.
    _readOutput(op, status) {
        if (op.ended)
            return;
        op.ended = true;
        loadText(OUTPUT_FILE, (txt) => this._finishOp(op, txt || '', status));
    }

    // output: what a background operation printed, or null when not known.
    _finishOp(op, output, status) {
        if (this._op !== op)
            return;
        this._op = null;
        this._clearTimer('watchdog');
        this._clearTimer('opstart');
        if (this._stampMon) {
            this._stampMon.cancel();
            this._stampMon = null;
        }
        if (this._destroyed)
            return;

        if (op.kind === 'remove' && status === 0)
            (op.apps || []).forEach(n => delete this._results[n]);

        // Record the outcome in the applet itself: desktop notifications may
        // be disabled (Do Not Disturb drops them entirely).
        let failed = status !== 0;
        let hasLog = false;
        let notes = [];
        if (op.background && output !== null) {
            let clean = output.replace(ANSI_RE, '').replace(/\r/g, '\n').split('\n')
                .map(l => l.trimEnd()).filter(l => l.trim() && !/^\s*[-─━=]{6,}\s*$/.test(l));
            if (status < 0)
                notes.push(_("The operation was interrupted."));
            // appman exits 0 even on errors, so read its messages. Its errors
            // carry ✖, 💀 or an upper-case ERROR; plain "cannot be" also
            // matches warnings ("⚠️ Checksum cannot be verified"). Checksum
            // results are judged below from AM-VERIFIED, which also knows
            // about ignored and locked apps.
            failed = failed || clean.some(l => /✖|💀|\bERROR\b/.test(l) && !/Checksum/i.test(l));
            let started = GLib.DateTime.new_from_unix_local(op.startedAt).format('%Y-%m-%d %H:%M:%S');
            saveText(LOG_FILE, [
                `# ${op.title}`,
                `# appman -y ${(op.args || []).join(' ')}`,
                `# started ${started}, ${nowSecs() - op.startedAt}s, exit code ${status}`,
                '',
            ].concat(clean).join('\n') + '\n');
            hasLog = true;
            notes.push(clean.filter(l => !/^\s*>>/.test(l)).slice(-5).map(l => l.trim()).join('\n'));
        }

        this._refreshList(() => {
            if (this._destroyed)
                return;
            // What the command really did, from the app folders. Only when it
            // really ran, and when both lists can be trusted.
            let ran = op.background || op.started;
            let now = new Map(this._apps.map(a => [a.name, a]));
            let before = op.before;
            let lost = [], retry = [];
            if (ran && before && this._listOk) {
                let removedOnPurpose = op.kind === 'remove' ? op.apps || [] : [];
                lost = [...before.keys()].filter(n => !now.has(n) && !removedOnPurpose.includes(n));
                if (op.kind === 'install') {
                    // A new app that did not install is only reported (not when
                    // the user closed the terminal: exit code 130); one that an
                    // earlier operation had removed stays listed in the menu
                    // until it is back.
                    let missing = (op.apps || []).filter(n => !now.has(n) && !lost.includes(n));
                    lost = lost.concat(missing.filter(n => this._lost.includes(n)));
                    retry = status === 130 ? [] : missing.filter(n => !this._lost.includes(n));
                }
                let kept = removedOnPurpose.filter(n => now.has(n));
                if (kept.length) {
                    failed = true;
                    notes.push(_("Still installed: %s").format(kept.join(', ')));
                }
                if (lost.length || retry.length) {
                    failed = true;
                    this._lost = this._lost.filter(n => !lost.includes(n)).concat(lost);
                    notes.push(_("Not installed after this operation: %s").format(lost.concat(retry).join(', ')));
                }

                if (op.kind === 'stable') {
                    // The updates found before were pre-releases.
                    let switched = op.apps.filter(n => now.has(n) && now.get(n).releases === 'latest');
                    switched.forEach(n => delete this._results[n]);
                    this._stable = this._stable.filter(n => !op.apps.includes(n) || switched.includes(n));
                    if (switched.length < op.apps.length)
                        failed = true;
                }

                // Checksum mismatches after the command (locked and ignored apps
                // left out). For an app that already failed before, the command
                // downloaded it directly (see _pruneResults), so the file is the
                // one AppMan tracks and the published checksum is probably wrong.
                if (['update', 'redownload', 'reinstall', 'stable'].includes(op.kind)) {
                    let watch = new Set(this._checksumFailed().map(x => x.name));
                    // Without app names only a full update touches every app.
                    let targets = op.apps || (op.kind === 'update' ? [...now.keys()] : []);
                    let bad = targets.filter(n => watch.has(n));
                    let stillBad = bad.filter(n => before.get(n) === 'fail');
                    let newBad = bad.filter(n => before.get(n) !== 'fail');
                    if (newBad.length)
                        notes.push(_("Checksum mismatch: %s. Use \"Download again\" in the menu.").format(newBad.join(', ')));
                    if (stillBad.length) {
                        notes.push(_("The checksum of %s still does not match. The file is the one AppMan tracks: the checksum published upstream may be wrong. You can ignore the warning until the next version.")
                            .format(stillBad.join(', ')));
                    }
                    if (bad.length)
                        failed = true;
                }
            }

            this._lastOp = { title: op.title, ok: !failed, time: nowSecs(), log: hasLog };
            this._lastOpSeen = !failed;
            let body = notes.filter(t => t).join('\n');
            let again = lost.concat(retry);
            if (again.length) {
                this._notify(_("%s: finished with problems").format(op.title), body,
                    [{ id: 'install', label: _("Install again"), cb: () => this.installApps(again) }]);
            } else if (failed && (op.background || notes.length)) {
                this._notify(_("%s: finished with problems").format(op.title), body);
            } else if (op.background && !op.quiet) {
                this._notify(_("%s: done").format(op.title), body);
            }

            this._rebuildDynamic();
            this._saveState();
            let limited = this._rateLimited().map(a => a.name);
            // A reinstallation brings back the original updater script.
            let reverted = op.kind === 'stable' ? [] :
                this._stable.filter(n => now.has(n) && now.get(n).releases === 'any');
            if (reverted.length)
                this._switchToStable(reverted);
            else if (op.kind === 'apikey' && !failed && limited.length)
                this.runCheck({ apps: limited });
            else if (this._pendingAuto)
                this._autoCheck();
        }, true);
    }

    // `appman apikey` asks for the token (hidden input), so it runs in a terminal.
    // With a token GitHub allows 5000 requests an hour instead of 60.
    setGithubToken() {
        this._runAppman(['apikey'], { title: _("Set GitHub token"), kind: 'apikey', terminal: true });
    }

    updateApps(names, opts = {}) {
        if (!names.length)
            return;
        this._runAppman(['-u'].concat(names), {
            title: names.length === 1 ? _("Update %s").format(names[0]) : _("Update %d apps").format(names.length),
            apps: names, kind: 'update', background: opts.background, auto: opts.auto,
        });
    }

    fullUpdate() {
        this._runAppman(this.updateAllSyncs ? ['-u'] : ['-u', '--apps'],
            { title: _("Full update"), kind: 'update' });
    }

    installApp(name, desc) {
        this._confirm(_("Install \"%s\"?").format(name) + (desc ? `\n\n${desc}` : ''), () =>
            this._runAppman(['-i', name], { title: _("Install %s").format(name), apps: [name], kind: 'install', terminal: true }));
    }

    // Installs again apps that an operation left uninstalled (no confirmation:
    // the user asked for exactly this from a notification or the menu).
    installApps(names) {
        if (!names.length)
            return;
        this._runAppman(['-i'].concat(names), {
            title: names.length === 1 ? _("Install %s").format(names[0]) : _("Install %d apps").format(names.length),
            apps: names, kind: 'install', terminal: true,
        });
    }

    dismissLost() {
        this._lost = [];
        this._saveState();
        this._rebuildDynamic();
    }

    // Installation scripts can ask questions (which build to use, for
    // example) that -y does not answer. Without a terminal the answer is
    // empty, the script fails and AppMan deletes the app: so installs and
    // reinstalls always run in a terminal.
    reinstallApp(name) {
        this.reinstallApps([name]);
    }

    reinstallApps(names) {
        if (!names.length)
            return;
        let what = names.length === 1 ? `"${names[0]}"` : names.join(', ');
        this._confirm(_("Reinstall %s?\nAppMan removes it and installs it again from its database. If the installation fails, the app stays removed: the menu then offers to install it again.").format(what), () =>
            this._runAppman(['reinstall'].concat(names), {
                title: names.length === 1 ? _("Reinstall %s").format(names[0]) : _("Reinstall %d apps").format(names.length),
                apps: names, kind: 'reinstall', terminal: true,
            }));
    }

    removeApp(name) {
        this._confirm(_("Remove \"%s\"?\nThe app and its launcher will be deleted.").format(name), () =>
            // Already confirmed here, so -R (no second prompt) in both modes.
            this._runAppman(['-R', name], { title: _("Remove %s").format(name), apps: [name], kind: 'remove' }));
    }

    useStable(name) {
        this._confirm(_("Use only stable releases of \"%s\"?\nThe latest stable release replaces the installed version, even if that is newer. Nightly builds and other pre-releases are no longer offered.").format(name),
            () => this._switchToStable([name]));
    }

    _switchToStable(names) {
        if (this._op) {
            this._notifyBusy();
            return;
        }
        this._stable = [...new Set(this._stable.concat(names))];
        this._direct = [...new Set(this._direct.concat(names))];
        this._saveState();
        this._runAppman(['--force-latest'].concat(names), {
            title: _("Switch to stable releases: %s").format(names.join(', ')), apps: names, kind: 'stable',
        });
    }

    lockApp(name, lock) {
        this._runAppman([lock ? 'lock' : 'unlock', name], {
            title: lock ? _("Lock %s").format(name) : _("Unlock %s").format(name),
            apps: [name], kind: 'lock', background: true, quiet: true,
        });
    }

    launchApp(app) {
        // AppMan installs launchers as "<app>-AM.desktop"; Cinnamon already has them cached.
        let cinnamonApp = Cinnamon.AppSystem.get_default().lookup_app(`${app.name}-AM.desktop`);
        if (cinnamonApp) {
            cinnamonApp.activate();
            return;
        }
        try {
            let exe = GLib.build_filenamev([app.path, app.name]);
            this._launcher(Gio.SubprocessFlags.STDOUT_SILENCE | Gio.SubprocessFlags.STDERR_SILENCE).spawnv([exe]);
        } catch (e) {
            this._notify(_("Could not launch %s").format(app.name), e.message);
        }
    }

    _openUri(path) {
        try {
            Gio.app_info_launch_default_for_uri(Gio.File.new_for_path(path).get_uri(),
                global.create_app_launch_context());
        } catch (e) {
            global.logError(`${UUID}: cannot open ${path}: ${e.message}`);
        }
    }

    _confirm(text, cb) {
        new ModalDialog.ConfirmDialog(text, cb).open();
    }

    _notify(title, body, actions = []) {
        if (this._destroyed)
            return;
        if (!this._source) {
            this._source = new MessageTray.Source('AppMan');
            let iconPath = GLib.build_filenamev([this._dir, 'icon.png']);
            this._source.createNotificationIcon = () => new St.Icon({
                gicon: new Gio.FileIcon({ file: Gio.File.new_for_path(iconPath) }),
                icon_size: this._source.ICON_SIZE,
            });
            this._source._setSummaryIcon(this._source.createNotificationIcon());
            this._source.connect('destroy', () => {
                this._source = null;
            });
            Main.messageTray.add(this._source);
        }
        let n = new MessageTray.Notification(this._source, title, body);
        n.setTransient(actions.length === 0);
        for (let a of actions)
            n.addButton(a.id, a.label);
        if (actions.length) {
            n.connect('action-invoked', (notification, id) => {
                let a = actions.find(x => x.id === id);
                if (a)
                    a.cb();
            });
        }
        this._source.notify(n);
    }

    /* ---------------- panel ---------------- */

    _updatePanel() {
        if (this._destroyed)
            return;
        let count = this._updates().length;
        let errors = this._errors().length;
        if (this._op || this._checking) {
            this._startBusyAnimation();
        } else {
            this._clearTimer('busyAnim');
            let icon = 'appman-symbolic';
            if (this._lastOp && !this._lastOp.ok && !this._lastOpSeen)
                icon = 'appman-error-symbolic';
            else if (count > 0)
                icon = 'appman-update-symbolic';
            this._setPanelIcon(icon);
        }
        this.set_applet_label(this.showCount && count > 0 ? String(count) : '');

        let tip = ['AppMan'];
        if (this._op)
            tip.push(_("Running: %s").format(this._op.title));
        else if (this._checking)
            tip.push(_("Checking for updates…"));
        else if (count)
            tip.push(_("Updates available: %d").format(count));
        else if (this._lastCheck && !errors)
            tip.push(_("All apps are up to date"));
        if (errors)
            tip.push(_("Could not check: %d").format(errors));
        let bad = this._checksumFailed().length;
        if (bad)
            tip.push(_("Checksum mismatch: %d (see the menu)").format(bad));
        tip.push(_("Last check: %s").format(fmtTime(this._lastCheck)));
        if (this._lastOp && !this._op) {
            tip.push(this._lastOp.ok ? _("Last operation: %s (done)").format(this._lastOp.title)
                : _("Last operation: %s (problems)").format(this._lastOp.title));
        }
        if (this._pendingAuto && this._postponedWhy)
            tip.push(_("Check postponed (%s)").format(this._postponedWhy));
        else if (this.checkMode === 'manual')
            tip.push(_("Automatic checks are off"));
        else if (this._nextDue)
            tip.push(_("Next check: %s").format(fmtTime(this._nextDue)));
        this.set_applet_tooltip(tip.join('\n'));
    }

    _setPanelIcon(icon) {
        if (icon !== this._iconName) {
            this._iconName = icon;
            this.set_applet_icon_symbolic_path(GLib.build_filenamev([this._dir, 'icons', `${icon}.svg`]));
        }
    }

    // While checking for updates, and while AppMan installs, updates or removes
    // something, a solid face moves around the box (top → right → left). Stopped
    // by _updatePanel() when the work ends, and by on_applet_removed_from_panel() with the other timers.
    _startBusyAnimation() {
        if (this._timers.busyAnim)
            return;
        let frame = 0;
        let step = () => {
            this._setPanelIcon(BUSY_FRAMES[frame]);
            frame = (frame + 1) % BUSY_FRAMES.length;
        };
        step();
        this._timers.busyAnim = GLib.timeout_add(GLib.PRIORITY_LOW, BUSY_FRAME_MS, () => {
            step();
            return GLib.SOURCE_CONTINUE;
        });
    }

    /* ---------------- menu ---------------- */

    _buildMenu(orientation) {
        this.menuManager = new PopupMenu.PopupMenuManager(this);
        this.menu = new Applet.AppletPopupMenu(this, orientation);
        this.menuManager.addMenu(this.menu);
        this.menu.actor.add_style_class_name('appman-menu');

        // Header
        this._header = new FlatItem({ reactive: false });
        let hbox = new St.BoxLayout({ vertical: true, style_class: 'appman-header' });
        this._titleLabel = new St.Label({ text: 'AppMan', style_class: 'appman-title' });
        this._subLabel = new St.Label({ text: '', style_class: 'appman-subtitle' });
        hbox.add_child(this._titleLabel);
        hbox.add_child(this._subLabel);
        this._header.row.add_child(hbox);
        this._header.actor.remove_style_pseudo_class('insensitive');
        this.menu.addMenuItem(this._header);

        this._checkItem = new PopupMenu.PopupIconMenuItem(_("Check for updates"), sym('view-refresh'), St.IconType.SYMBOLIC);
        this._checkItem.connect('activate', () => this.runCheck({ manual: true }));
        this.menu.addMenuItem(this._checkItem);

        this._updateAllItem = new PopupMenu.PopupIconMenuItem(_("Update all"), sym('document-save'), St.IconType.SYMBOLIC);
        this._updateAllItem.connect('activate', () => this.updateApps(this._updates().map(a => a.name)));
        this.menu.addMenuItem(this._updateAllItem);

        this._updatesSection = new PopupMenu.PopupMenuSection();
        this.menu.addMenuItem(this._updatesSection);

        this._lastOpItem = new PopupMenu.PopupIconMenuItem('', sym('emblem-ok'), St.IconType.SYMBOLIC);
        this._lastOpItem.connect('activate', () => {
            if (this._lastOp && this._lastOp.log)
                this._openUri(LOG_FILE);
        });
        this.menu.addMenuItem(this._lastOpItem);

        this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());

        // Installed apps (rows built lazily when opened)
        this._installedItem = new PopupMenu.PopupSubMenuMenuItem(_("Installed apps"));
        this._installedItem.menu.connect('open-state-changed', (m, open) => {
            if (!open || this._destroyed)
                return;
            if (this._installedDirty)
                this._buildInstalled();
            // PopupSubMenu only scrolls when the whole menu hits the screen
            // edge; this list should scroll within its own max-height.
            m.actor.vscrollbar_policy = St.PolicyType.AUTOMATIC;
        });
        this.menu.addMenuItem(this._installedItem);

        // Install: search box
        this._searchItem = new FlatItem({ reactive: false });
        this._searchEntry = new St.Entry({
            name: 'menu-search-entry',
            style_class: 'appman-search-entry',
            hint_text: _("Search the AppMan database to install…"),
            can_focus: true,
            track_hover: true,
            x_expand: true,
        });
        this._searchEntry.clutter_text.connect('text-changed', () => {
            this._setTimerMs('search', 250, () => this._doSearch());
        });
        this._searchItem.row.add_child(this._searchEntry);
        this.menu.addMenuItem(this._searchItem);
        this._resultsSection = new PopupMenu.PopupMenuSection();
        this.menu.addMenuItem(this._resultsSection);

        this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());

        // Tools
        let tools = new PopupMenu.PopupSubMenuMenuItem(_("AppMan tools"));
        let addTool = (label, icon, cb) => {
            let it = new PopupMenu.PopupIconMenuItem(label, icon, St.IconType.SYMBOLIC);
            it.connect('activate', cb);
            tools.menu.addMenuItem(it);
        };
        addTool(_("Full update (appman -u)"), sym('document-save'), () => this.fullUpdate());
        addTool(_("Reinstall apps whose install script changed"), sym('view-refresh'),
            () => this._runAppman(['reinstall'], { title: _("Reinstall changed apps"), kind: 'reinstall', terminal: true }));
        addTool(_("Update AppMan itself (appman -s)"), sym('emblem-synchronizing'),
            () => this._runAppman(['-s'], { title: _("Update AppMan"), kind: 'sync' }));
        addTool(_("Clean up leftovers (appman -c)"), sym('user-trash'),
            () => this._runAppman(['-c'], { title: _("Clean up"), kind: 'clean' }));
        addTool(_("Set GitHub token (appman apikey)"), sym('dialog-password'), () => this.setGithubToken());
        addTool(_("Open the apps folder"), sym('folder-open'), () => {
            if (this._appsPath)
                this._openUri(this._appsPath);
        });
        addTool(_("Applet settings"), sym('applications-preferences'), () => this.configureApplet());
        this.menu.addMenuItem(tools);

        this.menu.connect('open-state-changed', (m, open) => {
            if (this._destroyed)
                return;
            if (open) {
                if (!this._lastOpSeen) {
                    this._lastOpSeen = true;
                    this._updatePanel();
                    this._saveState();
                }
                this._updateHeader();
                if (nowSecs() - this._listTime > LIST_STALE_SECS && !this._op)
                    this._refreshList(() => this._rebuildDynamic());
            } else {
                // Free the search database and results.
                if (this._searchEntry.get_text())
                    this._searchEntry.set_text('');
                this._clearTimer('search');
                this._resultsSection.removeAll();
                this._db = null;
            }
        });
    }

    on_applet_clicked() {
        this.menu.toggle();
    }

    _updateHeader() {
        if (this._destroyed)
            return;
        let count = this._updates().length;
        this._titleLabel.set_text(this._amVersion ? `AppMan ${this._amVersion}` : 'AppMan');
        let parts = [];
        if (this._op) {
            parts.push(_("Running: %s (since %s)").format(this._op.title, fmtTime(this._op.startedAt)));
        } else if (this._checking) {
            parts.push(_("Checking for updates…"));
        } else {
            parts.push(_("Apps: %d").format(this._apps.length));
            let errors = this._errors().length;
            if (count)
                parts.push(_("Updates: %d").format(count));
            else if (this._lastCheck && !errors)
                parts.push(_("up to date"));
            if (errors)
                parts.push(_("not checked: %d").format(errors));
            parts.push(_("checked %s").format(fmtTime(this._lastCheck)));
        }
        this._subLabel.set_text(parts.join('  ·  '));

        let lo = this._lastOp;
        this._lastOpItem.actor.visible = !!lo && !this._op;
        if (lo) {
            let text = lo.ok ? _("%s: done at %s").format(lo.title, fmtTime(lo.time))
                : _("%s: problems at %s").format(lo.title, fmtTime(lo.time));
            if (lo.log)
                text += '  ·  ' + _("show log");
            this._lastOpItem.label.set_text(text);
            this._lastOpItem.setIconSymbolicName(lo.ok ? sym('emblem-ok') : sym('dialog-warning'));
            this._lastOpItem.setSensitive(!!lo.log);
        }
        this._checkItem.label.set_text(this._checking ? _("Checking…") : _("Check for updates"));
        this._checkItem.setSensitive(!this._checking && !this._op);
        this._updateAllItem.label.set_text(count > 1 ? _("Update all (%d)").format(count) : _("Update"));
        this._updateAllItem.actor.visible = count > 0;
        this._updateAllItem.setSensitive(!this._op);
    }

    _rebuildDynamic() {
        if (this._destroyed)
            return;
        this._updatePanel();
        this._updateHeader();

        // Leave the rows alone when nothing changed: this also runs when the
        // menu opens, and new rows would lose the scroll position and focus.
        let limited = this._rateLimited();
        let shown = JSON.stringify([this._apps, this._results, this._lost, this._ignored, this._listTime > 0,
            this._appmanPath, this._appsPath, limited.length ? this._rateLimitText() : '']);
        if (shown === this._shown)
            return;
        this._shown = shown;

        this._updatesSection.removeAll();
        if (this._listTime && !this._appmanPath) {
            this._updatesSection.addMenuItem(new NoticeRow(this,
                _("AppMan not found: install it, or set its path in the applet settings.")));
        } else if (this._listTime && !this._appsPath) {
            this._updatesSection.addMenuItem(new NoticeRow(this,
                _("AppMan is not set up: run \"appman\" once in a terminal.")));
        }
        let updates = this._updates();
        for (let app of updates.slice(0, MAX_UPDATE_ROWS))
            this._updatesSection.addMenuItem(new AppRow(this, app, { kind: 'update', result: this._results[app.name] }));
        if (updates.length > MAX_UPDATE_ROWS) {
            let more = new PopupMenu.PopupMenuItem(
                _("… and %d more (see Installed apps)").format(updates.length - MAX_UPDATE_ROWS), { reactive: false });
            more.label.add_style_class_name('appman-dim');
            this._updatesSection.addMenuItem(more);
        }
        if (this._lost.length) {
            let row = new NoticeRow(this, _("Not installed after a failed operation: %s").format(this._lost.join(', ')));
            row.addButton(sym('list-add'), _("Install again"), () => this.installApps(this._lost.slice()));
            row.addButton(sym('window-close'), _("Dismiss"), () => this.dismissLost());
            row.connect('activate', () => this.installApps(this._lost.slice()));
            this._updatesSection.addMenuItem(row);
        }
        // An app with an update pending gets fixed by that update (direct download).
        let bad = this._checksumFailed().filter(a => !updates.includes(a));
        if (bad.length) {
            let head = new PopupMenu.PopupIconMenuItem(
                _("Checksum mismatch: download the app again"),
                sym('dialog-warning'), St.IconType.SYMBOLIC, { reactive: false });
            this._updatesSection.addMenuItem(head);
            for (let app of bad.slice(0, MAX_UPDATE_ROWS))
                this._updatesSection.addMenuItem(new AppRow(this, app, { kind: 'checksum' }));
            let fixable = bad.filter(a => a.state === 'updatable').map(a => a.name);
            if (fixable.length > 1) {
                let all = new PopupMenu.PopupIconMenuItem(_("Download all again (%d)").format(fixable.length),
                    sym('folder-download'), St.IconType.SYMBOLIC);
                all.connect('activate', () => this.redownloadApps(fixable));
                this._updatesSection.addMenuItem(all);
            }
        }
        let errs = this._errors().filter(a => !limited.includes(a));
        if (errs.length) {
            let it = new PopupMenu.PopupMenuItem(
                _("Could not check: %s").format(errs.map(a => a.name).join(', ')), { reactive: false });
            it.label.add_style_class_name('appman-dim');
            this._updatesSection.addMenuItem(it);
        }
        if (limited.length) {
            let it = new PopupMenu.PopupIconMenuItem(
                _("%s: %d apps not checked").format(this._rateLimitText(), limited.length),
                sym('dialog-warning'), St.IconType.SYMBOLIC, { reactive: false });
            this._updatesSection.addMenuItem(it);
            let tok = new PopupMenu.PopupIconMenuItem(_("Set a GitHub token to raise the limit (appman apikey)…"),
                sym('dialog-password'), St.IconType.SYMBOLIC);
            tok.label.add_style_class_name('appman-dim');
            tok.connect('activate', () => this.setGithubToken());
            this._updatesSection.addMenuItem(tok);
        }

        this._installedItem.label.set_text(_("Installed apps (%d)").format(this._apps.length));
        this._installedDirty = true;
        if (this._installedItem.menu.isOpen)
            this._buildInstalled();
    }

    _buildInstalled() {
        this._installedDirty = false;
        let menu = this._installedItem.menu;
        let mon = Main.layoutManager.findMonitorForActor(this.actor) || Main.layoutManager.primaryMonitor;
        menu.actor.set_style(`max-height: ${Math.floor(mon.height * 0.4 / global.ui_scale)}px;`);
        menu.removeAll();
        for (let app of this._apps)
            menu.addMenuItem(new AppRow(this, app, { kind: 'installed', result: this._results[app.name] }));
        if (!this._apps.length)
            menu.addMenuItem(new PopupMenu.PopupMenuItem(_("No apps installed with AppMan"), { reactive: false }));
    }

    appIcon(app, size) {
        if (app.icon)
            return new St.Icon({ gicon: new Gio.FileIcon({ file: Gio.File.new_for_path(app.icon) }), icon_size: size });
        return new St.Icon({ icon_name: 'application-x-executable', icon_size: size, icon_type: St.IconType.FULLCOLOR });
    }

    /* ---------------- search ---------------- */

    // Loads AppMan's app list (<user data dir>/AM/<arch>-apps) asynchronously, then calls done().
    _loadDb(done, i = 0) {
        if (i >= DB_ARCHES.length) {
            this._db = { text: '', lower: '' };
            done();
            return;
        }
        let path = GLib.build_filenamev([GLib.get_user_data_dir(), 'AM', `${DB_ARCHES[i]}-apps`]);
        loadText(path, (txt) => {
            if (!txt) {
                this._loadDb(done, i + 1);
                return;
            }
            // Kept as one string and searched in place: splitting its 11000
            // lines would block Cinnamon for longer than a frame. "İ" is the
            // only letter that gets longer in lower case; without it, both
            // strings have the same offsets.
            this._db = { text: txt, lower: txt.replace(/\u0130/g, 'I').toLowerCase() };
            done();
        });
    }

    _doSearch() {
        if (this._destroyed)
            return;
        let q = this._searchEntry.get_text().trim().toLowerCase();
        if (q.length < 2) {
            this._resultsSection.removeAll();
            return;
        }
        if (!this._db) {
            if (!this._dbLoading) {
                this._dbLoading = true;
                this._loadDb(() => {
                    this._dbLoading = false;
                    if (this.menu.isOpen)
                        this._doSearch();
                    else
                        this._db = null;
                });
            }
            return;
        }
        this._resultsSection.removeAll();
        if (!this._db.text) {
            this._resultsSection.addMenuItem(new PopupMenu.PopupMenuItem(
                _("AppMan database not found: run \"appman -l\" once"), { reactive: false }));
            return;
        }
        let hits = this._findApps(q, this.maxSearchResults || 12);
        let installed = new Set(this._apps.map(a => a.name));
        for (let e of hits)
            this._resultsSection.addMenuItem(new ResultRow(this, e, installed.has(e.name)));
        if (!hits.length)
            this._resultsSection.addMenuItem(new PopupMenu.PopupMenuItem(_("No matches"), { reactive: false }));
    }

    // Searches the lines "◆ name : description" for q (lower case). Best first:
    // same name, name starting with q, name containing q, description.
    _findApps(q, max) {
        let { text, lower } = this._db;
        let exact = [], starts = [], contains = [], desc = [];
        for (let at = lower.indexOf(q), end; at >= 0; at = lower.indexOf(q, end)) {
            let start = lower.lastIndexOf('\n', at) + 1;
            end = lower.indexOf('\n', at);
            if (end < 0)
                end = lower.length;
            let sep = lower.indexOf(' : ', start);
            if (!lower.startsWith('◆ ', start) || sep < 0 || sep >= end)
                continue;
            let name = lower.slice(start + 2, sep);
            let hit = [start + 2, sep, end];
            if (name === q)
                exact.push(hit);
            else if (name.startsWith(q))
                starts.push(hit);
            else if (name.includes(q))
                contains.push(hit);
            else if (desc.length < max && lower.slice(sep + 3, end).includes(q))
                desc.push(hit);
        }
        return exact.concat(starts, contains, desc).slice(0, max)
            .map(([start, sep, end]) => ({ name: text.slice(start, sep), desc: text.slice(sep + 3, end) }));
    }

    /* ---------------- teardown ---------------- */

    on_applet_removed_from_panel() {
        this._destroyed = true;
        // Write a pending state change now (a reload follows right away).
        if (this._timers.save) {
            this._clearTimer('save');
            this._writeState();
        }
        for (let name of Object.keys(this._timers))
            this._clearTimer(name);
        if (this._checkProc) {
            // SIGTERM: helper.sh stops its lookups and removes its files.
            this._checkCancel.cancel();
            this._checkProc.send_signal(15);
        }
        if (this._stampMon)
            this._stampMon.cancel();
        if (this._netSig)
            this._netMon.disconnect(this._netSig);
        if (this._upower && this._upowerSig)
            this._upower.disconnect(this._upowerSig);
        if (this._sleepSub)
            Gio.DBus.system.signal_unsubscribe(this._sleepSub);
        if (this._source)
            this._source.destroy();
        this.settings.finalize();
        this.menu.destroy();
    }
}

function main(metadata, orientation, panelHeight, instanceId) {
    setupPaths(metadata.uuid);
    return new AppManApplet(metadata, orientation, panelHeight, instanceId);
}
