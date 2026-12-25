// platform.js — 运行环境能力层（无状态薄封装）
// 会话类型探测、外部命令可用性（含 sbin 回退）、带环境变量的命令执行、
// 图标名回退链。只做查询与转发，不持信号、不持定时器、不碰 UI。
const GLib = imports.gi.GLib;

// 部分 sbin-only 工具（powerprofilesctl 等）不在普通用户 PATH，按序回退探测
const SBIN_DIRS = ['/usr/local/sbin', '/usr/sbin', '/sbin'];

function Platform() {}

Platform.prototype = {
    __proto__: null,

    // 会话类型：'x11' | 'wayland' | 'unknown'（环境变量缺失不猜，调用方按非 Wayland 处理）
    sessionType: function() {
        let t = String(GLib.getenv('XDG_SESSION_TYPE') || '').toLowerCase();
        if (t === 'wayland') return 'wayland';
        if (t === 'x11' || t === 'x11mir') return 'x11';
        return 'unknown';
    },

    // 外部命令是否可用：先查 PATH，再回退 sbin 目录（find_program_in_path 不认这些）
    has: function(prog) {
        try {
            if (GLib.find_program_in_path(prog)) return true;
        } catch (e) {}
        for (let i = 0; i < SBIN_DIRS.length; i++) {
            try {
                if (GLib.file_test(SBIN_DIRS[i] + '/' + prog, GLib.FileTest.IS_EXECUTABLE)) {
                    return true;
                }
            } catch (e) {}
        }
        return false;
    },

    // _runCmd + 环境变量注入：argv 前缀 ['env', 'KEY=VAL', ...] 实现
    // （context_menu.js 同款先例），不改动 applet._runCmd 本体。
    // envPairs 形如 ['LC_ALL=C']；env 命令自身缺失时等价于直接跑原 argv。
    runWithEnv: function(applet, argv, envPairs, callback, timeoutMs) {
        let full = argv;
        if (envPairs && envPairs.length) {
            full = ['env'].concat(envPairs, argv);
        }
        applet._runCmd(full, callback, timeoutMs);
    },

    // 图标名回退链：返回主题里第一个存在的名字，全没有则回退 fallback。
    // Gtk 放函数内导入：模块加载早于 GTK 初始化时也不至于整体崩
    icon: function(names, fallback) {
        try {
            let Gtk = imports.gi.Gtk;
            let theme = Gtk.IconTheme.get_default();
            if (theme) {
                for (let i = 0; i < names.length; i++) {
                    if (theme.has_icon(names[i])) return names[i];
                }
            }
        } catch (e) {}
        return fallback || null;
    }
};

module.exports = Platform;
