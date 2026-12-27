const Main = imports.ui.main;
const Clutter = imports.gi.Clutter;
const Cinnamon = imports.gi.Cinnamon;
const SignalManager = imports.misc.signalManager;
const St = imports.gi.St;

var ZONE_SIZE = 10;
var DEFAULT_MIN_WIDTH = 160;
var DEFAULT_MIN_HEIGHT = 160;

var PopupResizeHandler = class PopupResizeHandler {
    constructor(actor, get_orientation, resized_callback, get_user_width, get_user_height, get_min_width, get_min_height) {
        this.actor = actor;
        this._get_orientation = get_orientation;
        this._resized_callback = resized_callback;
        this._get_user_width = get_user_width;
        this._get_user_height = get_user_height;
        this._get_min_width = get_min_width || (() => DEFAULT_MIN_WIDTH);
        this._get_min_height = get_min_height || (() => DEFAULT_MIN_HEIGHT);

        this._signals = new SignalManager.SignalManager(null);

        this._signals.connect(this.actor, 'motion-event', (...args) => this._motion_event(...args));
        this._signals.connect(this.actor, 'leave-event', (...args) => this._leave_event(...args));
        this._signals.connect(this.actor, 'button-press-event', (...args) => this._onButtonPress(...args));

        this._no_edges_draggable = true;
        this.inhibit_resizing = false;

        this._top_edge_draggable = false;
        this._bottom_edge_draggable = false;
        this._left_edge_draggable = false;
        this._right_edge_draggable = false;

        this._drag_start_position = null;
        this._drag_start_size = null;
        this._scaled_zone_size = null;

        this._edges = { top: 0, bottom: 0, left: 0, right: 0 };

        this.resizingInProgress = false;
        this._eventsGrabbed = false;
        this._onEventId = null;
        this._drag_device = null;

        this._workAreaHeight = null;
        this._workAreaWidth = null;
        this._new_user_width = undefined;
        this._new_user_height = undefined;
    }

    _onButtonPress(actor, event) {
        if (this.inhibit_resizing || this._no_edges_draggable)
            return Clutter.EVENT_PROPAGATE;

        if (event.get_button() != Clutter.BUTTON_PRIMARY)
            return Clutter.EVENT_PROPAGATE;

        this._collect_work_area_edges();

        this._grabEvents(event);
        this.resizingInProgress = true;

        const [stageX, stageY] = event.get_coords();
        this._drag_start_position = { x: stageX, y: stageY };

        this._init_user_width = this._get_user_width();
        this._init_user_height = this._get_user_height();
        this._drag_start_size = {
            width: this._init_user_width,
            height: this._init_user_height,
        };
        this._new_user_width = this._init_user_width;
        this._new_user_height = this._init_user_height;

        return Clutter.EVENT_STOP;
    }

    _grabEvents(event) {
        this._eventsGrabbed = true;

        this._drag_device = event.get_device();
        this._drag_device.grab(this.actor);

        this._onEventId = this.actor.connect('event', (...args) => this._onEvent(...args));
    }

    _ungrabEvents(event) {
        if (!this._eventsGrabbed)
            return;

        if (this._drag_device) {
            this._drag_device.ungrab();
            this._drag_device = null;
        } else if (event) {
            event.get_device().ungrab();
        }
        this._eventsGrabbed = false;

        if (this._onEventId) {
            this.actor.disconnect(this._onEventId);
            this._onEventId = null;
        }
    }

    _stop_drag(event) {
        if (!this.resizingInProgress)
            return;

        global.unset_cursor();
        this._ungrabEvents(event);

        this._drag_start_position = null;
        this._drag_start_size = null;
        this.resizingInProgress = false;

        this._resized_callback(this._new_user_width, this._new_user_height, true);
    }

    _onEvent(actor, event) {
        const type = event.type();

        if (type == Clutter.EventType.BUTTON_RELEASE) {
            this._stop_drag(event);
            return Clutter.EVENT_STOP;
        }

        if (type == Clutter.EventType.MOTION && this.resizingInProgress) {
            this._updateDragPosition(event);
            return Clutter.EVENT_STOP;
        }

        if (type == Clutter.EventType.KEY_RELEASE && this.resizingInProgress) {
            if (event.get_key_symbol() === Clutter.KEY_Escape) {
                // Abbruch: Größe auf den Stand vor dem Drag zurücksetzen.
                this._new_user_width = this._init_user_width;
                this._new_user_height = this._init_user_height;
                this._stop_drag(event);
            }
            return Clutter.EVENT_STOP;
        }

        return Clutter.EVENT_PROPAGATE;
    }

    _collect_work_area_edges() {
        const monitor = Main.layoutManager.findMonitorForActor(this.actor);
        const ws = global.screen.get_active_workspace();
        const area = ws.get_work_area_for_monitor(monitor.index);

        this._edges.top = area.y;
        this._edges.bottom = area.y + area.height;
        this._edges.left = area.x;
        this._edges.right = area.x + area.width;

        this._workAreaHeight = area.height;
        this._workAreaWidth = area.width;
    }

    _motion_event(box, event) {
        if (this.inhibit_resizing || this.resizingInProgress)
            return Clutter.EVENT_PROPAGATE;

        this._collect_work_area_edges();
        this._scaled_zone_size = ZONE_SIZE * global.ui_scale;

        let cursor = 0;
        const [x, y] = event.get_coords();

        if (this.actor.height > this._workAreaHeight) {
            const overHeight = this.actor.height - this._workAreaHeight;
            this._resized_callback(this._get_user_width(), this._get_user_height() - overHeight, false);
            return Clutter.EVENT_PROPAGATE;
        }
        if (this.actor.width > this._workAreaWidth) {
            const overWidth = this.actor.width - this._workAreaWidth;
            this._resized_callback(this._get_user_width() - overWidth, this._get_user_height(), false);
            return Clutter.EVENT_PROPAGATE;
        }

        this._top_edge_draggable = this._in_top_resize_zone(x, y);
        this._bottom_edge_draggable = this._in_bottom_resize_zone(x, y);
        this._left_edge_draggable = this._in_left_resize_zone(x, y);
        this._right_edge_draggable = this._in_right_resize_zone(x, y);

        this._no_edges_draggable = false;
        if (this._top_edge_draggable && this._left_edge_draggable) {
            cursor = Cinnamon.Cursor.RESIZE_TOP_LEFT;
        } else if (this._top_edge_draggable && this._right_edge_draggable) {
            cursor = Cinnamon.Cursor.RESIZE_TOP_RIGHT;
        } else if (this._bottom_edge_draggable && this._left_edge_draggable) {
            cursor = Cinnamon.Cursor.RESIZE_BOTTOM_LEFT;
        } else if (this._bottom_edge_draggable && this._right_edge_draggable) {
            cursor = Cinnamon.Cursor.RESIZE_BOTTOM_RIGHT;
        } else if (this._top_edge_draggable) {
            cursor = Cinnamon.Cursor.RESIZE_TOP;
        } else if (this._bottom_edge_draggable) {
            cursor = Cinnamon.Cursor.RESIZE_BOTTOM;
        } else if (this._left_edge_draggable) {
            cursor = Cinnamon.Cursor.RESIZE_LEFT;
        } else if (this._right_edge_draggable) {
            cursor = Cinnamon.Cursor.RESIZE_RIGHT;
        } else {
            global.unset_cursor();
            this._no_edges_draggable = true;
            return Clutter.EVENT_PROPAGATE;
        }

        global.set_cursor(cursor);
        return Clutter.EVENT_PROPAGATE;
    }

    _updateDragPosition(event) {
        if (!this.resizingInProgress || !this._drag_start_position)
            return false;

        const [stageX, stageY] = event.get_coords();
        const dx = stageX - this._drag_start_position.x;
        const dy = stageY - this._drag_start_position.y;

        let width = this._drag_start_size.width;
        let height = this._drag_start_size.height;

        if (this._left_edge_draggable)
            width = this._drag_start_size.width - dx;
        else if (this._right_edge_draggable)
            width = this._drag_start_size.width + dx;

        if (this._top_edge_draggable)
            height = this._drag_start_size.height - dy;
        else if (this._bottom_edge_draggable)
            height = this._drag_start_size.height + dy;

        const minWidth = this._get_min_width();
        const minHeight = this._get_min_height();
        const maxWidth = this._workAreaWidth || width;
        const maxHeight = this._workAreaHeight || height;

        width = Math.min(Math.max(width, minWidth), maxWidth);
        height = Math.min(Math.max(height, minHeight), maxHeight);

        this._new_user_width = Math.round(width);
        this._new_user_height = Math.round(height);

        this._resized_callback(this._new_user_width, this._new_user_height, false);
        return true;
    }

    _leave_event(box, event) {
        if (!this.resizingInProgress)
            global.unset_cursor();
        return Clutter.EVENT_PROPAGATE;
    }

    _in_top_resize_zone(x, y) {
        if (x < this.actor.x || x > this.actor.x + this.actor.width || this._get_orientation() === St.Side.TOP)
            return false;

        return y <= this.actor.y + this._scaled_zone_size && y >= this.actor.y &&
               this.actor.y >= this._edges.top;
    }

    _in_bottom_resize_zone(x, y) {
        if (x < this.actor.x || x > this.actor.x + this.actor.width || this._get_orientation() === St.Side.BOTTOM)
            return false;

        return y >= this.actor.y + this.actor.height - this._scaled_zone_size &&
               y <= this.actor.y + this.actor.height && this.actor.y + this.actor.height <= this._edges.bottom;
    }

    _in_left_resize_zone(x, y) {
        if (y < this.actor.y || y > this.actor.y + this.actor.height || this._get_orientation() === St.Side.LEFT)
            return false;

        return x <= this.actor.x + this._scaled_zone_size &&
               x >= this.actor.x && this.actor.x >= this._edges.left;
    }

    _in_right_resize_zone(x, y) {
        if (y < this.actor.y || y > this.actor.y + this.actor.height || this._get_orientation() === St.Side.RIGHT)
            return false;

        return x >= this.actor.x + this.actor.width - this._scaled_zone_size &&
               x <= this.actor.x + this.actor.width && this.actor.x + this.actor.width <= this._edges.right;
    }
};

