// ActionCenter@yoo 共享常量（唯一真相源）
// 各模块：const C = require('./constants'); + 按需解构，避免 7 份重复定义
const GLib = imports.gi.GLib;
const Gettext = imports.gettext;

const UUID = "ActionCenter@yoo";

Gettext.bindtextdomain(UUID, GLib.get_user_data_dir() + "/locale");
function _(str) { return Gettext.dgettext(UUID, str); }

// ---------- 布局 ----------
const TOGGLE_WIDTH = 175;
const TOGGLE_HEIGHT = 46;
const TOGGLE_ICON_HEIGHT = 46;   // 图标按钮模式行高；宽度按整行均分（长方形，左右与网络行平齐）
// 刷新率下拉的候选范围：低于 24Hz 不可用，上限防解析异常值
const REFRESH_MIN_HZ = 24;
const REFRESH_MAX_HZ = 500;
const ARROW_WIDTH = 28;
const MENU_CONTENT_WIDTH = TOGGLE_WIDTH * 2 + 6;   // 356
const RES_BAR_WIDTH = 100;   // 资源版块进度条固定宽度（像素）
const RES_PCT_WIDTH = 44;    // 资源版块占用比例列宽（宽字体下 " 100%" 不出省略号）
const RES_FRAC_WIDTH = 96;   // 资源版块分数列宽（"512.0/931.5 GB"）
const MPRIS_CONTENT_WIDTH = MENU_CONTENT_WIDTH;
const CHOOSER_CONTENT_WIDTH = MPRIS_CONTENT_WIDTH - 12 - 16 - 8;
const PLAYER_CONTENT_WIDTH = MPRIS_CONTENT_WIDTH - 12 - 16;
// 内联二级菜单盒子：外盒 336 / 行内容 312（St 是 content-box，实际占宽 = 值 + padding）
const SUBMENU_BOX_WIDTH = 336;
const SUBMENU_ROW_WIDTH = 312;

// ---------- 轮询 ----------
const POLL_INTERVAL_SEC = 12;
// 顶栏"更新管理器"按钮：可用更新数轮询间隔 / 启动后首次检查延迟
const UPDATE_POLL_INTERVAL_SEC = 600;
const UPDATE_FIRST_DELAY_SEC = 8;

// ---------- 缓存文件 ----------
const CACHE_DIR = GLib.get_user_cache_dir() + "/ActionCenter@yoo";
const MPRIS_STATE_FILE = CACHE_DIR + "/players.json";
const MPRIS_CMD_FILE = CACHE_DIR + "/commands";
const WIFI_CACHE_FILE = CACHE_DIR + "/wifi_cache.json";
const THEMES_CACHE_FILE = CACHE_DIR + "/available_themes.json";
const AIRPLANE_STATE_FILE = CACHE_DIR + "/airplane_state.json";
// 顶栏更新按钮接管系统托盘时，记录用户原来的 hide-systray 值，便于恢复
const MINTUPDATE_SYSTRAY_FILE = CACHE_DIR + "/mintupdate_systray.json";

module.exports = {
    UUID: UUID,
    _: _,
    TOGGLE_WIDTH: TOGGLE_WIDTH,
    TOGGLE_HEIGHT: TOGGLE_HEIGHT,
    TOGGLE_ICON_HEIGHT: TOGGLE_ICON_HEIGHT,
    REFRESH_MIN_HZ: REFRESH_MIN_HZ,
    REFRESH_MAX_HZ: REFRESH_MAX_HZ,
    ARROW_WIDTH: ARROW_WIDTH,
    MENU_CONTENT_WIDTH: MENU_CONTENT_WIDTH,
    RES_BAR_WIDTH: RES_BAR_WIDTH,
    RES_PCT_WIDTH: RES_PCT_WIDTH,
    RES_FRAC_WIDTH: RES_FRAC_WIDTH,
    MPRIS_CONTENT_WIDTH: MPRIS_CONTENT_WIDTH,
    CHOOSER_CONTENT_WIDTH: CHOOSER_CONTENT_WIDTH,
    PLAYER_CONTENT_WIDTH: PLAYER_CONTENT_WIDTH,
    SUBMENU_BOX_WIDTH: SUBMENU_BOX_WIDTH,
    SUBMENU_ROW_WIDTH: SUBMENU_ROW_WIDTH,
    POLL_INTERVAL_SEC: POLL_INTERVAL_SEC,
    UPDATE_POLL_INTERVAL_SEC: UPDATE_POLL_INTERVAL_SEC,
    UPDATE_FIRST_DELAY_SEC: UPDATE_FIRST_DELAY_SEC,
    CACHE_DIR: CACHE_DIR,
    MPRIS_STATE_FILE: MPRIS_STATE_FILE,
    MPRIS_CMD_FILE: MPRIS_CMD_FILE,
    WIFI_CACHE_FILE: WIFI_CACHE_FILE,
    THEMES_CACHE_FILE: THEMES_CACHE_FILE,
    AIRPLANE_STATE_FILE: AIRPLANE_STATE_FILE,
    MINTUPDATE_SYSTRAY_FILE: MINTUPDATE_SYSTRAY_FILE
};
