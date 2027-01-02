// SPDX-License-Identifier: GPL-2.0-or-later
// Tray Overflow - https://github.com/electricar/tray-overflow
// Copyright (C) 2026 electricar
// Smart Tray is derived from Tray Overflow 2.1 and the Cinnamon tray applets.

const Tooltips = imports.ui.tooltips;
const Main = imports.ui.main;
const Mainloop = imports.mainloop;
const Cinnamon = imports.gi.Cinnamon;
const St = imports.gi.St;
const Clutter = imports.gi.Clutter;
const Atk = imports.gi.Atk;
const Gtk = imports.gi.Gtk;
const XApp = imports.gi.XApp;
const Gio = imports.gi.Gio;
const GLib = imports.gi.GLib;
const Pango = imports.gi.Pango;

// Cinnamon 6.6 scales file textures internally. From 6.8 the caller
// requests pixels and sizes the resulting actor in stage coordinates.
// The stock tray also applies the UI scale to the recorder from 6.8.
const [major, minor] = imports.misc.config.PACKAGE_VERSION.split(".").map(Number);
const EXPLICIT_ICON_SCALING = major > 6 || (major === 6 && minor >= 8);

// Keep the effect on our view so artwork updates retain it. Leave labels,
// hover backgrounds, the recording indicator and Cinnamon's X11 source alone.
function setGrayscale(actor, mode, inOverflow) {
    const name = "smart-tray-grayscale";
    let enabled = mode === "all" || (mode === "panel" && !inOverflow);
    if (enabled === !!actor.get_effect(name)) return;
    if (enabled) actor.add_effect_with_name(name, new Clutter.DesaturateEffect({factor: 1.0}));
    else actor.remove_effect_by_name(name);
}

function isPlainKey(event) {
    let mods = Clutter.ModifierType;
    // Caps Lock and Num Lock must not disable keyboard activation.
    return !(Cinnamon.get_event_state(event) & ~(mods.LOCK_MASK | mods.MOD2_MASK));
}

// Keep pointer events with TrayDrag. Only the focused control handles keys.
function enableKeyboard(actor, applet, activate) {
    actor.can_focus = !global.settings.get_boolean("panel-edit-mode");
    actor.accessible_role = Atk.Role.PUSH_BUTTON;
    actor.connect("key-press-event", (_, event) => {
        let key = event.get_key_symbol();
        if (key !== Clutter.KEY_Return && key !== Clutter.KEY_KP_Enter && key !== Clutter.KEY_space)
            return Clutter.EVENT_PROPAGATE;
        if (!isPlainKey(event)) return Clutter.EVENT_PROPAGATE;
        if (actor.can_focus && !applet.drag.active && !applet._handoff &&
            !(event.get_flags() & Clutter.EventFlags.FLAG_REPEATED))
            activate(event.get_time());
        return Clutter.EVENT_STOP;
    });
}

function enableIconKeyboard(icon) {
    let {actor, applet} = icon;
    actor.connect("key-focus-in", () => {
        if (!icon.inOverflow) return;
        let adjustment = applet.popup.gridScroll.get_vscroll_bar().get_adjustment();
        adjustment.clamp_page(actor.y, actor.y + actor.height);
    });
    enableKeyboard(actor, applet, time => {
        // Feed the existing click paths directly, never inject a desktop click.
        if (icon._pressedButton) return;
        if (!icon.inOverflow && applet.menu.isOpen) applet.closeOverflow();
        let [x, y] = actor.get_transformed_position();
        let [w, h] = actor.get_transformed_size();
        let button = type => {
            let event = Clutter.Event.new(type);
            event.set_time(time);
            event.set_button(Clutter.BUTTON_PRIMARY);
            event.set_coords(x + w / 2, y + h / 2);
            if (type === Clutter.EventType.BUTTON_RELEASE) event.set_state(Clutter.ModifierType.BUTTON1_MASK);
            return event;
        };
        icon.click(button(Clutter.EventType.BUTTON_PRESS), button(Clutter.EventType.BUTTON_RELEASE));
    });
}

/* ------------------------------------------------------------------------
 * Screen recording indicator (as in the stock tray applet)
 * ---------------------------------------------------------------------- */

var RecorderIcon = class RecorderIcon {
    constructor(applet) {
        this.applet = applet;
        this.actor = new St.BoxLayout({
            style_class: "applet-box",
            reactive: false,
            visible: false,
            x_expand: true,
            y_expand: true
        });

        this.icon_holder = new St.Bin();
        this.actor.add_actor(this.icon_holder);

        this._indicator = new St.DrawingArea();
        this._indicator.connect("repaint", area => this._paint(area));
        this.icon_holder.add_actor(this._indicator);

        this._recordListenerId = Main.screenRecorder.connect("recording", () => this._recordingStateChanged());
        this._recordingStateChanged();

        this.refresh();
    }

    _recordingStateChanged() {
        this.actor.visible = !this.applet._otherXApp && Main.screenRecorder.recording;
        this._indicator.queue_repaint();
    }

    _paint(area) {
        let [width, height] = area.get_surface_size();
        let size = Math.max(width, height);
        let border = area.get_theme_node().get_foreground_color();
        let cr = area.get_context();

        Clutter.cairo_set_source_color(cr, new Clutter.Color({ red: 255, green: 0, blue: 0, alpha: 255 }));
        cr.arc(width / 2, height / 2, size / 4.0, 0.0, 2.0 * Math.PI);
        cr.fillPreserve();
        Clutter.cairo_set_source_color(cr, border);
        cr.stroke();
        cr.$dispose();
    }

    refresh() {
        let vertical = this.applet.orientation == St.Side.LEFT || this.applet.orientation == St.Side.RIGHT;
        this.actor.vertical = vertical;
        let size = this.applet.getPanelIconSize(St.IconType.FULLCOLOR);
        if (EXPLICIT_ICON_SCALING) size *= global.ui_scale;
        this._indicator.set_size(size, size);
        this._indicator.queue_repaint();
    }

    destroy() {
        if (this._recordListenerId > 0) {
            Main.screenRecorder.disconnect(this._recordListenerId);
            this._recordListenerId = 0;
        }
        this.actor.destroy();
    }
};


/* ------------------------------------------------------------------------
 * One tray icon. It lives either in the panel or in the overflow popup;
 * the applet moves its actor between the two.
 * ---------------------------------------------------------------------- */

var TrayIcon = class TrayIcon {
    constructor(applet, entry) {
        this.applet = applet;
        this.entry = entry;
        this.proxy = entry.proxy;
        this.inOverflow = false;
        this._timers = new Set();
        this._loaderHandle = null;

        this.actor = new St.BoxLayout({
            style_class: "applet-box",
            reactive: !global.settings.get_boolean("panel-edit-mode"),
            track_hover: true,
            // Fill the space, or the app's menu would be placed inside the panel.
            x_expand: true,
            y_expand: true
        });

        enableIconKeyboard(this);
        this.icon_holder = new St.Bin();
        this.label = new St.Label({x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER});
        this.actor.add_actor(this.icon_holder);
        this.actor.add_actor(this.label);

        this._tooltip = new Tooltips.PanelItemTooltip(this, "", applet.orientation);

        this.actor.connect("event", (_, event) => {
            if (event.type() === Clutter.EventType.BUTTON_PRESS) {
                this._tooltip.hide();
                this._tooltip.preventShow = true;
            }
            return applet.drag.handleEvent(entry, event);
        });
        this.actor.connect("notify::mapped", () => {
            if (!this.actor.mapped) {
                this._releaseDevice();
                this._tooltip.hide();
            }
        });
        this.actor.connect("button-press-event", (_, e) => this._onButtonPress(e));
        this.actor.connect("button-release-event", (_, e) => this._onButtonRelease(e));
        this.actor.connect("scroll-event", (a, e) => this._onScroll(a, e));
        this.actor.connect("enter-event", () => { this._tooltip.preventShow = false; });
        if (EXPLICIT_ICON_SCALING) {
            this.actor.connect("resource-scale-changed", () => {
                if (this._fileScale && this._fileScale !== this.actor.get_resource_scale())
                    this._setIconName(this.proxy.icon_name);
            });
        }

        this._propsId = this.proxy.connect("g-properties-changed", (p, changed) => this._onPropertiesChanged(changed));

        this.refresh();
    }

    setOverflow(inOverflow) {
        if (this.inOverflow === inOverflow) return;
        this.inOverflow = inOverflow;
        // PanelItemTooltip suppresses itself while a popup is open.
        this._tooltip.destroy();
        this._tooltip = inOverflow ? new Tooltips.Tooltip(this.actor, "") :
            new Tooltips.PanelItemTooltip(this, "", this.applet.orientation);
        this.refresh();
    }

    get isVisible() {
        return !!this.proxy.visible;
    }

    _onPropertiesChanged(changed) {
        let props = changed.deep_unpack();

        if ("IconName" in props || "Label" in props || "TooltipText" in props) this._updateContent(props);
        if ("Visible" in props) {
            if (!this.isVisible && this.applet.drag.entry === this.entry) this.applet.drag.cancel();
            this.actor.visible = this.isVisible;
        }
        if (("PrimaryMenuIsOpen" in props && !this.proxy.primary_menu_is_open) ||
            ("SecondaryMenuIsOpen" in props && !this.proxy.secondary_menu_is_open)) {
            this.actor.sync_hover();
        }
    }

    updateColors() {
        setGrayscale(this.icon_holder, this.applet.iconColorMode, this.inOverflow);
    }

    refresh() {
        this.updateColors();
        let vertical = !this.inOverflow &&
            (this.applet.orientation == St.Side.LEFT || this.applet.orientation == St.Side.RIGHT);
        this.actor.vertical = vertical;
        if (!this.inOverflow) this._tooltip.orientation = this.applet.orientation;

        // In the panel the icon fills its slot (the app's menu is placed by
        // it); in the popup grid it keeps its natural size.
        this.actor.x_expand = !this.inOverflow;
        this.actor.y_expand = !this.inOverflow;
        this.actor.set_style_class_name(this.inOverflow ? "smart-tray-tile" : vertical ? "applet-box vertical" : "applet-box");

        this._updateContent();
        this.actor.visible = this.isVisible;
        this.actor.queue_relayout();
    }

    _iconSize(type) {
        return this.inOverflow ? this.applet.overflowIconSize : this.applet.getPanelIconSize(type);
    }

    _updateContent(changes = null) {
        let text = this.proxy.label || "";
        let icon = this.proxy.icon_name;
        let compact = this.inOverflow || this.actor.vertical;
        // A text-only indicator (e.g. 15°C) must still have a visible target.
        // Keep long values in the tooltip so they cannot resize the entire grid.
        let fallback = !icon && (!text.trim() || (compact && !/^[^\r\n]{1,5}$/u.test(text)));
        if (!changes || "IconName" in changes || (!icon && fallback !== this.icon_holder.visible))
            this._setIconName(fallback ? "dialog-information-symbolic" : icon);
        if (this.label.text !== text) {
            this.label.set_text(text);
            this.actor.get_accessible().accessible_description = text;
        }
        this.label.visible = !!text && (!compact || (!icon && !fallback));
        let caption = compact && !icon ? text : "";
        if (!changes || "TooltipText" in changes || this._tooltipLabel !== caption) {
            this._tooltipLabel = caption;
            this._setTooltipText(this.proxy.tooltip_text);
        }
    }

    _setIconName(iconName) {
        this._loaderHandle = null;
        this._fileScale = null;
        if (!iconName) {
            this.icon_holder.hide();
            return;
        }

        let type = iconName.match(/symbolic/) ? St.IconType.SYMBOLIC : St.IconType.FULLCOLOR;
        let size = this._iconSize(type);
        if (this.proxy.icon_name && this.proxy.icon_size !== size) this.proxy.icon_size = size;

        let isFile = iconName.includes("/");
        if (isFile && type !== St.IconType.SYMBOLIC) {
            let scale = EXPLICIT_ICON_SCALING ? this.actor.get_resource_scale() : 1;
            this._fileScale = scale;
            let pixels = EXPLICIT_ICON_SCALING ? Math.round(size * global.ui_scale * scale) : size;
            this._loaderHandle = St.TextureCache.get_default().load_image_from_file_async(
                iconName,
                // In a horizontal panel the image may be wider than tall.
                (this.actor.vertical || this.inOverflow) ? pixels : -1,
                pixels,
                (cache, handle, actor) => {
                    if (handle !== this._loaderHandle) return;   // a newer icon is on its way
                    this._loaderHandle = null;
                    if (scale !== 1) actor.set_size(actor.width / scale, actor.height / scale);
                    this.icon_holder.child = actor;
                    this.icon_holder.show();
                });
            return;
        }

        let source = isFile ? {gicon: new Gio.FileIcon({file: Gio.File.new_for_path(iconName)})}
                            : {icon_name: iconName};
        this.icon_holder.child = new St.Icon({icon_type: type, icon_size: size, ...source});
        this.icon_holder.show();
    }

    _setTooltipText(text) {
        text = text || "";
        let label = this._tooltipLabel;
        let prefix = label && label !== text ? label + (text ? "\n" : "") : "";
        this._tooltip.preventShow = !text && !prefix;
        // Some clients use literal angle brackets (e.g. CopyQ's image
        // placeholder). Avoid feeding invalid markup to ClutterText.
        try {
            Pango.parse_markup(text, -1, "");
            this._tooltip.set_markup(GLib.markup_escape_text(prefix, -1) + text);
        } catch (e) {
            this._tooltip.set_text(prefix + text);
        }
        if (this._tooltip.visible) {
            this._tooltip.hide();
            this._tooltip.show();
        }
    }

    _positionInfo() {
        let alloc = Cinnamon.util_get_transformed_allocation(this.actor);
        let x = Math.round(alloc.x1 / global.ui_scale);
        let y = Math.round(alloc.y1 / global.ui_scale);
        let w = Math.round((alloc.x2 - alloc.x1) / global.ui_scale);
        let h = Math.round((alloc.y2 - alloc.y1) / global.ui_scale);

        switch (this.applet.orientation) {
            case St.Side.TOP:
                return [x, y + h, Gtk.PositionType.TOP];
            case St.Side.LEFT:
                return [x + w, y, Gtk.PositionType.LEFT];
            case St.Side.RIGHT:
                return [x, y, Gtk.PositionType.RIGHT];
            case St.Side.BOTTOM:
            default:
                return [x, y, Gtk.PositionType.BOTTOM];
        }
    }

    click(press, release) {
        this._onButtonPress(press);
        this._onButtonRelease(release);
    }

    _onButtonPress(event) {
        // Ctrl + right click opens the applet's own menu (as in the stock tray).
        if (event.get_button() == Clutter.BUTTON_SECONDARY && (event.get_state() & Clutter.ModifierType.CONTROL_MASK)) {
            return Clutter.EVENT_PROPAGATE;
        }

        let [x, y, o] = this._positionInfo();
        // Keep a secondary click paired even inside a scrollable popup.
        let device = event.get_device();
        if (event.get_button() !== 1 && device && !device.get_grabbed_actor()) {
            this._buttonDevice = device;
            device.grab(this.actor);
        }
        this.proxy.call_button_press(x, y, event.get_button(), event.get_time(), o, this.applet._cancel, null);
        this._pressedButton = event.get_button();
        return Clutter.EVENT_STOP;
    }

    _releaseDevice() {
        if (this._buttonDevice?.get_grabbed_actor() === this.actor) this._buttonDevice.ungrab();
        this._buttonDevice = null;
        this._pressedButton = 0;
    }

    _onButtonRelease(event) {
        let button = event.get_button();
        let [x, y, o] = this._positionInfo();

        if (button !== this._pressedButton) return Clutter.EVENT_STOP;
        this._releaseDevice();
        if (!this.inOverflow) {
            this.proxy.call_button_release(x, y, button, event.get_time(), o, this.applet._cancel, null);
            return Clutter.EVENT_STOP;
        }

        // In the popup: give up the popup's pointer grab (it stays visible),
        // then forward the release so the app can open its menu on top.
        this.applet.handOff(this.entry);
        global.stage.set_key_focus(null);

        let id = Mainloop.timeout_add(50, () => {
            this._timers.delete(id);
            this.proxy.call_button_release(x, y, button, Clutter.CURRENT_TIME, o, this.applet._cancel, null);
            return GLib.SOURCE_REMOVE;
        });
        this._timers.add(id);
        return Clutter.EVENT_STOP;
    }

    _onScroll(actor, event) {
        let direction = event.get_scroll_direction();
        if (direction == Clutter.ScrollDirection.SMOOTH) return Clutter.EVENT_STOP;

        let map = {};
        map[Clutter.ScrollDirection.UP] = [XApp.ScrollDirection.UP, -1];
        map[Clutter.ScrollDirection.DOWN] = [XApp.ScrollDirection.DOWN, 1];
        map[Clutter.ScrollDirection.LEFT] = [XApp.ScrollDirection.LEFT, -1];
        map[Clutter.ScrollDirection.RIGHT] = [XApp.ScrollDirection.RIGHT, 1];

        if (map[direction]) {
            let [dir, delta] = map[direction];
            this.proxy.call_scroll(delta, dir, event.get_time(), this.applet._cancel, null);
        }
        return Clutter.EVENT_STOP;
    }

    destroy() {
        this._releaseDevice();
        for (let id of this._timers) Mainloop.source_remove(id);
        this._timers.clear();
        if (this._propsId) {
            this.proxy.disconnect(this._propsId);
            this._propsId = 0;
        }
        this._loaderHandle = null;
        this._fileScale = null;
        this._tooltip.destroy();
        this.actor.destroy();
    }
};


// Wrap the real Cinnamon.TrayIcon so a hidden icon still gets mouse,
// scroll and crossing events. Its X11 window belongs to TrayManager.
var LegacyIcon = class LegacyIcon {
    constructor(applet, entry) {
        this.applet = applet;
        this.entry = entry;
        this.inOverflow = false;
        // On Cinnamon 6.6 unmapping a TrayIcon can permanently detach its
        // compositor source. Keep it mapped and move only the view between
        // the panel and popup.
        this.slot = new Clutter.Clone({source: entry.legacy.get_source()});
        this._sourceId = entry.legacy.connect("notify::source", icon => this.slot.set_source(icon.get_source()));
        this.actor = new St.Bin({
            reactive: !global.settings.get_boolean("panel-edit-mode"),
            track_hover: true, child: this.slot
        });
        enableIconKeyboard(this);
        this._wasReactive = entry.legacy.reactive;
        this._opacity = entry.legacy.opacity;
        entry.legacy.reactive = false;
        entry.legacy.opacity = 0;
        this.slot.connect("notify::allocation", () => this._queuePosition());
        this.slot.connect("notify::mapped", () => this._queuePosition());
        this.actor.connect("event", (_, event) => {
            let type = event.type();
            if (type === Clutter.EventType.KEY_PRESS || type === Clutter.EventType.KEY_RELEASE)
                return Clutter.EVENT_PROPAGATE;
            // The grid can scroll without changing the slot's local allocation.
            if (type === Clutter.EventType.ENTER) this._positionWindow();
            if (applet.drag.handleEvent(entry, event)) return Clutter.EVENT_STOP;
            // Leave Ctrl+right-click to Cinnamon. Never send an unpaired release.
            if (type === Clutter.EventType.BUTTON_PRESS || type === Clutter.EventType.BUTTON_RELEASE)
                return Clutter.EVENT_PROPAGATE;
            return entry.legacy.handle_event(type, event);
        });
        this.refresh();
        // On redisplay Cinnamon replaces the tray actor but reuses its X11
        // window. Let the compositor process the old unmap before mapping it
        // again, or the replacement can be left without a source on 6.8.
        this._attachId = Mainloop.idle_add(() => {
            this._attachId = 0;
            Main.uiGroup.add_actor(entry.legacy);
            return GLib.SOURCE_REMOVE;
        });
    }

    _queuePosition() {
        if (!this.slot.mapped || this._positionId) return;
        this._positionId = Mainloop.idle_add(() => {
            this._positionId = 0;
            this._positionWindow();
            return GLib.SOURCE_REMOVE;
        });
    }

    _positionWindow() {
        // Cinnamon forwards clicks relative to the native X11 window.
        if (!this.slot.mapped || !this.slot.has_allocation()) return;
        let [x, y] = this.slot.get_transformed_position();
        // A newly attached tile can still have a degenerate parent transform.
        if (!Number.isFinite(x) || !Number.isFinite(y)) return;
        // The native request can arrive after the initial map.
        let native = this._sizeWindow(this.slot.width);
        this.entry.legacy.set_position(Math.round(x + (this.slot.width - native) / 2),
                                       Math.round(y + (this.slot.height - native) / 2));
    }

    get isVisible() {
        return true;
    }

    setOverflow(hidden) {
        this.inOverflow = hidden;
        this.refresh();
    }

    updateColors() {
        setGrayscale(this.slot, this.applet.iconColorMode, this.inOverflow);
    }

    refresh() {
        this.updateColors();
        let vertical = this.applet.manager_container.vertical;
        this.actor.set_style_class_name(this.inOverflow ? "smart-tray-tile" :
            vertical ? "applet-box vertical" : "applet-box");
        let size = (this.inOverflow ? this.applet.overflowIconSize :
            this.applet.getPanelIconSize(St.IconType.FULLCOLOR)) * global.ui_scale;
        this.slot.set_size(size, size);
        this._sizeWindow(size);
    }

    _sizeWindow(size) {
        // Proton draws into a fixed native square (often 20px). Resizing
        // the X window alone leaves the image in the top left on HiDPI.
        // Keep the window at its requested size and scale Cinnamon's clone.
        let icon = this.entry.legacy;
        let native = size;
        if (this.entry.role.startsWith("steam_app_") && icon.window) {
            let [, width] = icon.window.get_preferred_width();
            let [, height] = icon.window.get_preferred_height();
            if (width === height && width >= 12) native = Math.min(width, size);
        }
        if (icon.width !== native || icon.height !== native) icon.set_size(native, native);
        return native;
    }

    click(press, release) {
        this._positionWindow();
        if (this.inOverflow) this.applet.handOff(this.entry);
        this.entry.legacy.handle_event(Clutter.EventType.BUTTON_PRESS, press);
        this.entry.legacy.handle_event(Clutter.EventType.BUTTON_RELEASE, release);
    }

    destroy() {
        let icon = this.entry.legacy;
        icon.disconnect(this._sourceId);
        if (this._positionId) Mainloop.source_remove(this._positionId);
        this.actor.destroy();
        if (this._attachId) Mainloop.source_remove(this._attachId);
        else Main.uiGroup.remove_child(icon);
        icon.opacity = this._opacity;
        icon.reactive = this._wasReactive;
        icon.set_position(0, 0);
    }
};
