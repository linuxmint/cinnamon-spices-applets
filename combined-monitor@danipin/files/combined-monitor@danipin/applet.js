const Applet = imports.ui.applet;
const Settings = imports.ui.settings;
const Mainloop = imports.mainloop;
const GLib = imports.gi.GLib;
const Gio = imports.gi.Gio;
const St = imports.gi.St;
const Clutter = imports.gi.Clutter;
const PopupMenu = imports.ui.popupMenu;
const Util = imports.misc.util;
const Gettext = imports.gettext;

const UUID = "combined-monitor@danipin";
Gettext.bindtextdomain(UUID, GLib.get_home_dir() + "/.local/share/locale");

function _(str) {
    return Gettext.dgettext(UUID, str);
}

const PROC_STAT = "/proc/stat";
const PROC_MEM = "/proc/meminfo";
const SYS_THERMAL = "/sys/class/thermal"; 
const SYS_HWMON = "/sys/class/hwmon";    
const PROC_NET = "/proc/net/dev";
const PROC_DISK = "/proc/diskstats";
const PROC_LOAD = "/proc/loadavg";
const SYS_VIRTUAL_NET = "/sys/devices/virtual/net"; // lo, bridges, tunnels, VPNs, veth...: not counted
const SYS_DRM = "/sys/class/drm";
// Whole disks only (partitions would count the same bytes twice)
const DISK_RE = /^(sd[a-z]+|vd[a-z]+|xvd[a-z]+|hd[a-z]+|nvme\d+n\d+|mmcblk\d+)$/;
const NVIDIA_MIN_INTERVAL_US = 2 * 1000 * 1000; // nvidia-smi is a process start: at most every 2 s
const VIRTUAL_NET_REFRESH_US = 60 * 1000 * 1000;
const DECODER = new TextDecoder("utf-8");

// All metrics, in their default order
const METRICS = ["cpu", "temp", "ram", "swap", "net", "disk", "gpu"];
// Graph colours of the details in the menu: mid tones, readable on light and dark menus
const DETAIL_COLORS = {
    cpu: [0.24, 0.61, 0.91], ram: [0.61, 0.35, 0.82], swap: [0.82, 0.35, 0.56], temp: [0.90, 0.49, 0.13],
    down: [0.15, 0.68, 0.38], up: [0.24, 0.61, 0.91], read: [0.09, 0.63, 0.52], write: [0.90, 0.49, 0.13],
    gpu: [0.85, 0.30, 0.30]
};

// NEW: Predefined list of all configurable keys FOR PROFILE STORAGE
// Added: *-order keys
const CONFIGURABLE_KEYS = [
    // CPU
    "show-cpu", "cpu-label-text", "cpu-symbol", "cpu-display-percentage",
    "cpu-low", "cpu-med", "cpu-high", "cpu-enable-colors",
    "cpu-color-low", "cpu-color-med", "cpu-color-high", "cpu-color-critical",
    // TEMP
    "show-temp", "show-celsius-symbol", "temp-label-text", "temp-symbol", 
    "temp-unit", "temp-low", "temp-med", "temp-high", 
    "temp-enable-colors", "temp-color-low", "temp-color-med", "temp-color-high", 
    "temp-color-critical",
    // RAM
    "show-ram", "ram-label-text", "ram-symbol", "ram-display-percentage", 
    "ram-display-mode", "ram-low", "ram-med", "ram-high", "ram-enable-colors",
    "ram-color-low", "ram-color-med", "ram-color-high", "ram-color-critical",
    // SWAP
    "show-swap", "swap-label-text", "swap-symbol", "swap-only-when-used", 
    "swap-display-percentage", "swap-display-mode", "swap-low", "swap-med", 
    "swap-high", "swap-enable-colors", "swap-color-low", "swap-color-med", 
    "swap-color-high", "swap-color-critical",
    // NET, DISK, GPU
    "show-net", "net-label-text", "net-symbol", "net-display-mode",
    "show-disk", "disk-label-text", "disk-symbol", "disk-display-mode",
    "show-gpu", "gpu-label-text", "gpu-symbol", "gpu-display-percentage", "gpu-source",
    "gpu-low", "gpu-med", "gpu-high", "gpu-enable-colors",
    "gpu-color-low", "gpu-color-med", "gpu-color-high", "gpu-color-critical",
    // GENERAL - Order
    "cpu-order", "temp-order", "ram-order", "swap-order", "net-order", "disk-order", "gpu-order",
    // GENERAL - Other
    "enable-separator", "separator-text", "separator-color", 
    "display-percentage",
    // GRAPHS AND DETAILS
    "panel-graph-style", "panel-graph-width", "animate", "animation-duration",
    "menu-details", "details-on-hover", "history-length", "show-tooltip"
    // The profile slots themselves are not part of a profile: saving them inside a
    // profile made each save contain all earlier ones, and loading one restored
    // old copies of the other slots.
];


class CombinedMonitorApplet extends Applet.TextIconApplet {
    constructor(metadata, orientation, panelHeight, instanceId) {
        super(orientation, panelHeight, instanceId);

        this.metadata = metadata;
        this.applet_path = (metadata && metadata.path) ? metadata.path : "";

        try {
            this.settings = new Settings.AppletSettings(this, this.metadata.uuid, instanceId);
            
            // NEW: Aggressively set all margins and paddings left and right to 0
            this.actor.style = "margin-left: 0px !important; padding-left: 0px !important; margin-right: 0px !important; padding-right: 0px !important;"; 
            
        } catch (e) {
            global.logError("CombinedMonitor: could not create AppletSettings: " + e);
            this.settings = null;
        }

        this.menuManager = new PopupMenu.PopupMenuManager(this);
        this.menu = new Applet.AppletPopupMenu(this, orientation);
        this.menuManager.addMenu(this.menu);
        this._menuOpen = false;
        this._cmPanelHeight = panelHeight;

        // --- Standard Settings (Defaults) ---
        this.updateInterval = 300000; 
        
        // CPU Load (Placeholder for all configuration variables)
        this.showCpu = true;
        this.cpuLabel = "CPU";
        this.cpuSymbol = "";
        this.cpuLow = 50;
        this.cpuMed = 75;
        this.cpuHigh = 85;
        this.cpuColorLow = "#ffffff";
        this.cpuColorMed = "#ffff00";
        this.cpuColorHigh = "#FFA500";
        this.cpuColorCritical = "#FF4500";
        this.cpuDisplayPercentage = true; 
        this.cpuColorsEnabled = true;

        // CPU Temp (Placeholder)
        this.showTemp = true; 
        this.tempLabel = "TEMP"; 
        this.tempSymbol = ""; 
        this.tempUnit = 0; // 0=Celsius, 1=Fahrenheit
        this.showCelsiusSymbol = true; // Use unit symbol (°C or °F)
        this.tempLow = 55; 
        this.tempMed = 70;
        this.tempHigh = 85;
        this.tempColorsEnabled = true;
        this.tempColorLow = "#2CFF2C";
        this.tempColorMed = "#FFA500";
        this.tempColorHigh = "#FF4500";
        this.tempColorCritical = "#FF0000";

        // RAM (Placeholder)
        this.showRam = true;
        this.ramLabel = "RAM";
        this.ramSymbol = "";
        this.ramLow = 50;
        this.ramMed = 75;
        this.ramHigh = 85;
        this.ramColorLow = "#ffffff";
        this.ramColorMed = "#ffff00";
        this.ramColorHigh = "#FFA500";
        this.ramColorCritical = "#FF4500";
        this.ramDisplayPercentage = true; 
        this.ramDisplayMode = 0; // 0=Percent, 1=Used, 2=Free
        this.ramColorsEnabled = true;

        // SWAP (Placeholder)
        this.showSwap = true;
        this.swapLabel = "SWAP";
        this.swapSymbol = "";
        this.swapLow = 30;
        this.swapMed = 60;
        this.swapHigh = 80;
        this.swapColorLow = "#ffffff";
        this.swapColorMed = "#ffff00";
        this.swapColorHigh = "#FFA500";
        this.swapColorCritical = "#FF4500";
        this.swapDisplayPercentage = true; 
        this.swapDisplayMode = 0; // 0=Percent, 1=Used, 2=Free
        this.swapColorsEnabled = true;
        this.swapOnlyWhenUsed = false;
        this._lastSwapPercent = 0; 
        this._hasRunOnce = false; 

        // General
        this.displayPercentage = true; 
        
        // NEW: Manual Position Settings
        this.cpuOrder = 1; 
        this.tempOrder = 2; 
        this.ramOrder = 3; 
        this.swapOrder = 4;
        this.netOrder = 5;
        this.diskOrder = 6;
        this.gpuOrder = 7;

        // NET, DISK, GPU (off by default)
        this.showNet = false;
        this.netLabel = "NET";
        this.netSymbol = "";
        this.netDisplayMode = 0; // 0=Down and up, 1=Down, 2=Up, 3=Total
        this.showDisk = false;
        this.diskLabel = "DISK";
        this.diskSymbol = "";
        this.diskDisplayMode = 0; // 0=Read and write, 1=Total
        this.showGpu = false;
        this.gpuLabel = "GPU";
        this.gpuSymbol = "";
        this.gpuDisplayPercentage = true;
        this.gpuSource = 0; // 0=Auto, 1=Kernel (sysfs), 2=nvidia-smi
        this.gpuLow = 50;
        this.gpuMed = 75;
        this.gpuHigh = 85;
        this.gpuColorsEnabled = true;
        this.gpuColorLow = "#ffffff";
        this.gpuColorMed = "#ffff00";
        this.gpuColorHigh = "#FFA500";
        this.gpuColorCritical = "#FF4500";

        // Graphs and details
        this.panelGraphStyle = 0; // 0=Numbers only, 1=Numbers and level bars, 2=Numbers and history graphs
        this.panelGraphWidth = 36;
        this.animate = true;
        this.animationDuration = 450;
        this.menuDetails = true;
        this.detailsOnHover = false;
        this.historyLength = 120;
        this.showTooltip = true;
        
        this.enableSeparator = true;
        this.separatorText = "|";
        this.separatorColor = "#ffffff";
        
        // PROFILE MANAGEMENT (Defaults)
        this.profile1Name = _("Slot 1 (Standard)");
        this.profile1Data = "{}";
        this.profile2Name = _("Slot 2 (Empty)");
        this.profile2Data = "{}";
        this.profile3Name = _("Slot 3 (Empty)");
        this.profile3Data = "{}";
        this.profileMessageDuration = 5; // seconds
        
        // Internal State Variables
        this._activeProfileIndex = 1; 
        
        // Flags to control update behavior
        this._isMessageActive = false; 
        this._isSettingsLoading = false; 
        this._profileMessageTimeoutId = 0; 

        this._prevTotal = 0;
        this._prevIdle = 0;
        this._timeoutId = 0;

        // Actors
        this._cpuActor = null;
        this._ramActor = null;
        this._swapActor = null;
        this._tempActor = null; 
        this._netActor = null;
        this._diskActor = null;
        this._gpuActor = null;

        // Readings: the latest values (this._data) and a history per series
        this._data = null;
        this._history = { cpu: [], ram: [], swap: [], temp: [], down: [], up: [], read: [], write: [], gpu: [] };
        this._prevCores = [];
        this._prevNet = null;
        this._prevDisk = null;
        this._virtualNet = null; // Set of virtual interface names, refreshed now and then
        this._virtualNetTime = 0;
        this._gpuPaths = null; // sysfs gpu_busy_percent files, found once
        this._gpuSearching = false;
        this._nvidiaSmi = GLib.find_program_in_path("nvidia-smi");
        this._nvidia = null; // Latest nvidia-smi reading
        this._nvidiaBusy = false;
        this._nvidiaTime = 0;
        this._tickBusy = false;
        this._destroyed = false;
        this._cancellable = new Gio.Cancellable();

        // Eased movement of bars and graphs: every reading starts one transition
        this._levels = {}; // series -> { from, to } (0..1 of the graph height)
        this._animStart = 0;
        this._animProgress = 1;
        this._animId = 0;
        this._panelAreas = [];
        this._detailAreas = [];
        this._hoverOpenId = 0;
        this._hoverCloseId = 0;
        this._hoverOpened = false;
        this._signals = [];

        this._buildUI(); 
        this._bindSettings();
        this._connect(this.menu, 'open-state-changed', this._onMenuOpenChanged.bind(this));
        this._connect(this.actor, 'enter-event', this._onEnter.bind(this));
        this._connect(this.actor, 'leave-event', this._onLeave.bind(this));
        this._connect(this.menu.actor, 'enter-event', this._onEnter.bind(this));
        this._connect(this.menu.actor, 'leave-event', this._onLeave.bind(this));
        this._applyGraphSettings();
        this._start();
    }
    
    // ============================================================
    // FUNCTIONS WITH SAFETY GUARDS FOR BINDINGS
    // ============================================================
    
    _guardedUpdate() {
        if (this._isSettingsLoading) return;
        this._clearProfileMessage(); 
        this._updateNow();
    }
    
    _guardedVisibilityChanged() {
        if (this._isSettingsLoading) return;
        this._clearProfileMessage(); 
        this._onVisibilityChanged();
    }
    
    // This is called by the separator bindings
    _applyOrderToBoxGuarded() {
        if (this._isSettingsLoading) return;
        this._clearProfileMessage(); 
        this._applyOrderToBox();
        this._updateNow(); // Ensures an update happens when separators/positions change
    }

    _guardedSymbolChanged(settings) {
        if (this._isSettingsLoading) return;
        this._clearProfileMessage(); 
        this._updateNow();
        this._buildPopupMenu(); // Rebuild menu to update dot
    }
    
    _guardedProfileMessageDurationChanged() {
        global.log("CombinedMonitor: Profile message duration changed, will be active on the next save/load.");
    }
    
    /**
     * NEW FUNCTION: Manages the change in order and triggers the swap.
     */
    _handleOrderChange(changingMetric) {
        if (this._isSettingsLoading) return;
        this._clearProfileMessage(); 
        
        const metricKeys = {};
        for (const m of METRICS) {
            metricKeys[m] = { prop: m + 'Order', setting: m + '-order' };
        }
        
        // The new value the user just set (already stored in this.cpuOrder etc.)
        const newOrderValue = this[metricKeys[changingMetric].prop]; 
        
        // 1. Capture all metrics and their *new* positions (after update)
        let metricPositions = [];
        let positionsUsed = new Set();
        let counts = {};
        
        for (const metric in metricKeys) {
            const order = this[metricKeys[metric].prop];
            metricPositions.push({ metric, order, settingKey: metricKeys[metric].setting });
            
            positionsUsed.add(order);
            counts[order] = (counts[order] || 0) + 1;
        }

        // 2. Find the gap (the position 1-4 that is now missing)
        const maxPos = METRICS.length;
        let missingOrder = -1;
        for (let i = 1; i <= maxPos; i++) {
            if (!positionsUsed.has(i)) {
                missingOrder = i;
                break;
            }
        }
        
        // 3. Find the duplicate position (which just arose from the change)
        let duplicateOrder = -1;
        for (let order in counts) {
            if (counts[order] > 1) {
                duplicateOrder = parseInt(order);
                break;
            }
        }
        
        // 4. If duplicate and gap exist -> perform swap
        if (duplicateOrder !== -1 && missingOrder !== -1) {
            // The metric that needs to be moved (the overwritten metric) is the one 
            // that has the duplicate value AND IS NOT the metric just changed.
            const metricToMoveData = metricPositions.find(m => 
                m.metric !== changingMetric && m.order === duplicateOrder
            );
            
            if (metricToMoveData) {
                // Set the overwritten metric to the freed position (the gap).
                this.settings.setValue(metricToMoveData.settingKey, missingOrder);
                global.log(`CombinedMonitor: Order Swap: ${changingMetric} -> ${newOrderValue}. ${metricToMoveData.metric} automatically moved -> ${missingOrder}.`);
            }
        }
        
        // 5. Apply the layout regardless of the swap
        this._applyOrderToBox();
        this._updateNow();
    }
    // ============================================================
    // END OF SAFETY GUARDS
    // ============================================================
    
    // ============================================================
    // FUNCTION: Saves the symbol choice and updates the UI
    // ============================================================
    _setSymbolFromPopup(metric, iconPath) {
        const settingsKey = metric + '-symbol';
        
        try {
            // Saves the path in GSettings
            this.settings.setValue(settingsKey, iconPath);
            
            // Immediate synchronization of instance variables
            if (metric === 'cpu') this.cpuSymbol = iconPath;
            else if (metric === 'ram') this.ramSymbol = iconPath;
            else if (metric === 'swap') this.swapSymbol = iconPath;
            else if (metric === 'temp') this.tempSymbol = iconPath;
            
        } catch (e) {
            global.logError(`CombinedMonitor: Error saving symbol for ${metric}: ${e}`);
        }
        
        this._buildPopupMenu(); 
        this._updateNow(); 
    }

    // -------------------------
    // Popup Menu Logic 
    // -------------------------
    _buildPopupMenu() {
        try {
            this.menu.removeAll();
            this._detailAreas = [];
            this._details = null;
            if (this.menuDetails) {
                this._buildDetails();
                this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
            }

            // 1. Separator Presets
            const sepSection = new PopupMenu.PopupSubMenuMenuItem(_("Separator"));

            const _addSepItem = (label, value) => {
                const item = new PopupMenu.PopupMenuItem(label);
                item.connect('activate', () => {
                    this._setSeparatorFromPopup(value); 
                });
                sepSection.menu.addMenuItem(item);
            };
            
            this._setSeparatorFromPopup = (value) => {
                this.settings.setValue("separator-text", value);
                this.settings.setValue("enable-separator", true);
                this._applyOrderToBox();
                this._updateNow();
            };

            _addSepItem("| (Standard)", "|");
            _addSepItem("/ (Slash)", "/");
            _addSepItem("· (Dot)", "·");
            _addSepItem("• (Bullet)", "•");
            _addSepItem(_("Space"), " ");
            
            const noSepItem = new PopupMenu.PopupMenuItem(_("No Separator"));
            noSepItem.connect('activate', () => {
                this.settings.setValue("enable-separator", false);
                this._applyOrderToBox();
            });
            sepSection.menu.addMenuItem(noSepItem);

            this.menu.addMenuItem(sepSection);

            // 2. Symbol Presets with Icon Preview
            const symbolSection = new PopupMenu.PopupSubMenuMenuItem(_("Symbols"));

            const _addSymbolItemWithIcon = (metric, label, iconPath, showIcon) => {
                const baseItem = new PopupMenu.PopupBaseMenuItem({ 
                    reactive: true
                });
                
                const box = new St.BoxLayout({ 
                    x_align: Clutter.ActorAlign.START, 
                    y_align: Clutter.ActorAlign.CENTER,
                    x_expand: true 
                });

                let previewIcon = null;

                if (showIcon && iconPath) {
                    let iconLoadSuccess = false;
                    try {
                        const iconFile = Gio.File.new_for_path(iconPath);
                        
                        if (iconFile.query_exists(null)) {
                            const fileURI = iconFile.get_uri();
                            const gicon = Gio.icon_new_for_string(fileURI);
                            
                            previewIcon = new St.Icon({
                                gicon: gicon,
                                icon_size: 16,
                                style: 'padding-right: 8px;'
                            });
                            iconLoadSuccess = true;
                        } else if (iconPath.includes("symbolic")) {
                            previewIcon = new St.Icon({
                                icon_name: iconPath,
                                icon_size: 16,
                                style: 'padding-right: 8px;',
                                icon_type: St.IconType.SYMBOLIC
                            });
                            iconLoadSuccess = true;
                        }
                    } catch (e) {
                        global.logError("CombinedMonitor: Could not load icon preview for " + iconPath + ": " + e);
                    }
                    
                    if (iconLoadSuccess && previewIcon) {
                        box.add_child(previewIcon);
                    }
                }

                const textLabel = new St.Label({
                    text: label,
                    y_align: Clutter.ActorAlign.CENTER
                });
                box.add_child(textLabel);

                baseItem.addActor(box);
                
                // Marks the currently selected menu item with a dot
                if (this.settings.getValue(metric + '-symbol') === iconPath) {
                    baseItem.setShowDot(true); 
                }

                // ACTIVATION: Calls the new method _setSymbolFromPopup to save
                baseItem.connect('activate', () => {
                    this._setSymbolFromPopup(metric, iconPath || "");
                });

                symbolSection.menu.addMenuItem(baseItem);
            };


            // CPU Symbols
            symbolSection.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
            const cpuHeader = new PopupMenu.PopupMenuItem(_("CPU"), { reactive: false });
            cpuHeader.actor.style = "font-weight: bold;";
            symbolSection.menu.addMenuItem(cpuHeader);

            _addSymbolItemWithIcon('cpu', _("Icon-White"), this.applet_path + "/icons/cpu_white.svg", true);
            _addSymbolItemWithIcon('cpu', _("Icon-Dark"), this.applet_path + "/icons/cpu_dark.svg", true);
            _addSymbolItemWithIcon('cpu', _("No Symbol (Text Label)"), "", false);
            
            // TEMP Symbols
            symbolSection.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
            const tempHeader = new PopupMenu.PopupMenuItem(_("TEMP"), { reactive: false });
            tempHeader.actor.style = "font-weight: bold;";
            symbolSection.menu.addMenuItem(tempHeader);

            _addSymbolItemWithIcon('temp', _("Icon-White"), this.applet_path + "/icons/temp_white.svg", true);
            _addSymbolItemWithIcon('temp', _("Icon-Dark"), this.applet_path + "/icons/temp_dark.svg", true);
            _addSymbolItemWithIcon('temp', _("No Symbol (Text Label)"), "", false);

            // RAM Symbols
            symbolSection.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
            const ramHeader = new PopupMenu.PopupMenuItem(_("RAM"), { reactive: false });
            ramHeader.actor.style = "font-weight: bold;";
            symbolSection.menu.addMenuItem(ramHeader);

            _addSymbolItemWithIcon('ram', _("Icon-White"), this.applet_path + "/icons/ram_white.svg", true);
            _addSymbolItemWithIcon('ram', _("Icon-Dark"), this.applet_path + "/icons/ram_dark.svg", true);
            _addSymbolItemWithIcon('ram', _("No Symbol (Text Label)"), "", false);

            // SWAP Symbols
            symbolSection.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
            const swapHeader = new PopupMenu.PopupMenuItem(_("SWAP"), { reactive: false });
            swapHeader.actor.style = "font-weight: bold;";
            symbolSection.menu.addMenuItem(swapHeader);

            _addSymbolItemWithIcon('swap', _("Icon-White"), this.applet_path + "/icons/swap_white.svg", true);
            _addSymbolItemWithIcon('swap', _("Icon-Dark"), this.applet_path + "/icons/swap_dark.svg", true);
            _addSymbolItemWithIcon('swap', _("No Symbol (Text Label)"), "", false);

            this.menu.addMenuItem(symbolSection);
            this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());

            // PROFILE MANAGEMENT SECTION
            const profileSection = new PopupMenu.PopupSubMenuMenuItem(_("Profile Management"));
            
            // Helper function to create the profile menu item
            const _addProfileItem = (index) => {
                const name = this.settings.getValue(`profile-${index}-name`);
                
                const subItem = new PopupMenu.PopupSubMenuMenuItem(name);
                
                // NEW: Set the dot if the profile is active
                if (index === this._activeProfileIndex) {
                    subItem.setShowDot(true); 
                }
                
                const loadItem = new PopupMenu.PopupMenuItem(_("Activate (Load)"));
                loadItem.connect('activate', () => {
                    this._loadProfile(index);
                });
                subItem.menu.addMenuItem(loadItem);
                
                const saveItem = new PopupMenu.PopupMenuItem(_("Save Current Settings"));
                saveItem.connect('activate', () => {
                    this._saveProfile(index);
                });
                subItem.menu.addMenuItem(saveItem);
                
                profileSection.menu.addMenuItem(subItem);
            };

            _addProfileItem(1);
            _addProfileItem(2);
            _addProfileItem(3);

            this.menu.addMenuItem(profileSection);
            this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
            // END: PROFILE MANAGEMENT SECTION

            // 3. System Monitor
            const monitorItem = new PopupMenu.PopupIconMenuItem(
                _("System Monitor"),
                "utilities-system-monitor",
                St.IconType.SYMBOLIC
            );
            monitorItem.connect('activate', () => {
                Util.spawnCommandLine("gnome-system-monitor");
            });
            this.menu.addMenuItem(monitorItem);

            // 4. Restart Cinnamon
            const restartItem = new PopupMenu.PopupIconMenuItem(
                _("Restart Cinnamon"),
                "view-refresh-symbolic",
                St.IconType.SYMBOLIC
            );
            restartItem.connect('activate', () => {
                global.reexec_self();
            });
            this.menu.addMenuItem(restartItem);

        } catch (e) {
            global.logError("CombinedMonitor: _buildPopupMenu failed: " + e);
        }
    }

    // ============================================================
    // READINGS (asynchronous, off Cinnamon's main loop)
    // ============================================================

    /**
     * Reads a whole file without blocking Cinnamon.
     * @returns {Promise<string|null>} The text, or null if it cannot be read.
     */
    _readFile(path) {
        return new Promise(resolve => {
            try {
                Gio.File.new_for_path(path).load_contents_async(this._cancellable, (file, res) => {
                    try {
                        const [, bytes] = file.load_contents_finish(res);
                        resolve(DECODER.decode(bytes));
                    } catch (e) {
                        resolve(null);
                    }
                });
            } catch (e) {
                resolve(null);
            }
        });
    }

    /**
     * Lists the names in a directory without blocking Cinnamon.
     * @returns {Promise<string[]>} The names (empty on error).
     */
    _listDirAsync(path) {
        return new Promise(resolve => {
            const names = [];
            try {
                Gio.File.new_for_path(path).enumerate_children_async('standard::name', Gio.FileQueryInfoFlags.NONE,
                    GLib.PRIORITY_LOW, this._cancellable, (dir, res) => {
                        let en;
                        try {
                            en = dir.enumerate_children_finish(res);
                        } catch (e) {
                            resolve(names);
                            return;
                        }
                        const next = () => {
                            en.next_files_async(64, GLib.PRIORITY_LOW, this._cancellable, (e2, res2) => {
                                let infos = [];
                                try { infos = en.next_files_finish(res2); } catch (e) {}
                                if (infos.length === 0) {
                                    en.close_async(GLib.PRIORITY_LOW, null, null);
                                    resolve(names);
                                    return;
                                }
                                for (const info of infos) names.push(info.get_name());
                                next();
                            });
                        };
                        next();
                    });
            } catch (e) {
                resolve(names);
            }
        });
    }

    /** True when a reading is shown in the panel, the menu or the tooltip. */
    _wanted(metric) {
        const shown = {
            cpu: this.showCpu, temp: this.showTemp, ram: this.showRam, swap: this.showSwap,
            net: this.showNet, disk: this.showDisk, gpu: this.showGpu
        }[metric];
        if (shown) return true;
        if (metric === 'gpu') return this._menuOpen && this.menuDetails;
        return this.menuDetails || this.showTooltip;
    }

    /**
     * One update: reads what is needed, all files at once, then shows it.
     */
    _tick() {
        if (this._tickBusy || this._destroyed || !this.settings) return;
        if (this._isMessageActive) return;
        this._tickBusy = true;

        const now = GLib.get_monotonic_time();
        const wantNet = this._wanted('net');
        const wantDisk = this._wanted('disk');
        const wantGpu = this._wanted('gpu');
        const wantDetails = this.menuDetails || this.showTooltip;

        if (wantNet && (this._virtualNet === null || now - this._virtualNetTime > VIRTUAL_NET_REFRESH_US)) {
            this._virtualNetTime = now;
            this._listDirAsync(SYS_VIRTUAL_NET).then(names => { this._virtualNet = new Set(names); });
        }

        let gpuReads = null;
        if (wantGpu) {
            const useSysfs = this.gpuSource !== 2;
            if (useSysfs && this._gpuPaths === null) this._findGpus();
            if (useSysfs && this._gpuPaths && this._gpuPaths.length > 0) {
                const g = this._gpuPaths[0];
                gpuReads = Promise.all([this._readFile(g.busy),
                    g.vramUsed ? this._readFile(g.vramUsed) : null,
                    g.vramTotal ? this._readFile(g.vramTotal) : null]);
            } else if (this.gpuSource === 2 || (this.gpuSource === 0 && this._gpuPaths !== null)) {
                this._pollNvidia(now);
            }
        }

        Promise.all([
            this._readFile(PROC_STAT),
            this._readFile(PROC_MEM),
            wantNet ? this._readFile(PROC_NET) : null,
            wantDisk ? this._readFile(PROC_DISK) : null,
            wantDetails ? this._readFile(PROC_LOAD) : null,
            gpuReads
        ]).then(([stat, mem, net, disk, load, gpu]) => {
            if (this._destroyed) return;
            this._collect(now, stat, mem, net, disk, load, gpu, wantGpu);
        }).catch(e => {
            global.logError("CombinedMonitor: update failed: " + e);
        }).finally(() => {
            this._tickBusy = false;
        });
    }

    /** Finds the kernel's GPU load files (amdgpu, some Intel drivers) once. */
    _findGpus() {
        if (this._gpuSearching) return;
        this._gpuSearching = true;
        this._listDirAsync(SYS_DRM).then(names => {
            const cards = names.filter(n => /^card\d+$/.test(n)).sort();
            return Promise.all(cards.map(card => {
                const dev = `${SYS_DRM}/${card}/device`;
                return Promise.all([this._readFile(dev + '/gpu_busy_percent'),
                    this._readFile(dev + '/mem_info_vram_used'), this._readFile(dev + '/mem_info_vram_total')])
                    .then(([busy, used, total]) => busy === null ? null : {
                        card,
                        busy: dev + '/gpu_busy_percent',
                        vramUsed: used !== null ? dev + '/mem_info_vram_used' : null,
                        vramTotal: total !== null ? dev + '/mem_info_vram_total' : null
                    });
            }));
        }).then(found => {
            if (this._destroyed) return;
            this._gpuPaths = found.filter(g => g !== null);
            this._gpuSearching = false;
        }).catch(() => {
            this._gpuPaths = [];
            this._gpuSearching = false;
        });
    }

    /** Asks nvidia-smi (if installed) for the GPU load, at most every 2 s. */
    _pollNvidia(now) {
        if (!this._nvidiaSmi || this._nvidiaBusy || now - this._nvidiaTime < NVIDIA_MIN_INTERVAL_US) return;
        this._nvidiaBusy = true;
        this._nvidiaTime = now;
        try {
            const proc = Gio.Subprocess.new([this._nvidiaSmi,
                '--query-gpu=utilization.gpu,temperature.gpu,memory.used,memory.total,name',
                '--format=csv,noheader,nounits'],
                Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_SILENCE);
            proc.communicate_utf8_async(null, this._cancellable, (p, res) => {
                try {
                    const [, out] = p.communicate_utf8_finish(res);
                    const f = (out || '').split('\n')[0].split(',').map(x => x.trim());
                    const busy = parseInt(f[0]);
                    this._nvidia = isNaN(busy) ? null : {
                        busy, temp: parseInt(f[1]), vramUsed: parseFloat(f[2]) * 1048576,
                        vramTotal: parseFloat(f[3]) * 1048576, name: f[4] || ''
                    };
                } catch (e) {
                    this._nvidia = null;
                }
                this._nvidiaBusy = false;
            });
        } catch (e) {
            this._nvidiaBusy = false;
            this._nvidiaSmi = null; // Cannot run it: stop trying
        }
    }

    /**
     * Turns the file contents into readings, keeps the history and shows the result.
     */
    _collect(now, stat, mem, net, disk, load, gpu, wantGpu) {
        const d = {
            cpu: -1, cores: [], memPercent: 0, swapPercent: 0, memUsedKB: 0, memTotalKB: 0,
            swapUsedKB: 0, swapTotalKB: 0, temp: -1, down: -1, up: -1, read: -1, write: -1,
            gpu: -1, gpuInfo: null, load: null
        };

        if (stat !== null) this._parseCPU(stat, d);
        if (mem !== null) Object.assign(d, this._parseMem(mem));
        if (net !== null) this._parseNet(net, now, d);
        if (disk !== null) this._parseDisk(disk, now, d);
        if (load !== null) d.load = load.trim().split(/\s+/).slice(0, 3).join(' ');
        if (this.showTemp) {
            d.temp = this._getTempData();
        } else if (this._menuOpen) {
            // Shown only in the menu: read it now and then, the sensor search can be slow
            if (now - (this._menuTempTime || 0) >= 5 * 1000 * 1000) {
                this._menuTempTime = now;
                this._menuTemp = this._getTempData();
            }
            d.temp = this._menuTemp;
        }

        if (wantGpu) {
            if (gpu && gpu[0] !== null) {
                d.gpu = parseInt(gpu[0]);
                if (isNaN(d.gpu)) d.gpu = -1;
                d.gpuInfo = {
                    vramUsed: gpu[1] !== null ? parseInt(gpu[1]) : null,
                    vramTotal: gpu[2] !== null ? parseInt(gpu[2]) : null
                };
            } else if (this._nvidia && (this.gpuSource === 2 || (this._gpuPaths && this._gpuPaths.length === 0))) {
                d.gpu = this._nvidia.busy;
                d.gpuInfo = this._nvidia;
            }
        }

        this._data = d;
        const max = Math.max(10, this.historyLength);
        const push = (key, v) => {
            const h = this._history[key];
            h.push(v);
            while (h.length > max) h.shift();
        };
        push('cpu', Math.max(0, d.cpu));
        push('ram', d.memPercent);
        push('swap', d.swapPercent);
        if (d.temp > 0 || this._history.temp.length > 0) push('temp', Math.max(0, d.temp));
        if (d.down >= 0) { push('down', d.down); push('up', d.up); }
        if (d.read >= 0) { push('read', d.read); push('write', d.write); }
        if (d.gpu >= 0) push('gpu', d.gpu);

        this._beginTransition();
        this._updateNow();
        this._updateTooltip();
        if (this._menuOpen) this._updateDetails();
    }

    /** CPU load in % from /proc/stat, overall and per core. */
    _parseCPU(text, d) {
        const lines = text.split('\n');
        const cores = [];
        for (const line of lines) {
            if (!line.startsWith('cpu')) break;
            const parts = line.trim().split(/\s+/);
            const nums = parts.slice(1).map(x => parseInt(x) || 0);
            // parts[3] is idle, the rest is busy (total - idle)
            const idle = nums[3];
            const total = nums.reduce((a, b) => a + b, 0);
            if (parts[0] === 'cpu') {
                if (this._prevTotal === 0 && total > 0) {
                    d.cpu = 0; // Show 0% until the second measurement
                } else if (total > this._prevTotal) {
                    const totalDiff = total - this._prevTotal;
                    const idleDiff = idle - this._prevIdle;
                    d.cpu = Math.round((totalDiff - idleDiff) / totalDiff * 100);
                } else {
                    d.cpu = this._data ? this._data.cpu : 0;
                }
                this._prevTotal = total;
                this._prevIdle = idle;
            } else {
                const i = cores.length;
                const prev = this._prevCores[i];
                let load = 0;
                if (prev && total > prev.total) {
                    load = Math.round(((total - prev.total) - (idle - prev.idle)) / (total - prev.total) * 100);
                }
                this._prevCores[i] = { total, idle };
                cores.push(Math.max(0, Math.min(100, load)));
            }
        }
        d.cores = cores;
    }

    /** RAM and SWAP usage from /proc/meminfo. */
    _parseMem(text) {
        let memTotal = 0;
        let memAvailable = 0;
        let swapTotal = 0;
        let swapFree = 0;
        for (const line of text.split('\n')) {
            if (line.startsWith("MemTotal:")) {
                memTotal = parseInt(line.split(/\s+/)[1]) || 0;
            } else if (line.startsWith("MemAvailable:")) {
                memAvailable = parseInt(line.split(/\s+/)[1]) || 0;
            } else if (line.startsWith("SwapTotal:")) {
                swapTotal = parseInt(line.split(/\s+/)[1]) || 0;
            } else if (line.startsWith("SwapFree:")) {
                swapFree = parseInt(line.split(/\s+/)[1]) || 0;
            }
        }
        const memUsed = memTotal - memAvailable;
        const swapPercent = swapTotal ? Math.round(((swapTotal - swapFree) / swapTotal) * 100) : 0;
        const memPercent = memTotal ? Math.round((memUsed / memTotal) * 100) : 0;
        this._lastSwapPercent = swapPercent;
        return {
            memPercent, swapPercent,
            memUsedKB: memUsed, memTotalKB: memTotal,
            swapUsedKB: swapTotal - swapFree, swapTotalKB: swapTotal
        };
    }

    /** Network bytes per second, summed over the real (not virtual) interfaces. */
    _parseNet(text, now, d) {
        let rx = 0;
        let tx = 0;
        const virtual = this._virtualNet || new Set(['lo']);
        for (const line of text.split('\n').slice(2)) {
            const colon = line.indexOf(':');
            if (colon < 0) continue;
            const name = line.slice(0, colon).trim();
            if (virtual.has(name)) continue;
            const f = line.slice(colon + 1).trim().split(/\s+/);
            rx += parseInt(f[0]) || 0;
            tx += parseInt(f[8]) || 0;
        }
        const prev = this._prevNet;
        this._prevNet = { rx, tx, now };
        if (prev && now > prev.now) {
            const dt = (now - prev.now) / 1e6;
            d.down = Math.max(0, (rx - prev.rx) / dt);
            d.up = Math.max(0, (tx - prev.tx) / dt);
        }
    }

    /** Disk bytes per second, summed over whole disks. */
    _parseDisk(text, now, d) {
        let rd = 0;
        let wr = 0;
        for (const line of text.split('\n')) {
            const f = line.trim().split(/\s+/);
            if (f.length < 10 || !DISK_RE.test(f[2])) continue;
            rd += (parseInt(f[5]) || 0) * 512;
            wr += (parseInt(f[9]) || 0) * 512;
        }
        const prev = this._prevDisk;
        this._prevDisk = { rd, wr, now };
        if (prev && now > prev.now) {
            const dt = (now - prev.now) / 1e6;
            d.read = Math.max(0, (rd - prev.rd) / dt);
            d.write = Math.max(0, (wr - prev.wr) / dt);
        }
    }

    // ============================================================
    // EASED MOVEMENT
    // ============================================================

    /** The values the bars and graphs move to after a new reading. */
    _targets() {
        const d = this._data;
        const t = {
            cpu: Math.max(0, d.cpu), ram: d.memPercent, swap: d.swapPercent, temp: Math.max(0, d.temp),
            gpu: Math.max(0, d.gpu), down: Math.max(0, d.down), up: Math.max(0, d.up),
            read: Math.max(0, d.read), write: Math.max(0, d.write)
        };
        d.cores.forEach((v, i) => { t['core' + i] = v; });
        // Graph scales for rates: they glide too, so a spike does not make the graph jump
        const panelSamples = Math.ceil(this.panelGraphWidth / 3) + 2;
        t['scale:net'] = this._rateScale(['down', 'up'], 0);
        t['scale:disk'] = this._rateScale(['read', 'write'], 0);
        t['pscale:net'] = this._rateScale(['down', 'up'], panelSamples);
        t['pscale:disk'] = this._rateScale(['read', 'write'], panelSamples);
        return t;
    }

    _rateScale(keys, last) {
        let m = 64 * 1024; // Never less than 64 KiB/s full scale: idle noise stays flat
        for (const k of keys) {
            const h = this._history[k];
            for (let i = last ? Math.max(0, h.length - last) : 0; i < h.length; i++) m = Math.max(m, h[i]);
        }
        return m * 1.15;
    }

    _beginTransition() {
        const targets = this._targets();
        for (const key in targets) {
            const from = this._levels[key] ? this._level(key) : targets[key];
            this._levels[key] = { from, to: targets[key] };
        }
        // Nothing on screen moves: no frames at all
        const panelGraphs = this.panelGraphStyle > 0 && this._panelAreas.some(a => a.get_parent() && a.get_parent().visible);
        if (!this.animate || this.animationDuration <= 0 || (!panelGraphs && !this._menuOpen)) {
            this._animProgress = 1;
            this._repaintAll();
            return;
        }
        this._animStart = GLib.get_monotonic_time();
        this._animProgress = 0;
        if (this._animId && this._animFast !== this._menuOpen) {
            GLib.source_remove(this._animId);
            this._animId = 0;
        }
        if (!this._animId) {
            // The small panel graphs move at 30 frames per second, the larger ones in the open menu at 60
            this._animFast = this._menuOpen;
            this._animId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, this._menuOpen ? 16 : 33, () => {
                const p = (GLib.get_monotonic_time() - this._animStart) / (this.animationDuration * 1000);
                this._animProgress = Math.min(1, p);
                this._repaintAll();
                if (this._animProgress >= 1) {
                    this._animId = 0;
                    return GLib.SOURCE_REMOVE;
                }
                return GLib.SOURCE_CONTINUE;
            });
        }
        this._repaintAll();
    }

    /** Ease-out cubic: quick start, gentle stop. */
    _eased() {
        const p = this._animProgress;
        return 1 - Math.pow(1 - p, 3);
    }

    _level(key) {
        const l = this._levels[key];
        if (!l) return 0;
        return l.from + (l.to - l.from) * this._eased();
    }

    _repaintAll() {
        for (const a of this._panelAreas) {
            if (a.visible && a.get_parent() && a.get_parent().visible) a.queue_repaint();
        }
        if (this._menuOpen) {
            for (const a of this._detailAreas) {
                if (a.visible) a.queue_repaint();
            }
        }
    }

    // ============================================================
    // DRAWING
    // ============================================================

    /** "#rgb", "#rrggbb", "rgb(r,g,b)" or "rgba(r,g,b,a)" to [r, g, b] in 0..1. */
    _parseColor(str, fallback) {
        try {
            const s = String(str).trim();
            let m = s.match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i);
            if (m) {
                let h = m[1];
                if (h.length === 3) h = h.split('').map(c => c + c).join('');
                return [0, 2, 4].map(i => parseInt(h.substr(i, 2), 16) / 255);
            }
            m = s.match(/^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)/i);
            if (m) return [m[1], m[2], m[3]].map(v => Math.min(255, parseFloat(v)) / 255);
        } catch (e) {}
        return fallback;
    }

    /** The theme's text colour where the area is drawn. */
    _fgColor(area) {
        try {
            const c = area.get_theme_node().get_foreground_color();
            return [c.red / 255, c.green / 255, c.blue / 255];
        } catch (e) {
            return [0.8, 0.8, 0.8];
        }
    }

    _paint(area, fn) {
        const cr = area.get_context();
        try {
            const [w, h] = area.get_surface_size();
            if (w > 0 && h > 0) fn(cr, w, h, this._fgColor(area));
        } catch (e) {
            global.logError("CombinedMonitor: drawing failed: " + e);
        } finally {
            cr.$dispose();
        }
    }

    /** 0..1 of the graph height for a value of a series. */
    _fraction(key, v, scaleKey) {
        if (key === 'down' || key === 'up' || key === 'read' || key === 'write') {
            const s = this._level(scaleKey);
            return s > 0 ? Math.max(0, Math.min(1, v / s)) : 0;
        }
        if (key === 'temp') return Math.max(0, Math.min(1, (v - 20) / 80)); // 20..100 °C
        return Math.max(0, Math.min(1, v / 100));
    }

    /**
     * A history graph that slides one step left while the newest value grows in.
     * @param {Array} series - [{ key, color, fill }] drawn in this order
     */
    _drawHistory(cr, w, h, series, step, scaleKey, lineWidth) {
        const e = this._eased();
        for (const s of series) {
            const hist = this._history[s.key];
            const n = hist.length;
            if (n === 0) continue;
            const count = Math.min(n, Math.ceil(w / step) + 2);
            const pts = [];
            for (let k = 0; k < count; k++) {
                let v = hist[n - 1 - k];
                if (k === 0 && n > 1) v = hist[n - 2] + (v - hist[n - 2]) * e;
                const x = w - (k - (1 - e)) * step;
                const y = h - this._fraction(s.key, v, scaleKey) * (h - lineWidth) - lineWidth / 2;
                pts.push([x, y]);
            }
            const [r, g, b] = s.color;
            cr.newPath();
            cr.moveTo(pts[0][0], pts[0][1]);
            for (let i = 1; i < pts.length; i++) cr.lineTo(pts[i][0], pts[i][1]);
            if (s.fill) {
                cr.lineTo(pts[pts.length - 1][0], h);
                cr.lineTo(pts[0][0], h);
                cr.closePath();
                cr.setSourceRGBA(r, g, b, s.fill);
                cr.fillPreserve();
                cr.newPath();
                cr.moveTo(pts[0][0], pts[0][1]);
                for (let i = 1; i < pts.length; i++) cr.lineTo(pts[i][0], pts[i][1]);
            }
            cr.setSourceRGBA(r, g, b, s.alpha || 0.95);
            cr.setLineWidth(lineWidth);
            cr.setLineJoin(1); // ROUND
            cr.stroke();
        }
    }

    /** Colour of a metric in the panel: its threshold colour, or the theme's text colour. */
    _panelColor(metric, fg) {
        if (!['cpu', 'ram', 'swap', 'temp', 'gpu'].includes(metric)) return fg;
        if (!this[`${metric}ColorsEnabled`]) return fg;
        const v = this._levels[metric] ? this._levels[metric].to : 0;
        const col = this._pickColor(v, this[`${metric}Low`], this[`${metric}Med`], this[`${metric}High`],
            this[`${metric}ColorLow`], this[`${metric}ColorMed`], this[`${metric}ColorHigh`], this[`${metric}ColorCritical`]);
        return this._parseColor(col, fg);
    }

    _paintPanelGraph(metric, area) {
        if (!this._data) return;
        this._paint(area, (cr, w, h, fg) => {
            const col = this._panelColor(metric, fg);
            const keys = metric === 'net' ? ['down', 'up'] : metric === 'disk' ? ['read', 'write'] : [metric];
            const scaleKey = metric === 'net' ? 'pscale:net' : 'pscale:disk';
            if (this.panelGraphStyle === 1) {
                // Level bars, one per series, with a faint track
                const gap = 2;
                const bw = (w - gap * (keys.length - 1)) / keys.length;
                keys.forEach((k, i) => {
                    const x = i * (bw + gap);
                    cr.setSourceRGBA(fg[0], fg[1], fg[2], 0.18);
                    cr.rectangle(x, 0, bw, h);
                    cr.fill();
                    const f = this._fraction(k, this._level(k), scaleKey);
                    cr.setSourceRGBA(col[0], col[1], col[2], i === 0 ? 0.95 : 0.6);
                    cr.rectangle(x, h - f * h, bw, f * h);
                    cr.fill();
                });
            } else {
                cr.setSourceRGBA(fg[0], fg[1], fg[2], 0.10);
                cr.rectangle(0, 0, w, h);
                cr.fill();
                const series = [{ key: keys[0], color: col, fill: 0.35 }];
                if (keys[1]) series.push({ key: keys[1], color: col, alpha: 0.55 });
                this._drawHistory(cr, w, h, series, 3, scaleKey, 1.2);
            }
        });
    }

    // ============================================================
    // DETAILS (top of the menu) AND TOOLTIP
    // ============================================================

    /** Builds the details shown at the top of the menu. */
    _buildDetails() {
        const item = new PopupMenu.PopupBaseMenuItem({ reactive: false });
        const box = new St.BoxLayout({ vertical: true, x_expand: true, style: 'spacing: 10px; min-width: 340px; padding: 2px 0;' });
        item.addActor(box, { expand: true, span: -1 });
        this._detailAreas = [];

        const row = (title, height, painter) => {
            const r = new St.BoxLayout({ vertical: true, style: 'spacing: 3px;' });
            const head = new St.BoxLayout({ x_expand: true });
            head.add_child(new St.Label({ text: title, style: 'font-weight: bold;' }));
            const value = new St.Label({ text: '', x_expand: true, x_align: Clutter.ActorAlign.END });
            head.add_child(value);
            r.add_child(head);
            const area = new St.DrawingArea({ height, x_expand: true });
            area.connect('repaint', a => this._paint(a, painter));
            r.add_child(area);
            const sub = new St.Label({ text: '', style: 'font-size: 0.85em;' });
            sub.opacity = 190;
            r.add_child(sub);
            box.add_child(r);
            this._detailAreas.push(area);
            return { row: r, value, sub, area };
        };
        const step = w => w / (Math.max(10, this.historyLength) - 1);
        const grid = (cr, w, h, fg) => {
            cr.setSourceRGBA(fg[0], fg[1], fg[2], 0.07);
            cr.rectangle(0, 0, w, h);
            cr.fill();
            cr.setSourceRGBA(fg[0], fg[1], fg[2], 0.12);
            cr.setLineWidth(1);
            for (const f of [0.25, 0.5, 0.75]) {
                cr.moveTo(0, Math.round(h * f) + 0.5);
                cr.lineTo(w, Math.round(h * f) + 0.5);
            }
            cr.stroke();
        };
        const graph = (keys, scaleKey) => (cr, w, h, fg) => {
            grid(cr, w, h, fg);
            const series = keys.map((k, i) => ({ key: k, color: DETAIL_COLORS[k], fill: i === 0 ? 0.25 : 0.12 }));
            this._drawHistory(cr, w, h, series, step(w), scaleKey, 1.6);
        };

        const d = {};
        d.cpu = row(_("CPU"), 56, graph(['cpu']));
        // Per-core bars below the CPU graph
        d.cores = new St.DrawingArea({ height: 28, x_expand: true });
        d.cores.connect('repaint', a => this._paint(a, (cr, w, h, fg) => {
            const n = this._data ? this._data.cores.length : 0;
            if (n === 0) return;
            const gap = n > 32 ? 1 : 2;
            const bw = (w - gap * (n - 1)) / n;
            const [r, g, b] = DETAIL_COLORS.cpu;
            for (let i = 0; i < n; i++) {
                const x = i * (bw + gap);
                cr.setSourceRGBA(fg[0], fg[1], fg[2], 0.10);
                cr.rectangle(x, 0, bw, h);
                cr.fill();
                const f = Math.max(0, Math.min(1, this._level('core' + i) / 100));
                cr.setSourceRGBA(r, g, b, 0.55 + 0.4 * f);
                cr.rectangle(x, h - f * h, bw, f * h);
                cr.fill();
            }
        }));
        d.cpu.row.insert_child_at_index(d.cores, 2);
        this._detailAreas.push(d.cores);
        d.ram = row(_("RAM"), 30, graph(['ram']));
        d.swap = row(_("SWAP"), 22, graph(['swap']));
        d.temp = row(_("TEMP"), 30, graph(['temp']));
        d.net = row(_("NET"), 40, graph(['down', 'up'], 'scale:net'));
        d.disk = row(_("DISK"), 40, graph(['read', 'write'], 'scale:disk'));
        d.gpu = row(_("GPU"), 30, graph(['gpu']));
        this._details = d;
        this.menu.addMenuItem(item);
        this._updateDetails();
    }

    /** Rate in bytes per second, short: "840 K", "1.2 M". */
    _formatRate(bps, compact) {
        const units = compact ? ['B', 'K', 'M', 'G'] : ['B/s', 'KiB/s', 'MiB/s', 'GiB/s'];
        let v = Math.max(0, bps);
        let i = 0;
        while (v >= 1000 && i < units.length - 1) {
            v /= 1024;
            i++;
        }
        const num = v >= 100 || i === 0 ? Math.round(v).toString() : v.toFixed(1);
        return compact ? num + units[i] : `${num} ${units[i]}`;
    }

    _formatTemp(c) {
        if (c <= 0) return _("N/A");
        if (this.tempUnit === 1) return Math.round(c * 9 / 5 + 32) + "°F";
        return c + "°C";
    }

    _updateDetails() {
        const d = this._details;
        const v = this._data;
        if (!d || !v) return;
        const set = (label, text) => {
            if (label.text !== text) label.set_text(text);
        };
        set(d.cpu.value, v.cpu >= 0 ? v.cpu + "%" : _("N/A"));
        const cores = v.cores.length;
        let sub = cores ? (cores === 1 ? _("1 core") : _("%d cores").format(cores)) : "";
        if (v.load) sub += (sub ? " · " : "") + _("load %s").format(v.load);
        set(d.cpu.sub, sub);
        d.cores.visible = cores > 1;

        set(d.ram.value, v.memPercent + "%");
        set(d.ram.sub, _("%s of %s used").format(this._formatBytes(v.memUsedKB * 1024), this._formatBytes(v.memTotalKB * 1024)));

        d.swap.row.visible = v.swapTotalKB > 0;
        set(d.swap.value, v.swapPercent + "%");
        set(d.swap.sub, _("%s of %s used").format(this._formatBytes(v.swapUsedKB * 1024), this._formatBytes(v.swapTotalKB * 1024)));

        d.temp.row.visible = v.temp > 0;
        set(d.temp.value, this._formatTemp(v.temp));
        set(d.temp.sub, "");
        d.temp.sub.visible = false;

        d.net.row.visible = v.down >= 0;
        set(d.net.value, "↓ " + this._formatRate(v.down) + "   ↑ " + this._formatRate(v.up));
        set(d.net.sub, _("Download (filled) and upload, all real network interfaces"));

        d.disk.row.visible = v.read >= 0;
        set(d.disk.value, _("read %s").format(this._formatRate(v.read)) + "   " + _("write %s").format(this._formatRate(v.write)));
        set(d.disk.sub, _("Read (filled) and write, all disks"));

        d.gpu.row.visible = v.gpu >= 0;
        set(d.gpu.value, v.gpu + "%");
        let gsub = "";
        const g = v.gpuInfo;
        if (g) {
            if (g.name) gsub = g.name;
            if (g.vramUsed !== null && g.vramUsed !== undefined && g.vramTotal) {
                gsub += (gsub ? " · " : "") + _("video memory %s of %s").format(this._formatBytes(g.vramUsed), this._formatBytes(g.vramTotal));
            }
            if (g.temp > 0) gsub += (gsub ? " · " : "") + this._formatTemp(g.temp);
        }
        set(d.gpu.sub, gsub);
        d.gpu.sub.visible = gsub !== "";
    }

    _updateTooltip() {
        if (!this.showTooltip) return;
        const v = this._data;
        const lines = [];
        lines.push(_("CPU") + "  " + (v.cpu >= 0 ? v.cpu + "%" : _("N/A")) + (v.load ? "   " + _("load %s").format(v.load) : ""));
        if (v.temp > 0) lines.push(_("TEMP") + "  " + this._formatTemp(v.temp));
        lines.push(_("RAM") + "  " + v.memPercent + "%   " + _("%s of %s used").format(this._formatBytes(v.memUsedKB * 1024), this._formatBytes(v.memTotalKB * 1024)));
        if (v.swapTotalKB > 0) lines.push(_("SWAP") + "  " + v.swapPercent + "%");
        if (v.down >= 0) lines.push(_("NET") + "  ↓ " + this._formatRate(v.down) + "   ↑ " + this._formatRate(v.up));
        if (v.read >= 0) lines.push(_("DISK") + "  " + _("read %s").format(this._formatRate(v.read)) + "   " + _("write %s").format(this._formatRate(v.write)));
        if (v.gpu >= 0) lines.push(_("GPU") + "  " + v.gpu + "%");
        const text = lines.join("\n");
        if (text !== this._tooltipText) {
            this._tooltipText = text;
            this.set_applet_tooltip(text);
        }
    }

    // ============================================================
    // OPEN THE DETAILS ON HOVER (optional)
    // ============================================================

    _connect(obj, signal, fn) {
        this._signals.push([obj, obj.connect(signal, fn)]);
    }

    _cancelHoverTimers() {
        if (this._hoverOpenId) {
            GLib.source_remove(this._hoverOpenId);
            this._hoverOpenId = 0;
        }
        if (this._hoverCloseId) {
            GLib.source_remove(this._hoverCloseId);
            this._hoverCloseId = 0;
        }
    }

    _onEnter() {
        if (this._hoverCloseId) {
            GLib.source_remove(this._hoverCloseId);
            this._hoverCloseId = 0;
        }
        if (!this.detailsOnHover || !this.menu || this.menu.isOpen || this._hoverOpenId) return Clutter.EVENT_PROPAGATE;
        this._hoverOpenId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 350, () => {
            this._hoverOpenId = 0;
            if (this.menu && !this.menu.isOpen) {
                this._hoverOpened = true;
                this.menu.open(true);
            }
            return GLib.SOURCE_REMOVE;
        });
        return Clutter.EVENT_PROPAGATE;
    }

    _onLeave() {
        if (this._hoverOpenId) {
            GLib.source_remove(this._hoverOpenId);
            this._hoverOpenId = 0;
        }
        if (!this._hoverOpened || this._hoverCloseId) return Clutter.EVENT_PROPAGATE;
        // A short grace time lets the pointer travel from the applet into the menu
        this._hoverCloseId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 400, () => {
            this._hoverCloseId = 0;
            if (this._hoverOpened && this.menu && this.menu.isOpen) this.menu.close(true);
            return GLib.SOURCE_REMOVE;
        });
        return Clutter.EVENT_PROPAGATE;
    }

    _onMenuOpenChanged(menu, open) {
        this._menuOpen = open;
        if (!open) {
            this._hoverOpened = false;
            this._cancelHoverTimers();
            return;
        }
        // Show the current values at once; the temperature is only read while needed
        this._updateDetails();
        this._repaintAll();
        if (this._data && this._data.temp <= 0 && !this.showTemp) {
            this._menuTempTime = GLib.get_monotonic_time();
            this._menuTemp = this._data.temp = this._getTempData();
            this._updateDetails();
        }
    }

    on_applet_added_to_panel() {
        try {
            this._buildPopupMenu();
        } catch (e) {
            global.logError("CombinedMonitor: failed to build popup on add: " + e);
        }
    }

    on_applet_clicked() {
        this._cancelHoverTimers();
        if (this._hoverOpened && this.menu.isOpen) {
            this._hoverOpened = false; // Opened by hovering: a click keeps it open
            return;
        }
        this.menu.toggle();
    }

    on_panel_height_changed() {
        this._cmPanelHeight = this._panelHeight || this._cmPanelHeight;
        this._applyGraphSettings();
    }

    on_applet_removed_from_panel() {
        this._destroyed = true;
        this._cancellable.cancel();
        this._cancelHoverTimers();
        if (this._animId) {
            GLib.source_remove(this._animId);
            this._animId = 0;
        }
        for (const [obj, id] of this._signals) {
            try { obj.disconnect(id); } catch (e) {}
        }
        this._signals = [];
        if (this.settings) this.settings.finalize();
        if (this._timeoutId) {
            try { 
                GLib.source_remove(this._timeoutId);
            } catch (e) {}
            this._timeoutId = 0;
        }
        this._clearProfileMessage(); // Also clear the profile timer
        
        try {
            if (this.menuManager && this.menu) {
                this.menuManager.removeMenu(this.menu);
                this.menu = null;
            }
        } catch (e) {
            global.logError("CombinedMonitor: error removing menu: " + e);
        }
        try {
            // Destruction of all actors upon removal
            if (this._cpuActor) this._cpuActor.destroy();
            if (this._ramActor) this._ramActor.destroy();
            if (this._swapActor) this._swapActor.destroy();
            if (this._tempActor) this._tempActor.destroy(); 
            if (this._netActor) this._netActor.destroy();
            if (this._diskActor) this._diskActor.destroy();
            if (this._gpuActor) this._gpuActor.destroy();
            if (this._box) this._box.destroy(); 
        } catch (e) {
            global.logError("CombinedMonitor: error destroying actors: " + e);
        }
    }

    /**
     * NEW: The _onScrollEvent function was removed (as noted in the German code).
     */

    // ============================================================
    // UI & Logic
    // ============================================================
    /**
     * Creates the base UI elements (Box, Actors).
     */
    _buildUI() {
        this._box = new St.BoxLayout({ reactive: true });
        // Aggressive override for the inner box to eliminate left margin/padding.
        this._box.style = "margin-left: 0px !important; padding-left: 0px !important;";
        
        this.actor.add_child(this._box); // Add the box to the applet here

        // Create all metric actors
        this._cpuActor = this._makeMetricActor('cpu');
        this._ramActor = this._makeMetricActor('ram');
        this._swapActor = this._makeMetricActor('swap');
        this._tempActor = this._makeMetricActor('temp'); 
        this._netActor = this._makeMetricActor('net');
        this._diskActor = this._makeMetricActor('disk');
        this._gpuActor = this._makeMetricActor('gpu');
    }

    /**
     * Creates an Actor for a metric (CPU, RAM, SWAP, TEMP).
     */
    _makeMetricActor(metric) {
        const box = new St.BoxLayout({ reactive: false, style_class: `combined-monitor-metric-${metric}` });
        
        // **********************************************
        // HERE YOU CAN ADJUST THE SPACING INDIVIDUALLY (in pixels)
        
        const cpuPadR = 4;  // CPU: Right (to the value)
        const cpuPadL = 4;  // CPU: Left (to the separator)
        
        const ramPadR = 3;  // RAM: Right (to the value)
        const ramPadL = 4;  // RAM: Left (to the separator)
        
        const swapPadR = 3; // SWAP: Right (to the value)
        const swapPadL = 4; // SWAP: Left (to the separator)
        
        const tempPadR = 0; // TEMP: Right (to the value)
        const tempPadL = 4; // TEMP: Left (to the separator)
        // **********************************************
        
        let padR = 0;
        let padL = 0;

        // Determine padding values based on the metric
        if (metric === 'cpu') {
            padR = cpuPadR;
            padL = cpuPadL;
        } else if (metric === 'ram') {
            padR = ramPadR;
            padL = ramPadL;
        } else if (metric === 'swap') {
            padR = swapPadR;
            padL = swapPadL;
        } else if (metric === 'temp') {
            padR = tempPadR;
            padL = tempPadL;
        } else {
            padR = 3; // NET, DISK, GPU
            padL = 4;
        }

        let iconStyles = [];
        
        if (padR > 0) {
            iconStyles.push(`padding-right: ${padR}px;`);
        }
        if (padL > 0) {
            iconStyles.push(`padding-left: ${padL}px;`);
        }

        const iconStyle = iconStyles.join(' ');

        // The style is only applied if iconStyle is not empty
        const icon = new St.Icon({ visible: true, icon_size: 16, style: iconStyle });
        const valueLabel = new St.Label({ text: "", y_align: Clutter.ActorAlign.CENTER });
        
        // Small level bar or history graph after the value (Graphs settings)
        const graph = new St.DrawingArea({ visible: false, y_align: Clutter.ActorAlign.CENTER, style: 'margin-left: 4px;' });
        graph.connect('repaint', area => this._paintPanelGraph(metric, area));
        this._panelAreas.push(graph);

        box._cm_icon = icon;
        box._cm_valueLabel = valueLabel;
        box._cm_graph = graph;
        
        box.add_child(icon);
        box.add_child(valueLabel);
        box.add_child(graph);
        
        return box;
    }

    /**
     * Callback for changes in visibility or mode.
     */
    _onVisibilityChanged() {
        // 1. Apply layout order
        this._applyOrderToBox();
        // 2. Force immediate update of contents
        this._updateNow();
    }


    _bindSettings() {
        if (!this.settings) return;

        // A new interval takes effect at once (it used to wait for a restart)
        this.settings.bind("update-interval", "updateInterval", () => { if (!this._isSettingsLoading) this._restartLoop(); });
        
        this.settings.bind("display-percentage", "displayPercentage", this._guardedUpdate.bind(this));

        // NEW: BINDINGS FOR METRIC ORDER (with new handler for automatic swap)
        this.settings.bind("cpu-order", "cpuOrder", this._handleOrderChange.bind(this, 'cpu'));
        this.settings.bind("temp-order", "tempOrder", this._handleOrderChange.bind(this, 'temp'));
        this.settings.bind("ram-order", "ramOrder", this._handleOrderChange.bind(this, 'ram'));
        this.settings.bind("swap-order", "swapOrder", this._handleOrderChange.bind(this, 'swap'));
        this.settings.bind("net-order", "netOrder", this._handleOrderChange.bind(this, 'net'));
        this.settings.bind("disk-order", "diskOrder", this._handleOrderChange.bind(this, 'disk'));
        this.settings.bind("gpu-order", "gpuOrder", this._handleOrderChange.bind(this, 'gpu'));


        // CPU BINDINGS
        this.settings.bind("show-cpu", "showCpu", this._guardedVisibilityChanged.bind(this)); 
        this.settings.bind("cpu-label-text", "cpuLabel", this._guardedUpdate.bind(this)); 
        this.settings.bind("cpu-symbol", "cpuSymbol", this._guardedSymbolChanged.bind(this));
        this.settings.bind("cpu-display-percentage", "cpuDisplayPercentage", this._guardedUpdate.bind(this));
        this.settings.bind("cpu-enable-colors", "cpuColorsEnabled", this._guardedUpdate.bind(this));
        this.settings.bind("cpu-low", "cpuLow", this._guardedUpdate.bind(this));
        this.settings.bind("cpu-med", "cpuMed", this._guardedUpdate.bind(this));
        this.settings.bind("cpu-high", "cpuHigh", this._guardedUpdate.bind(this));
        this.settings.bind("cpu-color-low", "cpuColorLow", this._guardedUpdate.bind(this));
        this.settings.bind("cpu-color-med", "cpuColorMed", this._guardedUpdate.bind(this));
        this.settings.bind("cpu-color-high", "cpuColorHigh", this._guardedUpdate.bind(this));
        this.settings.bind("cpu-color-critical", "cpuColorCritical", this._guardedUpdate.bind(this));

        // CPU TEMPERATURE BINDINGS
        this.settings.bind("show-temp", "showTemp", this._guardedVisibilityChanged.bind(this)); 
        this.settings.bind("temp-label-text", "tempLabel", this._guardedUpdate.bind(this)); 
        this.settings.bind("temp-symbol", "tempSymbol", this._guardedSymbolChanged.bind(this));
        this.settings.bind("temp-unit", "tempUnit", this._guardedUpdate.bind(this)); 
        this.settings.bind("show-celsius-symbol", "showCelsiusSymbol", this._guardedUpdate.bind(this)); 
        this.settings.bind("temp-low", "tempLow", this._guardedUpdate.bind(this));
        this.settings.bind("temp-med", "tempMed", this._guardedUpdate.bind(this));
        this.settings.bind("temp-high", "tempHigh", this._guardedUpdate.bind(this));
        this.settings.bind("temp-enable-colors", "tempColorsEnabled", this._guardedUpdate.bind(this));
        this.settings.bind("temp-color-low", "tempColorLow", this._guardedUpdate.bind(this));
        this.settings.bind("temp-color-med", "tempColorMed", this._guardedUpdate.bind(this));
        this.settings.bind("temp-color-high", "tempColorHigh", this._guardedUpdate.bind(this));
        this.settings.bind("temp-color-critical", "tempColorCritical", this._guardedUpdate.bind(this));

        // RAM BINDINGS
        this.settings.bind("show-ram", "showRam", this._guardedVisibilityChanged.bind(this));
        this.settings.bind("ram-label-text", "ramLabel", this._guardedUpdate.bind(this));
        this.settings.bind("ram-symbol", "ramSymbol", this._guardedSymbolChanged.bind(this));
        this.settings.bind("ram-display-percentage", "ramDisplayPercentage", this._guardedUpdate.bind(this));
        this.settings.bind("ram-display-mode", "ramDisplayMode", this._guardedUpdate.bind(this));
        this.settings.bind("ram-enable-colors", "ramColorsEnabled", this._guardedUpdate.bind(this));
        this.settings.bind("ram-low", "ramLow", this._guardedUpdate.bind(this));
        this.settings.bind("ram-med", "ramMed", this._guardedUpdate.bind(this));
        this.settings.bind("ram-high", "ramHigh", this._guardedUpdate.bind(this));
        this.settings.bind("ram-color-low", "ramColorLow", this._guardedUpdate.bind(this));
        this.settings.bind("ram-color-med", "ramColorMed", this._guardedUpdate.bind(this));
        this.settings.bind("ram-color-high", "ramColorHigh", this._guardedUpdate.bind(this));
        this.settings.bind("ram-color-critical", "ramColorCritical", this._guardedUpdate.bind(this));

        // SWAP BINDINGS
        this.settings.bind("show-swap", "showSwap", this._guardedVisibilityChanged.bind(this));
        this.settings.bind("swap-label-text", "swapLabel", this._guardedUpdate.bind(this));
        this.settings.bind("swap-symbol", "swapSymbol", this._guardedSymbolChanged.bind(this));
        this.settings.bind("swap-only-when-used", "swapOnlyWhenUsed", this._guardedVisibilityChanged.bind(this));
        this.settings.bind("swap-display-percentage", "swapDisplayPercentage", this._guardedUpdate.bind(this));
        this.settings.bind("swap-display-mode", "swapDisplayMode", this._guardedUpdate.bind(this));
        this.settings.bind("swap-enable-colors", "swapColorsEnabled", this._guardedUpdate.bind(this));
        this.settings.bind("swap-low", "swapLow", this._guardedUpdate.bind(this));
        this.settings.bind("swap-med", "swapMed", this._guardedUpdate.bind(this));
        this.settings.bind("swap-high", "swapHigh", this._guardedUpdate.bind(this));
        this.settings.bind("swap-color-low", "swapColorLow", this._guardedUpdate.bind(this));
        this.settings.bind("swap-color-med", "swapColorMed", this._guardedUpdate.bind(this));
        this.settings.bind("swap-color-high", "swapColorHigh", this._guardedUpdate.bind(this));
        this.settings.bind("swap-color-critical", "swapColorCritical", this._guardedUpdate.bind(this));

        // NET, DISK, GPU BINDINGS
        this.settings.bind("show-net", "showNet", this._guardedVisibilityChanged.bind(this));
        this.settings.bind("net-label-text", "netLabel", this._guardedUpdate.bind(this));
        this.settings.bind("net-symbol", "netSymbol", this._guardedUpdate.bind(this));
        this.settings.bind("net-display-mode", "netDisplayMode", this._guardedUpdate.bind(this));
        this.settings.bind("show-disk", "showDisk", this._guardedVisibilityChanged.bind(this));
        this.settings.bind("disk-label-text", "diskLabel", this._guardedUpdate.bind(this));
        this.settings.bind("disk-symbol", "diskSymbol", this._guardedUpdate.bind(this));
        this.settings.bind("disk-display-mode", "diskDisplayMode", this._guardedUpdate.bind(this));
        this.settings.bind("show-gpu", "showGpu", this._guardedVisibilityChanged.bind(this));
        this.settings.bind("gpu-label-text", "gpuLabel", this._guardedUpdate.bind(this));
        this.settings.bind("gpu-symbol", "gpuSymbol", this._guardedUpdate.bind(this));
        this.settings.bind("gpu-display-percentage", "gpuDisplayPercentage", this._guardedUpdate.bind(this));
        this.settings.bind("gpu-source", "gpuSource", () => { this._nvidia = null; this._guardedUpdate(); });
        this.settings.bind("gpu-enable-colors", "gpuColorsEnabled", this._guardedUpdate.bind(this));
        this.settings.bind("gpu-low", "gpuLow", this._guardedUpdate.bind(this));
        this.settings.bind("gpu-med", "gpuMed", this._guardedUpdate.bind(this));
        this.settings.bind("gpu-high", "gpuHigh", this._guardedUpdate.bind(this));
        this.settings.bind("gpu-color-low", "gpuColorLow", this._guardedUpdate.bind(this));
        this.settings.bind("gpu-color-med", "gpuColorMed", this._guardedUpdate.bind(this));
        this.settings.bind("gpu-color-high", "gpuColorHigh", this._guardedUpdate.bind(this));
        this.settings.bind("gpu-color-critical", "gpuColorCritical", this._guardedUpdate.bind(this));

        // GRAPHS AND DETAILS BINDINGS
        const graphChanged = () => {
            if (this._isSettingsLoading) return;
            this._applyGraphSettings();
            this._updateNow();
        };
        this.settings.bind("panel-graph-style", "panelGraphStyle", graphChanged);
        this.settings.bind("panel-graph-width", "panelGraphWidth", graphChanged);
        this.settings.bind("animate", "animate");
        this.settings.bind("animation-duration", "animationDuration");
        this.settings.bind("menu-details", "menuDetails", () => this._buildPopupMenu());
        this.settings.bind("details-on-hover", "detailsOnHover");
        this.settings.bind("history-length", "historyLength", () => this._buildPopupMenu());
        this.settings.bind("show-tooltip", "showTooltip", () => {
            this._tooltipText = null;
            if (!this.showTooltip) this.set_applet_tooltip("");
            else if (this._data) this._updateTooltip();
        });

        // PROFILE BINDINGS
        this.settings.bind("profile-message-duration", "profileMessageDuration", this._guardedProfileMessageDurationChanged.bind(this)); 
        this.settings.bind("profile-1-name", "profile1Name", this._buildPopupMenu.bind(this)); 
        this.settings.bind("profile-1-data", "profile1Data"); 
        this.settings.bind("profile-2-name", "profile2Name", this._buildPopupMenu.bind(this)); 
        this.settings.bind("profile-2-data", "profile2Data"); 
        this.settings.bind("profile-3-name", "profile3Name", this._buildPopupMenu.bind(this)); 
        this.settings.bind("profile-3-data", "profile3Data"); 
        
        // SEPARATOR BINDINGS (still use the guardedApplyOrder handler)
        this.settings.bind("enable-separator", "enableSeparator", this._applyOrderToBoxGuarded.bind(this));
        this.settings.bind("separator-text", "separatorText", this._applyOrderToBoxGuarded.bind(this));
        this.settings.bind("separator-color", "separatorColor", this._applyOrderToBoxGuarded.bind(this));
    }

    /**
     * Clears the active profile message and resets the timer.
     */
    _clearProfileMessage() {
        if (this._profileMessageTimeoutId) {
            try {
                Mainloop.source_remove(this._profileMessageTimeoutId);
            } catch (e) {
                global.logError("CombinedMonitor: Error removing profile timer: " + e);
            }
            this._profileMessageTimeoutId = 0;
        }
        this._isMessageActive = false;
        // Important: reset the label so that _updateNow() can set it again
        this.set_applet_label(""); 
    }

    /**
     * Saves all current GSettings to a profile (Slot).
     * @param {number} index - The profile index (1, 2, or 3).
     */
    _saveProfile(index) {
        if (!this.settings) return;

        // Ensure any running message timer is cleared before starting a new one
        this._clearProfileMessage(); 

        try {
            const settingsToSave = {};

            // IMPORTANT: Use the predefined list CONFIGURABLE_KEYS
            for (const key of CONFIGURABLE_KEYS) { 
                settingsToSave[key] = this.settings.getValue(key);
            }

            const dataKey = `profile-${index}-data`;
            const dataString = JSON.stringify(settingsToSave);
            this.settings.setValue(dataKey, dataString);

            // 5. Activate Message Mode: Blocks _updateNow()
            this._isMessageActive = true; 
            const profileName = this.settings.getValue(`profile-${index}-name`);
            this.set_applet_label(_("Profile Saved: %s").format(profileName)); 

            // 6. Timer to deactivate the message (Variable Duration)
            // Duration is in seconds for Mainloop.timeout_add_seconds
            this._profileMessageTimeoutId = Mainloop.timeout_add_seconds(this.profileMessageDuration, () => { 
                this._clearProfileMessage(); // Deactivates message mode and timer
                this._updateNow(); // Performs a normal update
                return GLib.SOURCE_REMOVE; // Important: return value for Mainloop
            });

            // 7. Rebuild the popup menu to remove/update the dot
            this._buildPopupMenu();
            
            global.log(`CombinedMonitor: Profile ${index} (${profileName}) saved.`);
            
        } catch (e) {
            global.logError(`CombinedMonitor: Error saving Profile ${index}: ` + e);
            this._clearProfileMessage(); // Reset immediately on error
        }
    }


    /**
     * Loads a profile (Slot) and applies the settings.
     * @param {number} index - The profile index (1, 2, or 3).
     */
    _loadProfile(index) {
        if (!this.settings) return;

        this._clearProfileMessage(); // Ensure old timer is gone

        // 1. Set loading flag to suppress binding triggers
        this._isSettingsLoading = true; 

        try {
            const dataKey = `profile-${index}-data`;
            const dataString = this.settings.getValue(dataKey);
            const loadedSettings = JSON.parse(dataString);
            
            if (Object.keys(loadedSettings).length === 0) {
                global.logWarning(`CombinedMonitor: Profile ${index} is empty. Load aborted.`);
                return;
            }

            // 2. Reset all saved values. 
            // ATTENTION: The global setting profile-message-duration is NOT overwritten
            for (const key of CONFIGURABLE_KEYS) {
                if (loadedSettings.hasOwnProperty(key)) {
                    this.settings.setValue(key, loadedSettings[key]);
                }
            }

            // 3. Fully update the UI (layout and values)
            // Must be called here, as bindings were ignored due to this._isSettingsLoading=true
            this._applyGraphSettings();
            this._onVisibilityChanged(); 

            // NEW: Store the index of the actively loaded profile
            this._activeProfileIndex = index;

            // 4. Activate Message Mode: Blocks _updateNow() for the configured time
            this._isMessageActive = true; 
            const profileName = this.settings.getValue(`profile-${index}-name`);
            this.set_applet_label(_("Active: %s").format(profileName)); 

            // 5. Timer to deactivate the message (Variable Duration)
            this._profileMessageTimeoutId = Mainloop.timeout_add_seconds(this.profileMessageDuration, () => { 
                this._clearProfileMessage(); // Deactivates message mode and timer
                this._updateNow(); // Performs a normal update
                return GLib.SOURCE_REMOVE; // Important: return value for Mainloop
            });
            
            // 6. Rebuild the popup menu to reset the dot
            this._buildPopupMenu();

            global.log(`CombinedMonitor: Profile ${index} (${profileName}) loaded.`);
            
        } catch (e) {
            global.logError(`CombinedMonitor: Error loading Profile ${index}: ` + e);
        } finally {
            // 7. Always remove the loading flag, even on error
            this._isSettingsLoading = false; 
        }
    }


    /**
     * Reads the CPU temperature from a sensor path.
     * @param {string} path - The path to the sensor file.
     * @returns {number} The temperature in millidegrees Celsius or -1 on error.
     */
    _readTempFromFile(path) {
        try {
            // Added check for file existence
            const file = Gio.File.new_for_path(path);
            if (!file.query_exists(null)) return -1;
            
            const content = DECODER.decode(GLib.file_get_contents(path)[1]).trim();
            // Ensures the value is positive and a number
            const value = parseInt(content);
            return (value > 0 && !isNaN(value)) ? value : -1;
        } catch (e) {
            return -1;
        }
    }
    
    /**
     * Finds the best available temperature sensor (prioritizes 'package' or 'cpu' sensors).
     * @returns {number} The temperature in degrees Celsius (rounded) or -1 on error.
     */
    _getTempData() {
        let tempMilliC = -1; // Temperature in millidegrees Celsius
        let bestTempMilliC = -1;
        
        // Prioritized keywords that identify a CPU/Package temperature
        const priorityKeywords = ['package', 'cpu', 'core', 'die', 'tdie'];

        // --- 1. /sys/class/thermal (Standard kernel interface) ---
        try {
            const thermalDir = Gio.File.new_for_path(SYS_THERMAL);
            const enumerator = thermalDir.enumerate_children('standard::name', Gio.FileQueryInfoFlags.NONE, null);
            let fileInfo;
            
            while ((fileInfo = enumerator.next_file(null))) {
                const zoneName = fileInfo.get_name();
                const typePath = GLib.build_filenamev([SYS_THERMAL, zoneName, 'type']);
                const tempPath = GLib.build_filenamev([SYS_THERMAL, zoneName, 'temp']);
                
                let type = "";
                try {
                    // Added check for type file existence
                    const typeFile = Gio.File.new_for_path(typePath);
                    if (typeFile.query_exists(null)) {
                        type = GLib.file_get_contents(typePath)[1].toString().trim().toLowerCase();
                    }
                } catch (e) {}
                
                tempMilliC = this._readTempFromFile(tempPath);
                
                if (tempMilliC > 0) {
                    // If the type contains a keyword, we use it immediately as the best result
                    if (priorityKeywords.some(keyword => type.includes(keyword))) {
                        return Math.round(tempMilliC / 1000); // Degrees Celsius
                    }
                    // Otherwise, we save it as a fallback (will be overwritten by HWMON if better)
                    if (bestTempMilliC === -1) {
                         bestTempMilliC = tempMilliC;
                    }
                }
            }
        } catch (e) {
            // global.logError("CombinedMonitor: Error reading /sys/class/thermal: " + e);
        }
        
        // --- 2. /sys/class/hwmon (Hardware Monitor - Detailed Sensor Access) ---
        try {
             const hwmonDir = Gio.File.new_for_path(SYS_HWMON);
             const enumerator = hwmonDir.enumerate_children('standard::name', Gio.FileQueryInfoFlags.NONE, null);
             let fileInfo;
            
             while ((fileInfo = enumerator.next_file(null))) {
                 const hwmonPath = GLib.build_filenamev([SYS_HWMON, fileInfo.get_name()]);
                 
                 for (let i = 1; i <= 10; i++) { // Check max 10 sensors per folder
                     const tempPath = GLib.build_filenamev([hwmonPath, `temp${i}_input`]);
                     tempMilliC = this._readTempFromFile(tempPath);
                     
                     if (tempMilliC > 0) {
                         const labelPath = GLib.build_filenamev([hwmonPath, `temp${i}_label`]);
                         let tempLabel = "";
                         try {
                            const labelFile = Gio.File.new_for_path(labelPath);
                            if (labelFile.query_exists(null)) {
                                tempLabel = GLib.file_get_contents(labelPath)[1].toString().trim().toLowerCase();
                            }
                         } catch (e) {}

                         // High Priority: Finds the correct CPU/Package Sensor
                         if (priorityKeywords.some(keyword => tempLabel.includes(keyword))) {
                             return Math.round(tempMilliC / 1000); // Degrees Celsius
                         }
                         
                         // Low Priority: Save as general fallback, if no better result has been found yet
                         if (bestTempMilliC === -1) {
                              bestTempMilliC = tempMilliC;
                         }
                     }
                 }
             }
        } catch (e) {
            // global.logError("CombinedMonitor: Error reading /sys/class/hwmon: " + e);
        }

        // 3. Last Fallback: The best result found (may be a less specific sensor)
        if (bestTempMilliC > 0) {
            return Math.round(bestTempMilliC / 1000); 
        }

        return -1;
    }


    /**
     * The main update function. Called regularly or upon settings changes.
     */
    _updateNow() {
        if (!this.settings) return true; // Stops the timer if settings are missing
        
        // Blocks the normal update if a profile message is currently active
        if (this._isMessageActive) {
            return true; // Continues the loop
        }

        // 1. The latest readings (read asynchronously by _tick)
        if (!this._data) {
            if (!this._hasRunOnce) {
                this._applyOrderToBox();
                this._hasRunOnce = true;
            }
            return true;
        }
        const cpuData = { loadPercent: this._data.cpu };
        const memData = this._data;
        const tempData = this._data.temp;
        
        // 2. Format and display values
        
        // CPU
        this._updateMetric(
            'cpu', 
            this.showCpu, 
            this._cpuActor, 
            cpuData.loadPercent, 
            this.cpuLabel, 
            this.cpuSymbol, 
            this.cpuLow, 
            this.cpuMed, 
            this.cpuHigh, 
            this.cpuColorLow, 
            this.cpuColorMed, 
            this.cpuColorHigh, 
            this.cpuColorCritical, 
            this.cpuDisplayPercentage
        );
        
        // RAM
        let ramValue = -1;
        let ramDisplayText = "";
        
        switch (this.ramDisplayMode) {
            case 0: // Percent
                ramValue = memData.memPercent;
                ramDisplayText = `${ramValue}${this.ramDisplayPercentage && this.displayPercentage ? '%' : ''}`;
                break;
            case 1: // Used
                ramValue = memData.memPercent;
                ramDisplayText = this._formatBytes(memData.memUsedKB * 1024);
                break;
            case 2: // Free
                ramValue = memData.memPercent; 
                ramDisplayText = this._formatBytes((memData.memTotalKB - memData.memUsedKB) * 1024);
                break;
            default: // Default: Percent
                ramValue = memData.memPercent;
                ramDisplayText = `${ramValue}${this.ramDisplayPercentage && this.displayPercentage ? '%' : ''}`;
        }
        
        this._updateMetric(
            'ram', 
            this.showRam, 
            this._ramActor, 
            ramValue, 
            this.ramLabel, 
            this.ramSymbol, 
            this.ramLow, 
            this.ramMed, 
            this.ramHigh, 
            this.ramColorLow, 
            this.ramColorMed, 
            this.ramColorHigh, 
            this.ramColorCritical, 
            this.ramDisplayPercentage,
            this.ramDisplayMode !== 0 ? ramDisplayText : null // If not percent, use the formatted text
        );


        // SWAP
        let swapValue = -1;
        let swapDisplayText = "";
        let showSwapFinal = this.showSwap && (!this.swapOnlyWhenUsed || memData.swapPercent > 0);
        
        switch (this.swapDisplayMode) {
            case 0: // Percent
                swapValue = memData.swapPercent;
                swapDisplayText = `${swapValue}${this.swapDisplayPercentage && this.displayPercentage ? '%' : ''}`;
                break;
            case 1: // Used
                swapValue = memData.swapPercent;
                swapDisplayText = this._formatBytes(memData.swapUsedKB * 1024);
                break;
            case 2: // Free
                swapValue = memData.swapPercent; 
                swapDisplayText = this._formatBytes((memData.swapTotalKB - memData.swapUsedKB) * 1024);
                break;
            default: // Default: Percent
                swapValue = memData.swapPercent;
                swapDisplayText = `${swapValue}${this.swapDisplayPercentage && this.displayPercentage ? '%' : ''}`;
        }

        this._updateMetric(
            'swap', 
            showSwapFinal, 
            this._swapActor, 
            swapValue, 
            this.swapLabel, 
            this.swapSymbol, 
            this.swapLow, 
            this.swapMed, 
            this.swapHigh, 
            this.swapColorLow, 
            this.swapColorMed, 
            this.swapColorHigh, 
            this.swapColorCritical, 
            this.swapDisplayPercentage,
            this.swapDisplayMode !== 0 ? swapDisplayText : null // If not percent, use the formatted text
        );


        // TEMPERATURE
        let tempValue = tempData; // Temperature in °C
        let tempDisplayValue = tempValue;
        let unitSymbol = "°C";

        if (this.tempUnit === 1 && tempValue !== -1) { // Conversion to Fahrenheit (assuming tempUnit 1 is F)
            tempDisplayValue = Math.round(tempValue * 9 / 5 + 32);
            unitSymbol = "°F";
        }
        
        let tempDisplayText = tempValue === -1 ? _("N/A") : tempDisplayValue + (this.showCelsiusSymbol ? unitSymbol : "");


        this._updateMetric(
            'temp', 
            this.showTemp, 
            this._tempActor, 
            tempValue, // Threshold values are always based on °C
            this.tempLabel, 
            this.tempSymbol, 
            this.tempLow, 
            this.tempMed, 
            this.tempHigh, 
            this.tempColorLow, 
            this.tempColorMed, 
            this.tempColorHigh, 
            this.tempColorCritical, 
            false, // Temperature never shows %
            tempDisplayText // Passes the Celsius/Fahrenheit text
        );

        // NET
        const d = this._data;
        let netText = _("N/A");
        if (d.down >= 0) {
            const down = "↓" + this._formatRate(d.down, true);
            const up = "↑" + this._formatRate(d.up, true);
            netText = [`${down} ${up}`, down, up, this._formatRate(d.down + d.up, true)][this.netDisplayMode] || `${down} ${up}`;
        }
        this._updateMetric('net', this.showNet, this._netActor, -1, this.netLabel, this.netSymbol,
            0, 0, 0, null, null, null, null, false, netText);

        // DISK
        let diskText = _("N/A");
        if (d.read >= 0) {
            diskText = this.diskDisplayMode === 1
                ? this._formatRate(d.read + d.write, true)
                : "R" + this._formatRate(d.read, true) + " W" + this._formatRate(d.write, true);
        }
        this._updateMetric('disk', this.showDisk, this._diskActor, -1, this.diskLabel, this.diskSymbol,
            0, 0, 0, null, null, null, null, false, diskText);

        // GPU
        this._updateMetric('gpu', this.showGpu, this._gpuActor, d.gpu, this.gpuLabel, this.gpuSymbol,
            this.gpuLow, this.gpuMed, this.gpuHigh, this.gpuColorLow, this.gpuColorMed, this.gpuColorHigh,
            this.gpuColorCritical, this.gpuDisplayPercentage);
        
        // 3. Re-apply layout, as SWAP visibility might have changed
        if (this._hasRunOnce) {
            // Only execute if there was a change in SWAP visibility
            const currentSwapVisible = this._swapActor.visible;
            const expectedSwapVisible = this.showSwap && (!this.swapOnlyWhenUsed || this._lastSwapPercent > 0);
            
            // Check visibility change against the last known actor state (not strictly accurate as 'visible' is set later, but captures the intent)
            if (currentSwapVisible !== expectedSwapVisible) {
                this._applyOrderToBox();
            }
        } else {
            // Always apply layout on the first run
            this._applyOrderToBox();
            this._hasRunOnce = true;
        }

        return true;
    }
    
    /**
     * Helper function for formatting bytes to MB/GB.
     * @param {number} bytes - The byte count.
     * @returns {string} Formatted string (e.g., "1.2 GB").
     */
    _formatBytes(bytes) {
        if (bytes === 0) return "0 MB";
        const k = 1024;
        const units = ['MB', 'GB', 'TB'];
        
        // Start at MB (k^2), as Kilobytes (KB) are too small
        let i = 0;
        let value = bytes / (k * k); 
        
        if (value >= 1024) {
            i = 1;
            value = bytes / (k * k * k);
        }
        if (value >= 1024) {
             i = 2;
             value = bytes / (k * k * k * k);
        }
        
        // Only one decimal place
        const displayValue = value.toFixed(1);
        
        return `${displayValue} ${units[i]}`;
    }

    /**
     * Updates the text, icon, and color of a metric actor.
     */
    _updateMetric(
        metric, 
        showMetric, 
        actor, 
        value, 
        label, 
        symbolPath, 
        low, 
        med, 
        high, 
        cLow, 
        cMed, 
        cHigh, 
        cCrit, 
        showPercent,
        customText = null
    ) {
        if (!actor) return;
        
        const valueLabel = actor._cm_valueLabel;
        const icon = actor._cm_icon;
        
        // 1. Determine text
        let text = "";
        if (customText !== null) {
            text = customText;
        } else if (value === -1) {
            text = _("N/A"); 
        } else if (value >= 0) {
            text = `${value}${showPercent && this.displayPercentage ? '%' : ''}`;
        }
        
        // 2. Determine icon or label
        let iconName = "";
        if (symbolPath && symbolPath === actor._cm_symbol) {
            icon.visible = true;
            if (valueLabel.text !== text) valueLabel.set_text(text);
        } else if (symbolPath) {
            // Use icon if path is set
            icon.visible = true;
            actor._cm_symbol = symbolPath;
            try {
                if (symbolPath.includes("symbolic")) {
                    icon.set_icon_name(symbolPath);
                    icon.set_icon_type(St.IconType.SYMBOLIC);
                } else {
                    const iconFile = Gio.File.new_for_path(symbolPath);
                    const fileURI = iconFile.get_uri();
                    const gicon = Gio.icon_new_for_string(fileURI);
                    icon.set_gicon(gicon);
                }
            } catch (e) {
                 global.logError(`CombinedMonitor: Error setting icon for ${metric}: ${e}`);
                 icon.visible = false; // Hide icon on error
                 actor._cm_symbol = null;
                 text = `${label} ${text}`; // Fallback to text label (no colon)
            }
            
            if (valueLabel.text !== text) valueLabel.set_text(text);
            
        } else {
            // Use text label
            icon.visible = false;
            actor._cm_symbol = null;
            const full = `${label} ${text}`; // NEW LINE WITHOUT COLON
            if (valueLabel.text !== full) valueLabel.set_text(full);
        }
        
        // 3. Determine color
        const colorsEnabled = this[`${metric}ColorsEnabled`];
        const col = this._pickColor(value, low, med, high, cLow, cMed, cHigh, cCrit);
        
        let style = "";
        
        if (colorsEnabled && col) style += ` color: ${col};`;
        if (style !== actor._cm_style) {
            actor._cm_style = style;
            try { valueLabel.style = style || null; } catch (e) {} // "" makes St log a CSS parser error
        }
        
        // 4. Visibility of the entire actor (finalized in _applyOrderToBox)
    }


    _pickColor(value, low, med, high, cLow, cMed, cHigh, cCrit) {
        if (value === -1) return cLow; // Error or N/A default color
        if (value <= low) return cLow;
        if (value <= med) return cMed;
        if (value <= high) return cHigh;
        return cCrit;
    }

    /**
     * Applies the user-defined order of metrics to the box.
     * Metrics are sorted according to the *-order settings.
     */
    _applyOrderToBox() {
        // Manually remove all children
        let children = this._box.get_children();
        for (let child of children) {
            this._box.remove_child(child);
        }
        
        // 1. Define all metrics with their position and visibility
        const swapIsVisible = this.showSwap && (!this.swapOnlyWhenUsed || this._lastSwapPercent > 0);
        
        const metricActors = [
            { 
                actor: this._cpuActor, 
                order: this.cpuOrder, 
                isVisible: this.showCpu 
            },
            { 
                actor: this._tempActor, 
                order: this.tempOrder, 
                isVisible: this.showTemp 
            },
            { 
                actor: this._ramActor, 
                order: this.ramOrder, 
                isVisible: this.showRam 
            },
            { 
                actor: this._swapActor, 
                order: this.swapOrder, 
                isVisible: swapIsVisible 
            },
            { actor: this._netActor, order: this.netOrder, isVisible: this.showNet },
            { actor: this._diskActor, order: this.diskOrder, isVisible: this.showDisk },
            { actor: this._gpuActor, order: this.gpuOrder, isVisible: this.showGpu }
        ];
        
        // Set all actors initially invisible so they are only added visibly later
        metricActors.forEach(m => { if (m.actor) m.actor.visible = false; });
        
        // 2. Filter visible actors and sort them by their 'order' property
        let finalOrderedActors = metricActors
            .filter(m => m.isVisible && m.actor)
            .sort((a, b) => a.order - b.order) // Sort by the desired order (1, 2, 3, 4)
            .map(m => m.actor);
        
        // 3. Add the sorted actors with separators to the box
        const separatorText = this.separatorText;
        const separatorColor = this.separatorColor;
        const enableSeparator = this.enableSeparator;

        for (let i = 0; i < finalOrderedActors.length; i++) {
            const actor = finalOrderedActors[i];
            
            // Set visibility of the actor
            actor.visible = true; 
            
            this._box.add_child(actor);

            // Add separator, except after the last element
            if (enableSeparator && i < finalOrderedActors.length - 1) {
                const sep = new St.Label({ 
                    text: separatorText,
                    y_align: Clutter.ActorAlign.CENTER,
                    style: `padding-left: 4px; padding-right: 4px; color: ${separatorColor};` 
                });
                this._box.add_child(sep);
            }
        }
        
        // IMPORTANT: Control visibility of the entire applet
        this.actor.visible = finalOrderedActors.length > 0;
    }

    /** Shows or hides the panel bars/graphs and sizes them for the panel. */
    _applyGraphSettings() {
        const h = Math.max(8, Math.round((this._cmPanelHeight || 24) * 0.5));
        for (const m of METRICS) {
            const actor = this[`_${m}Actor`];
            if (!actor) continue;
            const g = actor._cm_graph;
            const two = m === 'net' || m === 'disk';
            g.visible = this.panelGraphStyle > 0;
            g.set_height(h);
            g.set_width(this.panelGraphStyle === 1 ? (two ? 10 : 5) : Math.max(12, this.panelGraphWidth));
        }
        if (this._data) this._beginTransition();
    }

    // --- Core Loop Functions ---
    _onIntervalChanged() {
        this._restartLoop();
    }

    _start() {
        this._restartLoop();
    }

    _restartLoop() {
        if (this._timeoutId) {
            try { 
                GLib.source_remove(this._timeoutId);
            } catch (e) {}
            this._timeoutId = 0;
        }

        this._tick(); // Immediate Update

        if (this.updateInterval > 0) {
            this._timeoutId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, this.updateInterval, () => {
                this._tick();
                return GLib.SOURCE_CONTINUE;
            });
        }
    }
}

// Exports
var APPLET_UUID = UUID;

function main(metadata, orientation, panelHeight, instanceId) { 
    return new CombinedMonitorApplet(metadata, orientation, panelHeight, instanceId);
}
