// SPDX-License-Identifier: GPL-2.0-or-later

const {GLib, Gio, St, Clutter} = imports.gi;
const Applet = imports.ui.applet;
const Main = imports.ui.main;
const PopupMenu = imports.ui.popupMenu;
const Util = imports.misc.util;

// Use the installed Cinnamon calendar and event backend. Keep the clock usable
// even on distributions that ship a different calendar applet.
function calendarModules() {
    for (const base of GLib.get_system_data_dirs()) {
        const dir = base + "/cinnamon/applets";
        if (!GLib.file_test(dir + "/calendar@cinnamon.org/calendar.js", GLib.FileTest.EXISTS)) continue;
        imports.searchPath.unshift(dir);
        try {
            return imports["calendar@cinnamon.org"];
        } finally {
            imports.searchPath.shift();
        }
    }
    return null;
}

var PanelClock = class PanelClock {
    constructor(host) {
        this.host = host;
        this.desktop = new Gio.Settings({schema_id: "org.cinnamon.desktop.interface"});
        this.label = new St.Label({style_class: "applet-label", y_align: Clutter.ActorAlign.CENTER});
        this.actor = new St.BoxLayout({style_class: "applet-box", reactive: true, track_hover: true});
        this.actor.set_style("padding: 0 7px; border-radius: 999px;");
        this.actor.add_child(this.label);
        host.actor.add_child(this.actor);
        this.actor.connect("button-press-event", (actor, event) => {
            if (event.get_button() !== 1 || global.settings.get_boolean("panel-edit-mode")) return false;
            this.toggle();
            return true;
        });
        this.actor.connect("enter-event", () => { this.hover = true; if (this.timer) GLib.source_remove(this.timer); this.tick(); });
        this.actor.connect("leave-event", () => {
            this.hover = false;
            host.set_applet_tooltip(this.savedTooltip);
        });
        this.savedTooltip = host._applet_tooltip_text;
        this.keys = ["enable-clock", "clock-seconds", "clock-blink", "clock-format",
            "clock-blink-first", "clock-date", "show-events", "clock-shortcut"];
        for (const key of this.keys)
            host.settings.bindWithObject(this, key, key.replace(/-/g, "_"), () => this.refresh());
        if (!["12", "24"].includes(this.clock_format))
            this.clock_format = this.desktop.get_boolean("clock-use-24h") ? "24" : "12";
        this.refresh();
    }

    refresh() {
        this.actor.visible = this.enable_clock;
        if (this.timer) GLib.source_remove(this.timer);
        this.timer = 0;
        Main.keybindingManager.removeXletHotKey(this.host, "quick-calendar");
        if (!this.enable_clock) {
            if (this.menu) this.menu.close(false);
            return;
        }
        if (this.clock_shortcut)
            Main.keybindingManager.addXletHotKey(this.host, "quick-calendar", this.clock_shortcut, () => this.toggle());
        this.tick();
        if (this.calendar) this.syncEvents();
    }

    tick() {
        this.render();
        const interval = this.clock_blink ? 500 : this.clock_seconds || this.hover ? 1000 : 60000;
        this.timer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, interval - Date.now() % interval, () => {
            this.timer = 0;
            this.tick();
            return GLib.SOURCE_REMOVE;
        });
    }

    render() {
        const now = GLib.DateTime.new_now_local();
        const use24 = this.clock_format === "24";
        const time = (use24 ? "%H:%M" : "%l:%M") + (this.clock_seconds ? ":%S" : "") + (use24 ? "" : " %p");
        const escaped = GLib.markup_escape_text(now.format(time).trim(), -1);
        const date = this.clock_date ? GLib.markup_escape_text(now.format("%a %e %b  "), -1) : "";
        // Transparent punctuation keeps the digits stationary during the blink.
        const blink = this.clock_blink && now.get_microsecond() >= 500000;
        const separators = this.clock_blink_first ? /:/ : /:/g;
        this.label.clutter_text.set_markup(date + (blink ? escaped.replace(separators, '<span alpha="1">:</span>') : escaped));
        if (this.hover) this.host.set_applet_tooltip(now.format("%A, %B %e, " + (use24 ? "%H:%M:%S" : "%l:%M:%S %p")));
        if (this.today) this.today.label = now.format("%A, %e %B %Y");
    }

    toggle() {
        if (!this.menu) this.buildMenu();
        if (!this.menu.isOpen && this.calendar) {
            this.calendar.setDate(new Date(), true);
            this.syncEvents();
        }
        this.menu.toggle();
    }

    buildMenu() {
        this.menu = new Applet.AppletPopupMenu({_applet: this.host, actor: this.actor}, this.host._orientation);
        this.manager = new PopupMenu.PopupMenuManager(this);
        this.manager.addMenu(this.menu);
        this.menu.setCustomStyleClass("calendar-background");
        this.menu.connect("open-state-changed", (menu, open) => this.actor.change_style_pseudo_class("checked", open));
        const box = new St.BoxLayout({style_class: "calendar-main-box"});
        this.menu.addActor(box);
        const month = new St.BoxLayout({vertical: true});
        this.today = new St.Button({style_class: "calendar-today-home-button", label: ""});
        this.today.connect("clicked", () => {
            if (this.calendar) this.calendar.setDate(new Date(), true);
        });
        month.add_child(this.today);
        this.render();
        try {
            const native = calendarModules();
            if (native) {
                this.events = new native.eventView.EventsManager(this.host.settings, this.desktop);
                this.list = this.events.get_event_list();
                this.list.actor.hide();
                this.list.connect("launched-calendar", () => this.menu.close(false));
                this.list.connect("start-pass-events", () => { this.menu.passEvents = true; });
                this.list.connect("stop-pass-events", () => { this.menu.passEvents = false; });
                box.add_child(this.list.actor);
                this.calendar = new native.calendar.Calendar(this.host.settings, this.events);
                month.add_child(this.calendar.actor);
                this.calendar.connect("selected-date-changed", () => this.events.select_date(this.calendar.getSelectedDate()));
                this.events.connect("events-manager-ready", () => this.syncEvents());
                this.events.connect("has-calendars-changed", () => this.syncEvents());
            }
        } catch (e) { global.logError(e); }
        box.add_child(month);
        this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
        const settings = new PopupMenu.PopupMenuItem(_("Date and Time Settings"));
        settings.connect("activate", () => Util.spawnCommandLine("cinnamon-settings calendar"));
        this.menu.addMenuItem(settings);
    }

    syncEvents() {
        if (this.disposed || !this.calendar) return;
        if (this.show_events && !this.started) {
            this.started = true;
            this.events.start_events();
        }
        this.list.actor.visible = this.events.is_active();
        if (this.calendar.events_enabled !== this.list.actor.visible && this.calendar._update_events_enabled)
            this.calendar._update_events_enabled();
        this.events.select_date(this.calendar.getSelectedDate(), true);
    }

    destroy() {
        this.disposed = true;
        if (this.timer) GLib.source_remove(this.timer);
        Main.keybindingManager.removeXletHotKey(this.host, "quick-calendar");
        for (const key of this.keys) this.host.settings.unbindWithObject(this, key);
        if (this.calendar) this.host.settings.unbindWithObject(this.calendar, "show-week-numbers");
        if (this.menu) {
            this.menu.close(false);
            this.menu.destroy();
        }
        this.actor.destroy();
    }
};
