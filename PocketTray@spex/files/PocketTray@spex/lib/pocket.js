// The pocket: a popup anchored to the pocket button that holds the hidden
// tray icons.
//
// Opens on click, or on hover after "hover-delay" ms; in hover mode it
// closes "close-delay" ms after the pointer left both button and popup.
// Icons are put into `box` by the applet (see PocketTrayApplet.placeIcon).
//
// It closes on Escape, on a click beside it, and when another window gets
// the focus. A click on one of its icons does not close it: while open, the
// pocket holds Cinnamon's modal grab, which would block the menu the
// application opens. So the pocket lets go of the grab for the click
// ("released") and stays visible:
//  - the application opens a menu (a new menu window): the pocket stays
//    released until the last such window is gone, then grabs again; if the
//    pointer is then beside the pocket and all its menus, the menu was
//    dismissed by a click beside it, and the pocket closes as well;
//  - the application opens or raises a window (focus changes): the pocket
//    closes;
//  - nothing of that within MENU_WAIT_MS: the pocket grabs again.

const St = imports.gi.St;
const GLib = imports.gi.GLib;
const Clutter = imports.gi.Clutter;
const Meta = imports.gi.Meta;
const Mainloop = imports.mainloop;
const Applet = imports.ui.applet;
const PopupMenu = imports.ui.popupMenu;

// Value of the "open-trigger" setting that enables hover mode.
const OPEN_ON_HOVER = "hover";

// How long a released pocket waits for the application's menu to appear.
const MENU_WAIT_MS = 1000;

// Windows that count as an application's menu (Qt and Chromium menus are
// override-redirect windows, often without a type: OVERRIDE_OTHER).
const MENU_WINDOW_TYPES = [
    Meta.WindowType.MENU,
    Meta.WindowType.POPUP_MENU,
    Meta.WindowType.DROPDOWN_MENU,
    Meta.WindowType.COMBO,
    Meta.WindowType.OVERRIDE_OTHER
];

class Pocket {
    // applet: the PocketTrayApplet (owner of the popup, orientation)
    // config: settings object with openTrigger, hoverDelay, closeDelay
    // button: the PocketButton the popup is anchored to
    constructor(applet, config, button) {
        this._config = config;
        this._button = button;
        this._hoverOpenId = 0;
        this._hoverCloseId = 0;

        // While released (see top of file)
        this._released = false;
        this._menuWaitId = 0;
        this._menuWindows = new Map();   // MetaWindow -> "unmanaged" handler id
        this._menuRects = [];            // where the menus of this release were
        this._windowCreatedId = 0;
        this._stageCaptureId = 0;
        // While open
        this._focusWindowId = 0;

        // Container for the hidden icons
        this.box = new St.BoxLayout({ vertical: applet.isVertical() });

        this._menu = new Applet.AppletPopupMenu(applet, applet.orientation);
        // PopupMenu centres itself on sourceActor and keeps itself on the
        // monitor; anchor it to the button rather than the whole applet.
        this._menu.sourceActor = button.actor;
        this._menuManager = new PopupMenu.PopupMenuManager(applet);
        this._menuManager.addMenu(this._menu);

        const item = new PopupMenu.PopupBaseMenuItem({ reactive: false, activate: false });
        item.addActor(this.box, { expand: true });
        this._menu.addMenuItem(item);

        // Signals on actors owned by this object go away with them.
        this._menu.connect("open-state-changed", (menu, open) => this._onOpenStateChanged(open));
        this._menu.actor.connect("enter-event", () => this._cancelHoverClose());
        this._menu.actor.connect("leave-event", () => this._scheduleHoverClose());
        button.actor.connect("clicked", () => this._onButtonClicked());
        button.actor.connect("enter-event", () => this._scheduleHoverOpen());
        button.actor.connect("leave-event", () => this._scheduleHoverClose());
    }

    get isOpen() {
        return this._menu.isOpen;
    }

    // Keyboard shortcut. Does nothing while the pocket is empty: its button
    // is hidden then and the popup would have nothing to anchor to.
    toggle() {
        if (!this._button.actor.visible) return;
        this._cancelHoverOpen();
        this._cancelHoverClose();
        this._menu.toggle();
    }

    close() {
        this._cancelHoverOpen();
        this._cancelHoverClose();
        if (this._menu.isOpen) {
            this._menu.close(false);
        }
    }

    // Releases the pocket's grab if `actor` lives in it (see top of file).
    // Called right before a click is forwarded to an application.
    releaseIfContains(actor) {
        if (actor.get_parent() === this.box && this._menu.isOpen) {
            this._release();
        }
    }

    // Shows the button only while the pocket holds a visible icon (XApp
    // icons can be hidden by their application), and closes an empty pocket.
    updateVisibility() {
        const hasIcons = this.box.get_children().some((child) => child.visible);
        this._button.actor.visible = hasIcons;
        if (!hasIcons) {
            this.close();
        }
    }

    setVertical(vertical) {
        this.box.set_vertical(vertical);
    }

    destroy() {
        this.close();
        this._endRelease();
        this._unwatchFocus();
        this._menu.destroy();
    }

    _onOpenStateChanged(open) {
        this._button.setOpen(open);
        if (open) {
            this._watchFocus();
        } else {
            this._endRelease();
            this._unwatchFocus();
        }
    }

    // ------------------------------------------------------------------
    // Releasing the grab for a click on an icon
    // ------------------------------------------------------------------
    _release() {
        this._cancelHoverOpen();
        this._cancelHoverClose();
        if (!this._released) {
            this._released = true;
            // PopupMenuManager has no public way to drop the grab and keep
            // the menu open; _ungrab()/_grab() do exactly that.
            this._menuManager._ungrab();
            this._windowCreatedId = global.display.connect("window-created",
                (display, window) => this._onWindowCreated(window));
            // Without the grab, a click on the panel beside the pocket
            // still reaches Cinnamon, but no longer closes the popup.
            this._stageCaptureId = global.stage.connect("captured-event",
                (actor, event) => this._onStageEventWhileReleased(event));
        }
        this._startMenuWait();
    }

    // Takes the grab back, as if the pocket had just opened.
    _regrab() {
        this._endRelease();
        if (!this._menu.isOpen) return;

        this._menuManager._grab();
        if (!this._menuManager.grabbed) {
            this._menu.close(false);
            return;
        }
        this._menu.actor.grab_key_focus();   // for Escape
        if (this._config.openTrigger === OPEN_ON_HOVER && !this._pointerInside()) {
            this._scheduleHoverClose();
        }
    }

    _endRelease() {
        this._released = false;
        this._cancelMenuWait();
        for (const [window, id] of this._menuWindows) {
            window.disconnect(id);
        }
        this._menuWindows.clear();
        this._menuRects = [];
        if (this._windowCreatedId) {
            global.display.disconnect(this._windowCreatedId);
            this._windowCreatedId = 0;
        }
        if (this._stageCaptureId) {
            global.stage.disconnect(this._stageCaptureId);
            this._stageCaptureId = 0;
        }
    }

    _onWindowCreated(window) {
        if (!MENU_WINDOW_TYPES.includes(window.get_window_type())) return;
        if (this._menuWindows.has(window)) return;

        this._cancelMenuWait();
        const id = window.connect("unmanaged", () => {
            this._menuRects.push(window.get_frame_rect());
            this._menuWindows.delete(window);
            if (this._menuWindows.size > 0) return;
            if (this._pointerInside() || this._pointerOnMenus()) {
                this._regrab();   // an entry was chosen, or Escape
            } else {
                this.close();     // dismissed by a click beside it
            }
        });
        this._menuWindows.set(window, id);
    }

    _onStageEventWhileReleased(event) {
        if (event.type() === Clutter.EventType.BUTTON_PRESS) {
            const source = event.get_source();
            if (!this._menu.actor.contains(source) && !this._button.actor.contains(source)) {
                this.close();
            }
        }
        return Clutter.EVENT_PROPAGATE;
    }

    _startMenuWait() {
        this._cancelMenuWait();
        this._menuWaitId = Mainloop.timeout_add(MENU_WAIT_MS, () => {
            this._menuWaitId = 0;
            if (this._menuWindows.size === 0) {
                this._regrab();
            }
            return GLib.SOURCE_REMOVE;
        });
    }

    _cancelMenuWait() {
        if (this._menuWaitId > 0) {
            Mainloop.source_remove(this._menuWaitId);
            this._menuWaitId = 0;
        }
    }

    // Another window got the focus: the user clicked beside the pocket, or
    // the application opened or raised its window. Menus take no focus.
    _watchFocus() {
        this._unwatchFocus();
        this._focusWindowId = global.display.connect("notify::focus-window", () => {
            if (global.display.focus_window) {
                this.close();
            }
        });
    }

    _unwatchFocus() {
        if (this._focusWindowId) {
            global.display.disconnect(this._focusWindowId);
            this._focusWindowId = 0;
        }
    }

    // Whether the pointer is on one of the application's menus of this
    // release (submenus included). Rects are in physical pixels, as is
    // global.get_pointer().
    _pointerOnMenus() {
        const [px, py] = global.get_pointer();
        return this._menuRects.some((r) =>
            px >= r.x && px < r.x + r.width && py >= r.y && py < r.y + r.height);
    }

    _pointerInside() {
        const [px, py] = global.get_pointer();
        return [this._menu.actor, this._button.actor].some((actor) => {
            const [x, y] = actor.get_transformed_position();
            const [w, h] = actor.get_transformed_size();
            return px >= x && px < x + w && py >= y && py < y + h;
        });
    }

    // ------------------------------------------------------------------
    // Click and hover
    // ------------------------------------------------------------------
    _onButtonClicked() {
        this._cancelHoverOpen();
        this._menu.toggle();
    }

    _scheduleHoverOpen() {
        if (this._config.openTrigger !== OPEN_ON_HOVER) return;
        this._cancelHoverClose();
        if (this._menu.isOpen || this._hoverOpenId > 0) return;

        this._hoverOpenId = Mainloop.timeout_add(this._config.hoverDelay, () => {
            this._hoverOpenId = 0;
            this._menu.open();
            return GLib.SOURCE_REMOVE;
        });
    }

    _scheduleHoverClose() {
        this._cancelHoverOpen();
        if (this._config.openTrigger !== OPEN_ON_HOVER || !this._menu.isOpen) return;
        // The pointer is on the application's menu, not gone.
        if (this._released) return;
        this._cancelHoverClose();

        this._hoverCloseId = Mainloop.timeout_add(this._config.closeDelay, () => {
            this._hoverCloseId = 0;
            this._menu.close();
            return GLib.SOURCE_REMOVE;
        });
    }

    _cancelHoverOpen() {
        if (this._hoverOpenId > 0) {
            Mainloop.source_remove(this._hoverOpenId);
            this._hoverOpenId = 0;
        }
    }

    _cancelHoverClose() {
        if (this._hoverCloseId > 0) {
            Mainloop.source_remove(this._hoverCloseId);
            this._hoverCloseId = 0;
        }
    }
}

module.exports = { Pocket };
