#!/usr/bin/env python3
# -*- coding: utf-8 -*-
# ActionCenter@yoo 资源监控独立悬浮窗。
# 自包含 Python + Gtk（3.x），关闭窗口 = 进程退出，由 applet 通过 _spawnDetached 启动。
# 数据来源：/proc/*（CPU/RAM/NET）、sysfs AMD、nvidia-smi（NVIDIA）。
#
# 样式说明：深浅两套靠 /usr/share/cinnamon/applets/ActionCenter@yoo/stylesheet.css 里
# .ac-res-bar-track / .ac-res-bar-fill 的类名——但那套 CSS 是 Cinnamon St 引擎的，
# GTK 不认 St 类名。所以这里的进度条用内联 Gtk CSS provider 写死两套配色，
# 走 GTK 系统主题（深/浅）自动切换。

import gi, os, sys, subprocess, time

gi.require_version('Gtk', '3.0')
from gi.repository import Gtk, GLib, Gdk, Pango

# ---------- GTK 内联样式（跟随主题，原生方块形态）----------
# 核心：不用 RGBA visual 透明窗口 + 圆角卡片那套，
# 直接让 reswin-grid 用 GTK 主题背景色（@theme_bg_color），
# 零圆角零 margin 填满整个 client area，和上面的 CSD 标题栏无缝衔接，
# 切换主题自动跟随，也不会有灰边/圆角过渡问题。
GTK_CSS = """
* { font-size: 11px; }

/* 主内容 Grid：主题背景色，填满 client area */
.reswin-grid {
    background-color: @theme_bg_color;
    padding: 10px 12px;
}

/* 进度条 */
.progressbar {
    border: 0;
    padding: 0;
    background: transparent;
}
.progressbar trough {
    background-color: alpha(@theme_text_color, 0.15);
    border-radius: 3px;
    border: 0;
    min-height: 6px;
}
.progressbar progress {
    background-color: @theme_selected_bg_color;
    border-radius: 3px;
    border: 0;
    min-height: 6px;
}

/* dim-label：文字色 70% 不透明 */
.dim-label {
    color: alpha(@theme_text_color, 0.70);
}

/* 分隔线 */
GtkSeparator {
    color: alpha(@theme_text_color, 0.20);
}
"""


# ============================================================
# 数据读取（与 JS 版 resource_monitor.js 同构）
# ============================================================

def read_cpu():
    """/proc/stat → { total, idle } （delta 算百分比）"""
    try:
        line = open('/proc/stat').readline().split()
        if line[0] != 'cpu':
            return None
        vals = [int(x) for x in line[1:]]
        total = sum(vals)
        idle = vals[3] + (vals[4] if len(vals) > 4 else 0)
        return {'total': total, 'idle': idle}
    except Exception:
        return None

def read_mem():
    """/proc/meminfo → { total, used } 字节"""
    try:
        text = open('/proc/meminfo').read()
        total = avail = 0
        for line in text.splitlines():
            if line.startswith('MemTotal:'):
                total = int(line.split()[1]) * 1024
            elif line.startswith('MemAvailable:'):
                avail = int(line.split()[1]) * 1024
        if not total:
            return None
        return {'total': total, 'used': total - avail}
    except Exception:
        return None

def read_disk():
    """Gio statvfs('/') → { total, used } 字节"""
    try:
        import os
        st = os.statvfs('/')
        total = st.f_blocks * st.f_frsize
        free = st.f_bavail * st.f_frsize
        return {'total': total, 'used': total - free} if total else None
    except Exception:
        return None

def read_net():
    """/proc/net/dev → { rx, tx } 字节（跳过 lo/docker/veth/virbr/br-）"""
    try:
        rx = tx = 0
        for line in open('/proc/net/dev').read().splitlines()[2:]:
            m = line.split(':', 1)
            if len(m) != 2:
                continue
            iface = m[0].strip()
            if iface in ('lo',) or iface.startswith(('docker', 'veth', 'virbr', 'br-')):
                continue
            parts = m[1].split()
            if len(parts) < 10:
                continue
            rx += int(parts[0])
            tx += int(parts[8])
        return {'rx': rx, 'tx': tx}
    except Exception:
        return None


# ---------- GPU 后端 ----------

def scan_amd_gpu():
    """找 /sys/class/drm/card*/device/vendor = 0x1002 → sysfs 路径"""
    try:
        import glob
        for card in sorted(glob.glob('/sys/class/drm/card*/device/vendor')):
            try:
                v = open(card).read().strip()
                if v == '0x1002':
                    return card.rsplit('/vendor', 1)[0]
            except Exception:
                continue
    except Exception:
        pass
    return None

def probe_gpu():
    """返回 ('amd', sysfs_path) | ('nvidia', None) | None"""
    amd_path = scan_amd_gpu()
    if amd_path:
        try:
            for fname in ('gpu_busy_percent', 'mem_info_vram_used', 'mem_info_vram_total'):
                open(os.path.join(amd_path, fname)).close()
            return ('amd', amd_path)
        except Exception:
            pass
    try:
        r = subprocess.run(
            ['nvidia-smi', '--query-gpu=utilization.gpu', '--format=csv,noheader,nounits'],
            capture_output=True, text=True, timeout=1
        )
        if r.returncode == 0 and r.stdout.strip():
            return ('nvidia', None)
    except Exception:
        pass
    return None

def read_gpu_amd(path):
    """AMD sysfs → { util, memUsed_MiB, memTotal_MiB }"""
    try:
        util = int(open(os.path.join(path, 'gpu_busy_percent')).read().strip())
        used = int(open(os.path.join(path, 'mem_info_vram_used')).read().strip())
        total = int(open(os.path.join(path, 'mem_info_vram_total')).read().strip())
        if total == 0:
            return None
        return {'util': util, 'mem_used': used // 1048576, 'mem_total': total // 1048576}
    except Exception:
        return None

def read_gpu_nvidia():
    """nvidia-smi → { util, memUsed_MiB, memTotal_MiB }"""
    try:
        r = subprocess.run(
            ['nvidia-smi', '--query-gpu=utilization.gpu,memory.used,memory.total',
             '--format=csv,noheader,nounits'],
            capture_output=True, text=True, timeout=1
        )
        if r.returncode != 0:
            return None
        parts = [int(x.strip()) for x in r.stdout.strip().split(',')]
        if len(parts) < 3 or parts[2] == 0:
            return None
        return {'util': parts[0], 'mem_used': parts[1], 'mem_total': parts[2]}
    except Exception:
        return None


# ---------- 格式化 ----------

def fmt_size(b):
    if b < 1024:
        return f"{b} B"
    elif b < 1024 ** 2:
        return f"{b/1024:.0f}K"
    elif b < 1024 ** 3:
        return f"{b/1024**2:.0f}M"
    else:
        return f"{b/1024**3:.1f}G"

def fmt_rate(kbs):
    if kbs < 1024:
        return f"{kbs:.0f} KB/s"
    else:
        return f"{kbs/1024:.1f} MB/s"


# ============================================================
# 主窗口
# ============================================================

class ResWin(Gtk.Window):
    # 后端探测结果，类级缓存（进程启动时只探一次）
    _gpu = probe_gpu()  # ('amd', path) | ('nvidia', None) | None

    def __init__(self):
        super().__init__(title=_("System Resources"))
        self.set_default_size(300, -1)   # 宽固定，高不固定（按内容自适应）
        self.set_resizable(False)
        self.set_decorated(True)        # 原生标题栏

        # 窗口图标（panel/taskbar 上显示的那个）
        # 用本工具包内的 icon.png —— 和面板图标一致
        try:
            import os
            pkg_dir = os.path.dirname(os.path.abspath(__file__))
            icon_path = os.path.join(pkg_dir, '..', 'icon.png')
            if os.path.isfile(icon_path):
                self.set_icon_from_file(icon_path)
        except Exception:
            pass

        # 应用内联样式（用 @theme_* 变量自动跟随 GTK 主题）
        self._apply_css()

        # 数据 baseline（CPU/NET 要 delta）
        self._prev_cpu = read_cpu()
        self._prev_net = read_net()
        self._prev_net_time = time.monotonic()

        # GPU 异步状态
        self._gpu_probing = False

        # ---- 构建 UI ----
        grid = Gtk.Grid()
        grid.get_style_context().add_class('reswin-grid')
        # _dark 标记 GPU 异步线程判断用（线程里也可能访问）
        try: self._dark = self.get_style_context().has_class('dark')
        except Exception: self._dark = False
        grid.set_column_spacing(10)
        grid.set_row_spacing(6)
        # 零 margin —— Grid 100% 填满窗口；内边距由 CSS .reswin-grid padding 控制

        self.rows = {}
        r = 0
        # CPU
        self.rows['cpu'] = self._add_row(grid, r, _("CPU"), 'computer-symbolic')
        r += 1
        # RAM
        self.rows['ram'] = self._add_row(grid, r, _("RAM"), 'auth-sim-symbolic', frac=True)
        r += 1
        # Disk
        self.rows['disk'] = self._add_row(grid, r, _("Disk"), 'drive-harddisk-solidstate-symbolic', frac=True)
        r += 1
        # GPU（有后端才渲染）
        if self._gpu:
            self.rows['gpu'] = self._add_row(grid, r, _("GPU"), 'media-optical-symbolic', frac=True)
            r += 1
        # NET — 无百分比/进度条概念，frac 跨 3 列放 ↑↓ 速率
        self.rows['net'] = self._add_row(grid, r, _("NET"), 'network-workgroup-symbolic',
                                          frac=True, no_pbar=True)
        r += 1
        # 分隔
        sep = Gtk.Separator(orientation=Gtk.Orientation.HORIZONTAL)
        grid.attach(sep, 0, r, 5, 1)
        r += 1
        # UP — 开机时长 + 开机时刻（一行显示）
        self.up_label = Gtk.Label(label=_("UP") + ' —')
        self.up_label.set_halign(Gtk.Align.START)
        self.up_label.get_style_context().add_class('dim-label')
        grid.attach(self.up_label, 0, r, 5, 1)
        r += 1

        self.add(grid)
        self.show_all()

        # 立刻 tick + 启动 1s 定时器
        self._boot_epoch = None
        self._tick()
        GLib.timeout_add_seconds(1, self._tick)

    # ---- 应用内联 CSS ----
    def _apply_css(self):
        prov = Gtk.CssProvider()
        prov.load_from_data(GTK_CSS.encode())
        Gtk.StyleContext.add_provider_for_screen(
            Gdk.Screen.get_default(), prov,
            Gtk.STYLE_PROVIDER_PRIORITY_APPLICATION
        )
        # 深色主题下给进度条加 dark class
        try:
            ctx = self.get_style_context()
            if ctx.has_class('dark'):
                self._dark = True
            else:
                self._dark = False
        except Exception:
            self._dark = False

    # ---- 一行：icon + label(32) + pbar(100) + pct(36) + frac(96) ----
    # no_pbar=True 时跳过 pbar/pct，frac 跨 3 列（NET 行无百分比概念）
    def _add_row(self, grid, row, label_text, icon_name, frac=False, no_pbar=False):
        icon = Gtk.Image.new_from_icon_name(icon_name, Gtk.IconSize.MENU)
        icon.set_pixel_size(16)
        icon.set_valign(Gtk.Align.CENTER)
        grid.attach(icon, 0, row, 1, 1)
        lbl = Gtk.Label(label=label_text)
        lbl.set_halign(Gtk.Align.START)
        lbl.set_valign(Gtk.Align.CENTER)
        lbl.set_size_request(32, -1)
        lbl.get_style_context().add_class('dim-label')
        grid.attach(lbl, 1, row, 1, 1)
        pbar = None; pct = None
        if not no_pbar:
            pbar = Gtk.ProgressBar()
            pbar.set_show_text(False)
            pbar.set_fraction(0)
            pbar.set_size_request(100, 6)
            pbar.set_valign(Gtk.Align.CENTER)
            pbar.get_style_context().add_class('progressbar')
            grid.attach(pbar, 2, row, 1, 1)
            pct = Gtk.Label(label=' —')
            pct.set_size_request(36, -1)
            pct.set_valign(Gtk.Align.CENTER)
            pct.get_style_context().add_class('cell-pct')
            grid.attach(pct, 3, row, 1, 1)
        frac_w = None
        if frac:
            frac_w = Gtk.Label(label='')
            frac_w.set_valign(Gtk.Align.CENTER)
            frac_w.get_style_context().add_class('cell-frac')
            if no_pbar:
                frac_w.set_halign(Gtk.Align.START)
                frac_w.set_margin_start(4)
                grid.attach(frac_w, 2, row, 3, 1)   # 跨 col 2-4
            else:
                frac_w.set_halign(Gtk.Align.END)
                frac_w.set_size_request(96, -1)
                grid.attach(frac_w, 4, row, 1, 1)
        return {'pbar': pbar, 'pct': pct, 'frac': frac_w}

    # ---- tick ----
    def _tick(self):
        try:
            self._tick_cpu()
            self._tick_mem()
            self._tick_disk()
            self._tick_net()
            self._tick_gpu()
            self._tick_up()
        except Exception as e:
            # Python 回调里异常不冒泡到 GLib 主循环
            sys.stderr.write(f"resWin tick err: {e}\n")
        return True  # 继续定时器

    def _tick_cpu(self):
        cur = read_cpu()
        if cur and self._prev_cpu:
            td = cur['total'] - self._prev_cpu['total']
            idle = cur['idle'] - self._prev_cpu['idle']
            if td > 0:
                pct = round((1 - idle / td) * 100)
                self.rows['cpu']['pbar'].set_fraction(max(0, min(100, pct)) / 100)
                self.rows['cpu']['pct'].set_text(f" {pct}%")
        self._prev_cpu = cur

    def _tick_mem(self):
        m = read_mem()
        if not m:
            return
        pct = round(m['used'] * 1000 / m['total']) / 10
        self.rows['ram']['pbar'].set_fraction(max(0, min(100, pct)) / 100)
        self.rows['ram']['pct'].set_text(f" {round(pct)}%")
        if self.rows['ram']['frac']:
            self.rows['ram']['frac'].set_text(
                f"{fmt_size(m['used'])}/{fmt_size(m['total'])}"
            )

    def _tick_disk(self):
        d = read_disk()
        if not d:
            return
        pct = round(d['used'] * 1000 / d['total']) / 10
        self.rows['disk']['pbar'].set_fraction(max(0, min(100, pct)) / 100)
        self.rows['disk']['pct'].set_text(f" {round(pct)}%")
        if self.rows['disk']['frac']:
            self.rows['disk']['frac'].set_text(
                f"{fmt_size(d['used'])}/{fmt_size(d['total'])}"
            )

    def _tick_net(self):
        cur = read_net()
        now = time.monotonic()
        if cur and self._prev_net:
            elapsed = (now - self._prev_net_time) * 1000  # ms
            if elapsed > 0:
                up_kbs = (cur['tx'] - self._prev_net['tx']) / elapsed * 1000 / 1024
                dn_kbs = (cur['rx'] - self._prev_net['rx']) / elapsed * 1000 / 1024
                if self.rows['net']['frac']:
                    self.rows['net']['frac'].set_text(
                        f"↑{fmt_rate(up_kbs)} ↓{fmt_rate(dn_kbs)}"
                    )
        self._prev_net = cur
        self._prev_net_time = now

    def _tick_gpu(self):
        if not self._gpu or 'gpu' not in self.rows:
            return
        vendor, path = self._gpu
        if vendor == 'amd':
            d = read_gpu_amd(path)
            if d:
                self._apply_gpu(d)
        elif vendor == 'nvidia':
            if self._gpu_probing:
                return
            self._gpu_probing = True
            try:
                # 异步避免阻塞主循环
                import threading
                def bg():
                    try:
                        d = read_gpu_nvidia()
                        GLib.idle_add(self._apply_gpu, d)
                    except Exception:
                        pass
                    finally:
                        self._gpu_probing = False
                threading.Thread(target=bg, daemon=True).start()
            except Exception:
                self._gpu_probing = False

    def _apply_gpu(self, d):
        if not d:
            return
        pct = round(d['util'])
        self.rows['gpu']['pbar'].set_fraction(max(0, min(100, pct)) / 100)
        self.rows['gpu']['pct'].set_text(f" {pct}%")
        if self.rows['gpu']['frac']:
            used_gb = d['mem_used'] / 1024
            total_gb = d['mem_total'] / 1024
            self.rows['gpu']['frac'].set_text(f"{used_gb:.1f}/{total_gb:.1f} GB")

    def _tick_up(self):
        if self._boot_epoch is None:
            try:
                with open('/proc/uptime') as f:
                    up_sec = float(f.read().split()[0])
                self._boot_epoch = time.time() - up_sec
                # 开机时刻字符串（根据日期自适应格式）
                boot_dt = time.localtime(self._boot_epoch)
                now_dt = time.localtime()
                if boot_dt.tm_year == now_dt.tm_year and boot_dt.tm_yday == now_dt.tm_yday:
                    self._boot_str = time.strftime('%H:%M', boot_dt)
                elif boot_dt.tm_year == now_dt.tm_year:
                    self._boot_str = time.strftime('%m-%d %H:%M', boot_dt)
                else:
                    self._boot_str = time.strftime('%Y-%m-%d %H:%M', boot_dt)
            except Exception:
                return
        up_sec = max(0, int(time.time() - self._boot_epoch))
        h = up_sec // 3600
        m = (up_sec % 3600) // 60
        s = up_sec % 60
        self.up_label.set_text(f"{_('UP')} {h:02d}:{m:02d}:{s:02d}  ·  {self._boot_str}")


def _(s):
    """简单占位：GTK 窗口里暂未接入 gettext，硬编码中文会原样显示"""
    # 实际 Cinnamon 环境下可以用 locale.gettext，但这个脚本是独立进程，
    # 为了简洁直接返回原字符串。翻译字符串和 JS 版保持一致方便对照。
    zh = {
        'System Resources': '系统资源',
        'Resources': '资源占用',
        'CPU': 'CPU',
        'RAM': '内存',
        'Disk': '磁盘',
        'GPU': 'GPU',
        'NET': '网络',
        'UP': '开机',
    }
    return zh.get(s, s)


# ---- main ----

def main():
    win = ResWin()
    win.connect('destroy', Gtk.main_quit)
    Gtk.main()

if __name__ == '__main__':
    main()
