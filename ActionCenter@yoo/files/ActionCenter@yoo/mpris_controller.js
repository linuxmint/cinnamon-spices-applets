const PopupMenu = imports.ui.popupMenu;
const St = imports.gi.St;
const Clutter = imports.gi.Clutter;
const Gio = imports.gi.Gio;
const GLib = imports.gi.GLib;
const Mainloop = imports.mainloop;
const Util = imports.misc.util;
const Slider = imports.ui.slider;
const Pango = imports.gi.Pango;
const ByteArray = imports.byteArray;
const C = require('./constants');
const { _, MPRIS_CONTENT_WIDTH, CHOOSER_CONTENT_WIDTH, PLAYER_CONTENT_WIDTH } = C;
const { MPRIS_STATE_FILE: STATE_FILE, MPRIS_CMD_FILE: CMD_FILE, CACHE_DIR } = C;
// 本侧"当前版本"期望值：与状态文件里的 v 比对；
// daemon 侧见 scripts/_config.py DAEMON_VERSION（两边随包一起发版）
const EXPECTED_DAEMON_VERSION = 3;

// 开关某 actor 上的单个 style class（动态 active 态用，不碰 inline 布局样式）
function setCls(actor, cls, on) {
    try {
        if (!actor || !actor.has_style_class_name) return;
        if (on) {
            if (!actor.has_style_class_name(cls)) actor.add_style_class_name(cls);
        } else if (actor.has_style_class_name(cls)) {
            actor.remove_style_class_name(cls);
        }
    } catch (e) {}
}

function MprisController(applet) {
    this._applet = applet;
    // 状态来源：daemon 写的 players.json，本模块只读不写 D-Bus；
    // 控制走 CMD_FILE 下发，daemon 侧执行。
    this._players = [];
    this._activeIdx = 0;
    this._pollId = 0;
    this._spawnedAt = 0;
    this._lastListSig = '';
    this._scriptPath = applet._appletMetadata.path + "/scripts/mpris_monitor.py";

    this._chooserBox = null;
    this._chooserBtns = [];
    this._playerWrapper = null;
    this._playerContainer = null;
    this._titleLabel = null;
    this._artistLabel = null;
    this._playBtn = null;
    this._playBtnIcon = null;
    this._seeker = null;
    this._curTimeLabel = null;
    this._totalTimeLabel = null;
    this._coverIcon = null;
    this._lastCoverPath = '';
    this._coverVersion = 0;
}

MprisController.prototype = {
    _isDaemonRunning: function() {
        try {
            // 注意：pidof -x 匹配不上 python 脚本进程，必须用 pgrep -f 匹配完整命令行
            // spawn_command_line_sync 返回 [ok, stdout, stderr, exitStatus]
            // GLib 直接 exec（无 shell 包装），pgrep 不会自匹配
            let r = GLib.spawn_command_line_sync("pgrep -f mpris_monitor.py");
            let out = (r[1] || "").toString().trim();
            return out.length > 0;
        } catch(e) {
            return false;
        }
    },

    // 状态文件两种格式都认：新 {"v":N,"players":[...]} / 旧 [...]（旧版 daemon 残留）。
    // 旧格式视为版本 0，_ensureDaemon 会杀掉重拉一次完成升级。
    _parseState: function(text) {
        let data = JSON.parse(text);
        if (data && !Array.isArray(data) && Array.isArray(data.players)) {
            return { version: data.v || 0, players: data.players };
        }
        if (Array.isArray(data)) return { version: 0, players: data };
        return { version: 0, players: [] };
    },

    // 驻留 daemon 的版本号（0=未知/旧版）：直接读状态文件里的版本戳，
    // 不再依赖单独的 daemon.version 文件（双源合一）。
    _daemonVersion: function() {
        try {
            let file = Gio.File.new_for_path(STATE_FILE);
            if (!file.query_exists(null)) return 0;
            let [ok, content] = file.load_contents(null);
            if (!ok || !content) return 0;
            return this._parseState(ByteArray.toString(content)).version;
        } catch(e) {
            return 0;
        }
    },

    _ensureDaemon: function() {
        try {
            let running = this._isDaemonRunning();
            let outdated = running && this._daemonVersion() !== EXPECTED_DAEMON_VERSION;
            // 刚 spawn 的宽限期内不按"旧版本"杀：daemon 启动时会对每个现存播放器
            // 做最多 3×3s 的 D-Bus 同步调用，首个 v2 状态文件可能几秒后才落盘，
            // 这期间读到的还是上一代的文件 → 误判 → 把刚拉起的新 daemon 杀掉再重拉，
            // 反复循环（最多 5 次后彻底放弃播放器功能）。
            let inGrace = this._spawnedAt
                && (GLib.get_monotonic_time() - this._spawnedAt) < 15 * 1000 * 1000;
            if (running && outdated && !inGrace) {
                global.log("QS daemon: outdated, restarting");
                try {
                    GLib.spawn_command_line_sync(
                        'pkill -f -u ' + GLib.get_user_name() + ' mpris_monitor.py');
                } catch(e) {}
                running = false;
                outdated = false;
            }
            if (running && outdated) {
                // 宽限期内：先不动它，等这轮查完下轮再判
                return;
            }
            if (!running) {
                this._daemonFailCount = 0;
                this._daemonGiveUp = false;
                this._spawnedAt = GLib.get_monotonic_time();
                Util.spawn(['python3', this._scriptPath]);
                global.log("QS daemon: spawned");
            }
        } catch(e) {
            global.logError("QS daemon start: " + e);
        }
    },

    // daemon 起不来（缺 python3-dbus 等）时别无限重拉：5 次停手并只打一次 log，
    // 下次 applet 重载再试。成功一次就清零。
    _noteDaemonSpawned: function() {
        this._daemonFailCount = (this._daemonFailCount || 0) + 1;
        if (this._daemonFailCount >= 5 && !this._daemonGiveUp) {
            this._daemonGiveUp = true;
            global.logError("QS daemon: failed 5 times, giving up until reload");
        }
        return !this._daemonGiveUp;
    },

    init: function() {
        // 重开（如设置里重新启用）必须清失败计数，否则之前给过 up 就永不再拉 daemon
        this._daemonFailCount = 0;
        this._daemonGiveUp = false;
        this._ensureDaemon();

        // 状态文件监视（inotify）：daemon 一写就 _poll，30 秒轮询只当兜底
        try { this._watchStateFile(); } catch (e) {
            global.logError("QS mpris watch: " + e.message);
        }
        this._pollId = Mainloop.timeout_add(30000, () => {
            this._poll();
            return true;
        });
        this._poll();
    },

    _watchStateFile: function() {
        if (this._stateMonitor) return;
        let self = this;
        let file = Gio.File.new_for_path(STATE_FILE);
        // 文件尚不存在时监视依然有效，daemon 首次写入会触发 CREATED
        this._stateMonitor = file.monitor_file(Gio.FileMonitorFlags.NONE, null);
        this._stateMonitorId = this._stateMonitor.connect('changed',
            function(m, f, other, event) {
                if (event === Gio.FileMonitorEvent.CHANGED ||
                    event === Gio.FileMonitorEvent.CREATED ||
                    event === Gio.FileMonitorEvent.CHANGES_DONE_HINT) {
                    let now = GLib.get_monotonic_time();
                    if (now - (self._lastFilePoll || 0) < 400000) return;
                    self._lastFilePoll = now;
                    try { self._poll(); } catch (e) {
                        global.logError("QS mpris filepoll: " + e.message);
                    }
                }
            });
    },

    _poll: function() {
        try {
            let file = Gio.File.new_for_path(STATE_FILE);
            if (!file.query_exists(null)) {
                if (this._noteDaemonSpawned()) this._ensureDaemon();
                return;
            }
            // 状态文件过期 → 先尝试拉起 daemon；UI 清空要连续两次过期才执行，
            // 否则浏览器忙导致 daemon 一次写超时（写间隔抖一下超 6 秒），
            // 播放器就会"消失一下又回来"地闪。阈值 12 秒容下两次心跳。
            // 之前是 6 秒一次就清，播视频时必闪。
            try {
                let info = file.query_info('time::modified', Gio.FileQueryInfoFlags.NONE, null);
                let mtime = info.get_modification_date_time().to_unix();
                let now = GLib.get_real_time() / 1000000;
                if (now - mtime > 12) {
                    if (this._noteDaemonSpawned()) this._ensureDaemon();
                    this._staleWipes = (this._staleWipes || 0) + 1;
                    if (this._staleWipes >= 2 && this._players.length !== 0) {
                        this._players = [];
                        this._lastListSig = '';
                        this.updateUI();
                    }
                    return;
                }
                this._staleWipes = 0;
            } catch(e) {}
            let [ok, content] = file.load_contents(null);
            if (!ok || !content) return;
            let text = ByteArray.toString(content);
            let players = this._parseState(text).players;
            // 文件新鲜 = daemon 活着，失败计数清零
            this._daemonFailCount = 0;
            this._daemonGiveUp = false;

            let listSig = players.map(function(p) { return p.owner + '|' + p.identity; }).join('\n');
            if (listSig !== this._lastListSig) {
                // 防抖：切歌瞬间播放器可能短暂掉线/重注册，立即重建会导致 UI 来回跳
                // 等 1.5s 后重读文件，信号稳定了才真正重建
                this._pendingSig = listSig;
                this._pendingRearms = this._pendingRearms || 0;
                if (!this._listChangeTimer) {
                    this._pendingRearms = 0;
                    let self = this;
                    this._listChangeTimer = Mainloop.timeout_add(1500, function() {
                        self._listChangeTimer = 0;
                        self._commitPendingList();
                        return false;
                    });
                }
                // 防抖期间仍用旧列表做原地更新，避免画面冻结
                this._updateInPlace();
                return;
            }
            // 列表稳定：清掉未触发的防抖状态
            this._pendingSig = null;
            this._pendingRearms = 0;

            this._players = players;
            this._updateInPlace();
        } catch(e) {
            global.logError("QS _poll: " + e);
        }
    },

    _commitPendingList: function() {
        try {
            let file = Gio.File.new_for_path(STATE_FILE);
            if (!file.query_exists(null)) return;
            let [ok, content] = file.load_contents(null);
            if (!ok || !content) return;
            let players = this._parseState(ByteArray.toString(content)).players;
            let listSig = players.map(function(p) { return p.owner + '|' + p.identity; }).join('\n');
            if (listSig !== this._pendingSig && this._pendingRearms < 4) {
                // 仍在抖动：用最新信号重新防抖（最多延长 4 次，避免无限拖延）
                this._pendingRearms++;
                this._pendingSig = listSig;
                let self = this;
                this._listChangeTimer = Mainloop.timeout_add(1500, function() {
                    self._listChangeTimer = 0;
                    self._commitPendingList();
                    return false;
                });
                return;
            }
            this._pendingSig = null;
            this._pendingRearms = 0;
            if (listSig === this._lastListSig) return; // 抖完又回来了，无需重建
            this._lastListSig = listSig;
            this._players = players;
            if (this._activeIdx >= this._players.length) {
                this._activeIdx = Math.max(0, this._players.length - 1);
            }
            this.updateUI();
        } catch(e) {
            global.logError("QS _commitPendingList: " + e);
        }
    },

    _updateInPlace: function() {
        let p = this._players[this._activeIdx];
        if (!p) return;

        if (this._titleLabel) this._titleLabel.set_text(p.title || _("No media"));
        if (this._artistLabel) this._artistLabel.set_text(p.artist || "");

        if (this._playBtnIcon) {
            let icon = p.status === 'Playing' ? 'media-playback-pause-symbolic' : 'media-playback-start-symbolic';
            this._playBtnIcon.set_icon_name(icon);
        }

        if (this._seeker && p.length > 0 && !this._seeker._userDrag) {
            try { this._seeker.setValue(p.position / p.length); } catch(e) {}
        }

        if (this._curTimeLabel) this._curTimeLabel.set_text(this._formatTime(p.position));
        if (this._totalTimeLabel) this._totalTimeLabel.set_text(this._formatTime(p.length));

        if (this._coverBin && p.coverPath && p.coverPath !== this._lastCoverPath) {
            this._lastCoverPath = p.coverPath;
            this._refreshCover(p.coverPath);
        }

        this._updateChooserActive();
    },

    _refreshCover: function(path) {
        if (!this._coverBin) return;
        if (path && GLib.file_test(path, GLib.FileTest.EXISTS)) {
            try {
                let cache = St.TextureCache.get_default();
                this._coverVersion = (this._coverVersion || 0) + 1;
                let myVersion = this._coverVersion;
                let self = this;
                cache.load_image_from_file_async(path, 70, 70, function(c, handle, actor) {
                    if (myVersion !== self._coverVersion) return;
                    if (!self._coverBin) return;
                    let children = self._coverBin.get_children();
                    for (let i = 0; i < children.length; i++) {
                        try { self._coverBin.remove_actor(children[i]); } catch (e2) {}
                    }
                    if (actor) {
                        actor.set_size(70, 70);
                        self._coverBin.add_actor(actor);
                    } else if (self._coverIcon && !self._coverIcon.get_parent()) {
                        // 加载失败：兜底放回通用图标，别留空洞
                        self._coverBin.add_actor(self._coverIcon);
                    }
                });
            } catch(e) {}
        } else {
            let children = this._coverBin.get_children();
            for (let i = 0; i < children.length; i++) {
                this._coverBin.remove_actor(children[i]);
            }
            this._coverBin.add_actor(this._coverIcon);
        }
    },

    _buildChooserBox: function() {
        let w = CHOOSER_CONTENT_WIDTH;
        this._chooserBox = new St.BoxLayout({
            vertical: true,
            style: 'margin: 2px 6px; width: ' + w + 'px; max-width: ' + w + 'px;'
        });
        this._optionsBox = null;
        this._expanded = false;
        this._chooserBtns = [];
        return this._chooserBox;
    },

    _collapseChooser: function() {
        if (this._expanded && this._optionsBox) {
            this._expanded = false;
            this._optionsBox.hide();
            if (this._arrowIcon) this._arrowIcon.set_icon_name('pan-down-symbolic');
        }
    },

    _refreshChooser: function() {
        if (!this._chooserBox) return;
        this._chooserBox.destroy_all_children();
        this._chooserBtns = [];
        this._optionsBox = null;

        if (this._players.length <= 1) {
            this._chooserBox.hide();
            return;
        }
        this._chooserBox.show();

        let activePlayer = this._players[this._activeIdx];
        let cw = CHOOSER_CONTENT_WIDTH;

        this._headerRow = new St.BoxLayout({
            vertical: false,
            style: 'spacing: 6px; padding: 8px 12px; border-radius: 10px; width: ' + cw + 'px; max-width: ' + cw + 'px;'
        });
        this._headerRow.add_style_class_name('ac-box2');

        this._headerLabel = new St.Label({
            text: activePlayer ? activePlayer.name : '',
            style: 'font-size: 13px; font-weight: bold;',
            style_class: 'ac-text',
            x_align: Clutter.ActorAlign.START,
            x_expand: true
        });
        this._headerRow.add_child(this._headerLabel);

        this._arrowIcon = new St.Icon({
            icon_name: 'pan-down-symbolic',
            icon_size: 14,
            style_class: 'ac-subtle'
        });
        this._headerRow.add_child(this._arrowIcon);

        let headerBtn = new St.Button({ reactive: true, x_expand: true });
        headerBtn.set_child(this._headerRow);
        let self = this;
        headerBtn.connect('clicked', function() {
            self._expanded = !self._expanded;
            if (self._expanded) {
                self._applet._startIgnoreClose();
                if (self._applet._powerMenuVisible && self._applet._powerSection) {
                    self._applet._powerMenuVisible = false;
                    self._applet._powerSection.actor.hide();
                }
                if (self._applet._brightnessVisible && self._applet._brightnessSection) {
                    self._applet._brightnessVisible = false;
                    self._applet._brightnessSection.actor.hide();
                }
                if (self._applet._topBtns) self._applet._topBtns.hideOtherSubmenus('chooser');
                self._applet._animateSubmenu(self._optionsBox, true);
                self._arrowIcon.set_icon_name('pan-up-symbolic');
            } else {
                self._applet._animateSubmenu(self._optionsBox, false);
                self._arrowIcon.set_icon_name('pan-down-symbolic');
            }
        });
        this._chooserBox.add_child(headerBtn);

        this._optionsBox = new St.BoxLayout({
            vertical: true,
            style: 'spacing: 2px; margin-top: 4px; padding: 4px; border-radius: 10px;'
        });
        this._optionsBox.add_style_class_name('ac-box');

        for (let i = 0; i < this._players.length; i++) {
            let p = this._players[i];
            let active = (i === this._activeIdx);

            let row = new St.BoxLayout({
                vertical: false,
                style: 'spacing: 6px; padding: 6px 12px; border-radius: 8px; width: ' + cw + 'px; max-width: ' + cw + 'px;'
            });
            if (active) row.add_style_class_name('ac-opt-active');

            let dot = new St.Icon({
                icon_name: active ? 'radio-button-checked-symbolic' : 'radio-button-unchecked-symbolic',
                icon_size: 14,
                style_class: active ? 'ac-dot-active' : 'ac-faint'
            });
            row.add_child(dot);

            let statusIcon = p.status === 'Playing' ? ' \u25b6' : '';
            let lbl = new St.Label({
                text: p.name + statusIcon,
                style: 'font-size: 13px;',
                style_class: active ? 'ac-text' : 'ac-subtle',
                x_align: Clutter.ActorAlign.START
            });
            row.add_child(lbl);

            let btn = new St.Button({ reactive: true, x_expand: true,
                style: 'padding: 0; border-width: 0; width: ' + cw + 'px; max-width: ' + cw + 'px;' });
            btn.set_child(row);
            let idx = i;
            btn.connect('clicked', function() {
                self._activeIdx = idx;
                self._rebuildPlayerOnly();
                self._updateChooserActive();
            });

            this._optionsBox.add_child(btn);
            this._chooserBtns.push({ btn: btn, dot: dot, label: lbl });
        }

        this._chooserBox.add_child(this._optionsBox);
        this._optionsBox.hide();
        this._expanded = false;
        this._arrowIcon.set_icon_name('pan-down-symbolic');
    },

    _updateChooserActive: function() {
        if (this._headerLabel && this._players[this._activeIdx]) {
            this._headerLabel.set_text(this._players[this._activeIdx].name);
        }
        for (let i = 0; i < this._chooserBtns.length; i++) {
            let b = this._chooserBtns[i];
            let active = (i === this._activeIdx);
            b.dot.set_icon_name(active ? 'radio-button-checked-symbolic' : 'radio-button-unchecked-symbolic');
            setCls(b.dot, 'ac-dot-active', active);
            setCls(b.dot, 'ac-faint', !active);
            let p = this._players[i];
            let statusIcon = p && p.status === 'Playing' ? ' \u25b6' : '';
            b.label.set_text((p ? p.name : '') + statusIcon);
            setCls(b.label, 'ac-text', active);
            setCls(b.label, 'ac-subtle', !active);
            setCls(b.btn.get_child(), 'ac-opt-active', active);
        }
    },

    _buildPlayerActor: function() {
        let player = this._players[this._activeIdx];
        if (!player) return null;

        this._playerContainer = new St.BoxLayout({
            vertical: true,
            style: 'padding: 8px; margin: 2px 6px; border-radius: 12px; width: ' + PLAYER_CONTENT_WIDTH + 'px; max-width: ' + PLAYER_CONTENT_WIDTH + 'px;'
        });
        this._playerContainer.add_style_class_name('ac-player');

        let topRow = new St.BoxLayout({ vertical: false, style: 'spacing: 10px;' });

        this._coverBin = new St.Bin({
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
            style: 'width: 70px; height: 70px;'
        });
        this._coverBin.add_style_class_name('ac-cover');
        this._coverIcon = new St.Icon({ icon_name: 'audio-x-generic-symbolic', icon_size: 40, style_class: 'ac-faint' });
        this._coverBin.add_actor(this._coverIcon);
        this._lastCoverPath = player.coverPath || '';
        if (player.coverPath && player.coverPath.length > 0) {
            try {
                if (GLib.file_test(player.coverPath, GLib.FileTest.EXISTS)) {
                    let cache = St.TextureCache.get_default();
                    this._coverVersion = (this._coverVersion || 0) + 1;
                    let myVersion = this._coverVersion;
                    let self = this;
                    cache.load_image_from_file_async(player.coverPath, 70, 70, function(c, handle, actor) {
                        if (myVersion !== self._coverVersion) return;
                        if (actor && self._coverBin) {
                            try {
                                if (self._coverIcon.get_parent()) {
                                    self._coverBin.remove_actor(self._coverIcon);
                                }
                            } catch (e2) {}
                            actor.set_size(70, 70);
                            self._coverBin.add_actor(actor);
                        }
                    });
                }
            } catch(e) {}
        }
        topRow.add_child(this._coverBin);

        // 信息区：填满封面右侧所有剩余宽度，歌名能多长显示多长
        let infoBox = new St.BoxLayout({ vertical: true, style: 'spacing: 4px;', x_expand: true });

        this._titleLabel = new St.Label({
            text: player.title || _("No media"),
            style: 'font-size: 14px; font-weight: bold;',
            style_class: 'ac-text',
            x_align: Clutter.ActorAlign.START,
            x_expand: true
        });
        this._titleLabel.clutter_text.set_ellipsize(Pango.EllipsizeMode.END);
        this._titleLabel.clutter_text.set_line_wrap(false);
        infoBox.add_child(this._titleLabel);

        this._artistLabel = new St.Label({
            text: player.artist || "",
            style: 'font-size: 12px;',
            style_class: 'ac-subtle',
            x_align: Clutter.ActorAlign.START,
            x_expand: true
        });
        this._artistLabel.clutter_text.set_ellipsize(Pango.EllipsizeMode.END);
        infoBox.add_child(this._artistLabel);

        let ctrlRow = new St.BoxLayout({ vertical: false, style: 'spacing: 6px; margin-top: 6px;' });
        let btnStyle = 'padding: 4px 6px; border-radius: 6px;';

        let btnPrev = new St.Button({ reactive: true, style: btnStyle, style_class: 'ac-btn' });
        btnPrev.set_child(new St.Icon({ icon_name: 'media-skip-backward-symbolic', icon_size: 16, style_class: 'ac-icon' }));
        let self = this;
        btnPrev.connect('clicked', function() { self._sendCommand('prev', player.owner); });
        ctrlRow.add_child(btnPrev);

        let iconName = player.status === 'Playing' ? 'media-playback-pause-symbolic' : 'media-playback-start-symbolic';
        this._playBtn = new St.Button({ reactive: true, style: btnStyle, style_class: 'ac-btn' });
        this._playBtnIcon = new St.Icon({ icon_name: iconName, icon_size: 16, style_class: 'ac-icon' });
        this._playBtn.set_child(this._playBtnIcon);
        this._playBtn.connect('clicked', function() { self._sendCommand('play-pause', player.owner); });
        ctrlRow.add_child(this._playBtn);

        let btnNext = new St.Button({ reactive: true, style: btnStyle, style_class: 'ac-btn' });
        btnNext.set_child(new St.Icon({ icon_name: 'media-skip-forward-symbolic', icon_size: 16, style_class: 'ac-icon' }));
        btnNext.connect('clicked', function() { self._sendCommand('next', player.owner); });
        ctrlRow.add_child(btnNext);

        infoBox.add_child(ctrlRow);
        topRow.add_child(infoBox);
        this._playerContainer.add_child(topRow);

        if (player.length > 0) {
            this._seeker = new Slider.Slider(0);
            this._seeker.actor.style = 'min-width: ' + PLAYER_CONTENT_WIDTH + 'px; max-width: ' + PLAYER_CONTENT_WIDTH + 'px; height: 4px; margin-top: 8px;';
            this._seeker.setValue(player.position / player.length);
            this._seeker._userDrag = false;
            this._seeker._userDragTimer = 0;
            this._seeker.connect('value-changed', function(s, value) {
                s._userDrag = true;
                if (s._userDragTimer) Mainloop.source_remove(s._userDragTimer);
                let offset = Math.floor(value * player.length);
                self._sendCommand('set-position', player.owner, offset);
                if (self._curTimeLabel) self._curTimeLabel.set_text(self._formatTime(offset));
                s._userDragTimer = Mainloop.timeout_add(800, function() {
                    s._userDragTimer = 0;
                    s._userDrag = false;
                    return false;
                });
            });

            let timeBox = new St.BoxLayout({ vertical: false, style: 'spacing: 4px; margin-top: 2px;' });
            this._curTimeLabel = new St.Label({ text: this._formatTime(player.position), style: 'font-size: 11px;', style_class: 'ac-faint' });
            this._totalTimeLabel = new St.Label({ text: this._formatTime(player.length), style: 'font-size: 11px;', style_class: 'ac-faint' });
            timeBox.add_child(this._curTimeLabel);
            timeBox.add_child(new St.Widget({ x_expand: true }));
            timeBox.add_child(this._totalTimeLabel);
            this._playerContainer.add_child(this._seeker.actor);
            this._applet._markSliderFallback(this._seeker);
            this._playerContainer.add_child(timeBox);
        }

        return this._playerContainer;
    },

    updateUI: function() {
        // 纵深防御：show-player 关闭时不画播放器 UI（daemon 由 applet 侧管）
        try {
            let st = this._applet._settings;
            if (st && !st.getValue('show-player')) {
                let had = this._playerWrapper || this._chooserWrapper;
                if (!had) return;
            }
        } catch (e) {}
        if (this._playerWrapper) {
            try {
                let pw = this._playerWrapper;
                if (pw.actor.get_parent()) pw.actor.get_parent().remove_child(pw.actor);
                pw.destroy();
            } catch(e) {}
            this._playerWrapper = null;
        }

        if (this._chooserWrapper) {
            try {
                let cw = this._chooserWrapper;
                if (cw.actor.get_parent()) cw.actor.get_parent().remove_child(cw.actor);
                cw.destroy();
            } catch(e) {}
            this._chooserWrapper = null;
        }
        this._chooserBox = null;

        if (this._players.length === 0) return;

        if (this._players.length > 1) {
            let chooserBox = this._buildChooserBox();
            this._refreshChooser();
            let chooserWrapper = new PopupMenu.PopupBaseMenuItem({ reactive: false });
            chooserWrapper.addActor(chooserBox, { span: -1 });
            this._applet._menuOrder.insertOrdered('chooser', chooserWrapper);
            this._chooserWrapper = chooserWrapper;
        }

        let actor = this._buildPlayerActor();
        if (actor) {
            this._playerWrapper = new PopupMenu.PopupBaseMenuItem({ reactive: false });
            this._playerWrapper.addActor(actor, { span: -1 });
            actor.show();
            this._applet._menuOrder.insertOrdered('player', this._playerWrapper);
        }
    },

    _rebuildPlayerOnly: function() {
        if (this._playerWrapper) {
            try {
                if (this._playerWrapper.actor.get_parent())
                    this._playerWrapper.actor.get_parent().remove_child(this._playerWrapper.actor);
                this._playerWrapper.destroy();
            } catch(e) {}
            // 立即置空：销毁到新 wrapper 赋值之间引用悬空，
            // 期间任何 posForKey/锚点计算读到已销毁实例会误判
            this._playerWrapper = null;
        }

        let actor = this._buildPlayerActor();
        if (actor) {
            this._playerWrapper = new PopupMenu.PopupBaseMenuItem({ reactive: false });
            this._playerWrapper.addActor(actor, { span: -1 });
            actor.show();
            // 定点回插：切歌/自动跟随只重建播放器本体，关机二级之后、音量之前，位置不动
            if (this._applet._menuOrder) this._applet._menuOrder.insertOrdered('player', this._playerWrapper);
            else this._applet.menu.addMenuItem(this._playerWrapper);
        }
    },

    _sendCommand: function(action, owner, offset) {
        try {
            let cmd = { action: action, owner: owner };
            if (offset !== undefined) cmd.offset = offset;
            let file = Gio.File.new_for_path(CMD_FILE);
            file.replace_contents(JSON.stringify(cmd), null, false, Gio.FileCreateFlags.REPLACE_DESTINATION, null);
        } catch(e) {}
    },

    _formatTime: function(us) {
        let sec = Math.floor((us || 0) / 1000000);
        let m = Math.floor(sec / 60);
        let s = sec % 60;
        return "%d:%02d".format(m, s);
    },

    destroy: function() {
        if (this._pollId) Mainloop.source_remove(this._pollId);
        if (this._listChangeTimer) Mainloop.source_remove(this._listChangeTimer);
        this._pollId = 0;
        this._listChangeTimer = 0;
        if (this._stateMonitor) {
            try { this._stateMonitor.cancel(); } catch(e) {}
            this._stateMonitor = null;
            this._stateMonitorId = 0;
        }
        try {
            // spawn_command_line_async 只收单个命令字符串；用户名来自系统非外部输入，无注入面
            GLib.spawn_command_line_async(
                'pkill -f -u ' + GLib.get_user_name() + ' mpris_monitor.py');
        } catch(e) {}
    }
};
module.exports = MprisController;
