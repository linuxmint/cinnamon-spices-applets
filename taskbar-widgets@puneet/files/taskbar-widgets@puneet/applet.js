// Taskbar Widgets: a glass panel strip of live widgets (Claude Code limits, weather,
// uptime, CPU, RAM, GPU, temperatures, disk, network, battery, clock, custom
// commands). Everything is configurable from the settings dialog (right click >
// Configure, or the menu). Data comes from /proc, /sys and small JSON files;
// only weather (curl or wget), custom commands and nvidia-smi are spawned, asynchronously.

const Applet = imports.ui.applet;
const PopupMenu = imports.ui.popupMenu;
const Settings = imports.ui.settings;
const Mainloop = imports.mainloop;
const Util = imports.misc.util;
const St = imports.gi.St;
const Gio = imports.gi.Gio;
const GLib = imports.gi.GLib;
const Clutter = imports.gi.Clutter;
const Cairo = imports.cairo;
const Pango = imports.gi.Pango;
const Cinnamon = imports.gi.Cinnamon;

const Gettext = imports.gettext;

const UUID = "taskbar-widgets@puneet";
const HOME = GLib.get_home_dir();
Gettext.bindtextdomain(UUID, GLib.get_user_data_dir() + "/locale");
function _(str) {
    let t = Gettext.dgettext(UUID, str);
    return t !== str ? t : Gettext.gettext(str);
}
const CENTER = Clutter.ActorAlign.CENTER;
const CLAUDE_AUTO_FILES = [
    GLib.get_user_cache_dir() + "/taskbar-widgets/claude-limits.json",   // written by claude-statusline.py
    GLib.get_user_cache_dir() + "/claude-usage/limits.json",
    HOME + "/.claude/usage-widget.json",
];

// Default caption, drawing style and colour for each widget type.
const TYPES = {
    claude_week: { cap: "CLAUDE WK", style: "ring", color: "#D97757", name: "Claude weekly limit" },
    weather:     { cap: "WEATHER", style: "weather", color: "#FFD54F", name: "Weather" },
    uptime:      { cap: "UPTIME", style: "clock", color: "#D9D9D9", name: "Uptime" },
    cpu:         { cap: "CPU", style: "graph", color: "#5AA9FF", name: "CPU usage" },
    cpu_temp:    { cap: "CPU TEMP", style: "bar", color: "#FF8A65", name: "CPU temperature" },
    load:        { cap: "LOAD", style: "graph", color: "#FFD54F", name: "Load average" },
    ram:         { cap: "RAM", style: "ring", color: "#B48CFF", name: "RAM" },
    swap:        { cap: "SWAP", style: "ring", color: "#9575CD", name: "Swap" },
    gpu:         { cap: "GPU", style: "ring", color: "#4CD6A0", name: "GPU usage" },
    gpu_temp:    { cap: "GPU TEMP", style: "bar", color: "#4CD6A0", name: "GPU temperature" },
    vram:        { cap: "VRAM", style: "ring", color: "#26C6DA", name: "GPU memory" },
    disk:        { cap: "DISK", style: "bar", color: "#90A4AE", name: "Disk space" },
    disk_io:     { cap: "DISK I/O", style: "graph", color: "#F06292", name: "Disk read+write" },
    net_down:    { cap: "DOWN", style: "graph", color: "#4FC3F7", name: "Network download" },
    net_up:      { cap: "UP", style: "graph", color: "#AED581", name: "Network upload" },
    battery:     { cap: "BATTERY", style: "ring", color: "#81C784", name: "Laptop battery" },
    bat_time:    { cap: "TIME LEFT", style: "text", color: "#81C784", name: "Battery time left" },
    bat_power:   { cap: "WATTS", style: "graph", color: "#FFB74D", name: "Battery watts" },
    bat_health:  { cap: "HEALTH", style: "ring", color: "#4DB6AC", name: "Battery health" },
    gpu_power:   { cap: "GPU WATTS", style: "graph", color: "#FFB74D", name: "GPU watts" },
    cpu_freq:    { cap: "CPU SPEED", style: "graph", color: "#7986CB", name: "CPU speed" },
    fan:         { cap: "FAN", style: "graph", color: "#80DEEA", name: "Fan speed" },
    wifi:        { cap: "WI-FI", style: "bar", color: "#4FC3F7", name: "Wi-Fi signal" },
    device_bat:  { cap: "", style: "ring", color: "#81C784", name: "Wireless device battery" },
    clock:       { cap: "", style: "text", color: "#FFFFFF", name: "Clock / date" },
    custom:      { cap: "CUSTOM", style: "text", color: "#FFFFFF", name: "Custom command" },
};

const SETTING_KEYS = [
    "widgets", "glass_on", "glass_top", "glass_bottom", "glass_opacity", "border_color",
    "border_width", "shadow_on", "radius", "pad_x", "pad_y", "seg_spacing", "separators",
    "separator_color", "gfx_size", "ring_width", "bar_width", "graph_width", "graph_points",
    "track_color", "graph_fill", "font_family", "show_captions", "caption_size",
    "caption_color", "value_size", "value_color", "value_min_width", "text_shadow",
    "show_units", "warn_at", "warn_color", "hot_at", "hot_color", "color_value_text",
    "refresh_ms", "smooth_samples", "custom_every", "left_click", "middle_click",
    "custom_click_cmd", "ram_click_cmd", "menu_details", "menu_toggles", "claude_file",
    "claude_stale_hours", "claude_show_reset", "stats_cmd",
    "weather_units", "weather_every", "weather_caption", "drag_reorder", "logi_enabled", "logi_every", "strip_height", "v_offset", "compact",
];

const BATTERY_LEVELS = { Full: 100, High: 80, Normal: 55, Low: 20, Critical: 5 };
// UPower BatteryLevel enum -> [percent for the ring, text]
const UP_LEVELS = { 3: [20, "Low"], 4: [5, "Crit"], 6: [55, "OK"], 7: [80, "High"], 8: [100, "Full"] };
// Compact captions (Compact switch on)
const SHORT = {
    claude_week: "CL", weather: "WX", uptime: "UPT", cpu: "CPU", cpu_temp: "CPU°",
    load: "LOAD", ram: "RAM", swap: "SWAP", gpu: "GPU", gpu_temp: "GPU°", vram: "VRAM", disk: "DISK",
    disk_io: "I/O", net_down: "DN", net_up: "UP", battery: "BAT",
    bat_time: "LEFT", bat_power: "WATT", bat_health: "HLTH", gpu_power: "GPU W", cpu_freq: "GHZ", fan: "FAN", wifi: "WIFI", clock: "", custom: "CMD",
};
const UP_SHORT = { 5: "MS", 6: "KB", 8: "PH", 10: "TAB", 11: "PC", 12: "PAD", 13: "PEN", 14: "TP",
    17: "HS", 18: "SPK", 19: "HP", 22: "RC", 23: "PRN", 26: "WR" };
const UP_KINDS = { 5: "MOUSE", 6: "KEYBOARD", 8: "PHONE", 10: "TABLET", 11: "COMPUTER", 12: "GAMEPAD",
    13: "PEN", 14: "TOUCHPAD", 17: "HEADSET", 18: "SPEAKERS", 19: "HEADPHONES", 22: "REMOTE",
    23: "PRINTER", 26: "WEARABLE" };

// WMO weather codes (Open-Meteo) -> text and icon kind
const WMO = {
    0: ["Clear", "clear"], 1: ["Mainly clear", "clear"], 2: ["Partly cloudy", "partly"], 3: ["Overcast", "cloud"],
    45: ["Fog", "fog"], 48: ["Rime fog", "fog"],
    51: ["Light drizzle", "rain"], 53: ["Drizzle", "rain"], 55: ["Heavy drizzle", "rain"],
    56: ["Freezing drizzle", "rain"], 57: ["Freezing drizzle", "rain"],
    61: ["Light rain", "rain"], 63: ["Rain", "rain"], 65: ["Heavy rain", "rain"],
    66: ["Freezing rain", "rain"], 67: ["Freezing rain", "rain"],
    71: ["Light snow", "snow"], 73: ["Snow", "snow"], 75: ["Heavy snow", "snow"], 77: ["Snow grains", "snow"],
    80: ["Showers", "rain"], 81: ["Showers", "rain"], 82: ["Heavy showers", "rain"],
    85: ["Snow showers", "snow"], 86: ["Snow showers", "snow"],
    95: ["Thunderstorm", "storm"], 96: ["Thunderstorm, hail", "storm"], 99: ["Thunderstorm, hail", "storm"],
};

// ---- Claude buddy ------------------------------------------------------------
// A pixel Claude critter: hammers while a Claude Code session is working, shows
// "!" when one waits for you, blinks when idle and sleeps when none is running.
// State comes from claude-activity.py, a Claude Code hook (see README).

// BEGIN BUDDY FRAMES (generated by tools/buddy_frames.py from buddy_scene.js, do not edit by hand)
var BUDDY_W = 28, BUDDY_H = 11;
var BUDDY = {
    idle: [
        "............................",
        "...BBBBBBBBBBBB.............",
        "...BBBBBBBBBBBB.............",
        "...BBEBBBBBBEBB.............",
        "...BBEBBBBBBEBB.............",
        ".BBBBBBBBBBBBBBBB......H....",
        ".BBBBBBBBBBBBBBBB......H....",
        "...BBBBBBBBBBBB........H....",
        "...BBBBBBBBBBBB......MMMMM..",
        "....B.B....B.B.......mmmmm..",
        "....B.B....B.B.....PPPPPPPPP",
    ],
    blink: [
        "............................",
        "...BBBBBBBBBBBB.............",
        "...BBBBBBBBBBBB.............",
        "...BBBBBBBBBBBB.............",
        "...BBEBBBBBBEBB.............",
        ".BBBBBBBBBBBBBBBB......H....",
        ".BBBBBBBBBBBBBBBB......H....",
        "...BBBBBBBBBBBB........H....",
        "...BBBBBBBBBBBB......MMMMM..",
        "....B.B....B.B.......mmmmm..",
        "....B.B....B.B.....PPPPPPPPP",
    ],
    tap_left: [
        "............................",
        "...BBBBBBBBBBBB.............",
        "...BBBBBBBBBBBB.............",
        "...BBEBBBBBBEBB.............",
        "...BBEBBBBBBEBB.............",
        ".BBBBBBBBBBBBBBBB......H....",
        ".BBBBBBBBBBBBBBBB......H....",
        "...BBBBBBBBBBBB........H....",
        "...BBBBBBBBBBBB......MMMMM..",
        "....B.B....B.B.......mmmmm..",
        "...........B.B.....PPPPPPPPP",
    ],
    tap_right: [
        "............................",
        "...BBBBBBBBBBBB.............",
        "...BBBBBBBBBBBB.............",
        "...BBEBBBBBBEBB.............",
        "...BBEBBBBBBEBB.............",
        ".BBBBBBBBBBBBBBBB......H....",
        ".BBBBBBBBBBBBBBBB......H....",
        "...BBBBBBBBBBBB........H....",
        "...BBBBBBBBBBBB......MMMMM..",
        "....B.B....B.B.......mmmmm..",
        "....B.B............PPPPPPPPP",
    ],
    hop: [
        "...BBBBBBBBBBBB.............",
        "...BBBBBBBBBBBB.............",
        "...BBEBBBBBBEBB.............",
        "...BBEBBBBBBEBB.............",
        ".BBBBBBBBBBBBBBBB...........",
        ".BBBBBBBBBBBBBBBB......H....",
        "...BBBBBBBBBBBB........H....",
        "...BBBBBBBBBBBB........H....",
        "....B.B....B.B.......MMMMM..",
        "....B.B....B.B.......mmmmm..",
        "...................PPPPPPPPP",
    ],
    wait: [
        "..................!!........",
        "...BBBBBBBBBBBB...!!........",
        "...BBBBBBBBBBBB...!!........",
        "...BBEBBBBBBEBB.............",
        "...BBEBBBBBBEBB...!!........",
        ".BBBBBBBBBBBBBBBB......H....",
        ".BBBBBBBBBBBBBBBB......H....",
        "...BBBBBBBBBBBB........H....",
        "...BBBBBBBBBBBB......MMMMM..",
        "....B.B....B.B.......mmmmm..",
        "....B.B....B.B.....PPPPPPPPP",
    ],
    wait_off: [
        "............................",
        "...BBBBBBBBBBBB.............",
        "...BBBBBBBBBBBB.............",
        "...BBEBBBBBBEBB.............",
        "...BBEBBBBBBEBB.............",
        ".BBBBBBBBBBBBBBBB......H....",
        ".BBBBBBBBBBBBBBBB......H....",
        "...BBBBBBBBBBBB........H....",
        "...BBBBBBBBBBBB......MMMMM..",
        "....B.B....B.B.......mmmmm..",
        "....B.B....B.B.....PPPPPPPPP",
    ],
    sleep0: [
        "............................",
        "...BBBBBBBBBBBB.............",
        "...BBBBBBBBBBBB.ZZ..........",
        "...BBBBBBBBBBBB..Z..........",
        "...BBEBBBBBBEBB.ZZ..........",
        ".BBBBBBBBBBBBBBBB......H....",
        ".BBBBBBBBBBBBBBBB......H....",
        "...BBBBBBBBBBBB........H....",
        "...BBBBBBBBBBBB......MMMMM..",
        "....B.B....B.B.......mmmmm..",
        "....B.B....B.B.....PPPPPPPPP",
    ],
    sleep1: [
        "...................ZZZ......",
        "...BBBBBBBBBBBB.....Z.......",
        "...BBBBBBBBBBBB.ZZ.ZZZ......",
        "...BBBBBBBBBBBB..Z..........",
        "...BBEBBBBBBEBB.ZZ..........",
        ".BBBBBBBBBBBBBBBB......H....",
        ".BBBBBBBBBBBBBBBB......H....",
        "...BBBBBBBBBBBB........H....",
        "...BBBBBBBBBBBB......MMMMM..",
        "....B.B....B.B.......mmmmm..",
        "....B.B....B.B.....PPPPPPPPP",
    ],
    sleep2: [
        "...................ZZZ......",
        "...BBBBBBBBBBBB.....Z.......",
        "...BBBBBBBBBBBB....ZZZ......",
        "...BBBBBBBBBBBB.............",
        "...BBEBBBBBBEBB.............",
        ".BBBBBBBBBBBBBBBB......H....",
        ".BBBBBBBBBBBBBBBB......H....",
        "...BBBBBBBBBBBB........H....",
        "...BBBBBBBBBBBB......MMMMM..",
        "....B.B....B.B.......mmmmm..",
        "....B.B....B.B.....PPPPPPPPP",
    ],
    work0: [
        "...BBBBBBBBBBBB.MMMMM.......",
        "...BBBBBBBBBBBB.mmmmm.......",
        "...BBEBBBBBBEBB..H..........",
        "...BBEBBBBBBEBB..H..........",
        ".BBBBBBBBBBBBBBBBH..........",
        ".BBBBBBBBBBBBBBBBH..........",
        "...BBBBBBBBBBBB.............",
        "...BBBBBBBBBBBB.............",
        "....B.B....B.B..............",
        "....B.B....B.B..............",
        "...................PPPPPPPPP",
    ],
    work1: [
        "..................s..M......",
        "...BBBBBBBBBBBB.s...m.M.....",
        "...BBBBBBBBBBBB......m.M....",
        "...BBEBBBBBBEBB.....H.m.....",
        "...BBEBBBBBBEBB....H........",
        ".BBBBBBBBBBBBBBBB.H.........",
        ".BBBBBBBBBBBBBBBB...........",
        "...BBBBBBBBBBBB.............",
        "...BBBBBBBBBBBB.............",
        "....B.B....B.B..............",
        "....B.B....B.B.....PPPPPPPPP",
    ],
    work2: [
        "............................",
        "............................",
        "...BBBBBBBBBBBB.............",
        "...BBBBBBBBBBBB.............",
        "...BBBBBBBBBBBB.........S...",
        "...BBEBBBBBBEBB....S.Mm.....",
        ".BBBBBBBBBBBBBBBB....Mm...S.",
        ".BBBBBBBBBBBBBBBBHHHHMm.....",
        "...BBBBBBBBBBBB...S..Mm..S..",
        "...BBBBBBBBBBBB....S.Mm.S...",
        "....B.B....B.B.....PPPPPPPPP",
    ],
    work3: [
        ".....................M......",
        "...BBBBBBBBBBBB.....m.M.....",
        "...BBBBBBBBBBBB......m.M....",
        "...BBEBBBBBBEBB.....H.m.....",
        "...BBEBBBBBBEBB....H........",
        ".BBBBBBBBBBBBBBBB.H.........",
        ".BBBBBBBBBBBBBBBB...........",
        "...BBBBBBBBBBBB...s.......s.",
        "...BBBBBBBBBBBB.............",
        "....B.B....B.B..............",
        "....B.B....B.B.....PPPPPPPPP",
    ],
    type0: [
        "............................",
        "...BBBBBBBBBBBB.............",
        "...BBBBBBBBBBBB.............",
        "...BBEBBBBBBEBB.............",
        "...BBEBBBBBBEBB......XXXXXX.",
        ".BBBBBBBBBBBBBBBB....XQQYqX.",
        ".BBBBBBBBBBBBBBBB....XQqYYX.",
        "...BBBBBBBBBBBB..B...XQQQYX.",
        "...BBBBBBBBBBBB...B..XXXXXX.",
        "....B.B....B.B.....kQkkkkkk.",
        "....B.B....B.B.....PPPPPPPPP",
    ],
    type1: [
        "............................",
        "...BBBBBBBBBBBB.............",
        "...BBBBBBBBBBBB.............",
        "...BBEBBBBBBEBB.............",
        "...BBEBBBBBBEBB......XXXXXX.",
        ".BBBBBBBBBBBBBBBB....XQqYYX.",
        ".BBBBBBBBBBBBBBBB....XQQQYX.",
        "...BBBBBBBBBBBB..BB..XYqQQX.",
        "...BBBBBBBBBBBB......XXXXXX.",
        "....B.B....B.B.....kkkkkkkk.",
        "....B.B....B.B.....PPPPPPPPP",
    ],
    type2: [
        "............................",
        "...BBBBBBBBBBBB.............",
        "...BBBBBBBBBBBB.............",
        "...BBEBBBBBBEBB.............",
        "...BBEBBBBBBEBB......XXXXXX.",
        ".BBBBBBBBBBBBBBBB....XQQQYX.",
        ".BBBBBBBBBBBBBBBB....XYqQQX.",
        "...BBBBBBBBBBBB..B...XQqYQX.",
        "...BBBBBBBBBBBB...B..XXXXXX.",
        "....B.B....B.B.....kQkkkkkk.",
        "....B.B....B.B.....PPPPPPPPP",
    ],
    type3: [
        "............................",
        "...BBBBBBBBBBBB.............",
        "...BBBBBBBBBBBB.............",
        "...BBEBBBBBBEBB.............",
        "...BBEBBBBBBEBB......XXXXXX.",
        ".BBBBBBBBBBBBBBBB....XYqQQX.",
        ".BBBBBBBBBBBBBBBB....XQqYQX.",
        "...BBBBBBBBBBBB..BB..XQQYYX.",
        "...BBBBBBBBBBBB......XXXXXX.",
        "....B.B....B.B.....kkkkkkkk.",
        "....B.B....B.B.....PPPPPPPPP",
    ],
    water00: [
        "............................",
        "...BBBBBBBBBBBB.............",
        "...BBBBBBBBBBBB.............",
        "...BBEBBBBBBEBB..vv.........",
        "...BBEBBBBBBEBB..VVV........",
        ".BBBBBBBBBBBBBBBBVVVv.......",
        ".BBBBBBBBBBBBBBBB....v......",
        "...BBBBBBBBBBBB......R......",
        "...BBBBBBBBBBBB.......ooooo.",
        "....B.B....B.B.........ooo..",
        "....B.B....B.B.....PPPPPPPPP",
    ],
    water01: [
        "............................",
        "...BBBBBBBBBBBB.............",
        "...BBBBBBBBBBBB.............",
        "...BBEBBBBBBEBB..vv.........",
        "...BBEBBBBBBEBB..VVV........",
        ".BBBBBBBBBBBBBBBBVVVv.......",
        ".BBBBBBBBBBBBBBBB....v......",
        "...BBBBBBBBBBBB.......R.....",
        "...BBBBBBBBBBBB.......ooooo.",
        "....B.B....B.B.........ooo..",
        "....B.B....B.B.....PPPPPPPPP",
    ],
    water10: [
        "............................",
        "...BBBBBBBBBBBB.............",
        "...BBBBBBBBBBBB.............",
        "...BBEBBBBBBEBB..vv.........",
        "...BBEBBBBBBEBB..VVV........",
        ".BBBBBBBBBBBBBBBBVVVv.......",
        ".BBBBBBBBBBBBBBBB....v......",
        "...BBBBBBBBBBBB......R..l...",
        "...BBBBBBBBBBBB.......ooooo.",
        "....B.B....B.B.........ooo..",
        "....B.B....B.B.....PPPPPPPPP",
    ],
    water11: [
        "............................",
        "...BBBBBBBBBBBB.............",
        "...BBBBBBBBBBBB.............",
        "...BBEBBBBBBEBB..vv.........",
        "...BBEBBBBBBEBB..VVV........",
        ".BBBBBBBBBBBBBBBBVVVv.......",
        ".BBBBBBBBBBBBBBBB....v......",
        "...BBBBBBBBBBBB.......R.l...",
        "...BBBBBBBBBBBB.......ooooo.",
        "....B.B....B.B.........ooo..",
        "....B.B....B.B.....PPPPPPPPP",
    ],
    water20: [
        "............................",
        "...BBBBBBBBBBBB.............",
        "...BBBBBBBBBBBB.............",
        "...BBEBBBBBBEBB..vv.........",
        "...BBEBBBBBBEBB..VVV........",
        ".BBBBBBBBBBBBBBBBVVVv.......",
        ".BBBBBBBBBBBBBBBB....v..ll..",
        "...BBBBBBBBBBBB......R..l...",
        "...BBBBBBBBBBBB.......ooooo.",
        "....B.B....B.B.........ooo..",
        "....B.B....B.B.....PPPPPPPPP",
    ],
    water21: [
        "............................",
        "...BBBBBBBBBBBB.............",
        "...BBBBBBBBBBBB.............",
        "...BBEBBBBBBEBB..vv.........",
        "...BBEBBBBBBEBB..VVV........",
        ".BBBBBBBBBBBBBBBBVVVv.......",
        ".BBBBBBBBBBBBBBBB....v..ll..",
        "...BBBBBBBBBBBB.......R.l...",
        "...BBBBBBBBBBBB.......ooooo.",
        "....B.B....B.B.........ooo..",
        "....B.B....B.B.....PPPPPPPPP",
    ],
    water30: [
        "............................",
        "...BBBBBBBBBBBB.............",
        "...BBBBBBBBBBBB.............",
        "...BBEBBBBBBEBB..vv.........",
        "...BBEBBBBBBEBB..VVV........",
        ".BBBBBBBBBBBBBBBBVVVv..ll...",
        ".BBBBBBBBBBBBBBBB....v..ll..",
        "...BBBBBBBBBBBB......R..l...",
        "...BBBBBBBBBBBB.......ooooo.",
        "....B.B....B.B.........ooo..",
        "....B.B....B.B.....PPPPPPPPP",
    ],
    water31: [
        "............................",
        "...BBBBBBBBBBBB.............",
        "...BBBBBBBBBBBB.............",
        "...BBEBBBBBBEBB..vv.........",
        "...BBEBBBBBBEBB..VVV........",
        ".BBBBBBBBBBBBBBBBVVVv..ll...",
        ".BBBBBBBBBBBBBBBB....v..ll..",
        "...BBBBBBBBBBBB.......R.l...",
        "...BBBBBBBBBBBB.......ooooo.",
        "....B.B....B.B.........ooo..",
        "....B.B....B.B.....PPPPPPPPP",
    ],
    water40: [
        "............................",
        "...BBBBBBBBBBBB.............",
        "...BBBBBBBBBBBB.........f...",
        "...BBEBBBBBBEBB..vv....fSf..",
        "...BBEBBBBBBEBB..VVV....l...",
        ".BBBBBBBBBBBBBBBBVVVv..ll...",
        ".BBBBBBBBBBBBBBBB....v..ll..",
        "...BBBBBBBBBBBB......R..l...",
        "...BBBBBBBBBBBB.......ooooo.",
        "....B.B....B.B.........ooo..",
        "....B.B....B.B.....PPPPPPPPP",
    ],
    water41: [
        "............................",
        "...BBBBBBBBBBBB.............",
        "...BBBBBBBBBBBB.........f...",
        "...BBEBBBBBBEBB..vv....fSf..",
        "...BBEBBBBBBEBB..VVV....l...",
        ".BBBBBBBBBBBBBBBBVVVv..ll...",
        ".BBBBBBBBBBBBBBBB....v..ll..",
        "...BBBBBBBBBBBB.......R.l...",
        "...BBBBBBBBBBBB.......ooooo.",
        "....B.B....B.B.........ooo..",
        "....B.B....B.B.....PPPPPPPPP",
    ],
};

// Claude buddy scene: picks the frame for the state and the time, and from 1 Dec to
// 6 Jan puts a Santa hat on the critter and a little tree beside it. Shared by the
// Taskbar Widgets applet (GJS) and the seo-tool header pill (browser): tools/buddy_frames.py
// pastes this file, after the frames, between the BUDDY FRAMES markers of both.
// Plain ES5, no host APIs. No weather (Puneet 2026-12-07: "remove the weather thing
// completely").
//
// buddyScene(state, ms) -> array of BUDDY_H strings, all the same length: BUDDY_W
//   characters, or BUDDY_W + BUDDY_XMAS_W in the Christmas season. Hosts size their
//   drawing from rows[0].length, so the tree comes and goes by itself.
//   state: "busy" | "waiting" | "idle" | "sleep"
//   ms:    a clock in milliseconds (Date.now())
// Paint each character with BUDDY_PAL ("B" is the body colour, "." is empty).

var BUDDY_PAL = {
    B: "#D97757", K: "#E9987B", N: "#B65E41", E: "#261812", H: "#B07A45", M: "#D6DDE6", m: "#8D96A3", P: "#785434",
    S: "#FFE066", s: "rgba(255,224,102,0.55)", Z: "rgba(232,238,248,0.9)", "!": "#FFD54F",
    G: "#1B1F2A", g: "#9FB4E0",                                   // sunglasses, glint
    R: "rgba(110,180,255,0.9)",                                   // water drops
    X: "#2A2F3A", Y: "#12324A", Q: "#7CE08A", q: "#E9987B", k: "#B8C0CC",   // laptop
    V: "#3FAE7C", v: "#2B7D58", o: "#C0683F", l: "#6CC24A", f: "#FF8FB1",   // watering can, pot, plant, flower
    x: "#E0313B", w: "#F4F6FA",                                   // Santa hat, its fur and pompom
    e: "#2E9E57", a: "#1E6E3D", J: "#7A4B2A",                     // tree, unlit light, trunk
    I: "#FFE066", i: "rgba(255,224,102,0.35)",                    // star, star twinkling
    r: "#FF4D4D", y: "#FFC83D", b: "#5AB8FF", p: "#FF7AD9",       // tree lights
};

var BUDDY_WORK = [["work0", 380], ["work1", 150], ["work2", 280], ["work3", 220]];
var BUDDY_JOB_MS = 20000;   // while working, switch job (hammer, laptop, watering) every 20 s

function buddyFrameName(state, ms) {
    if (state === "busy") {
        var job = Math.floor(ms / BUDDY_JOB_MS) % 3, jt = ms % BUDDY_JOB_MS;
        if (job === 1) return "type" + (Math.floor(ms / 170) % 4);
        if (job === 2) return "water" + Math.min(4, Math.floor(jt / 4000)) + (Math.floor(ms / 240) % 2);
        var cycle = 0, i;
        for (i = 0; i < BUDDY_WORK.length; i++) cycle += BUDDY_WORK[i][1];
        var t = ms % cycle;
        for (i = 0; i < BUDDY_WORK.length; i++) { if (t < BUDDY_WORK[i][1]) return BUDDY_WORK[i][0]; t -= BUDDY_WORK[i][1]; }
        return "work0";
    }
    if (state === "waiting") return ms % 900 < 550 ? "wait" : "wait_off";
    if (state === "sleep") return "sleep" + (Math.floor(ms / 700) % 3);
    // idle: blink, a run of foot taps, blink, a hop, every 9 s
    var c = ms % 9000;
    if (c >= 1800 && c < 1950) return "blink";
    if (c >= 4500 && c < 5700) return Math.floor((c - 4500) / 150) % 2 ? "tap_right" : "tap_left";
    if (c >= 7000 && c < 7150) return "blink";
    if (c >= 8200 && c < 8500) return "hop";
    return "idle";
}

// ---- Christmas: 1 Dec to 6 Jan ----------------------------------------------
// Puneet 2026-12-07 chose the Santa hat over the "never decorate the critter" rule.
// Kept to a few bold shapes: the pill is about 72 x 22 px.

var BUDDY_XMAS_TREE = [
    "....I...",
    "....e...",
    "...eee..",
    "..eeeee.",
    "...eee..",
    "..eeeee.",
    ".eeeeeee",
    "..eeeee.",
    ".eeeeeee",
    "....J...",
    "....J...",
];
var BUDDY_XMAS_W = BUDDY_XMAS_TREE[0].length;
var BUDDY_XMAS_LIGHTS = [[4, 2], [5, 4], [3, 5], [6, 6], [4, 7], [2, 8]];
var BUDDY_XMAS_GLOW = ["r", "y", "b", "p"];

function buddyIsXmas(ms) {
    var d = new Date(ms);
    return d.getMonth() === 11 || (d.getMonth() === 0 && d.getDate() <= 6);
}

// g: the frame as an array of character arrays, BUDDY_W wide. Adds the hat in place
// and returns the rows widened with the tree.
function buddyXmas(g, ms) {
    var W = BUDDY_W, H = BUDDY_H, x, y, i;
    function on(px, py, ch) { if (px >= 0 && px < W && py >= 0 && py < H && g[py][px] !== "E") g[py][px] = ch; }

    // Santa hat on the head's top rows, found each frame because the critter hops and squashes.
    var top = -1, eyes = H;
    for (y = 0; y < H && top < 0; y++) if (g[y].indexOf("B") >= 0) top = y;
    for (y = Math.max(top, 0); y < H && eyes === H; y++) if (g[y].indexOf("E") >= 0) eyes = y;
    if (top >= 0) {
        var x0 = g[top].indexOf("B"), x1 = g[top].lastIndexOf("B");
        var brim = Math.max(top, Math.min(eyes - 1, top + 1));
        for (y = top; y < brim; y++) for (x = x0; x <= x1; x++) on(x, y, "x");
        for (x = x0 - 1; x <= x1 + 1; x++) on(x, brim, "w");
        if (top > 0) {
            for (x = x0 + 4; x <= x0 + 9; x++) on(x, top - 1, "x");
            on(x0 + 10, top - 1, "w");
        } else {
            on(x1 + 1, top, "w");   // no room above on a hop: the tip flops to the side
        }
    }

    var n = BUDDY_XMAS_GLOW.length, rows = [];
    for (y = 0; y < H; y++) {
        var t = BUDDY_XMAS_TREE[y].split("");
        for (i = 0; i < BUDDY_XMAS_LIGHTS.length; i++) {
            if (BUDDY_XMAS_LIGHTS[i][1] !== y) continue;
            // each light changes colour every 1.6 s and now and then goes dark for a moment
            var dark = (Math.floor(ms / 400) + i * 7) % 13 === 0;
            t[BUDDY_XMAS_LIGHTS[i][0]] = dark ? "a" : BUDDY_XMAS_GLOW[(i + Math.floor(ms / 1600)) % n];
        }
        if (y === 0 && ms % 3000 < 300) t[4] = "i";   // the star twinkles
        rows.push(g[y].join("") + t.join(""));
    }
    return rows;
}

function buddyScene(state, ms) {
    var src = BUDDY[buddyFrameName(state, ms)] || BUDDY.idle;
    if (!buddyIsXmas(ms)) return src.slice();
    var g = [];
    for (var y = 0; y < BUDDY_H; y++) g.push(src[y].split(""));
    return buddyXmas(g, ms);
}
// END BUDDY FRAMES

const BUDDY_BUSY_DECAY = 20 * 60;   // a "working" mark with no hook event for this long counts as idle
const CLAUDE_ACTIVITY = GLib.get_user_cache_dir() + "/taskbar-widgets/claude-activity.json";

// ---- helpers ---------------------------------------------------------------

// Asynchronous file reads with a small cache: readText() returns the contents
// from the last completed read (null until the first one lands) and starts a
// fresh read in the background, so the panel never waits on the filesystem.
const _reads = {};
function readText(path) {
    let e = _reads[path] || (_reads[path] = { text: null, busy: false });
    if (!e.busy) {
        e.busy = true;
        Gio.File.new_for_path(path).load_contents_async(null, (file, res) => {
            try {
                let [ok, bytes] = file.load_contents_finish(res);
                e.text = ok ? new TextDecoder().decode(bytes) : null;
            } catch (err) {
                e.text = null;
            }
            e.busy = false;
        });
    }
    return e.text;
}

// True while /proc/<pid> can be read; unknown counts as alive until the first read lands.
function pidAlive(pid) {
    let path = "/proc/" + pid + "/stat";
    let first = !_reads[path];
    let t = readText(path);
    return first || t !== null;
}

const _dirs = {};
function listDir(path) {
    let e = _dirs[path] || (_dirs[path] = { names: [], busy: false, at: 0 });
    let now = GLib.get_monotonic_time() / 1e6;
    if (!e.busy && (e.at === 0 || now - e.at > 10)) {
        e.busy = true;
        e.at = now;
        Gio.File.new_for_path(path).enumerate_children_async("standard::name", Gio.FileQueryInfoFlags.NONE,
            GLib.PRIORITY_DEFAULT, null, (dir, res) => {
                try {
                    let en = dir.enumerate_children_finish(res);
                    let names = [], info;
                    while ((info = en.next_file(null)) !== null) names.push(info.get_name());
                    en.close(null);
                    e.names = names.sort();
                } catch (err) {
                    e.names = [];
                }
                e.busy = false;
            });
    }
    return e.names;
}

// "#rgb", "#rrggbb", "rgb(r,g,b)", "rgba(r,g,b,a)" -> [r, g, b, a] in 0..1
function parseColor(str, fallback) {
    if (!str || typeof str !== "string") return fallback ? parseColor(fallback) : [1, 1, 1, 1];
    let s = str.trim();
    let m = s.match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i);
    if (m) {
        let h = m[1].length === 3 ? m[1].split("").map((c) => c + c).join("") : m[1];
        return [parseInt(h.substr(0, 2), 16) / 255, parseInt(h.substr(2, 2), 16) / 255, parseInt(h.substr(4, 2), 16) / 255, 1];
    }
    m = s.match(/^rgba?\(([^)]+)\)$/i);
    if (m) {
        let p = m[1].split(",").map((x) => parseFloat(x));
        return [p[0] / 255, p[1] / 255, p[2] / 255, p.length > 3 ? p[3] : 1];
    }
    return fallback ? parseColor(fallback) : [1, 1, 1, 1];
}

function cssColor(c, alpha) {
    let a = alpha === undefined ? c[3] : alpha;
    return "rgba(" + Math.round(c[0] * 255) + "," + Math.round(c[1] * 255) + "," + Math.round(c[2] * 255) + "," + a.toFixed(3) + ")";
}

function fmtDuration(sec) {
    sec = Math.max(0, sec);
    let d = Math.floor(sec / 86400), h = Math.floor((sec % 86400) / 3600), m = Math.floor((sec % 3600) / 60);
    if (d > 0) return d + "d " + h + "h";
    if (h > 0) return h + "h " + String(m).padStart(2, "0") + "m";
    return m + "m";
}

function fmtBytes(n, units) {
    let u = ["B", "K", "M", "G", "T"], i = 0;
    while (n >= 1000 && i < u.length - 1) { n /= 1024; i++; }
    let v = n >= 100 || i === 0 ? n.toFixed(0) : n.toFixed(1);
    return v + (units ? u[i] : "");
}

function fmtRate(n, units) {
    return fmtBytes(n, true) + (units ? "/s" : "");
}

// First sensor file (for example temp1_input) of a hwmon chip; names = [] takes any chip.
function findHwmon(names, file) {
    for (let h of listDir("/sys/class/hwmon")) {
        let base = "/sys/class/hwmon/" + h;
        let name = (readText(base + "/name") || "").trim();
        if ((!names.length || names.indexOf(name) >= 0) && readText(base + "/" + file) !== null) return base + "/" + file;
    }
    return null;
}

// ---- the applet --------------------------------------------------------------

class TaskbarWidgets extends Applet.Applet {
    constructor(metadata, orientation, panelHeight, instanceId) {
        super(orientation, panelHeight, instanceId);
        this.setAllowedLayout(Applet.AllowedLayout.HORIZONTAL);
        this.metadata = metadata;
        this.logi = { list: [], at: 0, busy: false };

        this.settings = new Settings.AppletSettings(this, metadata.uuid, instanceId);
        for (let key of SETTING_KEYS)
            this.settings.bind(key, key, () => this._queueRebuild());

        this.st = {};          // sampler state (previous counters)
        this.hist = {};        // graph history per widget key
        this.gpuHist = [];
        this.custom = {};      // custom command output per command
        this.weather = {};     // weather result per location
        this.nvidia = null;
        this.segs = [];

        this.actor.set_style("padding: 0 3px;");
        this._pill = new St.BoxLayout({ y_align: CENTER, y_expand: true });
        this.actor.add_actor(this._pill);

        this.menuManager = new PopupMenu.PopupMenuManager(this);
        this.menu = new Applet.AppletPopupMenu(this, orientation);
        this.menuManager.addMenu(this.menu);
        this.menu.connect("open-state-changed", (m, open) => { if (open) this._buildMenu(); });

        this._addContextItems();
        this._rebuild();
    }

    // ---- settings and layout -------------------------------------------------

    _queueRebuild() {
        if (this._rebuildId) return;
        this._rebuildId = Mainloop.idle_add(() => {
            this._rebuildId = null;
            this._rebuild();
            return false;
        });
    }

    _widgets() {
        let list = Array.isArray(this.widgets) ? this.widgets : [];
        return list.filter((w) => w && w.enabled && TYPES[w.type]);
    }

    _wkey(w) {
        return w.type + "|" + (w.arg || "");
    }

    _styleOf(w) {
        if (w.style && w.style !== "auto") return w.style;
        return TYPES[w.type].style;
    }

    _colorOf(w) {
        return parseColor(w.color, TYPES[w.type].color);
    }

    _capOf(w) {
        if (w.label && w.label.trim()) return w.label.trim();
        return this.compact ? SHORT[w.type] : TYPES[w.type].cap;
    }

    _textStyle(size, color) {
        let s = "font-size: " + size + "pt; font-weight: bold; color: " + color + ";";
        if (this.font_family && this.font_family.trim()) s += "font-family: \"" + this.font_family.trim() + "\";";
        if (this.text_shadow) s += "text-shadow: 0 0 2px rgba(0,0,0,0.35);";
        return s;
    }

    _rebuild() {
        try {
            this._pill.destroy_all_children();
            this.segs = [];

            let op = Math.max(0, Math.min(100, this.glass_opacity)) / 100;
            let style = "border-radius: " + this.radius + "px; padding: " + this.pad_y + "px " + this.pad_x + "px; spacing: " + this.seg_spacing + "px;";
            if (this.glass_on) {
                let top = parseColor(this.glass_top), bot = parseColor(this.glass_bottom);
                style += "background-gradient-direction: vertical;" +
                    "background-gradient-start: " + cssColor(top, top[3] * op) + ";" +
                    "background-gradient-end: " + cssColor(bot, bot[3] * op) + ";";
                if (this.border_width > 0) style += "border: " + this.border_width + "px solid " + cssColor(parseColor(this.border_color)) + ";";
                if (this.shadow_on) style += "box-shadow: inset 0 1px 0 rgba(255,255,255,0.30);";
            }
            this._pill.set_style(style);
            // Fixed height, centred in the panel with equal space above and below.
            let h = this.strip_height > 0 ? this.strip_height : Math.max(16, (this._panelHeight || 40) - 8);
            this._pill.set_height(Math.min(h, this._panelHeight || h));
            this._pill.translation_y = this.v_offset || 0;
            this.actor.set_style("padding: 0 3px;");

            this._capStyle = this._textStyle(this.caption_size, cssColor(parseColor(this.caption_color)));
            this._valStyle = this._textStyle(this.value_size, cssColor(parseColor(this.value_color))) +
                "min-width: " + (this.compact ? Math.min(this.value_min_width, 24) : this.value_min_width) + "px;";
            this._segStyle = this.compact ? "spacing: 4px; padding: 0 2px;" : "spacing: 6px; padding: 0 4px;";

            let ws = this._widgets();
            if (ws.length === 0) {
                let l = new St.Label({ text: "Taskbar Widgets", y_align: CENTER, style: this._valStyle });
                this._pill.add_actor(l);
            }
            ws.forEach((w, i) => {
                if (i > 0 && this.separators)
                    this._pill.add_actor(new St.Widget({
                        y_align: CENTER, height: Math.round(this.gfx_size * 0.9),
                        style: "width: 1px; margin: 0 " + (this.compact ? 1 : 2) + "px; background-color: " + cssColor(parseColor(this.separator_color)) + ";",
                    }));
                this.segs.push(this._segment(w));
            });

            this._restartTimer();
            this._tick();
            this._restartAnim();
        } catch (e) {
            global.logError("taskbar-widgets rebuild: " + e + "\n" + e.stack);
        }
    }

    _segment(w) {
        let seg = { w: w, listIndex: (this.widgets || []).indexOf(w), key: this._wkey(w), style: this._styleOf(w), color: this._colorOf(w), data: null };
        let box = new St.BoxLayout({ y_align: CENTER, reactive: true, style: this._segStyle });
        seg.box = box;
        box.connect("button-press-event", (actor, ev) => this._dragPress(seg, ev));

        let g = this.gfx_size;
        let bs = Math.max(1, Math.floor(g / BUDDY_H));
        let dims = { ring: [g, g], clock: [g, g], weather: [Math.round(g * 1.2), g], bar: [this.bar_width, g], graph: [this.compact ? Math.min(this.graph_width, 26) : this.graph_width, g], buddy: [buddyScene("idle", Date.now())[0].length * bs, g] }[seg.style];
        seg.bs = bs;
        if (dims) {
            seg.area = new St.DrawingArea({ width: dims[0], height: dims[1], y_align: CENTER });
            seg.area.connect("repaint", (a) => {
                let cr = a.get_context();
                let [aw, ah] = a.get_surface_size();
                try { this._paint(cr, aw, ah, seg); } catch (e) { global.logError(e); }
                cr.$dispose();
            });
            box.add_actor(seg.area);
        }

        let text = new St.BoxLayout({ vertical: true, y_align: CENTER });
        let cap = this._capOf(w) || (w.type === "device_bat" ? (this.compact ? "DEV" : "DEVICE") : "");
        if (this.show_captions && cap) {
            seg.cap = new St.Label({ text: cap, style: this._capStyle });
            seg.cap.clutter_text.set_ellipsize(Pango.EllipsizeMode.NONE);
            text.add_actor(seg.cap);
        }
        seg.val = new St.Label({ text: "--", style: this._valStyle });
        text.add_actor(seg.val);
        box.add_actor(text);
        this._pill.add_actor(box);
        return seg;
    }

    // ---- drag to reorder ------------------------------------------------------
    // Hold left click on a widget and drag it sideways; release to drop.
    // A press without movement stays a normal click.

    _dragPress(seg, ev) {
        if (!this.drag_reorder || ev.get_button() !== 1 || this.segs.length < 2) return Clutter.EVENT_PROPAGATE;
        this._dragEnd();
        this._drag = { seg: seg, x0: ev.get_coords()[0], active: false };
        this._dragId = global.stage.connect("captured-event", (st, e) => this._dragEvent(e));
        return Clutter.EVENT_PROPAGATE;
    }

    _dragEvent(e) {
        let d = this._drag;
        if (!d) return Clutter.EVENT_PROPAGATE;
        let t = e.type();
        if (t === Clutter.EventType.MOTION) {
            let x = e.get_coords()[0];
            if (!d.active && Math.abs(x - d.x0) > 8) {
                d.active = true;
                if (this.menu.isOpen) this.menu.close();
                d.seg.box.opacity = 170;
                global.set_cursor(Cinnamon.Cursor.DND_IN_DRAG);
            }
            if (d.active) {
                d.seg.box.translation_x = x - d.x0;
                this._dragMark(x);
                return Clutter.EVENT_STOP;
            }
        } else if (t === Clutter.EventType.BUTTON_RELEASE) {
            let wasActive = d.active;
            let x = e.get_coords()[0];
            this._dragEnd();
            if (wasActive) {
                this._dropAt(d.seg, x);
                return Clutter.EVENT_STOP;
            }
        }
        return Clutter.EVENT_PROPAGATE;
    }

    _dragTarget(seg, x) {
        let others = this.segs.filter((s) => s !== seg);
        let k = 0;
        for (let o of others) {
            let [ox] = o.box.get_transformed_position();
            if (x > ox + o.box.width / 2) k++;
        }
        return { others: others, k: k };
    }

    _dragMark(x) {
        let { others, k } = this._dragTarget(this._drag.seg, x);
        for (let i = 0; i < others.length; i++) {
            let edge = (i === k) ? "border-left: 2px solid rgba(255,255,255,0.9);" :
                (i === k - 1 && k === others.length) ? "border-right: 2px solid rgba(255,255,255,0.9);" : "";
            others[i].box.set_style(this._segStyle + edge);
        }
    }

    _dragEnd() {
        if (this._dragId) global.stage.disconnect(this._dragId);
        this._dragId = null;
        if (this._drag) {
            this._drag.seg.box.translation_x = 0;
            this._drag.seg.box.opacity = 255;
            for (let s of this.segs) s.box.set_style(this._segStyle);
            global.unset_cursor();
        }
        this._drag = null;
    }

    _dropAt(seg, x) {
        let { others, k } = this._dragTarget(seg, x);
        let list = (this.widgets || []).map((w) => Object.assign({}, w));
        let from = seg.listIndex;
        if (from < 0 || from >= list.length) return;
        // anchor = list index of the widget we land before (or after, at the end)
        let anchor = k < others.length ? others[k].listIndex : others[others.length - 1].listIndex + 1;
        let [item] = list.splice(from, 1);
        if (anchor > from) anchor--;
        list.splice(anchor, 0, item);
        this.settings.setValue("widgets", list);
        this.widgets = list;
        this._queueRebuild();
    }

    _restartTimer() {
        if (this._timer) Mainloop.source_remove(this._timer);
        let ms = Math.max(250, this.refresh_ms || 1000);
        this._timer = Mainloop.timeout_add(ms, () => { this._tick(); return true; });
    }

    // ---- drawing -------------------------------------------------------------

    _alertColor(base, pct) {
        if (pct === null || pct === undefined) return base;
        if (pct >= this.hot_at) return parseColor(this.hot_color);
        if (pct >= this.warn_at) return parseColor(this.warn_color);
        return base;
    }

    _paint(cr, w, h, seg) {
        let d = seg.data || {};
        let c = this._alertColor(seg.color, d.pct);
        let track = parseColor(this.track_color);
        let dim = d.stale ? 0.45 : 1;
        cr.setLineCap(Cairo.LineCap.ROUND);
        cr.setLineJoin(Cairo.LineJoin.ROUND);

        if (seg.style === "ring") {
            let cx = w / 2, cy = h / 2, r = Math.min(w, h) / 2 - this.ring_width / 2 - 0.5;
            cr.setLineWidth(this.ring_width);
            cr.setSourceRGBA(track[0], track[1], track[2], track[3]);
            cr.arc(cx, cy, r, 0, 2 * Math.PI);
            cr.stroke();
            if (d.frac === null || d.frac === undefined) return;
            cr.setSourceRGBA(c[0], c[1], c[2], c[3] * dim);
            let f = Math.max(0.02, Math.min(1, d.frac));
            cr.arc(cx, cy, r, -Math.PI / 2, -Math.PI / 2 + f * 2 * Math.PI);
            cr.stroke();
        } else if (seg.style === "bar") {
            let bh = Math.max(3, this.ring_width + 1), y = (h - bh) / 2;
            this._roundRect(cr, 0, y, w, bh, bh / 2);
            cr.setSourceRGBA(track[0], track[1], track[2], track[3]);
            cr.fill();
            if (d.frac === null || d.frac === undefined) return;
            let f = Math.max(0, Math.min(1, d.frac));
            if (f <= 0) return;
            this._roundRect(cr, 0, y, Math.max(bh, w * f), bh, bh / 2);
            cr.setSourceRGBA(c[0], c[1], c[2], c[3] * dim);
            cr.fill();
        } else if (seg.style === "graph") {
            let pad = 2;
            cr.setSourceRGBA(track[0], track[1], track[2], track[3]);
            cr.rectangle(0, h - pad, w, 1);
            cr.fill();
            let pts = this.hist[seg.key] || [];
            if (pts.length < 2) return;
            let n = Math.max(2, this.graph_points);
            let max = d.scale100 ? 100 : Math.max(1e-9, ...pts);
            let step = w / (n - 1);
            let x0 = w - (pts.length - 1) * step;
            let y = (v) => h - pad - Math.max(0, Math.min(1, v / max)) * (h - 2 * pad);
            if (this.graph_fill) {
                cr.moveTo(x0, h - pad);
                for (let i = 0; i < pts.length; i++) cr.lineTo(x0 + i * step, y(pts[i]));
                cr.lineTo(w, h - pad);
                cr.closePath();
                let grad = new Cairo.LinearGradient(0, 0, 0, h);
                grad.addColorStopRGBA(0, c[0], c[1], c[2], 0.55);
                grad.addColorStopRGBA(1, c[0], c[1], c[2], 0.04);
                cr.setSource(grad);
                cr.fill();
            }
            cr.setLineWidth(1.5);
            cr.setSourceRGBA(c[0], c[1], c[2], c[3]);
            cr.moveTo(x0, y(pts[0]));
            for (let i = 1; i < pts.length; i++) cr.lineTo(x0 + i * step, y(pts[i]));
            cr.stroke();
        } else if (seg.style === "clock") {
            let cx = w / 2, cy = h / 2, r = Math.min(w, h) / 2 - 2;
            cr.setLineWidth(1.8);
            cr.setSourceRGBA(c[0], c[1], c[2], 0.85);
            cr.arc(cx, cy, r, 0, 2 * Math.PI);
            cr.stroke();
            let now = new Date();
            let ha = ((now.getHours() % 12) + now.getMinutes() / 60) / 12 * 2 * Math.PI - Math.PI / 2;
            let ma = now.getMinutes() / 60 * 2 * Math.PI - Math.PI / 2;
            cr.moveTo(cx, cy); cr.lineTo(cx + Math.cos(ha) * r * 0.5, cy + Math.sin(ha) * r * 0.5);
            cr.moveTo(cx, cy); cr.lineTo(cx + Math.cos(ma) * r * 0.78, cy + Math.sin(ma) * r * 0.78);
            cr.stroke();
        } else if (seg.style === "weather") {
            this._paintWeather(cr, w, h, d.icon || "cloud", d.isDay !== false, seg.color);
        } else if (seg.style === "buddy") {
            this._paintBuddy(cr, w, h, seg);
        }
    }

    // ---- Claude buddy animation ----------------------------------------------

    _restartAnim() {
        if (this._anim) Mainloop.source_remove(this._anim);
        this._anim = null;
        if (!this.segs.some((s) => s.style === "buddy")) return;
        this._anim = Mainloop.timeout_add(60, () => { this._animTick(); return true; });
    }

    _animTick() {
        let ms = Date.now();
        for (let seg of this.segs) {
            if (seg.style !== "buddy" || !seg.area) continue;
            let rows = buddyScene(seg.data ? seg.data.buddy : "sleep", ms);
            let key = rows.join("");
            if (key !== seg.sceneKey) {
                seg.sceneKey = key; seg.scene = rows;
                // The shared scene is wider from 1 Dec to 6 Jan (Christmas tree), so the area follows it.
                if (seg.bs && seg.area.width !== rows[0].length * seg.bs) seg.area.set_width(rows[0].length * seg.bs);
                seg.area.queue_repaint();
            }
        }
    }

    _paintBuddy(cr, w, h, seg) {
        let grid = seg.scene || BUDDY.idle;
        if (!this._buddyPal) {
            this._buddyPal = {};
            for (let k in BUDDY_PAL) this._buddyPal[k] = parseColor(BUDDY_PAL[k]);
        }
        let cols = grid[0].length;
        let s = Math.max(1, Math.floor(Math.min(w / cols, h / BUDDY_H)));
        let ox = Math.floor((w - cols * s) / 2), oy = Math.floor((h - BUDDY_H * s) / 2);
        for (let y = 0; y < BUDDY_H; y++) {
            let row = grid[y];
            for (let x = 0; x < cols; x++) {
                let ch = row[x];
                if (ch === ".") continue;
                let c = ch === "B" ? seg.color : this._buddyPal[ch];
                if (!c) continue;
                cr.setSourceRGBA(c[0], c[1], c[2], c[3]);
                cr.rectangle(ox + x * s, oy + y * s, s, s);
                cr.fill();
            }
        }
    }

    _buddyInfo() {
        if (this._cache.buddy) return this._cache.buddy;
        let a = this._claudeActivity();
        let st = a.busy ? "busy" : a.waiting ? "waiting" : a.idle ? "idle" : "sleep";
        let n = a.busy + a.waiting + a.idle;
        let detail = {
            busy: "Claude is working" + (a.busy > 1 ? " in " + a.busy + " sessions" : ""),
            waiting: "Claude is waiting for you" + (a.waiting > 1 ? " in " + a.waiting + " sessions" : ""),
            idle: "Claude is idle (" + n + " session" + (n > 1 ? "s" : "") + " open)",
            sleep: "No Claude Code session is running",
        }[st];
        return (this._cache.buddy = { state: st, detail: detail });
    }

    _claudeActivity() {
        let t = readText(CLAUDE_ACTIVITY);
        let res = { busy: 0, waiting: 0, idle: 0 };
        if (!t) return res;
        let j;
        try { j = JSON.parse(t); } catch (e) { return res; }
        let nowS = Date.now() / 1000;
        for (let k in (j.sessions || {})) {
            let v = j.sessions[k];
            if (!v || !v.state) continue;
            if (v.pid && !pidAlive(v.pid)) continue;   // that Claude Code has exited
            let st = v.state;
            if (st === "busy" && nowS - (v.t || 0) > BUDDY_BUSY_DECAY) st = "idle";
            if (res[st] !== undefined) res[st]++;
        }
        return res;
    }

    _paintWeather(cr, w, h, kind, isDay, sunColor) {
        let s = Math.min(w / 1.2, h);
        let ox = (w - s * 1.2) / 2, oy = (h - s) / 2;
        let X = (v) => ox + v * s, Y = (v) => oy + v * s;
        let sun = sunColor, cloud = [0.93, 0.95, 1.0, 1];

        let drawSun = (cx, cy, r) => {
            if (isDay) {
                cr.setSourceRGBA(sun[0], sun[1], sun[2], 1);
                cr.arc(X(cx), Y(cy), r * s, 0, 2 * Math.PI);
                cr.fill();
                cr.setLineWidth(Math.max(1, s * 0.06));
                for (let i = 0; i < 8; i++) {
                    let a = i * Math.PI / 4;
                    cr.moveTo(X(cx) + Math.cos(a) * r * s * 1.45, Y(cy) + Math.sin(a) * r * s * 1.45);
                    cr.lineTo(X(cx) + Math.cos(a) * r * s * 1.85, Y(cy) + Math.sin(a) * r * s * 1.85);
                }
                cr.stroke();
            } else {
                // crescent moon
                cr.setSourceRGBA(0.95, 0.92, 0.75, 1);
                cr.arc(X(cx), Y(cy), r * s * 1.3, 0, 2 * Math.PI);
                cr.arcNegative(X(cx + r * 0.7), Y(cy - r * 0.45), r * s * 1.1, 2 * Math.PI, 0);
                cr.fill();
            }
        };
        let drawCloud = (cx, cy, k, col) => {
            cr.setSourceRGBA(col[0], col[1], col[2], col[3]);
            cr.newSubPath();
            cr.arc(X(cx - 0.22 * k), Y(cy + 0.04 * k), 0.17 * k * s, 0, 2 * Math.PI);
            cr.newSubPath();
            cr.arc(X(cx + 0.02 * k), Y(cy - 0.08 * k), 0.24 * k * s, 0, 2 * Math.PI);
            cr.newSubPath();
            cr.arc(X(cx + 0.26 * k), Y(cy + 0.05 * k), 0.16 * k * s, 0, 2 * Math.PI);
            cr.fill();
            this._roundRect(cr, X(cx - 0.39 * k), Y(cy + 0.02 * k), 0.81 * k * s, 0.19 * k * s, 0.09 * k * s);
            cr.fill();
        };

        cr.setLineCap(Cairo.LineCap.ROUND);
        if (kind === "clear") { drawSun(0.6, 0.5, 0.2); return; }
        if (kind === "partly") { drawSun(0.42, 0.36, 0.15); drawCloud(0.66, 0.6, 0.95, cloud); return; }
        let grey = kind === "storm" ? [0.70, 0.73, 0.82, 1] : cloud;
        drawCloud(0.6, kind === "cloud" || kind === "fog" ? 0.48 : 0.38, 1.05, grey);
        cr.setLineWidth(Math.max(1.2, s * 0.07));
        if (kind === "rain") {
            cr.setSourceRGBA(0.45, 0.75, 1, 1);
            for (let x of [0.38, 0.6, 0.82]) { cr.moveTo(X(x), Y(0.72)); cr.lineTo(X(x - 0.06), Y(0.92)); }
            cr.stroke();
        } else if (kind === "snow") {
            cr.setSourceRGBA(1, 1, 1, 1);
            for (let x of [0.38, 0.6, 0.82]) { cr.arc(X(x), Y(0.82), s * 0.045, 0, 2 * Math.PI); cr.fill(); }
        } else if (kind === "storm") {
            cr.setSourceRGBA(1, 0.84, 0.25, 1);
            cr.moveTo(X(0.64), Y(0.62)); cr.lineTo(X(0.52), Y(0.8)); cr.lineTo(X(0.62), Y(0.8)); cr.lineTo(X(0.54), Y(0.98));
            cr.stroke();
        } else if (kind === "fog") {
            cr.setSourceRGBA(0.85, 0.87, 0.92, 0.9);
            for (let y of [0.78, 0.92]) { cr.moveTo(X(0.25), Y(y)); cr.lineTo(X(0.95), Y(y)); }
            cr.stroke();
        }
    }

    _roundRect(cr, x, y, w, h, r) {
        cr.newSubPath();
        cr.arc(x + w - r, y + r, r, -Math.PI / 2, 0);
        cr.arc(x + w - r, y + h - r, r, 0, Math.PI / 2);
        cr.arc(x + r, y + h - r, r, Math.PI / 2, Math.PI);
        cr.arc(x + r, y + r, r, Math.PI, 1.5 * Math.PI);
        cr.closePath();
    }

    // ---- sampling ------------------------------------------------------------

    _tick() {
        try {
            this._now = GLib.get_monotonic_time() / 1e6;
            this._ticks = (this._ticks || 0) + 1;
            this._cache = {};
            if (!this._checked && this._ticks < 6) {   // start the reads _firstRun needs
                listDir(HOME + "/.claude");
                this._claude();
                this._power();
                this._pollNvidia();
            }
            let ws = this._widgets();
            if (ws.some((w) => ["gpu", "gpu_temp", "gpu_power", "vram"].indexOf(w.type) >= 0)) this._pollNvidia();

            if (!this._checked && this._ticks >= 6) this._firstRun();

            for (let seg of this.segs) {
                let d = this._read(seg.w) || { text: "n/a", pct: null, frac: null };
                if (seg.style === "buddy") {
                    let b = this._buddyInfo();
                    d.buddy = b.state;
                    d.detail = (d.detail ? d.detail + ". " : "") + b.detail;
                }
                seg.data = d;
                if (seg.style === "graph" && d.graph !== undefined && d.graph !== null) {
                    let hh = this.hist[seg.key] || (this.hist[seg.key] = []);
                    hh.push(d.graph);
                    while (hh.length > this.graph_points) hh.shift();
                }
                if (!seg.val) continue;   // the buddy has no text; its own timer repaints it
                if (seg.val.get_text() !== d.text) {
                    seg.val.set_text(d.text);
                    seg.val.queue_relayout();   // let a wider value grow the strip instead of being cut off
                }
                let style = this._valStyle;
                if (d.stale) style += "color: rgba(255,255,255,0.5);";
                else if (this.color_value_text && d.pct !== null && d.pct !== undefined && d.pct >= this.warn_at)
                    style += "color: " + cssColor(this._alertColor([1, 1, 1, 1], d.pct)) + ";";
                seg.val.set_style(style);
                if (seg.cap && d.cap && seg.cap.get_text() !== d.cap) seg.cap.set_text(d.cap);
                if (seg.area) seg.area.queue_repaint();
            }
            this._updateTooltip();
            if (this.menu.isOpen) this._refreshMenuDetails();
        } catch (e) {
            global.logError("taskbar-widgets tick: " + e + "\n" + e.stack);
        }
    }

    // Once on a new computer, a few seconds in (sensor reads have landed by then): start with
    // the widgets this machine can fill. Only touches the untouched default list.
    _firstRun() {
        this._checked = true;
        if (this.settings.getValue("first_run_done")) return;
        this.settings.setValue("first_run_done", true);
        let same = (a, b) => a.length === b.length && a.every((w, i) => ["type", "enabled", "arg", "style"].every((k) => w[k] === b[i][k]));
        if (!same(this.widgets || [], this.settings.getDefaultValue("widgets") || [])) return;
        let has = {
            claude_week: listDir(HOME + "/.claude").length > 0 || !!this._claude(),
            gpu: !!this._gpuDev() || !!this.nvidia,
        };
        has.battery = has.bat_time = has.bat_power = !!this._power();
        let list = this.widgets.map((w) => w.type in has ? Object.assign({}, w, { enabled: has[w.type] }) : Object.assign({}, w));
        this.settings.setValue("widgets", list);
        this.widgets = list;
        this._queueRebuild();
    }

    _rate(name, value) {
        // Per-second rate of a growing counter.
        let prev = this.st[name];
        this.st[name] = { v: value, t: this._now };
        if (!prev || this._now <= prev.t || value < prev.v) return null;
        return (value - prev.v) / (this._now - prev.t);
    }

    _meminfo() {
        if (this._cache.mem) return this._cache.mem;
        let t = readText("/proc/meminfo") || "";
        let get = (k) => { let m = t.match(new RegExp("^" + k + ":\\s+(\\d+)", "m")); return m ? Number(m[1]) * 1024 : 0; };
        return (this._cache.mem = {
            total: get("MemTotal"), avail: get("MemAvailable"),
            swapTotal: get("SwapTotal"), swapFree: get("SwapFree"),
        });
    }

    _cpu() {
        if (this._cache.cpu !== undefined) return this._cache.cpu;
        let stat = readText("/proc/stat");
        if (stat === null) return (this._cache.cpu = this._lastCpu === undefined ? null : this._lastCpu);
        let line = stat.split("\n")[0].trim().split(/\s+/).slice(1).map(Number);
        let idle = line[3] + (line[4] || 0);
        let total = line.reduce((a, b) => a + b, 0);
        let prev = this.st.cpu;
        this.st.cpu = { idle: idle, total: total };
        let pct = this._lastCpu === undefined ? null : this._lastCpu;
        if (prev && total > prev.total) pct = Math.round(100 * (1 - (idle - prev.idle) / (total - prev.total)));
        this._lastCpu = pct;
        return (this._cache.cpu = pct);
    }

    _gpuDev() {
        if (this._gpuDevPath) return this._gpuDevPath;
        for (let c of listDir("/sys/class/drm")) {
            if (!/^card\d+$/.test(c)) continue;
            let p = "/sys/class/drm/" + c + "/device";
            if (readText(p + "/gpu_busy_percent") !== null) { this._gpuDevPath = p; break; }
        }
        return this._gpuDevPath || null;
    }

    _pollNvidia() {
        // Give the AMD sysfs probe a few seconds before falling back to nvidia-smi.
        if (this._gpuDev() || this._nvidiaMissing || this._nvidiaBusy) return;
        if ((this._ticks || 0) < 3) return;
        if (this._nvidiaAt && this._now - this._nvidiaAt < 2) return;
        this._nvidiaBusy = true;
        this._nvidiaAt = this._now;
        let ok = this._spawn(["nvidia-smi", "--query-gpu=utilization.gpu,temperature.gpu,memory.used,memory.total,power.draw", "--format=csv,noheader,nounits"],
            (out) => {
                this._nvidiaBusy = false;
                let p = (out || "").split("\n")[0].split(",").map((x) => parseFloat(x));
                if (p.length >= 4 && !isNaN(p[0])) this.nvidia = { util: p[0], temp: p[1], used: p[2] * 1048576, total: p[3] * 1048576, power: p[4] };
            });
        if (!ok) { this._nvidiaBusy = false; this._nvidiaMissing = true; }
    }

    // Batteries of this computer itself (a wireless mouse also shows up here, with scope "Device").
    _laptopBatteries() {
        let base = "/sys/class/power_supply/";
        return listDir("/sys/class/power_supply").filter((n) => (readText(base + n + "/type") || "").trim() === "Battery" &&
            (readText(base + n + "/scope") || "").trim() !== "Device");
    }

    // Charge, watts, time left and health over all laptop batteries together, or null.
    _power() {
        if (this._cache.power !== undefined) return this._cache.power;
        let now = 0, full = 0, design = 0, watts = 0, cycles = 0, found = 0, states = [], hasW = false;
        for (let n of this._laptopBatteries()) {
            let num = (f) => { let t = readText("/sys/class/power_supply/" + n + "/" + f); let v = t === null ? NaN : Number(t); return isNaN(v) ? null : v; };
            let volt = num("voltage_now");
            let vd = num("voltage_min_design") || volt;
            // energy_* is in microwatt hours; charge_* is in microamp hours, times volts
            let wh = (what) => { let e = num("energy_" + what), c = num("charge_" + what);
                return e !== null ? e / 1e6 : c !== null && vd ? c * vd / 1e12 : null; };
            let e = wh("now"), f = wh("full");
            if (f === null) continue;
            found++;
            full += f;
            now += e !== null ? e : f * (num("capacity") || 0) / 100;
            design += wh("full_design") || f;
            cycles = Math.max(cycles, num("cycle_count") || 0);
            let p = num("power_now"), c = num("current_now");
            let w = p !== null ? Math.abs(p) / 1e6 : c !== null && volt !== null ? Math.abs(c) * volt / 1e12 : null;
            if (w !== null) { watts += w; hasW = true; }
            states.push((readText("/sys/class/power_supply/" + n + "/status") || "").trim());
        }
        if (!found) return (this._cache.power = null);
        let state = states.indexOf("Discharging") >= 0 ? "Discharging" : states.indexOf("Charging") >= 0 ? "Charging" : states[0];
        // The time uses a slow average of the watts, so it does not jump with every reading.
        let A = this.st.power;
        if (!A || A.state !== state) A = this.st.power = { state: state, avg: 0, n: 0 };
        if (hasW && watts > 0.05 && this._now !== A.at) {
            A.n = Math.min(60, A.n + 1);
            A.avg += (watts - A.avg) / A.n;
            A.at = this._now;
        }
        let secs = null;
        if (A.avg > 0.05 && state === "Discharging") secs = now / A.avg * 3600;
        else if (A.avg > 0.05 && state === "Charging") secs = Math.max(0, full - now) / A.avg * 3600;
        if (secs !== null && secs > 7 * 86400) secs = null;
        return (this._cache.power = { state: state, watts: hasW ? watts : null, secs: secs, now: now, full: full, design: design,
            health: design ? Math.min(100, Math.round(100 * full / design)) : null, cycles: cycles, charge: full ? now / full : null });
    }

    _powerText(b) {
        let bits = [];
        if (b.secs !== null) bits.push(fmtDuration(b.secs) + (b.state === "Charging" ? " until full" : " left"));
        if (b.watts !== null && b.watts > 0.05) bits.push(b.watts.toFixed(1) + " W " + (b.state === "Charging" ? "going in" : "in use"));
        return bits.join(", ");
    }

    _claude() {
        if (this._cache.claude !== undefined) return this._cache.claude;
        let files = this.claude_file && this.claude_file.trim()
            ? [this.claude_file.trim().replace(/^~/, HOME)] : CLAUDE_AUTO_FILES;
        let res = null;
        for (let f of files) {
            let t = readText(f);
            if (!t) continue;
            try {
                let j = JSON.parse(t);
                res = { rl: j.rate_limits || j, saved: j.saved_at || null };
                break;
            } catch (e) { /* next */ }
        }
        return (this._cache.claude = res);
    }

    // Run argv asynchronously; cb(stdout, stderr). Never blocks the panel.
    // Returns false when the program cannot be started (for example not installed).
    _spawn(argv, cb) {
        let proc;
        try {
            proc = new Gio.Subprocess({ argv: argv, flags: Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_PIPE });
            proc.init(null);
        } catch (e) {
            cb("", String(e));
            return false;
        }
        proc.communicate_utf8_async(null, null, (p, res) => {
            let out = "", err = "";
            try { [, out, err] = p.communicate_utf8_finish(res); } catch (e) { err = String(e); }
            cb(out || "", err || "");
        });
        return true;
    }

    // GET a page with curl, or wget where curl is not installed. cb(body, error)
    _get(url, cb) {
        let wget = () => this._spawn(["wget", "-q", "-O", "-", "-T", "15", "-t", "1", url], (out, err) => cb(out, err));
        if (this._noCurl) { wget(); return; }
        let started = false;   // a program that is missing calls back at once, before this turns true
        started = this._spawn(["curl", "-s", "-m", "15", url], (out, err) => { if (started) cb(out, err); });
        if (!started) { this._noCurl = true; wget(); }
    }

    _shell(cmd, cb) {
        this._spawn(["sh", "-c", cmd], cb || (() => {}));
    }

    _customOutput(cmd) {
        let c = this.custom[cmd] || (this.custom[cmd] = { out: null, at: 0, busy: false });
        if (!c.busy && (c.at === 0 || this._now - c.at >= Math.max(1, this.custom_every))) {
            c.busy = true;
            c.at = this._now;
            this._shell(cmd, (out, err) => {
                c.busy = false;
                let line = (out || err).split("\n").find((l) => l.trim()) || "";
                c.out = line.trim();
            });
        }
        return c.out;
    }

    _weatherFor(loc) {
        let ck = loc + "|" + this.weather_units;   // a unit change is a new reading
        let c = this.weather[ck] || (this.weather[ck] = { data: null, at: 0, busy: false, err: null });
        let every = Math.max(5, this.weather_every) * 60;
        let retry = c.err ? 30 : every;
        if (!c.busy && (c.at === 0 || this._now - c.at >= retry)) {
            let m = loc.match(/^\s*(-?\d+(\.\d+)?)\s*,\s*(-?\d+(\.\d+)?)\s*$/);
            if (!m) { c.err = _("Location not understood. Click to pick your city.") ; c.bad = true; return c; }
            c.busy = true;
            c.at = this._now;
            let unit = this.weather_units === "fahrenheit" ? "&temperature_unit=fahrenheit&wind_speed_unit=mph" : "";
            let url = "https://api.open-meteo.com/v1/forecast?latitude=" + m[1] + "&longitude=" + m[3] +
                "&current=temperature_2m,apparent_temperature,relative_humidity_2m,weather_code,wind_speed_10m,is_day" +
                "&daily=temperature_2m_max,temperature_2m_min,precipitation_probability_max&timezone=auto&forecast_days=1" + unit;
            this._get(url, (out) => {
                c.busy = false;
                try {
                    let j = JSON.parse(out);
                    if (!j.current) throw new Error(j.reason || "no data");
                    c.data = j;
                    c.err = null;
                    c.got = Date.now() / 1000;
                } catch (e) {
                    c.err = _("No answer from the weather service, trying again soon");
                }
            });
        }
        return c;
    }

    // Peripheral batteries from the UPower service, read over D-Bus asynchronously
    // every 30 s. Returns the last completed list ([] until the first answer).
    _upDevices() {
        let U = this._up || (this._up = { list: [], at: 0, busy: false });
        if (!U.busy && (U.at === 0 || this._now - U.at >= 30)) {
            U.busy = true;
            U.at = this._now;
            this._upFetch((list) => { U.list = list; U.busy = false; });
        }
        return U.list.filter((d) => !d.power_supply && d.is_present !== false && d.kind !== 1 && d.kind !== 2 && d.model);
    }

    _upFetch(done) {
        const NAME = "org.freedesktop.UPower";
        let bus;
        try { bus = Gio.DBus.system; } catch (e) { done([]); return; }
        bus.call(NAME, "/org/freedesktop/UPower", NAME, "EnumerateDevices", null, new GLib.VariantType("(ao)"),
            Gio.DBusCallFlags.NONE, 5000, null, (conn, res) => {
                let paths;
                try { paths = conn.call_finish(res).deepUnpack()[0]; } catch (e) { done([]); return; }
                if (!paths.length) { done([]); return; }
                let list = [], left = paths.length;
                for (let path of paths) {
                    conn.call(NAME, path, "org.freedesktop.DBus.Properties", "GetAll",
                        new GLib.Variant("(s)", [NAME + ".Device"]), new GLib.VariantType("(a{sv})"),
                        Gio.DBusCallFlags.NONE, 5000, null, (c, r) => {
                            try {
                                let p = c.call_finish(r).recursiveUnpack()[0];
                                list.push({ model: p.Model, kind: p.Type, percentage: p.Percentage, battery_level: p.BatteryLevel,
                                    state: p.State, power_supply: p.PowerSupply, native_path: p.NativePath, is_present: p.IsPresent });
                            } catch (e) { /* skip this device */ }
                            if (--left === 0) done(list);
                        });
                }
            });
    }

    _logiList() {
        // Exact % from Logitech HID++ devices (the kernel may only give a level).
        if (!this.logi_enabled) return [];
        let L = this.logi;
        let every = Math.max(1, this.logi_every) * 60;
        if (!L.busy && (L.at === 0 || this._now - L.at >= every)) {
            L.busy = true;
            L.at = this._now;
            this._spawn(["python3", this.metadata.path + "/logi_battery.py"], (out) => {
                L.busy = false;
                let got = null;
                try { got = JSON.parse(out.trim().split("\n").pop()); } catch (e) { /* keep last */ }
                if (got && got.length) L.list = got;
                else L.at = this._now - every + 30;   // nothing answered: try again in 30 s, keep last value
            });
        }
        return L.list || [];
    }

    _pctData(pct, text, detail) {
        return { pct: pct, frac: pct === null ? null : pct / 100, graph: pct, scale100: true, text: text, detail: detail };
    }

    _read(w) {
        let U = this.show_units;
        let pc = (v) => v === null || v === undefined ? "--" : v + (U ? "%" : "");
        switch (w.type) {
        case "cpu": {
            let p = this._cpu();
            return this._pctData(p, pc(p), "CPU " + pc(p) + " across " + GLib.get_num_processors() + " threads");
        }
        case "ram": {
            let m = this._meminfo();
            let used = m.total - m.avail;
            let p = m.total ? Math.round(100 * used / m.total) : null;
            return this._pctData(p, pc(p), "RAM " + fmtBytes(used, true) + " of " + fmtBytes(m.total, true) + " used");
        }
        case "swap": {
            let m = this._meminfo();
            if (!m.swapTotal) return { pct: null, frac: null, text: U ? "off" : "--", detail: "No swap" };
            let used = m.swapTotal - m.swapFree;
            let p = Math.round(100 * used / m.swapTotal);
            return this._pctData(p, pc(p), "Swap " + fmtBytes(used, true) + " of " + fmtBytes(m.swapTotal, true) + " used");
        }
        case "load": {
            let l = (readText("/proc/loadavg") || "0 0 0").split(" ").map(Number);
            let n = GLib.get_num_processors();
            let p = Math.round(100 * l[0] / n);
            return { pct: p, frac: Math.min(1, l[0] / n), graph: l[0], text: l[0].toFixed(2),
                detail: "Load " + l.slice(0, 3).map((x) => x.toFixed(2)).join(" / ") + " (1/5/15 min, " + n + " threads)" };
        }
        case "uptime": {
            let s = parseFloat((readText("/proc/uptime") || "0").split(" ")[0]);
            let boot = GLib.DateTime.new_now_local().add_seconds(-s);
            let up = this.compact ? fmtDuration(s).replace(" ", "").replace(/h0(\d)m/, "h$1m") : fmtDuration(s);
            return { pct: null, frac: null, text: up, detail: "Up " + fmtDuration(s) + ", since " + boot.format("%a %d %b %H:%M") };
        }
        case "gpu": {
            let dev = this._gpuDev();
            let raw = null;
            if (dev) raw = parseInt(readText(dev + "/gpu_busy_percent"), 10);
            else if (this.nvidia) raw = this.nvidia.util;
            if (raw === null || isNaN(raw)) return { pct: null, frac: null, text: "n/a", detail: "No GPU busy counter (AMD sysfs or nvidia-smi) found" };
            this.gpuHist.push(Math.max(0, Math.min(100, raw)));
            while (this.gpuHist.length > Math.max(1, this.smooth_samples)) this.gpuHist.shift();
            let p = Math.round(this.gpuHist.reduce((a, b) => a + b, 0) / this.gpuHist.length);
            return this._pctData(p, pc(p), "GPU " + pc(p) + " busy");
        }
        case "vram": {
            let dev = this._gpuDev();
            let used = null, total = null;
            let vu = dev ? readText(dev + "/mem_info_vram_used") : null;
            let vt = dev ? readText(dev + "/mem_info_vram_total") : null;
            if (vu !== null && vt !== null) {
                used = Number(vu);
                total = Number(vt);
            } else if (this.nvidia) { used = this.nvidia.used; total = this.nvidia.total; }
            if (!total) return { pct: null, frac: null, text: "n/a", detail: "No VRAM counter found" };
            let p = Math.round(100 * used / total);
            return this._pctData(p, pc(p), "VRAM " + fmtBytes(used, true) + " of " + fmtBytes(total, true));
        }
        case "cpu_temp":
        case "gpu_temp": {
            let names = w.arg && w.arg.trim() ? [w.arg.trim()]
                : (w.type === "cpu_temp" ? ["k10temp", "coretemp", "zenpower", "cpu_thermal", "acpitz"] : ["amdgpu", "nouveau", "radeon", "i915", "xe"]);
            let ck = "hw|" + names.join(",");
            if (!this.st[ck]) this.st[ck] = findHwmon(names, "temp1_input");   // retried until the async reads land
            let t = null;
            if (this.st[ck]) t = Number(readText(this.st[ck])) / 1000;
            else if (w.type === "gpu_temp" && this.nvidia) t = this.nvidia.temp;
            if (t === null || isNaN(t)) return { pct: null, frac: null, text: "n/a", detail: "No " + names.join("/") + " sensor" };
            let r = Math.round(t);
            return { pct: r, frac: Math.min(1, t / 100), graph: t, scale100: true, text: r + (U ? "°C" : "°"),
                detail: (w.type === "cpu_temp" ? "CPU " : "GPU ") + t.toFixed(1) + " °C" };
        }
        case "disk": {
            let path = (w.arg && w.arg.trim()) || "/";
            let ck = "disk|" + path;
            let c = this.st[ck];
            if (!c || this._now - c.at > 10) {
                try {
                    let info = Gio.File.new_for_path(path).query_filesystem_info("filesystem::size,filesystem::free", null);
                    c = this.st[ck] = { size: info.get_attribute_uint64("filesystem::size"), free: info.get_attribute_uint64("filesystem::free"), at: this._now };
                } catch (e) {
                    return { pct: null, frac: null, text: "n/a", detail: "Cannot read " + path };
                }
            }
            let used = c.size - c.free;
            let p = c.size ? Math.round(100 * used / c.size) : null;
            return this._pctData(p, pc(p), "Disk " + path + ": " + fmtBytes(c.free, true) + " free of " + fmtBytes(c.size, true));
        }
        case "disk_io": {
            if (this._cache.io === undefined) {
                let sum = 0;
                let ds = readText("/proc/diskstats");
                for (let line of (ds || "").split("\n")) {
                    let f = line.trim().split(/\s+/);
                    // whole disks only (partitions would double count)
                    if (f.length < 10 || !/^(sd[a-z]+|vd[a-z]+|xvd[a-z]+|hd[a-z]+|nvme\d+n\d+|mmcblk\d+)$/.test(f[2])) continue;
                    sum += Number(f[5]) + Number(f[9]);
                }
                this._cache.io = ds === null ? null : this._rate("io", sum * 512);
            }
            let r = this._cache.io;
            return { pct: null, frac: null, graph: r || 0, text: r === null ? "--" : fmtRate(r, U), detail: "Disk read + write " + (r === null ? "--" : fmtRate(r, true)) };
        }
        case "net_down":
        case "net_up": {
            let iface = (w.arg && w.arg.trim()) || "";
            let ck = "net|" + iface;
            if (this._cache[ck] === undefined) {
                let rx = 0, tx = 0;
                let nd = readText("/proc/net/dev");
                for (let line of (nd || "").split("\n").slice(2)) {
                    let parts = line.split(":");
                    if (parts.length < 2) continue;
                    let name = parts[0].trim();
                    if (iface ? name !== iface : (name === "lo" || /^(veth|docker|br-|virbr)/.test(name))) continue;
                    let f = parts[1].trim().split(/\s+/).map(Number);
                    rx += f[0]; tx += f[8];
                }
                this._cache[ck] = nd === null ? { rx: null, tx: null } : { rx: this._rate(ck + "rx", rx), tx: this._rate(ck + "tx", tx) };
            }
            let r = w.type === "net_down" ? this._cache[ck].rx : this._cache[ck].tx;
            return { pct: null, frac: null, graph: r || 0, text: r === null ? "--" : fmtRate(r, U),
                detail: (w.type === "net_down" ? "Download " : "Upload ") + (r === null ? "--" : fmtRate(r, true)) + (iface ? " on " + iface : " (all interfaces)") };
        }
        case "battery": {
            let name = (w.arg && w.arg.trim()) || null;
            if (!name) {
                let all = this._laptopBatteries();
                name = all.find((n) => /^BAT/.test(n)) || all[0];
            }
            if (!name) return { pct: null, frac: null, text: "n/a", detail: "No battery found" };
            let base = "/sys/class/power_supply/" + name;
            let cap = readText(base + "/capacity");
            let p = cap !== null ? parseInt(cap, 10) : BATTERY_LEVELS[(readText(base + "/capacity_level") || "").trim()];
            let status = (readText(base + "/status") || "").trim();
            let model = (readText(base + "/model_name") || name).trim();
            if (p === undefined || p === null || isNaN(p)) return { pct: null, frac: null, text: "?", detail: model + ": " + status };
            // Alerts run the other way for batteries: low is bad.
            let alert = p <= 10 ? this.hot_at : (p <= 20 ? this.warn_at : 0);
            return { pct: alert, frac: p / 100, graph: p, scale100: true,
                text: (cap === null ? "~" : "") + p + (U ? "%" : "") + (status === "Charging" ? "+" : ""),
                detail: model + ": " + p + "% " + (cap === null ? "(level only) " : "") + status.toLowerCase() +
                    (this._power() && this._powerText(this._power()) ? ", " + this._powerText(this._power()) : "") };
        }
        case "bat_time": {
            let b = this._power();
            if (!b) return { pct: null, frac: null, text: "n/a", detail: "No battery found" };
            let cap = w.label && w.label.trim() ? null : b.state === "Charging" ? (this.compact ? "FULL" : "UNTIL FULL") : TYPES.bat_time.cap;
            if (cap && this.compact && b.state !== "Charging") cap = SHORT.bat_time;
            if (b.secs === null) {
                let plugged = b.state !== "Discharging";
                return { pct: null, frac: b.charge, cap: cap, text: plugged && b.state !== "Charging" ? "AC" : "...",
                    detail: plugged && b.state !== "Charging" ? "Plugged in, not charging (" + b.state.toLowerCase() + ")" : "Working out the time left" };
            }
            let mins = b.secs / 60;
            return { pct: b.state === "Charging" ? null : mins <= 10 ? this.hot_at : mins <= 30 ? this.warn_at : null, frac: b.charge, cap: cap,
                text: this.compact ? fmtDuration(b.secs).replace(" ", "") : fmtDuration(b.secs),
                detail: (b.state === "Charging" ? "Full in about " : "Battery lasts about ") + fmtDuration(b.secs) + " at this rate" };
        }
        case "bat_power": {
            let b = this._power();
            if (!b || b.watts === null) return { pct: null, frac: null, text: "n/a", detail: b ? "This battery does not report watts" : "No battery found" };
            return { pct: null, frac: null, graph: b.watts, text: (b.state === "Charging" ? "+" : "") + b.watts.toFixed(b.watts < 100 ? 1 : 0) + (U ? "W" : ""),
                detail: "Battery " + b.watts.toFixed(1) + " W " + (b.state === "Charging" ? "going in" : "in use") +
                    ", " + b.now.toFixed(1) + " of " + b.full.toFixed(1) + " Wh stored" };
        }
        case "bat_health": {
            let b = this._power();
            if (!b || b.health === null) return { pct: null, frac: null, text: "n/a", detail: "No battery found" };
            return { pct: b.health < 50 ? this.warn_at : null, frac: b.health / 100, graph: b.health, scale100: true, text: pc(b.health),
                detail: "Battery health " + b.health + "%: holds " + b.full.toFixed(1) + " Wh, " + b.design.toFixed(1) + " Wh when new" +
                    (b.cycles ? ", " + b.cycles + " charge cycles" : "") };
        }
        case "gpu_power": {
            let chips = ["amdgpu", "nouveau", "radeon", "i915", "xe"];
            if (!this.st.gpuW) this.st.gpuW = findHwmon(chips, "power1_average") || findHwmon(chips, "power1_input");
            let v = this.st.gpuW ? Number(readText(this.st.gpuW)) / 1e6 : this.nvidia ? this.nvidia.power : NaN;
            if (v === undefined || isNaN(v)) return { pct: null, frac: null, text: "n/a", detail: "This graphics card does not report its power" };
            return { pct: null, frac: null, graph: v, text: Math.round(v) + (U ? "W" : ""), detail: "GPU " + v.toFixed(1) + " W" };
        }
        case "cpu_freq": {
            let F = this.st.freq || (this.st.freq = { at: 0, avg: null, max: null });
            if (this._now - F.at >= 2) {
                let mhz = (readText("/proc/cpuinfo") || "").match(/^cpu MHz\s*:\s*[\d.]+/gm);
                if (mhz) {
                    let v = mhz.map((l) => parseFloat(l.split(":")[1]));
                    this.st.freq = F = { at: this._now, avg: v.reduce((a, b) => a + b, 0) / v.length / 1000, max: Math.max(...v) / 1000 };
                }
            }
            if (F.avg === null) return { pct: null, frac: null, text: "n/a", detail: "No CPU speed reading" };
            return { pct: null, frac: null, graph: F.avg, text: F.avg.toFixed(1) + (U && !this.compact ? "GHz" : ""),
                detail: "CPU speed " + F.avg.toFixed(2) + " GHz average, fastest core " + F.max.toFixed(2) + " GHz" };
        }
        case "fan": {
            let ck = "fan|" + (w.arg || "").trim();
            if (!this.st[ck]) this.st[ck] = findHwmon(w.arg && w.arg.trim() ? [w.arg.trim()] : [], "fan1_input");
            let v = this.st[ck] ? parseInt(readText(this.st[ck]), 10) : NaN;
            if (isNaN(v)) return { pct: null, frac: null, text: "n/a", detail: "No fan sensor found" };
            return { pct: null, frac: null, graph: v, text: String(v), detail: "Fan " + v + " turns per minute" };
        }
        case "wifi": {
            let line = (readText("/proc/net/wireless") || "").split("\n").slice(2).find((l) => l.indexOf(":") > 0);
            if (!line) return { pct: null, frac: null, text: "off", detail: "Wi-Fi is not connected" };
            let f = line.split(":")[1].trim().split(/\s+/).map(parseFloat);
            let p = Math.max(0, Math.min(100, Math.round(100 * f[1] / 70)));
            // Low is bad here, as with batteries.
            return { pct: p <= 15 ? this.hot_at : p <= 30 ? this.warn_at : null, frac: p / 100, graph: p, scale100: true, text: pc(p),
                detail: "Wi-Fi signal " + p + "% (" + Math.round(f[2]) + " dBm) on " + line.split(":")[0].trim() };
        }
        case "device_bat": {
            let devs = this._upDevices();
            let logi = this._logiList();
            let want = (w.arg || "").trim().toLowerCase();
            let match = (name) => !want || (name || "").toLowerCase().indexOf(want) >= 0;
            let d = devs.find((x) => match(x.model) || (want && (x.native_path || "").toLowerCase().indexOf(want) >= 0));
            let lg = logi.find((x) => d ? (x.name || "").toLowerCase() === (d.model || "").toLowerCase() : match(x.name));
            if (!d && !lg) return { pct: null, frac: null, text: "off", cap: want ? want.toUpperCase().substr(0, 10) : "DEVICE",
                detail: (want ? "\"" + w.arg + "\" not connected" : "No wireless device batteries found") +
                    (devs.length ? ". Seen: " + devs.map((x) => x.model).join(", ") : "") };
            let kind = d ? ((this.compact ? UP_SHORT : UP_KINDS)[d.kind] || (this.compact ? "DEV" : "DEVICE")) : (this.compact ? "DEV" : "DEVICE");
            let model = d ? d.model : lg.name;
            let p, text, charging, how;
            if (lg && lg.percent) {
                p = lg.percent; text = p + (U ? "%" : ""); charging = lg.charging; how = "read from the device (HID++ " + lg.source + ")";
            } else {
                let lvl = UP_LEVELS[d.battery_level];
                p = lvl ? lvl[0] : Math.round(d.percentage);
                text = lvl ? lvl[1] : p + (U ? "%" : "");
                charging = d.state === 1;
                how = lvl ? "level " + lvl[1].toLowerCase() + " only (device reports no exact %)" : "via UPower";
            }
            let alert = p <= 10 ? this.hot_at : (p <= 20 ? this.warn_at : 0);
            return { pct: alert, frac: p / 100, graph: p, scale100: true, text: text + (charging ? "+" : ""),
                cap: w.label && w.label.trim() ? null : kind,
                detail: model + ": " + p + "%" + (charging ? ", charging" : "") + ", " + how };
        }
        case "clock": {
            let now = GLib.DateTime.new_now_local();
            let fmt = (w.arg && w.arg.trim()) || "%H:%M";
            return { pct: null, frac: null, text: now.format(fmt) || "?", detail: now.format("%A %d %B %Y, %H:%M:%S") };
        }
        case "custom": {
            let cmd = (w.arg || "").trim();
            if (!cmd) return { pct: null, frac: null, text: "set up", setup: true, detail: _("Click to type a command") };
            let out = this._customOutput(cmd);
            if (out === null) return { pct: null, frac: null, text: "…", detail: cmd };
            let num = /^-?\d+(\.\d+)?%?$/.test(out) ? parseFloat(out) : null;
            if (num !== null && num >= 0 && num <= 100)
                return { pct: num, frac: num / 100, graph: num, scale100: true, text: out, detail: cmd + " = " + out };
            return { pct: null, frac: null, graph: num, text: out.length > 24 ? out.substr(0, 23) + "…" : out, detail: cmd + " = " + out };
        }
        case "weather": {
            let loc = (w.arg || "").trim();
            if (!loc) return { pct: null, frac: null, text: _("Set city"), setup: true, icon: "partly", detail: _("Weather: click to choose your city") };
            let c = this._weatherFor(loc);
            if (!c.data) return { pct: null, frac: null, text: c.err ? "n/a" : "…", setup: !!c.bad, icon: "cloud", detail: c.err || "Fetching weather" };
            let cur = c.data.current, day = c.data.daily || {};
            let u = (c.data.current_units || {}).temperature_2m || "°";
            let wmo = WMO[cur.weather_code] || ["Code " + cur.weather_code, "cloud"];
            let t = Math.round(cur.temperature_2m);
            let hi = day.temperature_2m_max ? Math.round(day.temperature_2m_max[0]) : null;
            let lo = day.temperature_2m_min ? Math.round(day.temperature_2m_min[0]) : null;
            let rain = day.precipitation_probability_max ? day.precipitation_probability_max[0] : null;
            let capTxt = { condition: this.compact ? "WX" : wmo[0].toUpperCase(),
                feels: (this.compact ? "FL " : "FEELS ") + Math.round(cur.apparent_temperature) + "°",
                range: hi !== null ? lo + (this.compact ? "/" : "° / ") + hi + "°" : null }[this.weather_caption] || null;
            if (w.label && w.label.trim()) capTxt = null;
            return { pct: null, frac: null, icon: wmo[1], isDay: cur.is_day !== 0, cap: capTxt,
                text: t + (U && !this.compact ? u.replace(/\s/g, "") : "°"),
                detail: (w.place ? w.place.split(",")[0] + ": " : "") + wmo[0] + ", " + cur.temperature_2m + " " + u + " (feels " + cur.apparent_temperature + ")" +
                    (hi !== null ? ", today " + lo + " to " + hi : "") + (rain !== null ? ", rain " + rain + "%" : "") +
                    ", humidity " + cur.relative_humidity_2m + "%, wind " + Math.round(cur.wind_speed_10m) + " " + ((c.data.current_units || {}).wind_speed_10m || "") +
                    (c.err ? " (last update failed)" : "") };
        }
        case "claude_week": {
            let c = this._claude();
            let win = c && c.rl ? c.rl.seven_day : null;
            if (!win || win.used_percentage === undefined)
                return { pct: null, frac: null, text: "--", setup: true, detail: _("Claude: no reading yet. Click to connect Claude Code.") };
            let nowS = Date.now() / 1000;
            let rolled = win.resets_at && win.resets_at < nowS;
            let age = c.saved ? nowS - c.saved : null;
            let stale = rolled || (age !== null && age > this.claude_stale_hours * 3600);
            let p = rolled ? 0 : Math.round(win.used_percentage);
            let left = win.resets_at && !rolled ? fmtDuration(win.resets_at - nowS) : null;
            let capTxt = null;
            if (this.claude_show_reset && left && !(w.label && w.label.trim()))
                capTxt = (this.compact ? "CL " : "CLAUDE · ") + left.split(" ")[0];
            let d = this._pctData(p, pc(p), "Claude weekly limit " + p + "% used" +
                (left ? ", resets in " + left : rolled ? ", window has reset" : "") +
                (age !== null ? " (reading " + fmtDuration(age) + " old" + (stale ? ", stale" : "") + ")" : ""));
            d.stale = stale;
            d.cap = capTxt;
            return d;
        }
        }
        return null;
    }

    _updateTooltip() {
        let lines = this.segs.map((s) => s.data && s.data.detail ? s.data.detail : null).filter(Boolean);
        let what = { menu: "menu", stats: "Claude stats page", sysmon: "system monitor", settings: "settings", custom: "custom command" }[this.left_click] || "menu";
        lines.push(_("Click: %s. Right click for settings.").format(_(what)));
        this.set_applet_tooltip(lines.join("\n"));
    }

    // ---- menu ----------------------------------------------------------------

    _addContextItems() {
        let item = new PopupMenu.PopupIconMenuItem(_("Weather location"), "mark-location", St.IconType.SYMBOLIC);
        item.connect("activate", () => this._editWeather());
        this._applet_context_menu.addMenuItem(item);
    }

    _buildMenu() {
        this.menu.removeAll();
        this._menuRows = [];
        let title = new PopupMenu.PopupMenuItem(_("Taskbar Widgets"), { reactive: false });
        title.label.set_style("font-weight: bold;");
        this.menu.addMenuItem(title);

        if (this.menu_details) {
            for (let seg of this.segs) {
                let row = new PopupMenu.PopupMenuItem(TYPES[seg.w.type].name);
                row.connect("activate", () => this._edit(seg.listIndex));
                let val = new St.Label({ text: "" });
                row.addActor(val, { align: St.Align.END });
                this.menu.addMenuItem(row);
                this._menuRows.push({ seg: seg, val: val });
            }
            this._refreshMenuDetails();
        }

        if (this.menu_toggles) {
            this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
            let sub = new PopupMenu.PopupSubMenuMenuItem(_("Show or hide widgets"));
            this.menu.addMenuItem(sub);
            (this.widgets || []).forEach((w, i) => {
                if (!w || !TYPES[w.type]) return;
                let label = TYPES[w.type].name + (w.label ? " (" + w.label + ")" : "") +
                    (w.type === "weather" ? (w.place ? ": " + w.place.split(",")[0] : "") : w.arg && w.type !== "custom" ? ": " + w.arg : "");
                let sw = new PopupMenu.PopupSwitchMenuItem(label, !!w.enabled);
                sw.connect("toggled", (item, state) => this._setEnabled(i, state));
                sub.menu.addMenuItem(sw);
            });
        }

        this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
        let add = (label, icon, fn) => {
            let it = new PopupMenu.PopupIconMenuItem(label, icon, St.IconType.SYMBOLIC);
            it.connect("activate", fn);
            this.menu.addMenuItem(it);
        };
        add(_("Add or change widgets"), "list-add", () => this.configureApplet(0));
        add(_("Weather location"), "mark-location", () => this._editWeather());
        add(_("Colours, size and text"), "preferences-desktop-theme", () => this.configureApplet(1));
        if (this.stats_cmd && this.stats_cmd.trim())
            add(_("Claude stats page"), "x-office-spreadsheet", () => this._run("stats"));
        add(_("System monitor"), "utilities-system-monitor", () => this._run("sysmon"));
    }

    _refreshMenuDetails() {
        for (let r of this._menuRows || []) {
            let d = r.seg.data || {};
            r.val.set_text(d.detail || d.text || "");
        }
    }

    _setEnabled(index, state) {
        let list = (this.widgets || []).map((w) => Object.assign({}, w));
        if (!list[index]) return;
        list[index].enabled = state;
        this.settings.setValue("widgets", list);
        this.widgets = list;
        this._queueRebuild();
    }

    // ---- clicks --------------------------------------------------------------

    _run(action) {
        try {
            if (action === "menu") this.menu.toggle();
            else if (action === "stats") { if (this.stats_cmd.trim()) this._shell(this.stats_cmd.replace(/(^|\s)~\//g, "$1" + HOME + "/")); }
            else if (action === "sysmon") this._spawn(["gnome-system-monitor"], () => {});
            else if (action === "settings") this.configureApplet(0);
            else if (action === "custom") this._shell(this.custom_click_cmd);
        } catch (e) {
            global.logError(e);
        }
    }

    // The widget under the pointer when the click ended (by x only, so the strip's top and
    // bottom margins still count), or null over gaps and separators.
    _segAt(event) {
        if (!event || !event.get_coords) return null;
        let [x] = event.get_coords();
        for (let s of this.segs) {
            let [sx] = s.box.get_transformed_position();
            let [w] = s.box.get_transformed_size();
            if (x >= sx && x < sx + w) return s;
        }
        return null;
    }

    // Open the settings with one widget (index in the widgets list) unfolded.
    _edit(index) {
        // Time stamped: always a new value, and the window ignores an old request.
        this.settings.setValue("edit_widget", index + "@" + Math.floor(Date.now() / 1000));
        this.configureApplet(0);
    }

    // Open the weather location search, putting the weather widget on the panel first if needed.
    _editWeather() {
        let list = (this.widgets || []).map((w) => Object.assign({}, w));
        let i = list.findIndex((w) => w.type === "weather" && w.enabled);
        if (i < 0) i = list.findIndex((w) => w.type === "weather");
        if (i < 0) i = list.push({ enabled: false, type: "weather", style: "auto", label: "", color: TYPES.weather.color, arg: "", place: "" }) - 1;
        if (!list[i].enabled) {
            list[i].enabled = true;
            this.settings.setValue("widgets", list);
            this.widgets = list;
            this._queueRebuild();
        }
        this._edit(i);
    }

    on_applet_clicked(event) {
        let seg = this._segAt(event);
        if (seg && seg.data && seg.data.setup) {
            if (this.menu.isOpen) this.menu.close();
            this._edit(seg.listIndex);
            return;
        }
        let ramCmd = (this.ram_click_cmd || "").trim();
        if (seg && seg.w.type === "ram" && ramCmd) {
            if (this.menu.isOpen) this.menu.close();
            this._shell(ramCmd.replace(/(^|\s)~\//g, "$1" + HOME + "/"));
            return;
        }
        if (this.menu.isOpen && this.left_click !== "menu") this.menu.close();
        this._run(this.left_click);
    }

    on_applet_middle_clicked() {
        if (this.middle_click !== "none") this._run(this.middle_click);
    }

    on_panel_height_changed() {
        this._queueRebuild();
    }

    on_applet_removed_from_panel() {
        if (this._timer) Mainloop.source_remove(this._timer);
        if (this._anim) Mainloop.source_remove(this._anim);
        this._anim = null;
        if (this._rebuildId) Mainloop.source_remove(this._rebuildId);
        this._timer = null;
        this._rebuildId = null;
        this.settings.finalize();
    }
}

function main(metadata, orientation, panelHeight, instanceId) {
    return new TaskbarWidgets(metadata, orientation, panelHeight, instanceId);
}
