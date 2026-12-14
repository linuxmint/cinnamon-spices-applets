// Ways to open the launcher besides the shortcut and the icons: a hot corner and a touchpad pinch.
const Cinnamon = imports.gi.Cinnamon;
const Clutter = imports.gi.Clutter;
const GLib = imports.gi.GLib;
const Meta = imports.gi.Meta;
const Main = imports.ui.main;

const {ModifierType} = Clutter;
const MODIFIERS = {
    ctrl: ModifierType.CONTROL_MASK,
    alt: ModifierType.MOD1_MASK,
    shift: ModifierType.SHIFT_MASK,
    super: ModifierType.MOD4_MASK,
};
const BUTTONS = ModifierType.BUTTON1_MASK | ModifierType.BUTTON2_MASK | ModifierType.BUTTON3_MASK;
const SIZE = 2;           // pixels
const CORNER_PAUSE = 400; // ms before the corner works again
// numbers that Touchégg uses
const PINCH = 2, PINCH_IN = 5, PINCH_OUT = 6;
const PINCH_DISTANCE = 30; // percent

var HotCorner = class HotCorner {
    // launcher: has isOpen, open() and close()
    constructor(launcher) {
        this._launcher = launcher;
        this._actor = null;
        this._last = 0;
        this._armed = true; // the pointer has to leave the corner before it works again
        this._monitorsId = Main.layoutManager.connect('monitors-changed', () => this._place());
    }

    // corner: 'off', or 'top-left' and so on; modifier: 'none' or a key of MODIFIERS;
    // closes: whether the corner also closes the launcher
    configure(corner, modifier, closes) {
        this._corner = corner;
        this._modifier = MODIFIERS[modifier] || 0;
        this._closes = closes;
        if (corner === 'off') {
            this._remove();
            return;
        }
        if (!this._actor) {
            this._actor = new Clutter.Actor({reactive: true, width: SIZE, height: SIZE});
            this._actor.connect('enter-event', () => this._onEnter());
            this._actor.connect('leave-event', () => this._onLeave());
            Main.layoutManager.addChrome(this._actor, {affectsStruts: false});
        }
        this._place();
    }

    _place() {
        if (!this._actor)
            return;
        const m = Main.layoutManager.primaryMonitor;
        this._actor.set_position(
            m.x + (this._corner.endsWith('right') ? m.width - SIZE : 0),
            m.y + (this._corner.startsWith('bottom') ? m.height - SIZE : 0));
        this._actor.raise_top();
    }

    // Call this after the launcher was opened, however that was done.
    opened() {
        if (!this._actor || !this._closes)
            return;
        this._actor.raise_top(); // the launcher covers it
        this._armed = !this._isInside();
    }

    _isInside() {
        const [x, y] = global.get_pointer(), {x: left, y: top} = this._actor;
        return x >= left && x < left + SIZE && y >= top && y < top + SIZE;
    }

    _onLeave() {
        // it also "leaves" when something is put on top of the corner
        if (!this._isInside())
            this._armed = true;
        return Clutter.EVENT_PROPAGATE;
    }

    _onEnter() {
        const held = global.get_pointer()[2], now = GLib.get_monotonic_time() / 1000;
        const closing = this._launcher.isOpen;
        if (!this._armed || now - this._last < CORNER_PAUSE || (closing && !this._closes) ||
                held & BUTTONS || (held & this._modifier) !== this._modifier) // not in the middle of a drag
            return Clutter.EVENT_PROPAGATE;
        // not in a full-screen video or game
        if (!closing && global.display.get_monitor_in_fullscreen(Main.layoutManager.primaryIndex))
            return Clutter.EVENT_PROPAGATE;
        this._last = now;
        this._armed = false;
        if (closing)
            this._launcher.close();
        else
            this._launcher.open();
        return Clutter.EVENT_PROPAGATE;
    }

    _remove() {
        if (!this._actor)
            return;
        Main.layoutManager.removeChrome(this._actor);
        this._actor.destroy();
        this._actor = null;
        this._armed = true;
    }

    destroy() {
        this._remove();
        Main.layoutManager.disconnect(this._monitorsId);
    }
};

// Pinch the fingers together to open, spread them to close. It listens to the touchpad service
// itself, so it works without turning on all of Cinnamon's own gestures.
var Pinch = class Pinch {
    constructor(open, close) {
        this._act = {[PINCH_IN]: open, [PINCH_OUT]: close};
        this._client = null;
        this._fingers = [];
    }

    // fingers: the numbers of fingers that count; none turns it off
    configure(fingers) {
        this._fingers = fingers;
        if (!fingers.length || Meta.is_wayland_compositor()) {
            this.destroy();
        } else if (!this._client) {
            this._client = new Cinnamon.ToucheggClient();
            this._id = this._client.connect('gesture-end', (...args) => this._onEnd(...args));
        }
    }

    _onEnd(client, type, direction, percentage, fingers) {
        if (type === PINCH && percentage >= PINCH_DISTANCE && this._fingers.includes(fingers) &&
                this._act[direction])
            this._act[direction]();
    }

    destroy() {
        if (this._client)
            this._client.disconnect(this._id);
        this._client = null;
    }
};
