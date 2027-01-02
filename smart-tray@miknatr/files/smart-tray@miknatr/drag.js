// SPDX-License-Identifier: GPL-2.0-or-later
const Cinnamon = imports.gi.Cinnamon;
const Clutter = imports.gi.Clutter;
const Gtk = imports.gi.Gtk;
const Main = imports.ui.main;

// Wait for the drag threshold before showing a preview. Deliver both halves
// of a click together so dragging never activates an app (including Wine).
var TrayDrag = class TrayDrag {
    constructor(applet) {
        this.applet = applet;
    }

    get active() {
        return !!this.entry;
    }

    handleEvent(entry, event) {
        let type = event.type();
        if (type === Clutter.EventType.BUTTON_PRESS) {
            // XEmbed clients may grab the pointer to open a menu on press.
            // Wait for X11 to release its implicit grab before forwarding
            // either half of the click, including secondary buttons.
            if (event.get_button() !== 1 && !entry.legacy) return Clutter.EVENT_PROPAGATE;
            if (event.get_button() === Clutter.BUTTON_SECONDARY &&
                (event.get_state() & Clutter.ModifierType.CONTROL_MASK)) return Clutter.EVENT_PROPAGATE;
            let device = event.get_device();
            if (!device || device.get_grabbed_actor()) return Clutter.EVENT_STOP;
            if (this.active) this.cancel();
            this.applet._cancelHoverOpen();
            // Without Xwayland, GTK may have no default display.
            let threshold = (Gtk.Settings.get_default()?.gtk_dnd_drag_threshold
                ?? Clutter.Settings.get_default().dnd_drag_threshold) * global.ui_scale;
            let press = event.copy();
            device.grab(entry.icon.actor);
            this.threshold = threshold;
            this.press = press;
            this.device = device;
            this.entry = entry;
            return Clutter.EVENT_STOP;
        }
        if (this.entry !== entry) return Clutter.EVENT_PROPAGATE;
        let release = type === Clutter.EventType.BUTTON_RELEASE && event.get_button() === this.press.get_button();
        if (!release && type !== Clutter.EventType.MOTION) return Clutter.EVENT_PROPAGATE;

        let [x, y] = event.get_coords();
        let [startX, startY] = this.press.get_coords();
        if (this.press.get_button() !== 1 ||
            (!this.clone && Math.max(Math.abs(x - startX), Math.abs(y - startY)) <= this.threshold)) {
            if (release) {
                let press = this.press;
                this.cancel();
                entry.icon.click(press, event);
            }
        } else if (release) {
            this._drop(x, y);
        } else {
            this._move(x, y);
        }
        return Clutter.EVENT_STOP;
    }

    _grabKeyboard() {
        this._modal = Main.pushModal(this.clone, undefined, undefined, Cinnamon.ActionMode.NORMAL,
            () => this.cancel());
        if (!this._modal) return false;
        this.clone.connect("key-press-event", (_, event) => {
            if (event.get_key_symbol() !== Clutter.KEY_Escape) return Clutter.EVENT_PROPAGATE;
            this.cancel();
            return Clutter.EVENT_STOP;
        });
        return true;
    }

    _move(x, y) {
        if (!this.clone) {
            if (this.entry.legacy) this.entry.legacy.handle_event(Clutter.EventType.LEAVE, this.press);
            let actor = this.entry.icon.actor;
            this.clone = new Clutter.Clone({source: actor, width: actor.width, height: actor.height, opacity: 170});
            Main.uiGroup.add_actor(this.clone);
            // The popup already handles Escape. For panel drags, give the
            // preview keyboard focus only after crossing the drag threshold.
            if (!this.entry.icon.inOverflow && !this._grabKeyboard()) return this.cancel();
        }
        this.clone.set_position(x - this.clone.width / 2, y - this.clone.height / 2);
        let target = this._target(x, y);
        let highlight = target && target.actor;
        if (this._highlight === highlight) return;
        this._clearHighlight();
        if (highlight) {
            this._highlight = highlight;
            highlight.add_style_pseudo_class("checked");
        }
    }

    _clearHighlight() {
        if (this._highlight && !this._highlight.is_finalized())
            this._highlight.remove_style_pseudo_class("checked");
        this._highlight = null;
    }

    _target(x, y) {
        let app = this.applet;
        let hit = actor => app._pointerInside(actor, x, y);
        if (!this.entry.icon.inOverflow && hit(app._chevron))
            return {hidden: true, actor: app._chevron};
        let hidden = app.menu.isOpen && app.popup.home.visible && hit(app.popup.gridScroll) && hit(app.popup.grid);
        if (!hidden && !hit(app.manager_container)) return null;
        for (let e of Object.values(app.entries)) {
            if (e.icon && e.icon.inOverflow === hidden && e.icon.isVisible && hit(e.icon.actor))
                return {hidden, actor: e.icon.actor, at: e.id};
        }
        return {hidden, actor: hidden ? app.popup.grid : app._chevron};
    }

    _drop(x, y) {
        let app = this.applet;
        let target = this._target(x, y);
        let entry = this.entry;
        this.cancel();
        if (target) app.moveIcon(entry, target.hidden, target.at);
    }

    cancel() {
        if (!this.entry) return;
        if (this._modal) {
            this._modal = false;
            Main.popModal(this.clone);
        }
        this._clearHighlight();
        if (this.device?.get_grabbed_actor() === this.entry.icon.actor) this.device.ungrab();
        if (this.clone) this.clone.destroy();
        this.clone = this.entry = this.device = this.press = null;
    }
};
