// Which panels and docks stay visible while the grid fills the screen.
//
// Cinnamon has no docks of its own, so this is what counts as one:
// - a dock app, such as Plank: those tell the system that their window is a dock
// - otherwise the panel with the window list, or the one on the edge chosen in the settings
// When that leaves no other panel on the screen, the panel is both the dock and the panel.
const Clutter = imports.gi.Clutter;
const GLib = imports.gi.GLib;
const Meta = imports.gi.Meta;
const Main = imports.ui.main;

const EDGES = ['top', 'bottom', 'left', 'right']; // in the order of Cinnamon's PanelLoc
const WINDOW_LIST = /window-?list|icingtaskmanager/i; // Cinnamon's own two and the well-known others

// Entries look like panel1:center:0:grouped-window-list@cinnamon.org:2
const hasWindowList = panel => global.settings.get_strv('enabled-applets').some(entry => {
    const [id, , , uuid] = entry.split(':');
    return id === `panel${panel.panelId}` && WINDOW_LIST.test(uuid);
});

const dockWindows = monitor => global.get_window_actors().filter(actor => {
    const window = actor.get_meta_window();
    return window && window.get_window_type() === Meta.WindowType.DOCK && !window.minimized &&
        window.get_monitor() === monitor.index;
});

// The edge of the monitor that a dock's window lies along.
function edgeOf(rect, monitor) {
    if (rect.width >= rect.height)
        return rect.y + rect.height / 2 < monitor.y + monitor.height / 2 ? 'top' : 'bottom';
    return rect.x + rect.width / 2 < monitor.x + monitor.width / 2 ? 'left' : 'right';
}

// config: showPanels, showDock, dockPanel ('auto' or an edge)
// Returns the panels to show and to cover, the dock windows to show, and the space these take up.
var findPanels = function(monitor, config) {
    const panels = Main.panelManager.panels.filter(p => p && p.monitorIndex === monitor.index);
    const windows = dockWindows(monitor);
    const edge = panel => EDGES[panel.panelPosition];
    let docks = [];
    if (config.dockPanel !== 'auto')
        docks = panels.filter(p => edge(p) === config.dockPanel);
    else if (!windows.length)
        docks = panels.filter(hasWindowList);
    const isBoth = docks.length === panels.length;
    const isShown = p => docks.includes(p) ? config.showDock || (isBoth && config.showPanels) : config.showPanels;

    const shown = panels.filter(isShown);
    const shownWindows = config.showDock ? windows : [];

    const area = global.workspace_manager.get_active_workspace().get_work_area_for_monitor(monitor.index);
    const reserved = {
        left: area.x - monitor.x,
        top: area.y - monitor.y,
        right: monitor.x + monitor.width - area.x - area.width,
        bottom: monitor.y + monitor.height - area.y - area.height,
    };
    const inset = {left: 0, top: 0, right: 0, bottom: 0};
    shown.forEach(p => {
        const side = edge(p), isRow = side === 'top' || side === 'bottom';
        // one that hides itself reserves no space
        inset[side] = Math.max(reserved[side], isRow ? p.actor.get_height() : p.actor.get_width());
    });
    shownWindows.forEach(actor => {
        const rect = actor.get_meta_window().get_frame_rect(), side = edgeOf(rect, monitor);
        // a dock that hides itself reserves no space, but is in the way when it shows
        const size = side === 'top' || side === 'bottom' ? rect.height : rect.width;
        const limit = (side === 'top' || side === 'bottom' ? monitor.height : monitor.width) / 5;
        inset[side] = Math.max(inset[side], reserved[side], Math.min(size, limit));
    });
    return {shown, covered: panels.filter(p => !isShown(p)), windows: shownWindows, inset};
};

// Keeps panels that hide themselves out while the grid is open, the way Cinnamon does it when it lets
// one peek out.
var holdOut = function(panels, on) {
    panels.filter(p => Main.panelManager.panels.includes(p) && p._autohideSettings !== 'false').forEach(p => {
        p._peeking = on;
        p._updatePanelVisibility();
    });
};

// Puts root right below the panels to show, and above the others.
var stackBelow = function(root, {shown, covered}) {
    if (!shown.length) {
        root.raise_top();
        return;
    }
    const actors = shown.map(p => p.actor);
    const lowest = Main.uiGroup.get_children().find(c => actors.includes(c));
    const order = Main.uiGroup.get_children();
    covered.map(p => p.actor).forEach(actor => {
        // Panels don't overlap each other, so this order can stay.
        if (order.indexOf(actor) > order.indexOf(lowest))
            Main.uiGroup.set_child_below_sibling(actor, lowest);
    });
    Main.uiGroup.set_child_below_sibling(root, lowest);
};

// All windows are hidden while the grid is open, so a dock's window is shown as a live picture.
// onClick: called when it is clicked, before the click is passed on to the dock itself.
var pictureOf = function(actor, monitor, onClick) {
    const picture = new Clutter.Clone({source: actor, reactive: true});
    picture.set_position(actor.x - monitor.x, actor.y - monitor.y);
    picture.connect('button-press-event', () => Clutter.EVENT_STOP);
    picture.connect('button-release-event', (a, event) => {
        onClick();
        clickAgain(event.get_button());
        return Clutter.EVENT_STOP;
    });
    return picture;
};

let pointer = null;

function clickAgain(button) {
    // the windows have to be back first
    GLib.timeout_add(GLib.PRIORITY_DEFAULT, 60, () => {
        if (!pointer)
            pointer = Clutter.get_default_backend().get_default_seat()
                .create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
        const time = GLib.get_monotonic_time();
        pointer.notify_button(time, button, Clutter.ButtonState.PRESSED);
        pointer.notify_button(time + 1000, button, Clutter.ButtonState.RELEASED);
        return GLib.SOURCE_REMOVE;
    });
}
