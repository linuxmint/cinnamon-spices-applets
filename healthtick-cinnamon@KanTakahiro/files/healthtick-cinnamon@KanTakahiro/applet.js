// HealthTick for Cinnamon —— applet 轉接層：
//   資料服務（Python，D-Bus）⇄ DbClient ⇄ StateMachine ⇄ Overlay / IdleGuard / 面板選單。
// applet 只做非阻塞工作；SQLite 全在 healthtick_service 行程內。所有 callback 皆 try/catch。

const Applet = imports.ui.applet;
const PopupMenu = imports.ui.popupMenu;
const Main = imports.ui.main;
const Meta = imports.gi.Meta;
const St = imports.gi.St;
const Gio = imports.gi.Gio;
const GLib = imports.gi.GLib;

// Cinnamon 6.8：xlet 內部模組須經 getCurrentExtension().imports 取得（見 js/ui/extension.js）
const Me = imports.ui.extension.getCurrentExtension();
const { StateMachine, Phase } = Me.imports.lib.stateMachine;
const { DbClient, ensureService } = Me.imports.lib.dbClient;
const { Overlay } = Me.imports.lib.overlay;
const { IdleGuard } = Me.imports.lib.idleGuard;
const Quiet = Me.imports.lib.quiet;
const { _, setLanguage } = Me.imports.lib.i18n;

const TAG = '[HealthTick]';
const defaultReminders = () => [_('Get up and move around'), _('Look into the distance and rest your eyes'), _('Drink some water and stretch your neck and shoulders')];
const DEFAULT_HOTKEY = '<Super>Return';

function log(msg) { global.log(`${TAG} ${msg}`); }

function fmt(sec) {
    const m = Math.floor(sec / 60), s = sec % 60;
    return `${m}:${String(s).padStart(2, '0')}`;
}

// 安靜時段剩餘時間可能達數小時：H:MM:SS
function fmtLong(sec) {
    const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
    return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}` : fmt(sec);
}

// 資料服務的 config（字串）→ StateMachine config
function toMachineConfig(c) {
    const b = k => c[k] === '1';
    const n = (k, d) => { const v = parseInt(c[k], 10); return Number.isNaN(v) ? d : v; };
    let reminders = [];
    try { reminders = JSON.parse(c.reminders || '[]'); } catch (e) { /* 使用預設 */ }
    if (!Array.isArray(reminders) || !reminders.length) reminders = defaultReminders();
    return {
        workMinutes: n('work_minutes', 60), breakSeconds: n('break_seconds', 120), breakConfirm: b('break_confirm'),
        dailyGoal: n('daily_goal', 8), reminders,
        longBreakEnabled: b('long_break_enabled'), longBreakInterval: n('long_break_interval', 4),
        longBreakSeconds: n('long_break_seconds', 900),
        preBreakNoticeEnabled: b('pre_break_notice_enabled'), preBreakNoticeSeconds: n('pre_break_notice_seconds', 60),
        preBreakNoticeLongSeconds: n('pre_break_notice_long_seconds', 120),
        autoPauseOnGoal: b('auto_pause_on_goal'),
    };
}

class HealthTickApplet extends Applet.TextIconApplet {
    constructor(metadata, orientation, panel_height, instance_id) {
        super(orientation, panel_height, instance_id);
        this._metadata = metadata;
        this._sm = null;
        this._tickId = 0;
        this._service = null;
        this._idle = null;
        this._prevPhase = null;
        this._destroyed = false;
        this._position = 'top_right';
        this._hotkey = DEFAULT_HOTKEY;
        this._uiLang = null;      // 設定中的介面語言（config 鍵 ui_language）；null＝尚未讀到設定
        this._lastSnap = null;

        // 預設只允許水平面板；垂直面板（左／右）也支援：隱藏文字，倒數改顯示在 tooltip
        this.setAllowedLayout(Applet.AllowedLayout.BOTH);
        this._lastLabel = '…';
        this._lastEmoji = '';
        // 階段 emoji 獨立成一個小標籤，夾在圖示與倒數文字之間（垂直面板寬度有限，不與文字擠在同一行）
        this._phaseLabel = new St.Label({ text: '', style_class: 'applet-label' });
        this._phaseBin = new St.Bin({ child: this._phaseLabel });
        this._phaseBin.hide();
        this.actor.insert_child_above(this._phaseBin, this._applet_icon_box);
        this.set_applet_icon_symbolic_name('preferences-system-time-symbolic');
        this.set_applet_label(this._lastLabel);
        this.set_applet_tooltip('HealthTick');
        this._buildMenu(orientation);
        this._applyOrientation(orientation);

        Gio.bus_get(Gio.BusType.SESSION, null, (src, res) => {
            try { this._onBus(Gio.bus_get_finish(res)); } catch (e) { this._fail(`bus: ${e}`); }
        });
    }

    _applyOrientation(orientation) {
        this._vertical = orientation === St.Side.LEFT || orientation === St.Side.RIGHT;
        this.hide_applet_label(this._vertical);
        this._refreshTooltip();
    }

    _refreshTooltip() {
        this.set_applet_tooltip(`HealthTick ${this._lastEmoji} ${this._lastLabel}`.replace('  ', ' '));
    }

    on_orientation_changed(orientation) { this._applyOrientation(orientation); }

    _setLabel(text, emoji = '') {
        this._lastLabel = text;
        this._lastEmoji = emoji;
        this.set_applet_label(text);
        this._phaseLabel.set_text(emoji);
        if (emoji) this._phaseBin.show(); else this._phaseBin.hide();
        this._refreshTooltip();
    }

    // ---------- 選單 ----------
    _buildMenu(orientation) {
        this.menuManager = new PopupMenu.PopupMenuManager(this);
        this.menu = new Applet.AppletPopupMenu(this, orientation);
        this.menuManager.addMenu(this.menu);
        this._status = new PopupMenu.PopupMenuItem(_('Starting…'), { reactive: false });
        this.menu.addMenuItem(this._status);
        this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
        const add = (label, fn) => {
            const it = new PopupMenu.PopupMenuItem(label);
            it.connect('activate', () => { try { if (this._sm) fn(this._sm); } catch (e) { log(`menu action failed: ${e}`); } });
            this.menu.addMenuItem(it);
            return it;
        };
        this._pauseItem = add(_('Pause'), sm => sm.togglePause());
        this._continueItem = add(_('Continue working (skip quiet hours)'), sm => sm.continueWorking());
        this._continueItem.actor.hide();
        this._breakNowItem = add(_('Take a break now'), sm => sm.manualBreak());
        this._restartItem = add(_('Restart timer'), sm => sm.reset());
        this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
        const settings = this._settingsItem = new PopupMenu.PopupMenuItem(_('Settings…'));
        settings.connect('activate', () => this._openTool('healthtick_settings', () => _('Cannot open the settings window: %s')));
        this.menu.addMenuItem(settings);
        const stats = this._statsItem = new PopupMenu.PopupMenuItem(_('Statistics…'));
        stats.connect('activate', () => this._openTool('healthtick_settings.stats_window', () => _('Cannot open the statistics window: %s')));
        this.menu.addMenuItem(stats);
    }

    // 介面語言切換後，重設已建立的文字（選單項目、狀態列）；遮罩與通知每次顯示時才取字串，不需處理
    _applyStrings() {
        if (this._destroyed) return;
        this._pauseItem.label.set_text(this._sm && this._sm.phase === Phase.PAUSED ? _('Resume') : _('Pause'));
        this._continueItem.label.set_text(_('Continue working (skip quiet hours)'));
        this._breakNowItem.label.set_text(_('Take a break now'));
        this._restartItem.label.set_text(_('Restart timer'));
        this._settingsItem.label.set_text(_('Settings…'));
        this._statsItem.label.set_text(_('Statistics…'));
        if (this._lastSnap) this._onChanged(this._lastSnap);
        else if (!this._sm) this._status.label.set_text(_('Starting…'));
    }

    _fail(msg) {
        log(`error: ${msg}`);
        if (this._destroyed) return;
        this._setLabel('!');
        this.set_applet_tooltip(_('HealthTick: %s').format(msg));
        this._status.label.set_text(_('Error: %s').format(msg));
    }

    // ---------- 啟動 ----------
    // Python 程式內附在 applet 目錄的 service/ 下，直接以 python3 -m 啟動（不依賴 PATH 上的啟動器）
    _pyArgv(module) { return ['python3', '-m', module]; }

    // PYTHONDONTWRITEBYTECODE：不要把 __pycache__ 寫進安裝目錄（更新時會被覆蓋，也不該在那裡放執行期檔案）
    _pyEnv() { return { PYTHONPATH: GLib.build_filenamev([this._metadata.path, 'service']), PYTHONDONTWRITEBYTECODE: '1', HEALTHTICK_LANGUAGE: this._uiLang || 'system' }; }

    // 設定／統計視窗是獨立程序（GTK）；各自做單一實例，重複啟動只會把既有視窗帶到前景
    _openTool(module, failMsg) {
        try {
            const launcher = new Gio.SubprocessLauncher({ flags: Gio.SubprocessFlags.NONE });
            const env = this._pyEnv();
            for (const k in env) launcher.setenv(k, env[k], true);
            launcher.spawnv(this._pyArgv(module));
        } catch (e) {
            log(`open ${module} failed: ${e}`);
            this._notify(failMsg().format(e.message) + '\n' + _('Requires python3 and python3-gi.'));
        }
    }

    _onBus(conn) {
        if (this._destroyed) return;
        this._conn = conn;
        // 設定在服務端被改動（選單、設定視窗、gdbus）時，即時同步到狀態機；下一次 startWork 起生效
        this._signalId = conn.signal_subscribe(null, 'org.healthtick.Service1', 'DataChanged', '/org/healthtick/Service',
            null, Gio.DBusSignalFlags.NONE, (c, sender, path, iface, name, params) => {
                try { if (params.deepUnpack()[0] === 'SetConfig') this._reloadConfig(); } catch (e) { log(`signal: ${e}`); }
            });
        // 徽章在服務端判定（AddRecord 後跨過門檻），applet 只負責顯示通知
        this._badgeSignalId = conn.signal_subscribe(null, 'org.healthtick.Service1', 'BadgeUnlocked', '/org/healthtick/Service',
            null, Gio.DBusSignalFlags.NONE, (c, sender, path, iface, name, params) => {
                try { const [, , icon, bname, desc] = params.deepUnpack(); this._notify(_('%s Badge unlocked: %s').format(icon, bname) + '\n' + desc); } catch (e) { log(`badge signal: ${e}`); }
            });
        this._client = new DbClient(conn, m => log(`dbus: ${m}`));
        // bus 上已有服務就沿用，否則由 applet 啟動內附的 Python 服務
        this._service = ensureService(conn, this._pyArgv('healthtick_service'), this._pyEnv(), ok => {
                if (this._destroyed) return;
                if (!ok) return this._fail(_('Data service did not start (requires python3)'));
                this._client.getAllConfig(cfg => {
                    if (this._destroyed) return;
                    if (!cfg) return this._fail(_('Failed to read settings'));
                    this._client.refreshCounts(() => this._client.loadTimerState(saved => this._begin(cfg, saved)));
                });
            });
    }

    _applyUiConfig(cfg) {
        const lang = cfg.ui_language || 'system';
        if (lang !== this._uiLang) {
            this._uiLang = lang;
            setLanguage(lang, () => this._applyStrings());
        }
        this._position = cfg.break_position || 'menu_window';
        // 未設定 → 預設熱鍵；空字串 → 使用者停用
        this._hotkey = cfg.quick_confirm_hotkey === undefined ? DEFAULT_HOTKEY : cfg.quick_confirm_hotkey;
    }

    _reloadConfig() {
        if (!this._sm || this._destroyed) return;
        this._client.getAllConfig(cfg => {
            if (!cfg || this._destroyed) return;
            Object.assign(this._sm.config, toMachineConfig(cfg));
            this._quietCfg = Quiet.parseQuietConfig(cfg);
            this._sm.checkQuiet();
            this._applyUiConfig(cfg);
            log('config reloaded');
        });
    }

    _begin(cfg, saved) {
        if (this._destroyed) return;
        this._applyUiConfig(cfg);
        this._quietCfg = Quiet.parseQuietConfig(cfg);
        const mon = Meta.IdleMonitor.get_core();
        const sm = new StateMachine({
            now: () => Math.floor(GLib.get_real_time() / 1000),
            today: () => GLib.DateTime.new_now_local().format('%Y-%m-%d'),
            db: this._dbPort(),
            ui: {
                showAlert: r => this._overlay.showAlert(r),
                showBreak: (s, l, r) => this._overlay.showBreak(s, l, r),
                showWaiting: () => this._overlay.showWaiting(),
                hide: () => this._overlay.hide(),
                notifyPreBreak: (s, l) => this._notify(l ? _('Long break in %d seconds').format(s) : _('Break in %d seconds').format(s)),
                playAlertSound: () => { try { Main.soundManager.play('notification'); } catch (e) { /* 無音效 */ } },
                changed: snap => this._onChanged(snap),
            },
            quiet: () => {
                const d = new Date();
                return { reasons: Quiet.activeReasons(this._quietCfg, d), remaining: rs => Quiet.remainingSeconds(this._quietCfg, d, rs) };
            },
        }, toMachineConfig(cfg));
        this._sm = sm;
        this._overlay = new Overlay(() => ({ position: this._position, hotkey: this._hotkey }), {
            confirmBreak: () => sm.confirmBreak(), snooze: m => sm.snoozeBreakFromAlert(m),
            skip: () => sm.skipBreakFromAlert(), confirmReturn: () => sm.confirmReturn(), forceEnd: () => sm.forceEndBreak(),
        }, log, this._menuHost());
        this._idle = new IdleGuard(mon, (ms, fn) => {
            const id = GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => { try { fn(); } catch (e) { log(`idle grace: ${e}`); } return GLib.SOURCE_REMOVE; });
            return () => GLib.source_remove(id);
        }, { hold: () => sm.holdBreak(), release: () => sm.releaseBreak() });

        sm.restore(saved);
        sm.checkQuiet();   // 啟動時若正處於安靜時段，立即暫停（restore 可能剛開了工作段）
        this._tickId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 1, () => {
            try { sm.tick(); } catch (e) { log(`tick failed: ${e}`); }
            return GLib.SOURCE_CONTINUE;
        });
        log(`started; phase=${sm.phase}`);
    }

    // StateMachine → db port（DbClient 方法皆為非同步；restore 的 loadTimerState 已改由此處預先取得）
    _dbPort() {
        const c = this._client;
        return {
            startSession: (w, b, g) => c.startSession(w, b, g),
            endWork: t => c.endWork(t), startBreak: t => c.startBreak(t),
            endBreak: (t, a, s) => c.endBreak(t, a, s),
            addRecord: () => c.addRecord(), todayCount: () => c.todayCount(), todaySkipCount: () => c.todaySkipCount(),
            saveTimerState: (p, t, r) => c.saveTimerState(p, t, r),
            loadTimerState: () => { throw new Error('use restore(saved)'); },
            clearTimerState: () => c.clearTimerState(),
            closeTodayOrphanSessions: () => c.closeTodayOrphanSessions(),
        };
    }

    // 'menu_window' 模式：提醒／倒數內容嵌在面板彈出選單最上方，並自動展開；階段結束時移除並收起
    _menuHost() {
        return {
            present: actor => {
                this._clearEmbedded(false);
                const item = new PopupMenu.PopupBaseMenuItem({ reactive: false, activate: false, hover: false });
                item.addActor(actor, { expand: true, span: -1 });
                this.menu.addMenuItem(item, 0);
                this._embeddedItem = item;
                this.menu.open(true);
            },
            clear: () => this._clearEmbedded(true),
        };
    }

    _clearEmbedded(closeMenu) {
        if (!this._embeddedItem) return;
        this._embeddedItem.destroy();
        this._embeddedItem = null;
        // 階段切換時 clear 之後馬上會 present：延到 idle 再收起，避免選單閃一下
        if (closeMenu && !this._closeIdle && !this._destroyed) {
            this._closeIdle = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
                this._closeIdle = 0;
                if (!this._embeddedItem && !this._destroyed && this.menu.isOpen) this.menu.close(true);
                return GLib.SOURCE_REMOVE;
            });
        }
    }

    _notify(msg) { try { Main.notify('HealthTick', msg); } catch (e) { log(`notify failed: ${e}`); } }

    _onChanged(snap) {
        this._lastSnap = snap;
        try {
            const t = fmt(snap.remainingSeconds);
            const [emoji, label] = {
                [Phase.WORKING]: [snap.snoozeActive ? '💤' : '', t],
                [Phase.ALERTING]: ['', _('Break')],
                [Phase.BREAKING]: ['☕', t],
                [Phase.WAITING]: ['', _('Done')],
                [Phase.PAUSED]: snap.inQuiet ? ['🌙', fmtLong(snap.quietRemaining)]
                    : snap.goalAutoStopped ? ['', _('Goal reached')] : ['⏸', t],
            }[snap.phase];
            this._setLabel(label, emoji);
            const done = _('Done today: %d · Skipped: %d').format(snap.todayDone, snap.todaySkipCount);
            this._status.label.set_text(snap.inQuiet ? `${_('Quiet hours, resuming in %s').format(fmtLong(snap.quietRemaining))} · ${done}`
                : snap.overtime ? `${_('Working overtime')} · ${done}` : done);
            this._pauseItem.label.set_text(snap.phase === Phase.PAUSED ? _('Resume') : _('Pause'));
            this._pauseItem.setSensitive(!snap.inQuiet);
            if (snap.inQuiet) this._continueItem.actor.show(); else this._continueItem.actor.hide();
            this._overlay.update(snap);
            // 閒置偵測只在休息階段運作
            if (snap.phase !== this._prevPhase) {
                if (snap.phase === Phase.BREAKING) this._idle.start(); else this._idle.stop();
                this._prevPhase = snap.phase;
            }
        } catch (e) { log(`changed handler failed: ${e}`); }
    }

    on_applet_clicked() { this.menu.toggle(); }

    on_applet_removed_from_panel() {
        this._destroyed = true;
        if (this._conn && this._signalId) { this._conn.signal_unsubscribe(this._signalId); this._signalId = 0; }
        if (this._conn && this._badgeSignalId) { this._conn.signal_unsubscribe(this._badgeSignalId); this._badgeSignalId = 0; }
        if (this._tickId) { GLib.source_remove(this._tickId); this._tickId = 0; }
        if (this._closeIdle) { GLib.source_remove(this._closeIdle); this._closeIdle = 0; }
        if (this._idle) this._idle.stop();
        if (this._overlay) this._overlay.destroy();
        if (this._service) this._service.stop();
    }
}

function main(metadata, orientation, panel_height, instance_id) {
    return new HealthTickApplet(metadata, orientation, panel_height, instance_id);
}
