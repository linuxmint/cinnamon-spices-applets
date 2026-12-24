/* -*- mode: js2; js2-basic-offset: 4; indent-tabs-mode: nil -*- */

// cpufreq-applet: Gnome shell extension displaying icons in overview mode
// Copyright (C) 2011 Yichao Yu

// This program is free software: you can redistribute it and/or modify
// it under the terms of the GNU General Public License as published by
// the Free Software Foundation, either version 3 of the License, or
// (at your option) any later version.

// This program is distributed in the hope that it will be useful,
// but WITHOUT ANY WARRANTY; without even the implied warranty of
// MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
// GNU General Public License for more details.

// You should have received a copy of the GNU General Public License
// along with this program.  If not, see <http://www.gnu.org/licenses/>.

// Author: Yichao Yu
// Email: yyc1992@gmail.com

const GLib = imports.gi.GLib;
const Gio = imports.gi.Gio;
const ByteArray = imports.byteArray;
const St = imports.gi.St;
const Clutter = imports.gi.Clutter;
const UUID = "cpufreq@mtwebster";
const PopupMenu = imports.ui.popupMenu;
const Main = imports.ui.main;
const Util = imports.misc.util;
const FileUtils = imports.misc.fileUtils;
const Gettext = imports.gettext;
const Mainloop = imports.mainloop;
const Signals = imports.signals;
const Applet = imports.ui.applet;
const Settings = imports.ui.settings;
const AppletDir = imports.ui.appletManager.applets[UUID];
const PanelMenu = AppletDir.panelMenu;

const DISPLAY_STYLE = { GRAPH: 0, DIGIT: 1, BOTH: 2 };
const DIGIT_TYPE = { FREQUENCY: 0, PERCENTAGE: 1 };
const CPU_DISPLAY = {
    SUMMARY_AND_INDIVIDUAL: 0,
    INDIVIDUAL_ONLY: 1,
    SUMMARY_ONLY: 2
};

const DEFAULT_STYLE = DISPLAY_STYLE.BOTH;
const DEFAULT_DIGIT_TYPE = DIGIT_TYPE.FREQUENCY;
const DEFAULT_CPUS = CPU_DISPLAY.SUMMARY_AND_INDIVIDUAL;
const LIMITS_REFRESH_INTERVAL_MS = 30000;
const CPU_PATH = '/sys/devices/system/cpu/';
const cpu_dir = Gio.file_new_for_path(CPU_PATH);

// global settings variables
let background = '#FFFFFF80';
let style = DEFAULT_STYLE;
let graph_width = 6;
let lower_border = 20;
let upper_border = 80;
let digit_type = DEFAULT_DIGIT_TYPE;
let cpus_to_monitor = DEFAULT_CPUS;
let text_color = '#FFFF80';
let low_color = '#00FF00';
let mid_color = '#FFFF00';
let hi_color = '#FF0000';
let height = 22;

const formatNumPanel = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2, minimumFractionDigits: 2 }).format;
const formatNumMenu = new Intl.NumberFormat(undefined, { maximumFractionDigits: 1, minimumFractionDigits: 1 }).format;

// Translation support
Gettext.bindtextdomain(UUID, GLib.get_home_dir() + "/.local/share/locale")

function _(str) {
    return Gettext.dgettext(UUID, str);
}

function parseInts(strs) {
    let rec = [];
    for (let i in strs) {
        rec.push(parseInt(strs[i]));
    }
    return rec;
}

function readTextTokensAsync(file, cancellable) {
    return new Promise(function(resolve, reject) {
        let gio_file = Gio.file_new_for_path(file);
        gio_file.load_contents_async(cancellable, function(source, result) {
            try {
                let [success, contents] = gio_file.load_contents_finish(result);
                if (!success) {
                    throw new Error("Unable to read " + file);
                }

                let text = ByteArray.toString(contents).trim();
                resolve(text ? text.split(/\s+/) : []);
            } catch (e) {
                reject(e);
            }
        });
    });
}

function readIntValuesAsync(file, cancellable) {
    return readTextTokensAsync(file, cancellable).then(parseInts);
}

function readOptionalTokensAsync(file, cancellable) {
    return readTextTokensAsync(file, cancellable).catch(error => {
        if (typeof error.matches === 'function' &&
            error.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND)) return [];
        throw error;
    });
}

function areArraysEqual(first, second) {
    return first.length == second.length && first.every(function(value, index) {
        return value == second[index];
    });
}

function num_to_freq_panel(num) {
    num = Math.round(num);
    let units;
    if (num < 1000) {
        units = 'kHz';
    } else if (num < 1000000) {
        num = Math.round(num / 10) / 100;
        units = 'MHz';
    } else if (num < 1000000000) {
        num = Math.round(num / 10000) / 100;
        units = 'GHz';
    } else {
        num = Math.round(num / 10000000) / 100;
        units = 'THz';
    }
    return formatNumPanel(num) + ' ' + units;
}

function num_to_freq_menu(num) {
    num = Math.round(num);
    let units;
    if (num < 1000) {
        units = 'kHz';
    } else if (num < 1000000) {
        num = Math.round(num) / 1000;
        units = 'MHz';
    } else if (num < 1000000000) {
        num = Math.round(num / 1000) / 1000;
        units = 'GHz';
    } else {
        num = Math.round(num / 1000000) / 1000;
        units = 'THz';
    }
    return formatNumMenu(num) + ' ' + units;
}

function num_to_color(num, lower, upper) {
    if (num > upper) {
        return hi_color;
    }
    if (num < lower) {
        return low_color;
    }
    return mid_color;
}

class PanelIndicator extends PanelMenu.Button {
    constructor(name, parent, orientation) {
        super();
        this.panel_orientation = orientation;
        this.name = name
        this._parent = parent; // CpuSelectorBase
        this.buildit();
        this._parent.applet._indicatorMenuManager.addMenu(this.menu);
    }

    buildit() {
        this.actor.has_tooltip = true;
        this.actor.tooltip_text = this.name;
        this.actor.remove_style_class_name('panel-button');
        this.actor.add_style_class_name('cfs-panel-button');
        this.label = new St.Label({ text: this.name, style_class: 'cfs-label' });

        this.digit = new St.Label({ style_class: 'cfs-panel-value' });
        this.digit.style = "font-size: 12px; padding: 0 2px 0 2px; color:" + text_color + ";";
        this.graph = new St.DrawingArea({ reactive: false });
        this.graph.height = height;
        this.box = new St.BoxLayout();
        this.repaint_id = this.graph.connect('repaint', () => this._draw());
        this.box.connect('show', () => this.graph.queue_repaint());

        this.label.visible = false; // override for now - show-text

        this.graph.visible = style === DISPLAY_STYLE.GRAPH || style === DISPLAY_STYLE.BOTH;
        this.digit.visible = style === DISPLAY_STYLE.DIGIT || style === DISPLAY_STYLE.BOTH;
        this.graph.width = graph_width;

        this.box.add_actor(this.label);
        this.box.add_actor(this.graph);
        this.box.add_actor(this.digit);
        this.actor.add_actor(this.box);
        this.add_menu_items();

        this.set_digit = digit_type === DIGIT_TYPE.FREQUENCY ? function() {
            this.digit.text = ' ' + num_to_freq_panel(this._parent.avg_freq);
        } : function() {
            this.digit.text = ' ' + Math.round(this._parent.avg_freq / this._parent.max * 100) + '%';
        };

        this._onChange();
        this.cur_changed_id = this._parent.connect('cur-changed', () => this._onChange());
    }

    _draw() {
        if ((this.graph.visible || this.box.visible) == false) return;
        let [width, graph_height] = this.graph.get_surface_size();
        let cr = this.graph.get_context();
        let value = this._parent.avg_freq / this._parent.max;
        let [res, color] = Clutter.Color.from_string(background);
        Clutter.cairo_set_source_color(cr, color);
        cr.rectangle(0, 0, width, graph_height);
        cr.fill();
        [res, color] = Clutter.Color.from_string(num_to_color(this._parent.avg_freq, this._parent.lower, this._parent.upper));
        Clutter.cairo_set_source_color(cr, color);
        cr.rectangle(0, graph_height * (1 - value), width, graph_height);
        cr.fill();
    }

    _onChange() {
        for (let i in this.menu_items) {
            let type = this.menu_items[i].type;
            let id = this.menu_items[i].id;
            this.menu_items[i].setShowDot(this._parent['cur_' + type].indexOf(this._parent['avail_' + type + 's'][id]) >= 0);
        }
        this.set_digit();
        this.graph.queue_repaint();
    }

    add_menu_items() {
        this.menu_items = [];
        let title = this.name == 'cpu' ? _("All CPUs") : _("CPU %s").format(this.name.replace(/^cpu/, ''));
        let title_item = new PopupMenu.PopupMenuItem(title, { reactive: false });
        this.menu.addMenuItem(title_item);

        for (let i in this._parent.avail_freqs) {
            let menu_item = new PopupMenu.PopupBaseMenuItem(null, { reactive: true });
            let val_label = new St.Label({ text: num_to_freq_menu(this._parent.avail_freqs[i]) });
            menu_item.id = i;
            menu_item.type = 'freq';
            menu_item.addActor(val_label);
            this.menu.addMenuItem(menu_item);
            this.menu_items.push(menu_item);
        }

        if (this._parent.avail_freqs.length && this._parent.avail_governors.length) {
            this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
        }

        for (let i in this._parent.avail_governors) {
            let menu_item = new PopupMenu.PopupBaseMenuItem(null, { reactive: true });
            let val_label = new St.Label({ text: this._parent.avail_governors[i] });
            menu_item.id = i;
            menu_item.type = 'governor'
            menu_item.addActor(val_label);
            this.menu.addMenuItem(menu_item);
            this.menu_items.push(menu_item);
        }

        for (let i in this.menu_items) {
            this.menu_items[i].connect('activate', item => {
                this._parent.set(item.type, item.id);
            });
        }
    }

    _onButtonPress(actor, event) {
        if (this.panel_orientation == St.Side.TOP) {
            this.menu.setOrientation(St.Side.TOP);
        } else if (this.panel_orientation == St.Side.BOTTOM) {
            this.menu.setOrientation(St.Side.BOTTOM);
        }
        if (global.settings.get_boolean("panel-edit-mode")) return false;
        if (event.get_button() == Clutter.BUTTON_SECONDARY) {
            if (this.menu.isOpen) {
                this.menu.close(false);
            }
            return false;
        }
        // The context menu is anchored to the whole applet, so Cinnamon treats
        // indicator clicks as clicks inside it instead of switching menus.
        if (this._parent.applet._applet_context_menu.isOpen) {
            this._parent.applet._applet_context_menu.close(false);
        }
        if (!this.menu.isOpen) {
            // Setting the max-height won't do any good if the minimum height of the
            // menu is higher then the screen; it's useful if part of the menu is
            // scrollable so the minimum height is smaller than the natural height
            let monitor = Main.layoutManager.primaryMonitor;
            let panel_actor = Main.panel.actor || Main.panel;
            this.menu.actor.style = ('max-height: ' +
                Math.round(monitor.height - panel_actor.get_height()) +
                'px;');
        }
        this.menu.toggle();
        return true;
    }

    _destroy() {
        if (this.repaint_id > 0) {
            this.graph.disconnect(this.repaint_id);
            this.repaint_id = 0;
        }
        if (this.cur_changed_id > 0) {
            this._parent.disconnect(this.cur_changed_id);
            this.cur_changed_id = 0;
        }
        if (this._parent.applet._indicatorMenuManager)
            this._parent.applet._indicatorMenuManager.removeMenu(this.menu);
    }
}

class CpuSelectorBase {
    constructor(cpu, orientation, applet, generation) {
        this.orientation = orientation;
        this.applet = applet;
        this.generation = generation;
        this.cpu = cpu;
        this.cpunum = cpu.replace(/cpu/, '');
        this.cpufreq_path = CPU_PATH + cpu + '/cpufreq/';
        this.indicator = null;
        this._read_error_logged = false;
    }

    initializeAsync(cancellable) {
        return Promise.all([
            this.loadAvailableSettings(cancellable),
            this.loadCurrentSettings(cancellable)
        ]).then(() => {
            this.orientation = this.applet.orientation;
            this.indicator = new PanelIndicator(this.cpu, this, this.orientation);
            return this;
        });
    }

    loadAvailableSettings(cancellable) {
        let base_path = this.cpufreq_path;
        return Promise.all([
            readIntValuesAsync(base_path + '/scaling_max_freq', cancellable),
            readIntValuesAsync(base_path + '/scaling_min_freq', cancellable),
            readOptionalTokensAsync(base_path + '/scaling_available_governors', cancellable),
            readOptionalTokensAsync(base_path + '/scaling_available_frequencies', cancellable).then(parseInts),
        ]).then(values => {
            this.max = values[0][0];
            this.min = values[1][0];
            this.avail_governors = values[2];
            this.avail_freqs = values[3];
            this.range = this.max - this.min;
            this.upper = this.min + this.range * upper_border / 100;
            this.lower = this.min + this.range * lower_border / 100;
        });
    }

    loadCurrentSettings(cancellable) {
        return Promise.all([
            readIntValuesAsync(this.cpufreq_path + '/scaling_cur_freq', cancellable),
            readTextTokensAsync(this.cpufreq_path + '/scaling_governor', cancellable)
        ]).then(values => {
            this.cur_freq = values[0];
            this.avg_freq = this.cur_freq[0];
            this.cur_governor = values[1];
        });
    }

    refreshCurrentSettings(cancellable) {
        let old_freq = this.cur_freq.slice();
        let old_governor = this.cur_governor.slice();
        return this.loadCurrentSettings(cancellable)
            .then(() => {
                this._read_error_logged = false;
                if (!areArraysEqual(old_freq, this.cur_freq) || !areArraysEqual(old_governor, this.cur_governor)) {
                    this.emit('cur-changed');
                }
            }, error => {
                if (this.generation == this.applet._generation && !this._read_error_logged) {
                    global.logError(error);
                    this._read_error_logged = true;
                }
            });
    }

    refreshFrequencyLimits(cancellable) {
        return Promise.all([
            readIntValuesAsync(this.cpufreq_path + '/scaling_max_freq', cancellable),
            readIntValuesAsync(this.cpufreq_path + '/scaling_min_freq', cancellable)
        ]).then(values => {
            let limits_changed = this.max != values[0][0] || this.min != values[1][0];
            this.max = values[0][0];
            this.min = values[1][0];
            this.range = this.max - this.min;
            this.upper = this.min + this.range * upper_border / 100;
            this.lower = this.min + this.range * lower_border / 100;
            if (limits_changed) {
                this.emit('cur-changed');
            }
        }, error => {
            if (this.generation == this.applet._generation && !this._read_error_logged) {
                global.logError(error);
                this._read_error_logged = true;
            }
        });
    }

    set(type, index) {
        Util.spawn(['cpufreq-selector', '-c', this.cpunum.toString(), this.arg[type], this['avail_' + type + 's'][index].toString()]);
    }

    _destroy() {
        if (this.indicator) {
            this.indicator._destroy();
            this.indicator = null;
        }
    }
}
CpuSelectorBase.prototype.arg = { governor: '-g', freq: '-f' };
Signals.addSignalMethods(CpuSelectorBase.prototype);

class CpuSummarySelector extends CpuSelectorBase {
    constructor(cpu, orientation, selectors, applet) {
        super(cpu, orientation, applet);
        this.selectors = selectors
        this.aggregateAvailableSettings();
        this.aggregateCurrentSettings();
        this.indicator = new PanelIndicator(cpu, this, orientation);
    }

    aggregateAvailableSettings() {
        this.max = 0;
        this.min = 0;
        let freqs = {};
        let governors = {};
        for (let i in this.selectors) {
            let selector = this.selectors[i];
            this.max += selector.max;
            this.min += selector.min;
            for (let j in selector.avail_freqs) {
                freqs[selector.avail_freqs[j]] = 1;
            }
            for (let j in selector.avail_governors) {
                governors[selector.avail_governors[j]] = 1;
            }
        }
        this.max /= this.selectors.length;
        this.min /= this.selectors.length;
        this.avail_freqs = [];
        this.avail_governors = [];
        for (let freq in freqs) {
            this.avail_freqs.push(freq);
        }
        for (let governor in governors) {
            this.avail_governors.push(governor);
        }
    }

    aggregateCurrentSettings() {
        this.avg_freq = 0;
        this.cur_freq = [];
        this.cur_governor = [];
        let freqs = {};
        let governors = {};
        for (let i in this.selectors) {
            let selector = this.selectors[i];
            this.avg_freq += selector.avg_freq;
            freqs[selector.avg_freq] = 1;
            for (let j in selector.cur_governor) {
                governors[selector.cur_governor[j]] = 1;
            }
        }
        this.avg_freq /= this.selectors.length;
        for (let freq in freqs) {
            this.cur_freq.push(freq);
        }
        for (let governor in governors) {
            this.cur_governor.push(governor);
        }
    }

    refreshAggregateState() {
        let old_freq = this.cur_freq.slice();
        let old_governor = this.cur_governor.slice();
        let old_max = this.max;
        let old_min = this.min;
        this.aggregateAvailableSettings();
        this.aggregateCurrentSettings();
        if (old_max != this.max
            || old_min != this.min
            || old_freq.length != this.cur_freq.length
            || old_freq.some(function(freq, index) { return freq != this.cur_freq[index]; }, this)
            || !areArraysEqual(old_governor, this.cur_governor)) {
            this.emit('cur-changed');
        }
    }

    set(type, index) {
        for (let i in this.selectors) {
            this.selectors[i].set(type, index);
        }
    }
}


function main(metadata, orientation, panel_height, instance_id) {
    return new CpuFreqApplet(metadata, orientation, panel_height, instance_id);
}

class CpuFreqApplet extends Applet.Applet {
    constructor(metadata, orientation, panel_height, instance_id) {
        super(orientation, panel_height, instance_id);
        this._panel_allocation_id = 0;
        this._panel_actor = null;
        try {
            this.uuid = metadata['uuid'];
            this.orientation = orientation;
            this.instance_id = instance_id;

            this.cpu_ids = [];
            this.selectors = [];
            this._indicatorMenuManager = null;
            this._generation = 0;
            this._cancellable = null;
            this._poll_timeout = 0;
            this._polling = false;
            this._limits_refresh_elapsed = 0;
            this._scaling_error_notified = false;
            this._theme_set_id = 0;
            this._theme_rebuild_timeout = 0;

            this.summary = null;
            this.main_box = null;

            this._initialize_settings();
            this.rebuild();
            this._theme_set_id = Main.themeManager.connect('theme-set', () => {
                if (this._theme_rebuild_timeout) {
                    Mainloop.source_remove(this._theme_rebuild_timeout);
                }
                this._theme_rebuild_timeout = Mainloop.timeout_add(500, () => {
                    this._theme_rebuild_timeout = 0;
                    this.rebuild();
                    return false;
                });
            });

            if (!GLib.find_program_in_path("cpufreq-selector")) {
                let icon = new St.Icon({
                    icon_name: 'error',
                    icon_type: St.IconType.FULLCOLOR,
                    icon_size: 36
                });
                Main.criticalNotify(_("CPU frequency switcher program not installed"),
                    _("You appear to be missing the required program, 'cpufreq-selector'. This program is needed to perform scaling or governor switching.\n\n") +
                    _("This program is ordinarily provided by the package: gnome-applets\n\n") +
                    _("If you're on Linux Mint or Ubuntu, you can install this using the following command:\n\n") +
                    _("apt install --no-install-recommends gnome-applets"),
                    icon);
            }
        } catch (e) {
            global.logError(e);
        }
    }

    _initialize_settings() {
        this.settings = new Settings.AppletSettings(this, this.uuid, this.instance_id);
        this.settings.bindProperty(Settings.BindingDirection.IN,
            "display-style",
            "style",
            this.rebuild,
            null);
        this.settings.bindProperty(Settings.BindingDirection.IN,
            "digit-type",
            "digit_type",
            this.rebuild,
            null);
        this.settings.bindProperty(Settings.BindingDirection.IN,
            "cpus-to-monitor",
            "cpus",
            this.rebuild,
            null);
        this.settings.bindProperty(Settings.BindingDirection.IN,
            "refresh-rate",
            "refresh_rate",
            this.rebuild,
            null);
        this.settings.bindProperty(Settings.BindingDirection.IN,
            "graph-width",
            "graph_width",
            this.rebuild,
            null);
        this.settings.bindProperty(Settings.BindingDirection.IN,
            "lower-border",
            "lower_border",
            this.rebuild,
            null);
        this.settings.bindProperty(Settings.BindingDirection.IN,
            "upper-border",
            "upper_border",
            this.rebuild,
            null);
        this.settings.bindProperty(Settings.BindingDirection.IN,
            "background",
            "background",
            this.rebuild,
            null);
        this.settings.bindProperty(Settings.BindingDirection.IN,
            "low-color",
            "low_color",
            this.rebuild,
            null);
        this.settings.bindProperty(Settings.BindingDirection.IN,
            "med-color",
            "med_color",
            this.rebuild,
            null);
        this.settings.bindProperty(Settings.BindingDirection.IN,
            "high-color",
            "high_color",
            this.rebuild,
            null);
        this.settings.bindProperty(Settings.BindingDirection.IN,
            "text-color",
            "text_color",
            this.rebuild,
            null);
    }

    _getPanelActor() {
        // Older Cinnamon wraps the panel actor; newer Cinnamon uses the panel itself.
        return this.panel.actor || this.panel;
    }

    rebuild() {
        background = this.background;
        cpus_to_monitor = this.cpus;
        style = this.style;
        graph_width = this.graph_width
        lower_border = this.lower_border;
        upper_border = this.upper_border;
        digit_type = this.digit_type;
        text_color = this.text_color;
        low_color = this.low_color;
        mid_color = this.med_color;
        hi_color = this.high_color;

        try {
            let panel_actor = this._getPanelActor();
            let panel_size = this.panel.is_vertical ? panel_actor.get_width() : panel_actor.get_height();
            if (panel_size > 0) {
                height = panel_size;
            }
        } catch (e) {
            global.logError(e);
        }

        this._generation++;
        let generation = this._generation;
        if (this._cancellable) {
            this._cancellable.cancel();
        }
        this._cancellable = new Gio.Cancellable();
        this._polling = false;
        this._limits_refresh_elapsed = 0;
        this._scaling_error_notified = false;
        if (this._poll_timeout) {
            Mainloop.source_remove(this._poll_timeout);
            this._poll_timeout = 0;
        }
        if (this.main_box) {
            this.actor.remove_actor(this.main_box);
        }

        for (let i in this.selectors) {
            this.selectors[i]._destroy();
        }

        if (this.summary) {
            this.summary._destroy()
        }

        this.cpu_ids = [];
        this.selectors = [];
        this._indicatorMenuManager = new PopupMenu.PopupMenuManager(this);
        this.summary = null;

        try {
            this.main_box = new St.BoxLayout({ pack_start: true });
            this.actor.add(this.main_box);
            FileUtils.listDirAsync(cpu_dir, cpu_child => {
                this.initializeCpuSelectors(cpu_child, generation, this._cancellable);
            });
        } catch (e) {
            global.logError(e);
        }
    }

    initializeCpuSelectors(cpu_child, generation, cancellable) {
        if (generation != this._generation) return;

        try {
            let pattern = /^cpu[0-9]+/
            for (let i in cpu_child) {
                if (pattern.test(cpu_child[i].get_name())) {
                    this.cpu_ids.push(cpu_child[i].get_name());
                }
            }
            this.cpu_ids.sort(function(a, b) {
                return parseInt(b.substring(3)) - parseInt(a.substring(3));
            });

            let initialized = this.cpu_ids.map(cpu => {
                let selector = new CpuSelectorBase(cpu, this.orientation, this, generation);
                return selector.initializeAsync(cancellable).then(() => {
                    return selector;
                }, error => {
                    if (generation == this._generation) {
                        global.logError(error);
                    }
                    return null;
                });
            });
            Promise.all(initialized)
                .then(selectors => {
                    if (generation != this._generation) return;

                    this.selectors = selectors.filter(function(selector) {
                        return selector !== null;
                    });
                    if (!this.selectors.some(selector => selector.avail_governors.length || selector.avail_freqs.length) &&
                        !this._scaling_error_notified) {
                        Main.criticalNotify(_("CPU frequency scaling unavailable"),
                            _("Your system does not appear to support CPU frequency scaling. Unfortunately this applet is of no use to you."));
                        this._scaling_error_notified = true;
                    }
                    if (!this.selectors.length) return;

                    for (let i in this.selectors) {
                        this.selectors[i].orientation = this.orientation;
                        this.selectors[i].indicator.panel_orientation = this.orientation;
                        this.main_box.add_actor(this.selectors[i].indicator.actor);
                    }

                    this.summary = new CpuSummarySelector('cpu', this.orientation, this.selectors, this);
                    this.main_box.add_actor(this.summary.indicator.actor);

                    let visible = [];
                    this.summary.indicator.actor.visible =
                        visible[-1] = cpus_to_monitor === CPU_DISPLAY.SUMMARY_AND_INDIVIDUAL || cpus_to_monitor === CPU_DISPLAY.SUMMARY_ONLY;
                    for (let i in this.selectors) {
                        this.selectors[i].indicator.actor.visible =
                            visible[i] = cpus_to_monitor === CPU_DISPLAY.SUMMARY_AND_INDIVIDUAL || cpus_to_monitor === CPU_DISPLAY.INDIVIDUAL_ONLY;
                    }

                    this._poll_timeout = Mainloop.timeout_add(this.refresh_rate, () => this.pollCpuSelectors());
                }).then(null, error => {
                    if (generation == this._generation) {
                        global.logError(error);
                    }
                });
        } catch (e) {
            global.logError(e);
        }
    }

    pollCpuSelectors() {
        if (!this.summary) return true;
        if (this._polling) return true;

        this._polling = true;
        let generation = this._generation;
        this._limits_refresh_elapsed += this.refresh_rate;
        let refreshLimits = this._limits_refresh_elapsed >= LIMITS_REFRESH_INTERVAL_MS;
        if (refreshLimits) {
            this._limits_refresh_elapsed = 0;
        }

        let updates = this.selectors.map(function(selector) {
            let tasks = [selector.refreshCurrentSettings(this._cancellable)];
            if (refreshLimits) {
                tasks.push(selector.refreshFrequencyLimits(this._cancellable));
            }
            return Promise.all(tasks);
        }, this);

        Promise.all(updates).then(() => {
            if (generation == this._generation && this.summary) {
                this.summary.refreshAggregateState();
                this._polling = false;
            }
        }).then(null, error => {
            if (generation == this._generation) {
                global.logError(error);
                this._polling = false;
            }
        });
        return true;
    }

    on_panel_height_changed() {
        // Panel size changes can arrive before its new actor allocation is applied.
        if (this._panel_allocation_id) {
            this._panel_actor.disconnect(this._panel_allocation_id);
        }
        this._panel_actor = this._getPanelActor();
        this._panel_allocation_id = this._panel_actor.connect('notify::allocation', () => {
            this._panel_actor.disconnect(this._panel_allocation_id);
            this._panel_allocation_id = 0;
            this._panel_actor = null;
            this.rebuild();
        });
    }

    on_orientation_changed(orientation) {
        this.orientation = orientation;
        for (let i in this.selectors) {
            this.selectors[i].orientation = orientation;
            this.selectors[i].indicator.panel_orientation = orientation;
        }
        if (this.summary) {
            this.summary.orientation = orientation;
            this.summary.indicator.panel_orientation = orientation;
        }
    }

    on_applet_removed_from_panel() {
        this._generation++;
        if (this._theme_set_id) {
            Main.themeManager.disconnect(this._theme_set_id);
            this._theme_set_id = 0;
        }
        if (this._theme_rebuild_timeout) {
            Mainloop.source_remove(this._theme_rebuild_timeout);
            this._theme_rebuild_timeout = 0;
        }
        if (this._cancellable) {
            this._cancellable.cancel();
        }
        if (this._poll_timeout) {
            Mainloop.source_remove(this._poll_timeout);
            this._poll_timeout = 0;
        }

        if (this._panel_allocation_id) {
            this._panel_actor.disconnect(this._panel_allocation_id);
            this._panel_allocation_id = 0;
            this._panel_actor = null;
        }

        if (this.main_box) {
            this.actor.remove_actor(this.main_box);
        }

        for (let i in this.selectors) {
            this.selectors[i]._destroy();
        }

        if (this.summary) {
            this.summary._destroy()
        }
        this._indicatorMenuManager = null;
    }
}
