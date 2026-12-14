// Constantes e tabelas de dados (estilos, cores, páginas de configurações, validação do backup).
// Parte do Metro Menu (Cinnamon). Módulo carregado por applet.js via imports.ui.appletManager.applets.
const AppletDir = imports.ui.appletManager.applets["metro-menu@marcos"];
const { _ } = AppletDir.i18n;

var FALLBACK_RGB = [53, 132, 228];

var HUE_OFFSETS = [0, 0.06, -0.06, 0.14, -0.14, 0.25, -0.25, 0.4];

var LIST_HEIGHT = 440;

var MIN_W = 320;
var MIN_H = 240;

var GAP = 10;           // margem (6) + borda (4) de cada tile

var SB = 22;            // folga para a barra de rolagem

var EDGE = 10;          // faixa (px) na borda do menu que redimensiona

var AVATAR_SIZE = 64;

var AVATAR_DX = 34;     // distância da borda esquerda do menu

var AVATAR_DY = 0;      // ajuste fino vertical (positivo = desce)

var LIST_W = 270;       // largura da lista de apps no layout Windows 10

var CLASSIC_H = 600;        // altura padrão dos estilos de 2 colunas

var CLASSIC1_H = 580;       // altura padrão do clássico de 1 coluna

var FLY_W = 330;            // coluna ao lado (submenu) do clássico de 1 coluna

var CREDITS = [
    "Metro Menu 1.0",
    _("Start menu for Cinnamon, in Metro and classic styles."),
    _("Idea, design and testing: Marcos."),
];

var TILE_RADIUS = 12;       // cantos dos tiles no formato arredondado

var TILE_SHAPES = [["flat", _("Flat")], ["rounded", _("Rounded")]];

var WIDGETS = {   // tiles vivos; "flag" é o interruptor deles nas configurações
    clock: { flag: "widgetClock", name: _("Clock and calendar"), icon: "preferences-system-time-symbolic" },
    notes: { flag: "widgetNotes", name: _("Notes"), icon: "accessories-text-editor-symbolic" },
    tasks: { flag: "widgetTasks", name: _("Tasks"), icon: "emblem-ok-symbolic" },
    weather: { flag: "widgetWeather", name: _("Weather"), icon: "weather-few-clouds-symbolic" },
    photos: { flag: "widgetPhotos", name: _("Photos"), icon: "image-x-generic-symbolic" },
    music: { flag: "widgetMusic", name: _("Music player"), icon: "audio-x-generic-symbolic" },
};

var CLASSIC_LEFT_W = 320;   // coluna esquerda (apps)

var CLASSIC_RIGHT_W = 250;  // coluna direita (locais do sistema)

var BANNER_W = 40;          // faixa vertical do clássico de 1 coluna

var CLASSIC_STYLES = ["classic1", "classic2", "win7"];

var STYLES = [   // [id, nome, descrição] — as miniaturas ficam em previews/<id>.png
    ["metro", "Metro", _("Tiles only (default)")],
    ["win10", "Windows 10", _("List + tiles")],
    ["classic1", _("Classic – 1 column"), _("Simple list with a banner")],
    ["classic2", _("Classic – 2 columns"), _("Photo in the right column")],
    ["win7", "Windows 7", _("Same, with the photo on top")],
    ["win81", _("Windows 8.1 – full screen"), _("Grouped tiles, full screen")],
    ["win11", "Windows 11", _("Pinned, recommended and search in the center")],
];

var PRESET_SKINS = [   // combinações prontas de estilo + cores + foto (as suas ficam salvas ao lado)
    { name: _("Vivid Metro"), style: "metro", color: "vivid", useTheme: true, photo: "top" },
    { name: _("Monochrome Metro"), style: "metro", color: "mono", useTheme: true, photo: "top" },
    { name: _("Blue Windows 10"), style: "win10", color: "accent", useTheme: true, photo: "top" },
    { name: _("Gray classic"), style: "classic2", color: "grayscale", useTheme: true, photo: "top" },
    { name: _("Classic 1 column"), style: "classic1", color: "accent", useTheme: true, photo: "top" },
];

var _str = (n) => (v) => typeof v === "string" && v.length <= n;

var _bool = (v) => typeof v === "boolean";

var _int = (a, b) => (v) => Number.isInteger(v) && v >= a && v <= b;

var _ids = (v) => Array.isArray(v) && v.length <= 200 && v.every(x => typeof x === "string" && (/\.desktop$/.test(x) || x.indexOf("uri:") === 0 || (x.indexOf("widget:") === 0 && !!WIDGETS[x.slice(7)])) && x.length < 400);

var BACKUP_KEYS = {   // o que entra no backup e como cada valor é validado ao importar
    pinned: _ids, wideTiles: _ids, largeTiles: _ids,
    tileColors: (v) => !!v && typeof v === "object" && !Array.isArray(v) && Object.keys(v).length <= 200 && Object.keys(v).every(k => typeof v[k] === "string" && v[k].length < 40),
    tileGroups: (v) => !!v && typeof v === "object" && !Array.isArray(v) && Object.keys(v).length <= 50 && Object.keys(v).every(k => _ids([k]) && typeof v[k] === "string" && v[k].length > 0 && v[k].length <= 40),
    layoutMode: (v) => STYLES.some(x => x[0] === v),
    colorMode: (v) => COLOR_MODES.some(x => x[0] === v),
    avatarMode: (v) => PHOTO_MODES.some(x => x[0] === v),
    monoUseTheme: _bool, monoCustomColor: _str(40), userNickname: _str(60),
    columns: _int(2, 10), tileSize: _int(70, 180), viewWidth: _int(0, 4000), viewHeight: _int(0, 4000),
    widgetNotesText: _str(2000), weatherCity: _str(60), weatherUnit: (v) => v === "c" || v === "f", weatherAnimate: _bool, fsBackground: (v) => v === "accent" || v === "wallpaper", photosFolder: _str(400), photosInterval: (v) => [10, 30, 60, 300].indexOf(v) >= 0, photosShuffle: _bool, weatherTileBg: (v) => v === "sky" || v === "color" || v === "plain",
    widgetTasksList: (v) => Array.isArray(v) && v.length <= 100 && v.every(k => !!k && typeof k.t === "string" && k.t.length <= 200 && typeof k.d === "boolean"),
    tileShape: (v) => TILE_SHAPES.some(x => x[0] === v), menuOpacity: _int(30, 100),
    showFrequent: _bool, searchFolders: _bool, searchWeb: _bool,
    iconStyle: _str(40), useCustomIcon: _bool, menuIcon: _str(300),
    skins: (v) => Array.isArray(v) && v.length <= 50 && v.every(k => !!k && typeof k.name === "string" && k.name.length < 60 && STYLES.some(x => x[0] === k.style) && COLOR_MODES.some(x => x[0] === k.color)),
    usage: (v) => !!v && typeof v === "object" && !Array.isArray(v) && Object.keys(v).length <= 200 && Object.keys(v).every(k => Array.isArray(v[k]) && v[k].length === 2 && typeof v[k][0] === "number"),
};

var SPECIAL_URIS = { "trash:///": _("Trash"), "computer:///": _("Computer"), "file:///": _("File system") };

var COLOR_MODES = [["vivid", _("Vivid")], ["accent", _("Theme shades")], ["mono", _("Monochrome")], ["gray", _("Gray")], ["grayscale", _("Grayscale")]];

var PHOTO_MODES = [["top", _("On top, half outside")], ["bottom", _("Bottom left")], ["none", _("Hidden")]];
// módulos do cinnamon-settings (nome do módulo, rótulo, palavras-chave, aba); a lista real é conferida na instalação

var CCC_MODULES = ["network", "color", "wacom"];

var SETTINGS_PAGES = [
    ["themes", _("Themes"), _("theme appearance colors borders icons cursor dark light"), ""],
    ["backgrounds", _("Backgrounds"), _("wallpaper image background"), ""],
    ["fonts", _("Fonts"), _("font typeface typography"), ""],
    ["effects", _("Effects"), _("animations effects"), ""],
    ["panel", _("Panel"), _("bar panel taskbar"), ""],
    ["applets", "Applets", _("applet add-ons panel"), ""],
    ["desklets", "Desklets", "desklet widgets", ""],
    ["extensions", _("Extensions"), _("extension"), ""],
    ["actions", _("Actions"), _("nemo actions"), ""],
    ["windows", _("Windows"), _("window title bar alt tab"), ""],
    ["workspaces", _("Workspaces"), _("workspace spaces"), ""],
    ["hotcorner", _("Hot corners"), _("corner"), ""],
    ["general", _("General"), _("general"), ""],
    ["display", _("Display"), _("monitor resolution screen display brightness"), ""],
    ["sound", _("Sound"), _("audio volume sound microphone"), ""],
    ["power", _("Power"), _("battery power suspend"), ""],
    ["screensaver", _("Screensaver"), _("lock screensaver"), ""],
    ["keyboard", _("Keyboard"), _("keyboard shortcuts layout"), ""],
    ["mouse", _("Mouse and touchpad"), _("mouse touchpad pointer"), ""],
    ["gestures", _("Gestures"), _("gestures touchpad"), ""],
    ["default", _("Default applications"), _("default browser preferred applications removable media"), "preferred"],
    ["autostart", _("Startup applications"), _("startup autostart"), ""],
    ["notifications", _("Notifications"), _("notification alerts"), ""],
    ["privacy", _("Privacy"), _("privacy history"), ""],
    ["region", _("Region and language"), _("region language format"), ""],
    ["calendar", _("Date and time"), _("date time timezone clock calendar"), ""],
    ["accessibility", _("Accessibility"), _("accessibility"), ""],
    ["info", _("System information"), _("system information version hardware about"), ""],
    ["user", _("User account"), _("user account password photo"), ""],
    ["network", _("Network"), _("network wifi internet ethernet"), ""],
    ["color", _("Color"), _("color profile"), ""],
    ["wacom", _("Drawing tablet"), "wacom tablet", ""],
];

var STANDALONE_PAGES = [   // programas externos que o cinnamon-settings também lista: [executável, rótulo, palavras-chave, ícone]
    ["system-config-printer", _("Printers"), _("printer printing scanner printers"), "cs-printer"],
    ["blueberry", "Bluetooth", "bluetooth", "cs-bluetooth"],
    ["blueman-manager", "Bluetooth", "bluetooth", "cs-bluetooth"],
    ["gnome-disks", _("Disks"), _("disk hd usb drive format"), "org.gnome.DiskUtility"],
    ["cinnamon-driver-manager", _("Driver manager"), _("driver nvidia graphics card"), "cs-drivers"],
    ["nvidia-settings", _("NVIDIA settings"), _("nvidia video driver"), "nvidia-settings"],
    ["gufw", "Firewall", _("firewall block"), "cs-firewall"],
    ["firewall-config", "Firewall", _("firewall block"), "cs-firewall"],
    ["mintlocale", _("Languages"), _("language install"), "cs-language"],
];

var SYS_ACTIONS = [   // [rótulo, palavras-chave, ícone, comando]
    [_("Lock the screen"), _("lock screen"), "system-lock-screen", "cinnamon-screensaver-command --lock"],
    [_("Suspend"), _("suspend sleep"), "system-suspend", "systemctl suspend"],
    [_("Restart"), _("restart reboot"), "system-reboot", "cinnamon-session-quit --reboot"],
    [_("Shut down"), _("shut down shutdown"), "system-shutdown", "cinnamon-session-quit --power-off"],
    [_("Log out"), _("log out logout quit"), "system-log-out", "cinnamon-session-quit --logout"],
];

var ICON_STYLES = [
    ["default", _("Default (dot grid)")], ["janelas-moderno", _("Windows – modern")],
    ["janelas-classico", _("Windows – classic (flag)")], ["metro-mosaico", _("Metro – mosaic")],
    ["metro-menu", _("Menu – three bars")], ["grade-apps", _("App grid")], ["lupa-apps", _("Magnifier with apps")],
    ["orbe", _("Orb (ring)")], ["orbe-solido", _("Solid orb")], ["quadrado-solido", _("Solid square")], ["losangos", _("Diamonds")],
];


var PALETTE = [
    [_("Black"), "#1b1b1b"], [_("Gray"), "#6b7280"], [_("Green"), "#2e9e4f"], [_("Orange"), "#f5730a"],
    [_("Red"), "#d92b2b"], [_("Blue"), "#1f6feb"], [_("Yellow"), "#f2c300"], [_("Violet"), "#8e44ec"],
    [_("Pink"), "#ec4899"], [_("Purple"), "#5b2bd6"],
];

var DEFAULT_PINNED = ["nemo.desktop", "firefox.desktop", "org.gnome.Terminal.desktop", "cinnamon-settings.desktop", "xed.desktop", "mintinstall.desktop"];

// calculadora da pesquisa: aceita + - * / ^ ( ) e vírgula decimal; devolve null se não for uma conta
