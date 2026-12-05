// 资源概览版块：CPU / 内存 / 磁盘 / 网络速率。
// 只在菜单打开时轮询（2s/CPU·RAM·Net，30s/Disk），关菜单停定时器。
// CPU/RAM/Net 数据源：/proc 同步读（procfs 虚拟文件，几乎零开销）。
// 磁盘：Gio.File.query_filesystem_info（纯 GIO，无子进程，LVM 也稳）。

const St = imports.gi.St;
const Clutter = imports.gi.Clutter;
const GLib = imports.gi.GLib;
const Gio = imports.gi.Gio;
const Pango = imports.gi.Pango;
const Mainloop = imports.mainloop;
const ByteArray = imports.byteArray;
const PopupMenu = imports.ui.popupMenu;
const C = require('./constants');
const { _, MENU_CONTENT_WIDTH, RES_BAR_WIDTH, RES_PCT_WIDTH, RES_FRAC_WIDTH } = C;

function ResourceMonitor(applet) {
    this._applet = applet;
    this._timerId = 0;
    this._diskTimerId = 0;
    this._menuOpenId = 0;
    this._prevCpu = null;
    this._prevNet = null;
    this._gpuBackend = null;      // 会话内只探一次，null = 无可用 GPU
    this._gpuProbing = false;    // 防并发（异步回调还没回来又 tick）
}

ResourceMonitor.prototype = {
    __proto__: null,

    build: function() {
        let applet = this._applet;
        let self = this;

        let outer = new St.BoxLayout({
            vertical: true,
            style: 'spacing: 4px; padding: 6px 12px 4px 12px;'
        });
        outer.set_width(MENU_CONTENT_WIDTH);
        outer.add_style_class_name('ac-box');

        // 标题行：Resources 文字 + 弹性空白 + 右侧独立"窗口"小按钮
        // 按钮样式参照顶栏 quick-settings-icon-button，缩至 22×22 适配版块密度
        // hover/active 全由 CSS 类驱动，JS 只挂 button-release-event（不挂 clicked——
        // PopupMenuItem 基类会吞掉子元素的 button-release-event，导致 clicked 永远收不到）
        let header = new St.BoxLayout({
            vertical: false,
            style: 'spacing: 6px; margin-bottom: 4px;'
        });
        let headerLabel = new St.Label({
            text: _("Resources"),
            style_class: 'ac-text',
            x_align: Clutter.ActorAlign.START
        });
        header.add_child(headerLabel);
        let headerSpacer = new St.Label({ text: '', x_expand: true });
        header.add_child(headerSpacer);

        // 右侧独立 St.Button（quick-settings-icon-button + 缩小版 ac-res-detail-btn）
        let detailBtn = new St.Button({
            style_class: 'quick-settings-icon-button ac-res-detail-btn',
            reactive: true, can_focus: true
        });
        detailBtn.set_child(new St.Icon({
            icon_name: 'window-new-symbolic',
            icon_size: 12, style_class: 'ac-icon'
        }));
        // 和 top_buttons 顶栏按钮完全同模式：connect('clicked', cb)
        // （虽然在 PopupBaseMenuItem 里，但顶栏按钮也是这种组合且能正常工作）
        detailBtn.connect('clicked', function() {
            try { self._applet._openResourceWindow(); } catch (e) {}
        });
        header.add_child(detailBtn);
        outer.add_child(header);

        // CPU 行（computer-symbolic 三主题全覆盖，语义代表"主机/系统"）
        this._cpuRow = this._makeMetricRow(
            _("CPU"), 'computer-symbolic'
        );
        this._cpuFill = this._cpuRow.fill;
        this._cpuPct = this._cpuRow.pct;
        outer.add_child(this._cpuRow.row);

        // 内存行（auth-sim 用户指定，Papirus+Adwaita 有）
        this._memRow = this._makeMetricRow(
            _("RAM"), 'auth-sim-symbolic', { frac: true }
        );
        this._memFill = this._memRow.fill;
        this._memPct = this._memRow.pct;
        this._memFrac = this._memRow.frac;
        outer.add_child(this._memRow.row);

        // 磁盘行（drive-harddisk-solidstate 用户指定，Papirus+Adwaita 有）
        this._diskRow = this._makeMetricRow(
            _("Disk"), 'drive-harddisk-solidstate-symbolic', { frac: true }
        );
        this._diskFill = this._diskRow.fill;
        this._diskPct = this._diskRow.pct;
        this._diskFrac = this._diskRow.frac;
        outer.add_child(this._diskRow.row);

        // GPU 行（同步探测后端，会话内只探一次；media-optical-symbolic 三主题全覆盖，
        // 光驱/光盘形态，和 CPU 的 computer-symbolic（显示器+键盘）视觉明确区分）
        this._gpuBackend = this._probeGpuBackend();
        if (this._gpuBackend) {
            this._gpuRow = this._makeMetricRow(
                _("GPU"), 'media-optical-symbolic', { frac: true }
            );
            this._gpuFill = this._gpuRow.fill;
            this._gpuPct = this._gpuRow.pct;
            this._gpuFrac = this._gpuRow.frac;
            outer.add_child(this._gpuRow.row);
        }

        // 网络行（特殊：无进度条，结构同 UP 行 —— colA 固定 + 剩余空间全给数据）
        this._netRowBox = new St.BoxLayout({
            vertical: false,
            style: 'spacing: 8px;'
        });
        let netIcon = new St.Icon({
            icon_name: 'network-workgroup-symbolic',
            icon_size: 14,
            style_class: 'ac-icon'
        });
        this._netRowBox.add_child(netIcon);
        let netLabel = new St.Label({
            text: _("NET"), style_class: 'ac-subtle'
        });
        netLabel.set_width(42);
        this._netRowBox.add_child(netLabel);
        // 数据盒：x_expand 吃掉所有剩余空间（和 UP 行完全同构）
        let netDataBox = new St.BoxLayout({
            vertical: false,
            x_expand: true,
            style: 'spacing: 8px;'
        });
        this._netUp = new St.Label({ text: '↑ —', style_class: 'ac-faint' });
        this._netDown = new St.Label({ text: '↓ —', style_class: 'ac-faint' });
        netDataBox.add_child(this._netUp);
        netDataBox.add_child(this._netDown);
        this._netRowBox.add_child(netDataBox);
        outer.add_child(this._netRowBox);

        // --- 分隔线 + UP 开机计时行 ---
        this._sep = new St.BoxLayout({
            vertical: false,
            style: 'height: 1px; margin: 6px 0 4px 0;'
        });
        this._sep.add_style_class_name('ac-sep');
        outer.add_child(this._sep);

        this._upRowBox = new St.BoxLayout({
            vertical: false,
            style: 'spacing: 8px;'
        });
        let upIcon = new St.Icon({
            icon_name: 'preferences-system-time-symbolic',
            icon_size: 14,
            style_class: 'ac-icon'
        });
        this._upRowBox.add_child(upIcon);
        let upLabel = new St.Label({
            text: _("UP"), style_class: 'ac-subtle'
        });
        upLabel.set_width(42);
        this._upRowBox.add_child(upLabel);
        // 主文本跨 colB+colC 区域（弹性扩展）：运行时长 + 开机时刻
        this._upLabel = new St.Label({
            text: '—', style_class: 'ac-faint',
            x_expand: true
        });
        this._upRowBox.add_child(this._upLabel);
        outer.add_child(this._upRowBox);

        // —— 按设置显隐（usage 四行 / uptime 行独立开关）——
        this._applySubVisibility();

        // 包成 PopupBaseMenuItem，reactive:false 因为只是显示数据
        this._menuItem = new PopupMenu.PopupBaseMenuItem({ reactive: false });
        this._menuItem.addActor(outer, { span: -1, expand: true });

        // 插入菜单：用新的 'resource' 组（menu_order 里加）
        try {
            if (applet._menuOrder) {
                applet._menuOrder.insertOrdered('resource', this._menuItem);
            } else {
                applet.menu.addMenuItem(this._menuItem);
            }
        } catch (e) {
            global.logError("QS resMon insert: " + e.message);
        }

        // 菜单 open/close 启停轮询（避免菜单关着白跑定时器）
        try {
            this._menuOpenId = applet.menu.connect('open-state-changed', function(m, open) {
                if (open) self._startPolling();
                else self._stopPolling();
            });
        } catch (e) {}
    },

    // —— UI 构建辅助：三列表格对齐 ——
    // colA 图标 + 标签（固定总宽）| colB 进度条（弹性）| colC 百分比 + 分数（固定宽）
    _makeMetricRow: function(labelText, iconName, opts) {
        opts = opts || {};
        let row = new St.BoxLayout({
            vertical: false,
            style: 'spacing: 8px;'
        });

        // colA：图标 + 固定宽标签（让所有行的标签起始位置对齐）
        let icon = new St.Icon({
            icon_name: iconName, icon_size: 14,
            style_class: 'ac-icon'
        });
        row.add_child(icon);
        let label = new St.Label({
            text: labelText, style_class: 'ac-subtle'
        });
        label.set_width(42);
        row.add_child(label);

        // colB：进度条 track + fill（固定宽，不挤不撑；clip 防 fill 溢出遮右侧文本）
        let track = new St.BoxLayout({
            vertical: false,
            clip_to_allocation: true,
            style: 'width: ' + RES_BAR_WIDTH + 'px; height: 6px; border-radius: 3px;'
        });
        track.add_style_class_name('ac-res-bar-track');
        let fill = new St.BoxLayout({
            vertical: false,
            style: 'width: 0px; height: 6px; border-radius: 3px;'
        });
        fill.add_style_class_name('ac-res-bar-fill');
        track.add_child(fill);
        row.add_child(track);

        // colC：百分比（固定 RES_PCT_WIDTH，宽字体机器上 " 100%" 也不出省略号）
        // + 分数（固定 RES_FRAC_WIDTH，可选）。两列都禁省略号——宁可溢出不可截断，
        // 列宽已按最长内容留足
        let pct = new St.Label({ text: ' —', style_class: 'ac-text' });
        pct.set_width(RES_PCT_WIDTH);
        try { pct.clutter_text.ellipsize = Pango.EllipsizeMode.NONE; } catch (e) {}
        row.add_child(pct);

        let frac = null;
        if (opts.frac) {
            frac = new St.Label({ text: '', style_class: 'ac-faint' });
            frac.set_width(RES_FRAC_WIDTH);
            try { frac.clutter_text.ellipsize = Pango.EllipsizeMode.NONE; } catch (e) {}
            row.add_child(frac);
        }

        return { row: row, fill: fill, pct: pct, frac: frac };
    },

    // —— 轮询启停 ——
    _startPolling: function() {
        let self = this;
        this._stopPolling();
        // 首次采样：只记 baseline，不出百分比（delta 需要两次）
        this._prevCpu = this._readCpu();
        this._prevNet = this._readNet();
        this._prevNetTime = GLib.get_monotonic_time();
        this._tickMem();          // 内存不需要 delta，直接能刷
        this._tickDisk();         // 磁盘也直接能刷
        // 开机时刻：读 /proc/uptime → bootEpoch，只算一次常驻内存
        let [ok, data] = GLib.file_get_contents('/proc/uptime');
        if (ok && data) {
            let upSec = parseFloat(ByteArray.toString(data).split(' ')[0]);
            this._bootEpoch = GLib.get_real_time() / 1000000 - upSec;
        } else {
            this._bootEpoch = 0;
        }
        this._tickUp();           // 立刻刷一次，不等 1s 定时器
        // 每秒 tick：UP 开机计时（需要秒级精度）
        this._upTimerId = Mainloop.timeout_add(1000, function() {
            try { self._tickUp(); } catch (e) {}
            return true;
        });
        // 2 秒 tick：CPU + 内存 + 网络
        this._timerId = Mainloop.timeout_add(2000, function() {
            try { self._tick(); } catch (e) {}
            return true;
        });
        // 30 秒 tick：磁盘（df 虽快，但磁盘空间变化慢，没必要高频）
        this._diskTimerId = Mainloop.timeout_add(30000, function() {
            try { self._tickDisk(); } catch (e) {}
            return true;
        });
    },

    _stopPolling: function() {
        if (this._upTimerId) { Mainloop.source_remove(this._upTimerId); this._upTimerId = 0; }
        if (this._timerId) { Mainloop.source_remove(this._timerId); this._timerId = 0; }
        if (this._diskTimerId) { Mainloop.source_remove(this._diskTimerId); this._diskTimerId = 0; }
    },

    // —— 每 2s tick：CPU + 内存 + 网络 ——
    _tick: function() {
        // CPU
        let cur = this._readCpu();
        if (cur && this._prevCpu) {
            let td = cur.total - this._prevCpu.total;
            let id = cur.idle - this._prevCpu.idle;
            if (td > 0) {
                let pct = Math.round((1 - id / td) * 100);
                this._updateBar(this._cpuFill, pct);
                this._cpuPct.set_text(' ' + pct + '%');
            }
        }
        this._prevCpu = cur;

        // 内存（每次都刷，无 delta 依赖）
        this._tickMem();

        // 网络速率
        let curNet = this._readNet();
        let now = GLib.get_monotonic_time();
        if (curNet && this._prevNet) {
            let elapsedMs = (now - this._prevNetTime) / 1000;
            if (elapsedMs > 0) {
                let upKBs = (curNet.tx - this._prevNet.tx) / elapsedMs * 1000 / 1024;
                let dnKBs = (curNet.rx - this._prevNet.rx) / elapsedMs * 1000 / 1024;
                this._netUp.set_text('↑ ' + this._fmtRate(upKBs));
                this._netDown.set_text('↓ ' + this._fmtRate(dnKBs));
            }
        }
        this._prevNet = curNet;
        this._prevNetTime = now;

        // GPU 异步采集（nvidia-smi 26ms，不阻塞主线程）
        this._tickGpu();
    },

    _tickMem: function() {
        let mem = this._readMem();
        if (!mem) return;
        let pct = Math.round(mem.used * 1000 / mem.total) / 10;
        this._updateBar(this._memFill, pct);
        this._memPct.set_text(' ' + Math.round(pct) + '%');
        if (this._memFrac) {
            this._memFrac.set_text(
                this._fmtSize(mem.used) + '/' + this._fmtSize(mem.total)
            );
        }
    },

    _tickDisk: function() {
        let d = this._readDisk();
        if (!d) return;
        let pct = Math.round(d.used * 1000 / d.total) / 10;
        this._updateBar(this._diskFill, pct);
        this._diskPct.set_text(' ' + Math.round(pct) + '%');
        if (this._diskFrac) {
            this._diskFrac.set_text(
                this._fmtSize(d.used) + '/' + this._fmtSize(d.total)
            );
        }
    },

    // —— 每秒 tick：UP 开机计时 ——
    _tickUp: function() {
        if (!this._upLabel) return;
        let boot = this._bootEpoch;
        if (!boot) { this._upLabel.set_text('—'); return; }
        let now = GLib.get_real_time() / 1000000;
        let upSec = Math.max(0, Math.round(now - boot));
        // 格式：运行时长 · 开机时刻（自适应）
        let dur = this._fmtUptime(upSec);
        let bootStr = this._fmtBootTime(boot);
        this._upLabel.set_text(dur + ' · ' + _("boot") + ' ' + bootStr);
    },

    // —— 格式化辅助（UP 专用）——
    // 时长自适应：<1d 精确到分秒；1-7d 天+时分；≥7d 周+天
    _fmtUptime: function(sec) {
        let h = Math.floor(sec / 3600);
        let m = Math.floor((sec % 3600) / 60);
        let s = sec % 60;
        if (h < 24) {
            // 不足一天：HH:MM:SS（秒级精度）
            return (h < 10 ? '0' : '') + h + ':'
                 + (m < 10 ? '0' : '') + m + ':'
                 + (s < 10 ? '0' : '') + s;
        }
        let days = Math.floor(h / 24);
        if (days < 7) {
            // 1-6 天：D天 HH:MM
            let leftH = h % 24;
            return days + _("d") + ' '
                 + (leftH < 10 ? '0' : '') + leftH + ':'
                 + (m < 10 ? '0' : '') + m;
        }
        // ≥ 7 天：W周 D天（整数天足够）
        let weeks = Math.floor(days / 7);
        let leftD = days % 7;
        let parts = weeks + _("w");
        if (leftD > 0) parts += ' ' + leftD + _("d");
        return parts;
    },

    // 开机时刻：今天只显示 HH:MM，昨天及以前显示 MM-DD HH:MM
    _fmtBootTime: function(bootEpoch) {
        try {
            let now = GLib.DateTime.new_now_local();
            let boot = GLib.DateTime.new_from_unix_local(bootEpoch);
            // 同日 → 只显示时间
            if (boot.get_year() === now.get_year()
                && boot.get_month() === now.get_month()
                && boot.get_day_of_month() === now.get_day_of_month()) {
                return boot.format('%H:%M');
            }
            // 同年内 → MM-DD HH:MM
            if (boot.get_year() === now.get_year()) {
                return boot.format('%m-%d %H:%M');
            }
            // 跨年 → YYYY-MM-DD
            return boot.format('%Y-%m-%d');
        } catch (e) {
            return '—';
        }
    },

    _updateBar: function(fillActor, pct) {
        if (!fillActor) return;
        let clamped = Math.max(0, Math.min(100, pct));
        // track 宽度恒定 RES_BAR_WIDTH（inline style 写死 + clip_to_allocation 双保险），
        // 不用动态读 get_width()——初次渲染 Clutter 布局未完成时会返回 0 或错误值，
        // 导致 fill 宽度算错溢出遮住右侧 colC 的百分比/frac 文本，后续 tick 才自愈
        let px = Math.round(clamped / 100 * RES_BAR_WIDTH);
        fillActor.set_width(px);
    },

    // —— 数据采集（全同步 procfs/df，几乎零开销）——

    // /proc/stat 第一行：cpu user nice system idle iowait irq softirq steal ...
    // idle 包含 idle + iowait，total 所有列求和
    _readCpu: function() {
        try {
            let [ok, data] = GLib.file_get_contents('/proc/stat');
            if (!ok) return null;
            let lines = ByteArray.toString(data).split('\n');
            if (lines.length === 0) return null;
            let parts = lines[0].trim().split(/\s+/);
            if (parts[0] !== 'cpu' || parts.length < 5) return null;
            let vals = parts.slice(1).map(function(s) { return parseInt(s, 10) || 0; });
            let total = 0;
            for (let i = 0; i < vals.length; i++) total += vals[i];
            // idle = vals[3] (idle) + vals[4] (iowait)
            let idle = (vals[3] || 0) + (vals[4] || 0);
            return { total: total, idle: idle };
        } catch (e) { return null; }
    },

    // /proc/meminfo：MemTotal / MemAvailable（字节）
    _readMem: function() {
        try {
            let [ok, data] = GLib.file_get_contents('/proc/meminfo');
            if (!ok) return null;
            let text = ByteArray.toString(data);
            let total = 0, avail = 0;
            let re = /^(MemTotal|MemAvailable):\s+(\d+)/mg;
            let m;
            while ((m = re.exec(text)) !== null) {
                if (m[1] === 'MemTotal') total = parseInt(m[2], 10) * 1024;
                else if (m[1] === 'MemAvailable') avail = parseInt(m[2], 10) * 1024;
            }
            if (!total) return null;
            return { total: total, used: total - avail };
        } catch (e) { return null; }
    },

    // /proc/net/dev：sum 非 lo 接口的 rx / tx bytes
    _readNet: function() {
        try {
            let [ok, data] = GLib.file_get_contents('/proc/net/dev');
            if (!ok) return null;
            let text = ByteArray.toString(data);
            let lines = text.split('\n');
            let rx = 0, tx = 0;
            for (let i = 2; i < lines.length; i++) {
                let m = lines[i].match(/^\s*([^:\s]+):\s+(\d+)\s+\d+\s+\d+\s+\d+\s+\d+\s+\d+\s+\d+\s+\d+\s+(\d+)/);
                if (!m) continue;
                let iface = m[1];
                // 跳过 loopback / docker bridge / veth / virbr / br-
                if (iface === 'lo') continue;
                if (iface.indexOf('docker') === 0) continue;
                if (iface.indexOf('veth') === 0) continue;
                if (iface.indexOf('virbr') === 0) continue;
                if (iface.indexOf('br-') === 0) continue;
                rx += parseInt(m[2], 10);
                tx += parseInt(m[3], 10);
            }
            return { rx: rx, tx: tx };
        } catch (e) { return null; }
    },

    // 根分区用量：Gio.File 查询（纯 GIO 调用，无子进程，LVM 也稳）
    _readDisk: function() {
        try {
            let file = Gio.File.new_for_path('/');
            let info = file.query_filesystem_info('filesystem::free,filesystem::size', null);
            if (!info) return null;
            let total = info.get_attribute_uint64('filesystem::size');
            let free = info.get_attribute_uint64('filesystem::free');
            if (!total) return null;
            return { total: total, used: total - free };
        } catch (e) { return null; }
    },

    // —— GPU 后端探测 ——
    // build() 时跑一次，会话内缓存。返回 { vendor: 'amd'|'nvidia', path? } 或 null。
    // 优先级：AMD sysfs（零开销）> NVIDIA nvidia-smi > null。
    // Intel（0x8086）故意不支持：核显共享系统内存无独立 VRAM，Arc 无干净 sysfs 接口。
    _probeGpuBackend: function() {
        // 1) AMD：扫 /sys/class/drm/card*/device/vendor，amdgpu 驱动会暴露三个 sysfs 文件
        let amdPath = this._scanAmdGpu();
        if (amdPath) {
            let files = ['gpu_busy_percent', 'mem_info_vram_used', 'mem_info_vram_total'];
            let ok = true;
            for (let i = 0; i < files.length; i++) {
                let [o] = GLib.file_get_contents(amdPath + '/' + files[i]);
                if (!o) { ok = false; break; }
            }
            if (ok) return { vendor: 'amd', path: amdPath };
        }
        // 2) NVIDIA：nvidia-smi（~26ms，build 时同步跑一次可接受）
        try {
            let argv = ['nvidia-smi', '--query-gpu=utilization.gpu',
                        '--format=csv,noheader,nounits'];
            let [ok, out, err, code] = GLib.spawn_sync(null, argv, null,
                GLib.SpawnFlags.SEARCH_PATH, null);
            if (ok && code === 0) return { vendor: 'nvidia' };
        } catch (e) {}
        return null;
    },

    // 枚举 /sys/class/drm/card*/device/vendor，返回第一张 AMD 卡的 sysfs 路径或 null
    _scanAmdGpu: function() {
        let enumerator = null;
        try {
            let dir = Gio.File.new_for_path('/sys/class/drm');
            enumerator = dir.enumerate_children('standard::name',
                Gio.FileQueryInfoFlags.NONE, null);
            let info;
            while ((info = enumerator.next_file(null)) !== null) {
                let name = info.get_name();
                if (!name.match(/^card\d+$/)) continue;
                let vendorPath = '/sys/class/drm/' + name + '/device/vendor';
                let [ok, data] = GLib.file_get_contents(vendorPath);
                if (!ok) continue;
                let vendor = ByteArray.toString(data).trim();
                if (vendor === '0x1002') {  // AMD PCI vendor ID
                    return '/sys/class/drm/' + name + '/device';
                }
            }
        } catch (e) {}
        finally { try { if (enumerator) enumerator.close(null); } catch (e) {} }
        return null;
    },

    // AMD 同步 sysfs 读：三个文件一次读，零子进程
    // gpu_busy_percent (0-100) + mem_info_vram_used/total (字节)
    // → { util, memUsed(MiB), memTotal(MiB) } 或 null
    _readGpuAmd: function(sysfsPath) {
        try {
            let [ok1, d1] = GLib.file_get_contents(sysfsPath + '/gpu_busy_percent');
            let [ok2, d2] = GLib.file_get_contents(sysfsPath + '/mem_info_vram_used');
            let [ok3, d3] = GLib.file_get_contents(sysfsPath + '/mem_info_vram_total');
            if (!ok1 || !ok2 || !ok3) return null;
            let util = parseInt(ByteArray.toString(d1).trim(), 10);
            let usedB = parseInt(ByteArray.toString(d2).trim(), 10);
            let totalB = parseInt(ByteArray.toString(d3).trim(), 10);
            if (isNaN(util) || isNaN(usedB) || isNaN(totalB)) return null;
            if (totalB === 0) return null;
            return { util: util, memUsed: Math.round(usedB / 1048576), memTotal: Math.round(totalB / 1048576) };
        } catch (e) { return null; }
    },

    // 每 2s tick 时触发；AMD 走同步 sysfs（零开销），NVIDIA 走异步 nvidia-smi
    _tickGpu: function() {
        if (!this._gpuBackend || !this._gpuRow) return;
        let self = this;

        if (this._gpuBackend.vendor === 'amd') {
            // 同步读三个 sysfs 文件，和 CPU/RAM/NET 同构
            let d = this._readGpuAmd(this._gpuBackend.path);
            if (d) self._applyGpuData(d);
            return;
        }

        if (this._gpuBackend.vendor === 'nvidia') {
            if (this._gpuProbing) return;   // 防并发
            if (!this._applet || !this._applet._runCmd) return;
            this._gpuProbing = true;
            let argv = ['nvidia-smi', '--query-gpu=utilization.gpu,memory.used,memory.total',
                        '--format=csv,noheader,nounits'];
            this._applet._runCmd(argv, function(stdout) {
                self._gpuProbing = false;
                let d = self._parseGpu(stdout);
                if (d) self._applyGpuData(d);
            }, 5000);  // nvidia-smi ~26ms，给 5s 超时绰绰有余
        }
    },

    // 统一渲染：{ util(0-100), memUsed(MiB), memTotal(MiB) } → UI
    // 两个后端都调这一个函数，后端差异对渲染完全透明
    _applyGpuData: function(d) {
        if (!d) return;
        let pct = Math.round(d.util);
        this._updateBar(this._gpuFill, pct);
        this._gpuPct.set_text(' ' + pct + '%');
        if (this._gpuFrac) {
            let usedGB = (d.memUsed / 1024).toFixed(1);
            let totalGB = (d.memTotal / 1024).toFixed(1);
            this._gpuFrac.set_text(usedGB + '/' + totalGB + ' GB');
        }
    },

    // 解析 nvidia-smi 输出："16, 744, 8151" → {util, memUsed, memTotal}（全 MiB，百分比）
    _parseGpu: function(stdout) {
        if (!stdout) return null;
        try {
            let lines = String(stdout).trim().split('\n');
            let line = lines[0].trim();
            let parts = line.split(',').map(function(s) { return parseInt(s.trim(), 10) || 0; });
            if (parts.length < 3) return null;
            if (parts[2] === 0) return null;  // 显存总量 0 = 无 GPU
            return { util: parts[0], memUsed: parts[1], memTotal: parts[2] };
        } catch (e) { return null; }
    },

    // —— 格式化辅助 ——
    _fmtSize: function(bytes) {
        if (bytes < 1024) return bytes + ' B';
        if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
        if (bytes < 1024 * 1024 * 1024) return (bytes / (1024 * 1024)).toFixed(1) + ' MB';
        return (bytes / (1024 * 1024 * 1024)).toFixed(1) + ' GB';
    },

    _fmtRate: function(kbs) {
        if (kbs < 0) kbs = 0;
        if (kbs < 1024) return kbs.toFixed(0) + ' KB/s';
        return (kbs / 1024).toFixed(1) + ' MB/s';
    },

    // —— 子版块显隐（设置变更时由 applet 调）——
    _applySubVisibility: function() {
        let get = function(k, d) {
            try {
                if (this._applet && this._applet._settings) {
                    return !!this._applet._settings.getValue(k);
                }
            } catch (e) {}
            return d;
        }.bind(this);
        try { this._cpuRow.row.visible = get('res-cpu', true); } catch (e) {}
        try { this._memRow.row.visible = get('res-ram', true); } catch (e) {}
        try { this._diskRow.row.visible = get('res-disk', true); } catch (e) {}
        try { if (this._gpuRow) this._gpuRow.row.visible = get('res-gpu', true); } catch (e) {}
        try { this._netRowBox.visible = get('res-net', true); } catch (e) {}
        try { this._sep.visible = get('res-sep', true); } catch (e) {}
        try { this._upRowBox.visible = get('res-uptime', true); } catch (e) {}
    },

    destroy: function() {
        this._stopPolling();
        try {
            if (this._menuOpenId && this._applet && this._applet.menu) {
                this._applet.menu.disconnect(this._menuOpenId);
            }
        } catch (e) {}
        this._menuOpenId = 0;
        try { if (this._menuItem) this._menuItem.destroy(); } catch (e) {}
        this._menuItem = null;
    }
};

module.exports = ResourceMonitor;
