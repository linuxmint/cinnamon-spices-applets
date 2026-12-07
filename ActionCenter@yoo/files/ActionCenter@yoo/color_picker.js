// 顶栏按钮子模块：屏幕吸管取色（X11 专用）。
// 从 top_buttons.js 拆出（只搬位置不改逻辑）：起一个 python 子进程去抓指针，
// 颜色由子进程从根窗口读好回传，这里只管剪贴板与浮层提示。
// ⚠ Wayland 下不可用（读不到根窗口像素、子进程也抓不到指针）：
//   后续版本要换成 portal PickColor / 截图自绘浮层，届时这里加会话类型判断。
const St = imports.gi.St;
const Clutter = imports.gi.Clutter;
const Gio = imports.gi.Gio;
const GLib = imports.gi.GLib;
const Main = imports.ui.main;
const Mainloop = imports.mainloop;
const C = require('./constants');
const { _ } = C;

function ColorPicker(applet) {
    this._applet = applet;
    this._picker = null;
}

ColorPicker.prototype = {
    _pickerHost: function() {
        try {
            if (Main.layoutManager && Main.layoutManager.uiGroup)
                return Main.layoutManager.uiGroup;
        } catch (e) {}
        try { return Main.uiGroup; } catch (e2) {}
        return null;
    },

    // 浮层居中（分配完才有宽高，延后一帧再摆）
    _centerFloater: function(actor, yRatio) {
        try { actor.show(); } catch (e) {}
        let place = function() {
            let mon = null;
            try { mon = Main.layoutManager.primaryMonitor; } catch (e) {}
            if (!mon) return;
            actor.set_position(mon.x + Math.floor((mon.width - actor.get_width()) / 2),
                               mon.y + Math.floor(mon.height * yRatio));
        };
        place();
        Mainloop.timeout_add(60, function() { place(); return false; });
    },

    pick: function() {
        let applet = this._applet;
        let self = this;
        // 双保险：Wayland 下按钮已被 top_buttons 过滤，这里再拦一次
        //（防未来新增入口绕过闸门）
        if (applet._isWayland) {
            global.log("QS colorpicker: unavailable on Wayland session");
            return;
        }
        try { applet._ignoreClose = false; applet.menu.close(); } catch (e) {}
        this._stopPicker();
        let host = this._pickerHost();
        if (!host) return;

        let dir = null;
        try {
            dir = (applet._appletMetadata && applet._appletMetadata.path)
                ? applet._appletMetadata.path
                : GLib.get_user_data_dir() + "/cinnamon/applets/ActionCenter@yoo";
        } catch (e) {}
        let script = (dir ? dir + '/scripts/pick_point.py' : 'pick_point.py');
        let python = null;
        try { python = GLib.find_program_in_path('python3'); } catch (e) {}
        if (!python) python = '/usr/bin/python3';

        // 提示条：子进程窗口不可见，这里告诉用户在干什么、怎么取消
        let hint = new St.Label({
            text: _("Click anywhere to pick a color  ·  Esc to cancel"),
            style: 'padding: 8px 18px; border-radius: 8px; font-size: 13px;'
                + ' color: #ffffff; background-color: rgba(0,0,0,0.85);'
        });
        host.add_child(hint);
        this._picker = { hint: hint, proc: null };
        this._centerFloater(hint, 0.12);

        let done = function(line) {
            if (self._picker) self._picker.proc = null; // 子进程已退出，别再 force_exit
            self._stopPicker();
            let parts = ((line || '').trim().split(/\s+/));
            let head = parts[0] || '';
            if (head === 'BUSY') {
                // seat 抓取被占：给明确提示，否则用户只能干等到 60s 超时
                global.logError("QS color picker: pointer grab busy");
                self._showToast(_("Another app is holding the mouse"), '');
                return;
            }
            if (head === 'ERR') {
                global.logError("QS color picker helper: " + parts.slice(1).join(' '));
                return;
            }
            let hex = head;
            if (hex.length === 7 && hex.charAt(0) === '#') {
                try {
                    St.Clipboard.get_default().set_text(St.ClipboardType.CLIPBOARD, hex);
                } catch (e) {}
                self._showColorToast(hex);
            }
        };

        try {
            let proc = Gio.Subprocess.new([python, script],
                Gio.SubprocessFlags.STDOUT_PIPE);
            this._picker.proc = proc;
            proc.communicate_utf8_async(null, null, function(p, res) {
                let out = '';
                try {
                    // GJS 的 communicate_utf8_finish 返回 [ok, stdout, stderr]，
                    // stdout 是字符串（不是数组，取 r[0] 只会拿到首字符 '#'）
                    let [ok, stdout] = p.communicate_utf8_finish(res);
                    if (ok && stdout) out = stdout;
                } catch (e) {
                    out = '';
                }
                done(out);
            });
        } catch (e) {
            global.logError("QS color picker spawn: " + e.message + " (" + python + " " + script + ")");
            this._stopPicker();
        }
    },

    // 取消/收尾：杀掉还在跑的取色子进程，摘掉提示条
    _stopPicker: function() {
        let st = this._picker;
        if (!st) return;
        this._picker = null;
        if (st.proc) {
            try { st.proc.force_exit(); } catch (e) {}
        }
        try {
            if (st.hint.get_parent()) st.hint.get_parent().remove_child(st.hint);
            st.hint.destroy();
        } catch (e) {}
    },

    _showColorToast: function(hex) {
        this._showToast(hex + "   \u2713", hex);
    },

    // 通用浮层提示：borderHex 非空时带色块+彩色描边（取色结果），否则纯文字
    _showToast: function(text, borderHex) {
        let applet = this._applet;
        let host = this._pickerHost();
        if (!host) return;
        let toast = new St.BoxLayout({
            vertical: false,
            style: 'spacing: 8px; padding: 10px 14px; border-radius: 10px;'
                + 'background-color: rgba(0,0,0,0.88);'
                + (borderHex ? ' border: 2px solid ' + borderHex + ';' : '')
        });
        if (borderHex) {
            toast.add_child(new St.Widget({
                style: 'width: 28px; height: 28px; border-radius: 4px;'
                    + 'background-color: ' + borderHex + ';'
            }));
        }
        toast.add_child(new St.Label({
            text: text,
            style: 'color: #ffffff; font-size: 14px;'
                + (borderHex ? ' font-family: monospace;' : ''),
            style_class: 'ac-text',
            y_align: Clutter.ActorAlign.CENTER
        }));
        host.add_child(toast);
        // 跟其它浮层一起登记，applet 移除时统一销毁
        try {
            applet._registerFloating(toast);
        } catch (e) {}
        this._centerFloater(toast, 0.42);
        Mainloop.timeout_add(1400, function() {
            try {
                toast.remove_all_transitions();
                toast.ease({
                    opacity: 0, duration: 300,
                    mode: Clutter.AnimationMode.EASE_OUT_QUAD,
                    onComplete: function() { try { toast.destroy(); } catch (e) {} }
                });
            } catch (e2) {
                try { toast.destroy(); } catch (e3) {}
            }
            return false;
        });
    },

    destroy: function() {
        this._stopPicker();
    }
};
module.exports = ColorPicker;
