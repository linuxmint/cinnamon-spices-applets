// The launcher, full screen or as a window: opening and closing, search, folders, keyboard, dragging.
const GLib = imports.gi.GLib;
const Gio = imports.gi.Gio;
const Clutter = imports.gi.Clutter;
const St = imports.gi.St;
const Cinnamon = imports.gi.Cinnamon;
const Meta = imports.gi.Meta;
const Main = imports.ui.main;

const {getCurrentExtension} = imports.ui.extension; // Cinnamon 6.8 and newer; before that, require()
const load = name => getCurrentExtension ? getCurrentExtension().imports[name] : require('./' + name);
const {_, ngettext} = load('i18n');
const {paths} = load('store');
const {PagedGrid, metrics} = load('grid');
const {BlurredWallpaper} = load('background');
const {ContextMenu, appEntries} = load('menu');
const {findPanels, holdOut, stackBelow, pictureOf} = load('panels');
const {WindowResults, activateWindow} = load('windows');

const {EASE_OUT_QUAD, EASE_OUT_CUBIC, EASE_IN_QUAD} = Clutter.AnimationMode;
const LAYOUT_PAGE = 4;         // the place of "Layout and backup" among the settings pages
const ABOUT_PAGE = 5;
const PARKED = -20000;         // see _park()
const ZOOM = 1.12;             // the full-screen grid shrinks into place from this size when opening
const WINDOW_ZOOM = 0.94;      // the window grows into place from this size
const DRAG_THRESHOLD = 8;      // pixels
const EDGE = 48;               // pixels from the screen edge that turn the page while dragging
const EDGE_DELAY = 600;        // ms
const ROW_DELAY = 220;         // ms between rows when dragging past the top or bottom
const SLOT_DELAY = 90;         // ms before the icons make room for the dragged one
const CLICK_THROUGH = 700;     // ms after a click on a panel in which that click can't open it again
const FOLDER_DELAY = 300;      // ms to hover over an app before dropping on it makes a folder
const SCROLL_COOLDOWN = 380;   // ms between page turns with the wheel or touchpad
const TOUCHPAD_SPEED = 90;     // pixels for one unit of touchpad movement, when scrolling down
const SETTLE_DELAY = 130;      // ms without touchpad movement before it stops at a whole row

// volume and the like, and switching the keyboard layout
const ALLOWED_SHORTCUTS = /^(media-keys|switch-input-source)/;

const SUPER = Clutter.ModifierType.SUPER_MASK | Clutter.ModifierType.MOD4_MASK;

const IS_MODIFIER = new Set([Clutter.KEY_Control_L, Clutter.KEY_Control_R, Clutter.KEY_Shift_L,
    Clutter.KEY_Shift_R, Clutter.KEY_Alt_L, Clutter.KEY_Alt_R]);

var Overlay = class Overlay {
    // actions: what the applet does for it: set(key, value), setSort(sort, reversed),
    // setHidden(ids, hidden), openSettings(page), restart(), quit(), isLocked(), opened(),
    // toggleName: the name of the shortcut, addApp(), forgetApp(id), removeApp(name, question, remove)
    constructor(model, config, actions) {
        this.model = model;
        this.actions = actions;
        // displayMode, showPanels, showDock, dockPanel, screen, columns, rows, windowColumns, windowRows, windowSize, scrollDirection,
        // folderScroll, iconScale, searchWindows, hideNames, dim, blur, animationTime, returnHome, closeOnEmpty
        this.config = config;
        this.isOpen = false;
        this.wallpaper = new BlurredWallpaper();
        this.wallpaper.onChanged = () => this._paintWindow();
        // Not an St.Widget: those restyle everything inside them whenever they are raised or get the
        // keyboard focus, which takes longer than everything else that opening involves.
        this.root = new Clutter.Actor({reactive: true, translation_y: PARKED, clip_to_allocation: true});
        this.root.connect('button-press-event', (a, e) => this._onEmptyPress(e));
        this.root.connect('button-release-event', () => this._onEmptyRelease());
        this.root.connect('scroll-event', (a, e) => this._onScroll(e));
        Main.uiGroup.add_actor(this.root);
        this._monitorsId = Main.layoutManager.connect('monitors-changed', () => this.rebuild());
        this._timers = new Set();
        this._scroll = 0;
        this._scrollLock = 0;
        this._built = null;
        this._heldPanels = [];
        this._hiddenWindows = [];
        this._dockPictures = []; // of the windows of dock apps that stay visible
        this.picked = new Set(); // ids of the items picked with Ctrl+click
        this._lastPage = 0;
        this._closedAt = 0;
        this._ignoreToggle = 0;
        this._filterId = 0;
        this._shared = false;      // see _takeInput()
        this._hasKeyboard = false; // only used while shared
        this._inputSignals = [];
    }

    duration(ms) {
        return Math.round(ms * this.config.animationTime / 100);
    }

    _after(ms, callback) {
        const id = GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
            this._timers.delete(id);
            callback();
            return GLib.SOURCE_REMOVE;
        });
        this._timers.add(id);
        return id;
    }

    _cancelTimer(id) {
        if (id && this._timers.delete(id))
            GLib.source_remove(id);
    }

    // ---- building ----

    // Throw the screen away; it is built again the next time it's needed.
    rebuild() {
        if (this.isOpen)
            this.close(true);
        this._built = null;
    }

    _monitor() {
        const manager = Main.layoutManager;
        let monitor = null;
        if (this.config.screen === 'primary') {
            monitor = manager.primaryMonitor;
        } else if (this.config.screen === 'active') {
            const window = global.display.get_focus_window();
            monitor = window && manager.monitors[window.get_monitor()];
        }
        return monitor || manager.currentMonitor || manager.primaryMonitor; // the one with the pointer
    }

    prepare() {
        const monitor = this._monitor();
        this.windowed = this.config.displayMode === 'window';
        this.panels = this.windowed ? null : findPanels(monitor, this.config);
        const frame = this._frame(monitor);
        const key = JSON.stringify([monitor.x, monitor.y, monitor.width, monitor.height, global.ui_scale, frame]);
        if (this._built !== key) {
            this._build(monitor, frame);
            this._built = key;
        }
    }

    // Draw everything once, all but invisibly, so that the first opening doesn't have to prepare
    // every picture.
    warmUp() {
        this.prepare();
        if (this.isOpen || !this._isParked())
            return;
        this.content.set_scale(1, 1);
        this.content.opacity = 1; // out of 255
        this.root.translation_y = 0;
        this._after(80, () => {
            if (this.isOpen)
                return;
            this.content.opacity = 0;
            this._park();
        });
    }

    // The area the launcher covers, relative to the monitor.
    _frame(monitor) {
        if (!this.windowed) {
            const {left, top, right, bottom} = this.panels.inset;
            return {x: left, y: top, width: monitor.width - left - right, height: monitor.height - top - bottom};
        }
        const area = global.workspace_manager.get_active_workspace().get_work_area_for_monitor(monitor.index);
        const size = this.config.windowSize / 100, margin = 16 * global.ui_scale;
        const width = Math.round(Math.min(monitor.width * size, area.width - margin * 2));
        const height = Math.round(Math.min(monitor.height * size, area.height - margin * 2));
        return {
            x: area.x - monitor.x + Math.round((area.width - width) / 2),
            y: area.y - monitor.y + Math.round((area.height - height) / 2),
            width, height,
        };
    }

    _build(monitor, frame) {
        this._reset();
        this._removePictures();
        if (!this.isOpen)
            this._showWindows(true); // this ends any fading out, which would have shown them later
        this.root.destroy_all_children();
        this.root.set_position(monitor.x, monitor.y);
        this.root.set_size(monitor.width, monitor.height);
        this._screen = {index: monitor.index, x: monitor.x, y: monitor.y, width: monitor.width, height: monitor.height};

        this._searching = false;
        this.vertical = this.config.scrollDirection === 'vertical';
        const {x: frameX, y: frameY, width, height} = this.frame = frame;
        const columns = this.windowed ? this.config.windowColumns : this.config.columns;
        const rows = this.windowed ? this.config.windowRows : this.config.rows;

        const cover = this.windowed ? frame : monitor;
        this.wallpaper.configure(monitor, cover.width, cover.height, this.config.dim / 100, this.config.blur);
        this.backdrop = new Clutter.Actor({width: cover.width, height: cover.height, opacity: 0});
        if (!this.windowed)
            this.backdrop.content = this.wallpaper.content;
        this.root.add_actor(this.backdrop);

        this.content = new St.Widget({width, height, opacity: 0});
        this.content.set_position(frameX, frameY);
        this.content.set_pivot_point(0.5, 0.5);
        this.root.add_actor(this.content);

        this.window = null;
        if (this.windowed) {
            this.window = new St.Widget({style_class: 'cinnapad-window', width, height, reactive: true});
            this.window.connect('button-press-event', (a, event) => this._onWindowPress(event));
            this.window.connect('button-release-event', () => Clutter.EVENT_STOP);
            this.content.add_actor(this.window);
            this._paintWindow();
        }

        const m = this.metrics = metrics(width, height, columns, rows, this.config.iconScale, !this.config.hideNames);
        const side = Math.floor((width - m.cellW * columns) / 2);

        this.gridLayer = new St.Widget({width, height});
        this.content.add_actor(this.gridLayer);
        this.grid = new PagedGrid({
            columns, rows, metrics: m, side, vertical: this.vertical,
            duration: ms => this.duration(ms),
            onPress: (tile, event) => this._onTilePress(this.grid, tile, event),
            stagePosition: () => [monitor.x + frameX, monitor.y + frameY + m.top],
        });
        // a side margin that is an odd number of pixels would otherwise leave the page 1px short
        this.grid.actor.set_position(0, m.top);
        this.gridLayer.add_actor(this.grid.actor);
        const dots = new St.Bin({child: this.grid.dots, width, x_align: St.Align.MIDDLE});
        dots.set_position(0, m.top + this.grid.height + Math.round(height * 0.012));
        this.gridLayer.add_actor(dots);

        this.rows = rows;
        this.windows = new WindowResults(window => {
            this.close(); // first, so the keyboard is free for the window
            activateWindow(window);
        });
        this.gridLayer.add_actor(this.windows.actor);

        this.empty = new St.Label({text: _('No results'), style_class: 'cinnapad-empty', width, visible: false});
        this.empty.set_position(0, Math.round(height * 0.45));
        this.gridLayer.add_actor(this.empty);

        const searchW = Math.round(236 * global.ui_scale), searchH = Math.round(40 * global.ui_scale);
        this.search = new St.Entry({style_class: 'cinnapad-search', width: searchW, height: searchH, track_hover: true,
                                    can_focus: true, reactive: true});
        this.search.set_primary_icon(new St.Icon({icon_name: 'edit-find-symbolic',
                                                  icon_type: St.IconType.SYMBOLIC}));
        this.moreIcon = new St.Icon({
            gicon: new Gio.FileIcon({file: Gio.File.new_for_path(paths.applet + '/icons/more-symbolic.svg')}),
            style_class: 'cinnapad-more', reactive: true, track_hover: true,
        });
        this.search.set_secondary_icon(this.moreIcon);
        this.moreIcon.connect('button-press-event', () => {
            this._showSearchMenu();
            return Clutter.EVENT_STOP;
        });
        this.search.set_position(Math.round((width - searchW) / 2), Math.round(Math.max(height * 0.026, 14 * global.ui_scale)));
        this.content.add_actor(this.search);
        // St.Entry hides its own hint while it has the focus, and this one always has it
        this.hint = new St.Label({text: _('Search applications'), style_class: 'cinnapad-hint', reactive: false});
        this.content.add_actor(this.hint);
        this.search.clutter_text.connect('notify::allocation', () => this._placeHint());
        this.search.connect('button-press-event', () => {
            this.search.grab_key_focus();
            return Clutter.EVENT_STOP;
        });
        this.search.clutter_text.connect('text-changed', () => this._onSearchChanged());
        this.search.clutter_text.connect('key-press-event', (a, e) => this._onKey(e));

        this.refresh(false);
    }

    _paintWindow() {
        if (this.window)
            this.window.style = this.wallpaper.file ? `background-image: url("${this.wallpaper.file}");` : null;
    }

    _placeHint() {
        const {x1} = this.search.clutter_text.get_allocation_box();
        this.hint.set_position(this.search.x + Math.round(x1) + 5 * global.ui_scale,
            this.search.y + Math.round((this.search.height - this.hint.height) / 2));
    }

    refresh(animate) {
        if (!this.grid)
            return;
        const text = this.searchText();
        const found = this.windows.find(this.config.searchWindows ? text : '', this.model);
        const items = text ? this.model.search(text, !found) : this.model.items();
        // the apps leave room for at least one row of windows
        const m = this.metrics, room = found ? Math.ceil(this.windows.minHeight() / m.cellH) : 0;
        this.grid.setRows(Math.max(1, this.rows - room));
        this.grid.setItems(items, animate);
        const used = Math.min(this.grid.rows, Math.ceil(items.length / this.grid.columns)) * m.cellH;
        const margin = this.grid.side + Math.round((m.cellW - m.icon) / 2); // in line with the icons
        this.windows.show(margin, m.top + used, this.frame.width - margin * 2, this.rows * m.cellH - used);
        this.empty.visible = !items.length && !found;
    }

    // With the arrow keys or Tab, from the apps to the open windows below them and back.
    _moveSelection(grid, dx, dy, isTab) {
        const {windows} = this;
        if (windows.selected >= 0) {
            if (!windows.moveSelection(dx, dy) && grid.order.length) {
                windows.select(-1);
                const last = Math.min(grid.order.length, (grid.page + 1) * grid.perPage) - 1;
                grid.select(grid.order.includes(this._leftTile) ? this._leftTile : grid.order[last]);
            }
            return;
        }
        const before = grid.selected;
        grid.moveSelection(dx, dy);
        if (windows.cards.length && grid.selected === before && (dy > 0 || (isTab && dx > 0))) {
            this._leftTile = before;
            grid.select(null);
            windows.select(0);
        }
    }

    // Called when an app was opened, which can change the order.
    statsChanged() {
        if (!this.isOpen && this._isParked())
            this.refresh(false);
    }

    // Called when apps were installed or removed.
    appsChanged() {
        this._endPress();
        this._clearPicked();
        if (this.folder) {
            const folder = this.model.folder(this.folder.id);
            const items = folder ? this.model.folderItems(folder) : [];
            if (items.length)
                this.folder.grid.setItems(items, true);
            else
                this._closeFolder();
        }
        if (this.isOpen)
            this.refresh(true);
        else
            this._built = null; // also picks up changed icons
    }

    // ---- opening and closing ----

    toggle(byShortcut) {
        if (this.isOpen) {
            this.close();
        } else if (GLib.get_monotonic_time() / 1000 > this._ignoreToggle) {
            this.open();
            // letting go of the Super of the shortcut must not close it again, see _isSuperTap()
            this._superUsed = !!byShortcut && /super|mod4/i.test(String(this.config.toggleKey));
        }
    }

    open() {
        if (this.isOpen || this.actions.isLocked())
            return;
        this.wallpaper.check(); // in case a change went unnoticed
        this.prepare();
        if (this._isParked()) { // otherwise it is still fading out, so carry on from there
            this._reset();
            if (this._resumesPage())
                this.grid.goTo(this._lastPage, false);
        }
        this._stack();
        this.root.translation_y = 0;
        if (!this._takeInput()) {
            this._unstack();
            this._park();
            return;
        }
        this.isOpen = true;
        this.root.reactive = true;
        this._watchKeys(true);
        this.search.grab_key_focus();
        this._placeHint();

        const zoom = this.windowed ? WINDOW_ZOOM : ZOOM;
        if (this.content.opacity <= 1)
            this.content.set_scale(zoom, zoom);
        // The wallpaper covers the windows quickly. From then on they needn't be drawn, which
        // makes the rest of the animations a lot smoother.
        this.backdrop.ease({opacity: 255, duration: this.duration(130), mode: EASE_OUT_QUAD,
                            onComplete: () => this._showWindows(this.windowed)});
        this.content.ease({opacity: 255, duration: this.duration(220), mode: EASE_OUT_QUAD});
        this._flatten(true);
        this.content.ease({scale_x: 1, scale_y: 1, duration: this.duration(340), mode: EASE_OUT_CUBIC,
                           onComplete: () => this._flatten(false)});
        this.actions.opened();
    }

    // ---- mouse and keyboard ----

    // With one screen, everything goes to the grid. With more screens that would block the windows on
    // the others, so there the grid only takes the mouse on its own screen, and the keyboard until
    // another window is clicked. X11 can't do this without an input region, so it isn't used there.
    _takeInput() {
        this._shared = Meta.is_wayland_compositor() && Main.layoutManager.monitors.length > 1;
        if (Main.modalCount > 0) // such as an open menu, which has the keyboard
            this._shared = false;
        if (!this._shared)
            return Main.pushModal(this.root);
        Meta.disable_unredirect_for_display(global.display);
        this._focusBefore = global.display.get_focus_window();
        const listen = (object, signal, callback) =>
            this._inputSignals.push([object, object.connect(signal, callback)]);
        listen(global.display, 'notify::focus-window', () => this._syncKeyboard());
        // the focus also moves when a dialog or menu that was on top closes, which isn't finished yet then
        listen(global.stage, 'notify::key-focus', () => {
            this._cancelTimer(this._syncTimer);
            this._syncTimer = this._after(0, () => this._syncKeyboard());
        });
        listen(this.root, 'captured-event', (a, event) => {
            if (event.type() === Clutter.EventType.BUTTON_PRESS) {
                this._emptyPress = false; // the last release may have been on another screen
                if (!this._hasKeyboard)
                    this._takeKeyboard();
            }
            return Clutter.EVENT_PROPAGATE;
        });
        this._superUsed = false;
        this._covered = false;
        this._takeKeyboard();
        return true;
    }

    _releaseInput() {
        if (!this._shared) {
            Main.popModal(this.root);
            return;
        }
        this._inputSignals.forEach(([object, id]) => object.disconnect(id));
        this._inputSignals = [];
        this._cancelTimer(this._syncTimer);
        this._syncTimer = 0;
        Meta.enable_unredirect_for_display(global.display);
        const before = this._focusBefore;
        this._focusBefore = null;
        if (!this._hasKeyboard)
            return;
        this._dropKeyboard();
        if (Main.modalCount > 0 || global.display.get_focus_window())
            return;
        const time = global.get_current_time();
        if (before && global.get_window_actors().some(actor => actor.get_meta_window() === before) &&
                !before.minimized && before.located_on_workspace(global.workspace_manager.get_active_workspace()))
            before.focus(time);
        else
            global.display.focus_default_window(time);
    }

    _takeKeyboard() {
        if (Main.modalCount > 0)
            return;
        this._hasKeyboard = true;
        if (global.display.get_focus_window())
            global.display.unset_input_focus(global.get_current_time());
        // keeps Cinnamon from running the global shortcuts itself, see _watchKeys()
        if (Cinnamon.ActionMode)
            Main.actionMode = Cinnamon.ActionMode.SYSTEM_MODAL;
        const focus = global.stage.get_key_focus();
        if (this.search && !(focus && this.root.contains(focus)))
            this.search.grab_key_focus();
    }

    _dropKeyboard() {
        this._hasKeyboard = false;
        if (Main.modalCount > 0) // whatever is on top has it, and restores this when it closes
            return;
        global.stage.set_key_focus(null);
        if (Cinnamon.ActionMode)
            Main.actionMode = Cinnamon.ActionMode.NORMAL;
    }

    // Follows the keyboard to the window that got it, or takes it back from a dialog that closed.
    _syncKeyboard() {
        if (!this.isOpen || !this._shared)
            return;
        if (Main.modalCount > 0) {
            this._covered = this._hasKeyboard; // by a dialog or menu
            return;
        }
        if (this._covered) { // closing that gives the keyboard to a window
            this._covered = false;
            this._takeKeyboard();
            return;
        }
        const window = global.display.get_focus_window();
        if (!window) {
            if (this._hasKeyboard)
                this._takeKeyboard();
        } else if (window.get_monitor() === this._screen.index) {
            this.close(); // it is behind the grid
        } else if (this._hasKeyboard) {
            if (this.menu)
                this.menu.close();
            this._commitTitle();
            this._endRename(true);
            this._dropKeyboard();
        }
    }

    // While the grid is shared, Cinnamon keeps the press of Super to itself, and its release can come twice.
    _isSuperTap(time) {
        if (time === this._superTime)
            return false;
        this._superTime = time;
        const isTap = !this._superUsed;
        this._superUsed = false;
        return isTap;
    }

    _isOnScreen(x, y) {
        const s = this._screen;
        return x >= s.x && y >= s.y && x < s.x + s.width && y < s.y + s.height;
    }

    // Whether to open at the page it was closed at.
    _resumesPage() {
        const {returnHome} = this.config; // 'always', 'never' or a number of seconds
        if (returnHome === 'always' || returnHome === 'never')
            return returnHome === 'never';
        return GLib.get_monotonic_time() / 1e6 - this._closedAt < Number(returnHome);
    }

    // Above everything, or just below the panels that stay visible.
    _stack() {
        this._removePictures();
        if (this.windowed) {
            this.root.raise_top();
            return;
        }
        stackBelow(this.root, this.panels);
        const monitor = {x: this.root.x, y: this.root.y};
        this._dockPictures = this.panels.windows.map(actor => pictureOf(actor, monitor, () => this.close()));
        this._dockPictures.forEach(picture => this.root.add_actor(picture));
        this._heldPanels = this.panels.shown;
        if (!this._heldPanels.length)
            return;
        holdOut(this._heldPanels, true);
        // a click on a panel closes the launcher, and then does what it always does
        this._panelClickId = global.stage.connect('captured-event', (a, event) => {
            if (event.type() === Clutter.EventType.BUTTON_PRESS && !this.root.contains(event.get_source()) &&
                    (!this._shared || this._isOnScreen(...event.get_coords()))) {
                this._ignoreToggle = GLib.get_monotonic_time() / 1000 + CLICK_THROUGH;
                this.close();
            }
            return Clutter.EVENT_PROPAGATE;
        });
    }

    _removePictures() {
        this._dockPictures.forEach(picture => picture.destroy());
        this._dockPictures = [];
    }

    _unstack() {
        holdOut(this._heldPanels, false);
        this._heldPanels = [];
        if (this._panelClickId)
            global.stage.disconnect(this._panelClickId);
        this._panelClickId = 0;
    }

    // While closed, the screen waits outside the visible area instead of being hidden. Showing a
    // hidden screen again means styling and laying out every icon, a visible delay on opening.
    _park() {
        this._removePictures();
        this.root.translation_y = PARKED;
    }

    _isParked() {
        return this.root.translation_y === PARKED;
    }

    // Draw the icons into one picture, and zoom and fade that instead of hundreds of small ones.
    _flatten(on) {
        this.gridLayer.set_offscreen_redirect(on ? Clutter.OffscreenRedirect.ALWAYS
            : Clutter.OffscreenRedirect.AUTOMATIC_FOR_OPACITY);
    }

    close(instantly) {
        if (!this.isOpen)
            return;
        this.isOpen = false;
        this._watchKeys(false);
        this._unstack();
        this._endPress();
        this._clearPicked();
        this._lastPage = this._searching ? this._pageBeforeSearch : this.grid.page;
        this._closedAt = GLib.get_monotonic_time() / 1e6;
        if (this.menu)
            this.menu.close();
        this._commitTitle();
        this._endRename(true);
        this._releaseInput();
        this.root.reactive = false;

        const done = () => {
            this._showWindows(true);
            this._flatten(false);
            this._park();
            this._reset();
        };
        if (instantly || !this.duration(100)) {
            [this.backdrop, this.content].forEach(a => {
                a.remove_all_transitions();
                a.opacity = 0;
            });
            done();
            return;
        }
        const duration = this.duration(150);
        this._flatten(true);
        const zoom = this.windowed ? WINDOW_ZOOM : ZOOM;
        this.content.ease({scale_x: zoom, scale_y: zoom, duration, mode: EASE_IN_QUAD});
        this.content.ease({opacity: 0, duration, mode: EASE_OUT_QUAD});
        // the windows come back while the icons fade
        this.backdrop.ease({opacity: 254, duration: this.duration(50),
                            onComplete: () => {
                                this._showWindows(true);
                                this.backdrop.ease({opacity: 0, duration: this.duration(160),
                                                    mode: EASE_OUT_QUAD, onComplete: done});
                            }});
    }

    // Hides the windows on this screen while the grid covers it, so that they needn't be drawn.
    // The other screens stay as they are.
    _showWindows(show) {
        if (show) {
            const alive = new Set(global.get_window_actors());
            this._hiddenWindows.forEach(actor => {
                if (alive.has(actor) && !actor.get_meta_window().minimized)
                    actor.show();
            });
            this._hiddenWindows = [];
            return;
        }
        const s = this._screen;
        global.get_window_actors().forEach(actor => {
            const window = actor.get_meta_window();
            if (!actor.visible || !window)
                return;
            const r = window.get_frame_rect();
            if (r.x >= s.x && r.y >= s.y && r.x + r.width <= s.x + s.width && r.y + r.height <= s.y + s.height) {
                actor.hide();
                this._hiddenWindows.push(actor);
            }
        });
    }

    // While anything holds the keyboard, Cinnamon runs global shortcuts itself, as soon as the key
    // goes down. So pressing Super would open the menu on top of the launcher, and the window
    // shortcuts would act on windows that can't be seen. Those keys are filtered out while it's open.
    _watchKeys(on) {
        this._superDown = false;
        this._cancelTimer(this._unwatchTimer);
        this._unwatchTimer = 0;
        if (on) {
            if (!this._filterId)
                this._filterId = Clutter.event_add_filter(global.stage, event => this._filterKey(event));
        } else if (this._filterId) {
            // not right away, because this can be called from inside the filter
            this._unwatchTimer = this._after(1, () => this._unwatchKeys());
        }
    }

    _unwatchKeys() {
        if (this._filterId)
            Clutter.event_remove_filter(this._filterId);
        this._filterId = 0;
    }

    _filterKey(event) {
        const type = event.type();
        if ((type !== Clutter.EventType.KEY_PRESS && type !== Clutter.EventType.KEY_RELEASE) ||
                !this.isOpen || (this._shared && !this._hasKeyboard) ||
                Main.modalCount > (this._shared ? 0 : 1) || // something else, such as a password dialog, is on top
                event.get_flags() & Clutter.EventFlags.FLAG_INPUT_METHOD)
            return Clutter.EVENT_PROPAGATE;

        const symbol = event.get_key_symbol();
        const isSuper = symbol === Clutter.KEY_Super_L || symbol === Clutter.KEY_Super_R;
        if (type === Clutter.EventType.KEY_RELEASE) {
            if (isSuper && (this._shared ? this._isSuperTap(event.get_time()) : this._superDown))
                this.close(); // Super on its own
            this._superDown = false;
            return Clutter.EVENT_PROPAGATE;
        }
        this._superDown = isSuper;
        if (!isSuper && Cinnamon.get_event_state(event) & SUPER)
            this._superUsed = true;
        const action = global.display.get_keybinding_action(event.get_key_code(), Cinnamon.get_event_state(event));
        const binding = Main.keybindingManager.bindings.get(action);
        if (!binding || ALLOWED_SHORTCUTS.test(binding.name))
            return Clutter.EVENT_PROPAGATE;
        if (binding.name === this.actions.toggleName)
            this.close(); // Cinnamon 6.8 wouldn't run this while something is open
        return Clutter.EVENT_STOP;
    }

    // Back to the first page, no search, no open folder.
    _reset() {
        this._endPress();
        this._cancelTimer(this._settleTimer);
        this._settleTimer = 0;
        if (this.folder) {
            this.folder.layer.destroy();
            this.folder = null;
        }
        if (!this.grid)
            return;
        this._clearPicked();
        this.gridLayer.remove_all_transitions();
        this.gridLayer.opacity = 255;
        this.grid.page = 0;
        if (this.searchText())
            this.search.set_text('');
        this.grid.select(null);
        this.grid.goTo(0, false);
    }

    _launch(item) {
        // close first, so the keyboard is free for the new window
        this.close();
        // other starts are noticed by the applet, but not a second window of a running app
        if (item.app.state === Cinnamon.AppState.RUNNING)
            this.model.recordOpened(item.id);
        item.app.open_new_window(-1);
    }

    _activate(tile) {
        if (tile.item.kind === 'folder')
            this._openFolder(tile.item.id);
        else
            this._launch(tile.item);
    }

    // ---- search ----

    searchText() {
        return this.search ? this.search.get_text().trim() : '';
    }

    _onSearchChanged() {
        this.hint.visible = this.search.get_text() === '';
        this._endPress();
        if (this.folder)
            this._closeFolder();
        this._clearPicked();
        const searching = this.searchText() !== '';
        if (searching && !this._searching)
            this._pageBeforeSearch = this.grid.page;
        if (searching || this._searching)
            this.grid.page = searching ? 0 : this._pageBeforeSearch;
        this._searching = searching;
        this.refresh(false);
        this.grid.select(searching ? this.grid.order[0] : null);
        this.windows.select(this.windows.cards.length && !this.grid.order.length ? 0 : -1);
    }

    // ---- keyboard, wheel, clicks on empty space ----

    _onKey(event) {
        const symbol = event.get_key_symbol();
        const state = event.get_state();
        // The shortcut that closes the launcher still arrives here afterwards. Neither that nor any
        // other key pressed together with Super is meant for the search box.
        if (!this.isOpen || (state & (Clutter.ModifierType.SUPER_MASK | Clutter.ModifierType.MOD4_MASK)))
            return Clutter.EVENT_STOP;
        const modified = state & (Clutter.ModifierType.SHIFT_MASK | Clutter.ModifierType.CONTROL_MASK);
        const grid = this.folder ? this.folder.grid : this.grid;

        if (this.menu) {
            if (!IS_MODIFIER.has(symbol))
                this.menu.onKey(symbol);
            return Clutter.EVENT_STOP;
        }
        if (state & Clutter.ModifierType.CONTROL_MASK) {
            if (symbol === Clutter.KEY_comma) {
                this._openSettings();
                return Clutter.EVENT_STOP;
            } else if (symbol === Clutter.KEY_q) {
                this._quit();
                return Clutter.EVENT_STOP;
            }
        }
        switch (symbol) {
        case Clutter.KEY_Escape:
            if (this.picked.size)
                this._clearPicked();
            else if (this.folder)
                this._closeFolder();
            else if (this.search.get_text())
                this.search.set_text('');
            else
                this.close();
            return Clutter.EVENT_STOP;
        case Clutter.KEY_Return:
        case Clutter.KEY_KP_Enter:
            if (this.windows.selected >= 0)
                this.windows.activateSelected();
            else if (grid.selected)
                this._activate(grid.selected);
            return Clutter.EVENT_STOP;
        case Clutter.KEY_Page_Up:
        case Clutter.KEY_Page_Down:
            this.windows.select(-1);
            grid.select(null);
            grid.goTo(grid.page + (symbol === Clutter.KEY_Page_Up ? -1 : 1) * (grid.vertical ? grid.rows : 1), true);
            return Clutter.EVENT_STOP;
        case Clutter.KEY_F2:
            if (grid.selected)
                this._rename(grid, grid.selected);
            return Clutter.EVENT_STOP;
        case Clutter.KEY_Tab:
            this._moveSelection(grid, 1, 0, true);
            return Clutter.EVENT_STOP;
        case Clutter.KEY_ISO_Left_Tab:
            this._moveSelection(grid, -1, 0, true);
            return Clutter.EVENT_STOP;
        }
        const arrow = {
            [Clutter.KEY_Left]: [-1, 0], [Clutter.KEY_Right]: [1, 0],
            [Clutter.KEY_Up]: [0, -1], [Clutter.KEY_Down]: [0, 1],
        }[symbol];
        if (arrow && !modified) {
            this._moveSelection(grid, ...arrow);
            return Clutter.EVENT_STOP;
        }
        return Clutter.EVENT_PROPAGATE;
    }

    _onScroll(event) {
        let delta, touchpad = false;
        if (event.get_scroll_direction() === Clutter.ScrollDirection.SMOOTH) {
            const [dx, dy] = event.get_scroll_delta();
            delta = Math.abs(dx) > Math.abs(dy) ? dx : dy;
            touchpad = !Number.isInteger(delta); // a wheel moves in whole steps
        } else if (event.get_flags() & Clutter.EventFlags.FLAG_POINTER_EMULATED) {
            return Clutter.EVENT_STOP; // also delivered as a smooth event
        } else {
            const direction = event.get_scroll_direction();
            delta = direction === Clutter.ScrollDirection.UP ||
                    direction === Clutter.ScrollDirection.LEFT ? -1 : 1;
        }
        const grid = this.folder ? this.folder.grid : this.grid;
        this._endRename(true);
        if (grid.vertical) {
            grid.select(null);
            if (touchpad) {
                grid.scrollPixels(delta * TOUCHPAD_SPEED);
                this._cancelTimer(this._settleTimer);
                this._settleTimer = this._after(SETTLE_DELAY, () => {
                    if (grid === this.grid || (this.folder && grid === this.folder.grid))
                        grid.settle();
                });
            } else {
                grid.goTo(grid.page + delta, true);
            }
            return Clutter.EVENT_STOP;
        }
        const now = GLib.get_monotonic_time() / 1000;
        if (now < this._scrollLock)
            return Clutter.EVENT_STOP;
        if (now > this._scrollLast + 250 || delta * this._scroll < 0)
            this._scroll = 0;
        this._scrollLast = now;
        this._scroll += delta;
        if (Math.abs(this._scroll) >= 0.95) {
            if (grid.goTo(grid.page + Math.sign(this._scroll), true))
                grid.select(null);
            this._scroll = 0;
            this._scrollLock = now + SCROLL_COOLDOWN;
        }
        return Clutter.EVENT_STOP;
    }

    _onEmptyPress(event) {
        // the first click next to a name that is being edited only finishes that
        this._emptyPress = event.get_button() === 1 && !this._endRename(true);
        if (event.get_button() === 3 && !this.windowed)
            this._showEmptyMenu(event);
        return Clutter.EVENT_STOP;
    }

    // Empty space inside the window, which doesn't close it.
    _onWindowPress(event) {
        this._emptyPress = false;
        this.search.grab_key_focus(); // finishes renaming
        if (event.get_button() === 3) {
            this._showEmptyMenu(event);
        } else {
            this._clearPicked();
            this._closeFolder();
        }
        return Clutter.EVENT_STOP;
    }

    // The space between the apps is empty space as well.
    _onGapPress(grid, event) {
        if (this.folder && grid === this.folder.grid) {
            this._emptyPress = false;
            this.search.grab_key_focus();
            return Clutter.EVENT_STOP;
        }
        return this.windowed ? this._onWindowPress(event) : this._onEmptyPress(event);
    }

    _onEmptyRelease() {
        if (this._emptyPress) {
            this._emptyPress = false;
            if (this.picked.size)
                this._clearPicked();
            else if (this.folder)
                this._closeFolder();
            else if (this.config.closeOnEmpty)
                this.close();
        }
        return Clutter.EVENT_STOP;
    }

    // ---- folders ----

    _openFolder(id, editTitle) {
        const folder = this.model.folder(id);
        const tile = this.grid.tiles.get(id);
        if (!folder || !tile || this.folder)
            return;
        const items = this.model.folderItems(folder), n = items.length;
        const m = this.metrics, scale = global.ui_scale;
        const pad = Math.round(26 * scale), titleH = Math.round(52 * scale), titleGap = Math.round(14 * scale);
        const room = this.frame.height - titleH - titleGap - pad * 2 - Math.round(44 * scale);
        const columns = Math.min(7, this.grid.columns, Math.max(4, Math.ceil(Math.sqrt(n * 2))));
        const rows = Math.max(1, Math.min(5, Math.floor(room / m.cellH), Math.ceil(n / columns)));
        const vertical = this.config.folderScroll === 'vertical';
        const paged = n > columns * rows, dotsH = paged && !vertical ? Math.round(24 * scale) : 0;
        const panelW = columns * m.cellW + pad * 2;
        const panelH = rows * m.cellH + pad * 2 + dotsH;
        const layerH = titleH + titleGap + panelH;
        const x = Math.round((this.frame.width - panelW) / 2);
        const y = Math.round((this.frame.height - layerH) / 2);
        const left = this.root.x + this.frame.x + x, top = this.root.y + this.frame.y + y;

        const layer = new St.Widget({width: panelW, height: layerH});
        layer.set_position(x, y);
        layer.set_pivot_point(0.5, 0.5);

        const title = new St.Entry({style_class: 'cinnapad-title', text: folder.name,
                                    height: titleH, can_focus: true, reactive: true, track_hover: true});
        title.clutter_text.connect('key-press-event', (a, e) => this._onTitleKey(e));
        title.clutter_text.connect('key-focus-out', () => this._commitTitle());
        // as wide as its text, so that the name stays centred while typing
        const fitTitle = () => {
            const [, textW] = title.clutter_text.get_preferred_width(-1);
            title.width = Math.min(panelW, Math.ceil(textW) + Math.round(40 * scale));
            title.x = Math.round((panelW - title.width) / 2);
        };
        title.clutter_text.connect('text-changed', fitTitle);
        title.connect('button-press-event', () => {
            title.grab_key_focus();
            return Clutter.EVENT_STOP;
        });
        layer.add_actor(title);

        const panel = new St.Widget({style_class: 'cinnapad-panel', reactive: true,
                                     width: panelW, height: panelH});
        panel.set_position(0, titleH + titleGap);
        panel.connect('button-press-event', () => {
            this.search.grab_key_focus(); // finishes renaming
            return Clutter.EVENT_STOP;
        });
        panel.connect('button-release-event', () => Clutter.EVENT_STOP);
        layer.add_actor(panel);

        const view = {id, layer, title, rect: {
            x1: left, y1: top + titleH + titleGap, x2: left + panelW, y2: top + layerH,
        }};
        view.grid = new PagedGrid({
            columns, rows, metrics: m, side: pad, vertical,
            duration: ms => this.duration(ms),
            onPress: (t, event) => this._onTilePress(view.grid, t, event),
            stagePosition: () => [view.rect.x1, view.rect.y1 + pad],
        });
        view.grid.actor.set_position(0, pad);
        panel.add_actor(view.grid.actor);
        const dots = new St.Bin({child: view.grid.dots, width: panelW, x_align: St.Align.MIDDLE});
        dots.set_position(0, pad + view.grid.height + Math.round(6 * scale));
        panel.add_actor(dots);
        view.grid.setItems(items, false);

        this.folder = view;
        this._clearPicked();
        this.grid.select(null);
        this.content.add_actor(layer);
        fitTitle(); // the font is only known once it's on the screen

        // grow out of the folder's icon
        const from = this._folderOrigin(view, tile);
        layer.set(from);
        layer.opacity = 0;
        layer.ease({scale_x: 1, scale_y: 1, translation_x: 0, translation_y: 0,
                    duration: this.duration(330), mode: EASE_OUT_CUBIC});
        layer.ease({opacity: 255, duration: this.duration(160), mode: EASE_OUT_QUAD});
        this.gridLayer.ease({opacity: 0, duration: this.duration(200), mode: EASE_OUT_QUAD});
        // clicks beside the folder must not reach the hidden icons
        this._setGridReactive(false);

        if (editTitle)
            this._editTitle();
        else
            this.search.grab_key_focus();
    }

    _folderOrigin(view, tile) {
        const [cx, cy] = this.grid.iconCenter(tile);
        const scale = this.metrics.icon / view.layer.width;
        return {
            scale_x: scale, scale_y: scale,
            translation_x: cx - this.root.x - this.frame.x - view.layer.x - view.layer.width / 2,
            translation_y: cy - this.root.y - this.frame.y - view.layer.y - view.layer.height / 2,
        };
    }

    _setGridReactive(reactive) {
        this.grid.order.forEach(tile => { tile.actor.reactive = reactive; });
        this.grid.dots.get_children().forEach(dot => { dot.reactive = reactive; });
    }

    _closeFolder() {
        const view = this.folder;
        if (!view)
            return;
        this._commitTitle();
        this._endRename(true);
        this._clearPicked();
        this.folder = null;
        if (this.isOpen)
            this.search.grab_key_focus();
        this._setGridReactive(true);
        this.gridLayer.ease({opacity: 255, duration: this.duration(240), mode: EASE_OUT_QUAD});

        view.layer.reactive = false;
        view.grid.order.forEach(tile => { tile.actor.reactive = false; });
        const tile = this.grid.tiles.get(view.id);
        const duration = this.duration(240);
        const to = tile && this.grid.isShown(tile)
            ? this._folderOrigin(view, tile) : {scale_x: 0.6, scale_y: 0.6};
        view.layer.ease({...to, duration, mode: EASE_OUT_CUBIC});
        view.layer.ease({opacity: 0, duration, mode: EASE_OUT_QUAD, onStopped: () => view.layer.destroy()});
    }

    _editTitle() {
        const {title} = this.folder;
        title.grab_key_focus();
        title.clutter_text.set_selection(0, -1);
    }

    _onTitleKey(event) {
        switch (event.get_key_symbol()) {
        case Clutter.KEY_Escape:
            this.folder.title.set_text(this.model.folder(this.folder.id).name);
            this.search.grab_key_focus();
            return Clutter.EVENT_STOP;
        case Clutter.KEY_Return:
        case Clutter.KEY_KP_Enter:
        case Clutter.KEY_Tab:
            this.search.grab_key_focus(); // saves the name
            return Clutter.EVENT_STOP;
        }
        return Clutter.EVENT_PROPAGATE;
    }

    _commitTitle() {
        if (!this.folder)
            return;
        const {id, title} = this.folder, folder = this.model.folder(id);
        if (!folder)
            return;
        if (this.model.renameFolder(id, title.get_text())) {
            this.refresh(false);
            this.grid.reveal(this.grid.tiles.get(id), false); // it may have moved to another page
            this._setGridReactive(false);
        }
        if (title.get_text() !== folder.name)
            title.set_text(folder.name);
    }

    // ---- right-click menu ----

    _showMenu(grid, tile, event) {
        const {item} = tile, [x, y] = event.get_coords();
        this._endRename(true);
        if (!this.picked.has(item.id))
            this._clearPicked();
        let entries;
        if (this.picked.size > 1)
            entries = this._pickedEntries(grid, x, y);
        else if (item.kind === 'folder')
            entries = this._folderEntries(item);
        else
            entries = this._appEntries(grid, item, x, y);
        tile.setPressed(true);
        this._openMenu(entries, x, y, () => {
            if (grid.tiles.get(item.id) === tile)
                tile.setPressed(false);
        });
    }

    _openMenu(entries, x, y, onClosed) {
        this.menu = new ContextMenu(this.root, entries, x, y);
        this.menu.onClosed = () => {
            this.menu = null;
            if (onClosed)
                onClosed();
        };
    }

    _folderEntries(item) {
        return [
            [_('Open'), () => this._openFolder(item.id)],
            [_('Rename'), () => this._openFolder(item.id, true)],
            null,
            [_('Ungroup'), () => { this.model.deleteFolder(item.id); this.refresh(true); }],
        ];
    }

    _appEntries(grid, item, x, y) {
        const entries = [
            [_('Open'), () => this._launch(item)],
            [_('Rename'), () => this._rename(grid, grid.tiles.get(item.id))],
        ];
        if (this.model.isRenamed(item.id))
            entries.push([_('Restore the name “%s”').format(item.realName), () => this._applyName(item.id, '')]);
        entries.push(...this._placeEntries([item.id], x, y));
        entries.push(null, ...appEntries(item, () => this.close(), this.actions));
        return entries;
    }

    _pickedEntries(grid, x, y) {
        const ids = this._pickedItems(grid).filter(i => i.kind === 'app').map(i => i.id);
        if (!ids.length)
            return [[_('Clear selection'), () => this._clearPicked()]];
        return [
            [ngettext('%d app selected', '%d apps selected', ids.length).format(ids.length), null],
            ...this._placeEntries(ids, x, y),
            null,
            [_('Clear selection'), () => this._clearPicked()],
        ];
    }

    // Moving and hiding one or more apps.
    _placeEntries(ids, x, y) {
        const entries = [];
        if (ids.some(id => !this.model.hidden.has(id)))
            entries.push([_('Move to folder…'), () => this._openMenu(this._folderList(ids), x, y)]);
        if (ids.some(id => this.model.folderOf(id))) {
            entries.push([_('Move out of folder'), () => {
                ids.forEach(id => this.model.removeFromFolder(id));
                this.appsChanged();
            }]);
        }
        const hide = ids.some(id => !this.model.hidden.has(id));
        entries.push([hide ? _('Hide') : _('Show again'), () => {
            this.actions.setHidden(ids, hide);
            this.appsChanged();
        }]);
        return entries;
    }

    _folderList(ids) {
        const folders = this.model.layout.folders
            .filter(f => !ids.every(id => f.apps.includes(id)))
            .sort((a, b) => a.name.localeCompare(b.name));
        const entries = [[_('New folder'), () => {
            this._closeFolder();
            const folder = this.model.createFolder(ids);
            this._clearPicked();
            this.search.set_text('');
            this.refresh(true);
            this._openNewFolder(folder);
        }]];
        if (folders.length)
            entries.push(null);
        folders.forEach(f => entries.push([f.name, () => {
            ids.forEach(id => this.model.addToFolder(f.id, id));
            this.appsChanged();
        }]));
        return entries;
    }

    _openSettings(page) {
        this.close();
        this.actions.openSettings(page);
    }

    _quit() {
        this.close();
        this.actions.quit();
    }

    // The menu of the search bar, and of the empty space.
    _mainEntries() {
        const {sort, sortReversed, displayMode, scrollDirection} = this.config;
        const choice = (label, key, value, now) =>
            [label, () => this.actions.set(key, value), now === value];
        const order = (label, key, first, last) => [label, null, sort === key, {submenu: [
            [first, () => this.actions.setSort(key, false), sort === key && !sortReversed],
            [last, () => this.actions.setSort(key, true), sort === key && sortReversed],
        ]}];
        const orders = [
            [_('Custom order'), () => this.actions.setSort('manual', false), sort === 'manual'],
            order(_('Name'), 'alphabetical', _('A to Z'), _('Z to A')),
            order(_('Date added'), 'date-added', _('Newest first'), _('Oldest first')),
            order(_('Last opened'), 'last-opened', _('Most recent first'), _('Least recent first')),
            order(_('Most used'), 'usage', _('Most used first'), _('Least used first')),
        ];
        return [
            [_('Settings'), () => this._openSettings(), undefined,
                {icon: 'preferences-system-symbolic', shortcut: _('Ctrl+,')}],
            null,
            [_('Sort by'), null, undefined, {subtitle: orders.find(entry => entry[2])[0], submenu: orders}],
            null,
            [_('Display mode'), null, undefined, {submenu: [
                choice(_('Full screen'), 'display-mode', 'fullscreen', displayMode),
                choice(_('Window'), 'display-mode', 'window', displayMode),
            ]}],
            [_('Browsing style'), null, undefined, {submenu: [
                choice(_('Pages'), 'scroll-direction', 'horizontal', scrollDirection),
                choice(_('Scroll'), 'scroll-direction', 'vertical', scrollDirection),
            ]}],
            null,
            [_('Add app…'), () => { this.close(); this.actions.addApp(); }],
            [_('Reorganize layout…'), () => this._openSettings(LAYOUT_PAGE)],
            null,
            [_('Restart'), () => { this.close(); this.actions.restart(); }],
            [_('About'), () => this._openSettings(ABOUT_PAGE)],
            [_('Quit'), () => this._quit(), undefined, {shortcut: _('Ctrl+Q')}],
        ];
    }

    _showEmptyMenu(event) {
        this._openMenu(this._mainEntries(), ...event.get_coords());
    }

    // Below the button in the search bar.
    _showSearchMenu() {
        this._endRename(true);
        const [x, y] = this.moreIcon.get_transformed_position();
        this._openMenu(this._mainEntries(), x, y + this.moreIcon.height + 6 * global.ui_scale);
    }

    // ---- picking several items ----

    _togglePicked(grid, tile) {
        const {id} = tile.item, on = !this.picked.has(id);
        if (on)
            this.picked.add(id);
        else
            this.picked.delete(id);
        tile.setPicked(on);
        grid.select(null);
    }

    _clearPicked() {
        if (!this.picked.size)
            return;
        this.picked.clear();
        [this.grid, this.folder && this.folder.grid].forEach(grid => {
            if (grid)
                grid.order.forEach(tile => tile.setPicked(false));
        });
    }

    _pickedItems(grid) {
        return grid.order.map(tile => tile.item).filter(item => this.picked.has(item.id));
    }

    // ---- renaming an app ----

    _rename(grid, tile) {
        this._endRename(true);
        if (!tile)
            return;
        if (tile.item.kind === 'folder') {
            this._openFolder(tile.item.id, true);
            return;
        }
        const {id, name} = tile.item, m = this.metrics, scale = global.ui_scale;
        const [cellX, cellY] = grid.cellPosition(tile);
        const entry = new St.Entry({
            style_class: 'cinnapad-rename', text: name, can_focus: true, reactive: true,
            style: `font-size: ${m.font / scale}px;`, width: m.cellW, height: Math.round(m.font * 1.7 + 8 * scale),
        });
        entry.set_position(cellX - this.root.x, cellY - this.root.y + tile.iconY + m.icon + m.gap - Math.round(5 * scale));
        this.root.add_actor(entry);
        tile.label.opacity = 0;
        this.renaming = {id, entry, tile, grid};

        const text = entry.clutter_text;
        text.connect('key-press-event', (a, event) => {
            switch (event.get_key_symbol()) {
            case Clutter.KEY_Escape:
                this._endRename(false);
                return Clutter.EVENT_STOP;
            case Clutter.KEY_Return:
            case Clutter.KEY_KP_Enter:
            case Clutter.KEY_Tab:
                this._endRename(true);
                return Clutter.EVENT_STOP;
            }
            return Clutter.EVENT_PROPAGATE;
        });
        text.connect('key-focus-out', () => this._endRename(true));
        entry.connect('button-press-event', () => Clutter.EVENT_STOP);
        entry.connect('button-release-event', () => Clutter.EVENT_STOP);
        entry.grab_key_focus();
        text.set_selection(0, -1);
    }

    // Returns whether a name was being edited.
    _endRename(save) {
        const edit = this.renaming;
        if (!edit)
            return false;
        this.renaming = null; // first, because taking the focus away calls this again
        const name = edit.entry.get_text();
        if (edit.grid.tiles.get(edit.id) === edit.tile)
            edit.tile.label.opacity = 255;
        if (this.isOpen)
            this.search.grab_key_focus();
        edit.entry.destroy();
        if (save)
            this._applyName(edit.id, name);
        return true;
    }

    _applyName(id, name) {
        if (!this.model.renameApp(id, name))
            return;
        if (this.folder) {
            this.folder.grid.setItems(this.model.folderItems(this.model.folder(this.folder.id)), true);
            this.refresh(false);
            this._setGridReactive(false);
        } else {
            this.refresh(true);
            const tile = this.grid.tiles.get(id);
            if (tile && this.isOpen)
                this.grid.reveal(tile, true); // its new name can put it somewhere else
        }
    }

    // ---- clicking and dragging icons ----

    _onTilePress(grid, tile, event) {
        if (!this.isOpen || this._press)
            return Clutter.EVENT_STOP;
        if (!grid.isOn(tile, ...event.get_coords()))
            return this._onGapPress(grid, event);
        this.search.grab_key_focus();
        if (event.get_button() === 3) {
            this._showMenu(grid, tile, event);
        } else if (event.get_button() === 1) {
            if (event.get_state() & Clutter.ModifierType.CONTROL_MASK) {
                this._togglePicked(grid, tile);
                return Clutter.EVENT_STOP;
            }
            if (!this.picked.has(tile.item.id))
                this._clearPicked();
            const [x, y] = event.get_coords();
            // items: everything that would be dragged, the one under the pointer first
            this._press = {grid, tile, item: tile.item, items: [tile.item], ids: [tile.item.id], x, y};
            tile.setPressed(true);
            // all input comes here until the button is released, wherever the pointer goes
            this._captureId = global.stage.connect('captured-event', (a, e) => this._onCaptured(e));
        }
        return Clutter.EVENT_STOP;
    }

    _onCaptured(event) {
        const press = this._press;
        switch (event.type()) {
        case Clutter.EventType.MOTION: {
            const [x, y] = event.get_coords();
            if (!press.ghost && (press.item.kind === 'app' || this._reorders()) && !this.searchText() &&
                    Math.hypot(x - press.x, y - press.y) > DRAG_THRESHOLD)
                this._startDrag();
            if (press.ghost)
                this._dragTo(x, y);
            return Clutter.EVENT_STOP;
        }
        case Clutter.EventType.BUTTON_RELEASE: {
            if (event.get_button() !== 1)
                return Clutter.EVENT_STOP;
            const [x, y] = event.get_coords();
            if (press.ghost) {
                this._drop(x, y);
            } else {
                const {grid, tile} = press;
                this._endPress();
                this._clearPicked();
                if (grid.isOn(tile, x, y))
                    this._activate(tile);
            }
            return Clutter.EVENT_STOP;
        }
        case Clutter.EventType.KEY_PRESS:
            if (press.ghost && event.get_key_symbol() === Clutter.KEY_Escape)
                this._cancelDrag();
            return Clutter.EVENT_STOP;
        case Clutter.EventType.BUTTON_PRESS:
        case Clutter.EventType.SCROLL:
            return Clutter.EVENT_STOP;
        }
        return Clutter.EVENT_PROPAGATE;
    }

    // Stop following the pointer. Returns the press; a ghost that nobody lands is thrown away.
    _endPress(keepGhost) {
        const press = this._press;
        if (!press)
            return null;
        this._press = null;
        global.stage.disconnect(this._captureId);
        this._cancelTimer(press.edgeTimer);
        this._cancelTimer(press.hoverTimer);
        this._cancelTimer(press.slotTimer);
        this._setTarget(press, null);
        if (press.tile)
            press.tile.setPressed(false);
        if (press.ghost && !keepGhost) {
            press.ghost.destroy();
            this._showDragged(press.grid, press.ids);
            if (press.placed)
                this._restoreOrder();
        }
        return press;
    }

    _startDrag() {
        const press = this._press, {tile, grid} = press;
        const [cx, cy] = grid.iconCenter(tile);
        press.offX = cx - press.x;
        press.offY = cy - press.y;
        press.fromFolder = this.folder ? this.folder.id : null;
        if (this.picked.has(press.item.id)) {
            const others = this._pickedItems(grid).filter(item => item !== press.item &&
                item.id !== press.item.id && (item.kind === 'app' || this._reorders()));
            press.items = [press.item, ...others];
            press.ids = press.items.map(item => item.id);
        }
        press.ghost = new St.Widget({width: this.metrics.icon, height: this.metrics.icon});
        press.ghost.add_actor(tile.createIcon());
        if (press.ids.length > 1) {
            const count = new St.Label({text: String(press.ids.length), style_class: 'cinnapad-count'});
            count.set_position(Math.round(this.metrics.icon * 0.78), -4);
            press.ghost.add_actor(count);
        }
        press.ghost.set_pivot_point(0.5, 0.5);
        this.root.add_actor(press.ghost);
        press.ghost.ease({scale_x: 1.12, scale_y: 1.12, opacity: 225,
                          duration: this.duration(120), mode: EASE_OUT_QUAD});
        tile.setPressed(false);
        this._hideDragged(grid, press.ids);
        this.grid.select(null);
    }

    _hideDragged(grid, ids) {
        ids.forEach(id => {
            const tile = grid.tiles.get(id);
            tile.hidden = true;
            tile.actor.remove_transition('opacity');
            tile.actor.opacity = 0;
        });
    }

    _showDragged(grid, ids) {
        ids.forEach(id => {
            const tile = grid.tiles.get(id);
            if (!tile)
                return; // it has moved into a folder
            tile.hidden = false;
            tile.actor.ease({opacity: 255, duration: this.duration(200), mode: EASE_OUT_QUAD});
        });
    }

    // Whether icons can be put in any order.
    _reorders() {
        return this.model.sort === 'manual';
    }

    _ghostPosition(cx, cy) {
        const half = this.metrics.icon / 2;
        return {translation_x: Math.round(cx - this.root.x - half),
                translation_y: Math.round(cy - this.root.y - half)};
    }

    _dragTo(x, y) {
        const press = this._press;
        press.ghost.set(this._ghostPosition(x + press.offX, y + press.offY));

        if (this.folder) {
            const r = this.folder.rect;
            if (x >= r.x1 && x <= r.x2 && y >= r.y1 && y <= r.y2) {
                if (this._reorders())
                    this._aimAt(press, this.folder.grid, x, y);
                return;
            }
            // pulled out: close the folder and carry on over the main grid
            this._cancelTimer(press.slotTimer);
            Object.assign(press, {tile: null, grid: this.grid, placed: false, slot: null, slotTimer: 0});
            this._closeFolder();
        }

        // when reordering, the sides of an icon mean "put it here"
        let target = this.grid.tileAt(x, y, this._reorders() ? 0.35 : 0.55);
        if (target && (press.ids.includes(target.item.id) || !press.items.some(item => item.kind === 'app')))
            target = null;
        this._hover(press, target);
        if (this._reorders()) {
            if (target)
                this._aimAt(press, null);
            else
                this._aimAt(press, this.grid, x, y);
        }

        const [gridX, gridY] = this.grid.stagePosition();
        const start = this.vertical ? gridY : gridX + EDGE;
        const end = this.vertical ? gridY + this.grid.height : gridX + this.grid.pageW - EDGE;
        const along = this.vertical ? y : x;
        const edge = along < start ? -1 : along > end ? 1 : 0;
        if (edge !== press.edge) {
            press.edge = edge;
            this._cancelTimer(press.edgeTimer);
            press.edgeTimer = edge ? this._after(this.vertical ? ROW_DELAY : EDGE_DELAY,
                () => this._turnPage(press)) : 0;
        }
    }

    // Plans to make room for the dragged icon at this point. Without a grid: nowhere.
    _aimAt(press, grid, x, y) {
        const slot = grid ? grid.slotAt(x, y, press.ids) : null;
        if (slot === press.slot)
            return;
        press.slot = slot;
        this._cancelTimer(press.slotTimer);
        press.slotTimer = slot === null ? 0
            : this._after(SLOT_DELAY, () => this._makeRoom(press, grid));
        press.slotGrid = grid;
    }

    _makeRoom(press, grid) {
        const {ids} = press;
        const items = grid.order.map(tile => tile.item).filter(other => !ids.includes(other.id));
        items.splice(press.slot, 0, ...press.items);
        grid.setItems(items, true);
        this._hideDragged(grid, ids); // invisible placeholders for the dragged icons
        Object.assign(press, {tile: grid.tiles.get(ids[0]), grid, placed: true, slot: null, slotTimer: 0});
    }

    // Forgets the room that was made.
    _restoreOrder() {
        const folder = this.folder && this.model.folder(this.folder.id);
        if (folder)
            this.folder.grid.setItems(this.model.folderItems(folder), true);
        else
            this.refresh(true);
    }

    // Folders accept a drop at once. Apps only do after a pause: the grid is so full that letting
    // go anywhere would otherwise make a folder, also when just taking an app out of one.
    _hover(press, tile) {
        if (press.hover === tile)
            return;
        press.hover = tile;
        this._cancelTimer(press.hoverTimer);
        press.hoverTimer = 0;
        const ready = !tile || tile.item.kind === 'folder';
        this._setTarget(press, ready ? tile : null);
        if (!ready) {
            press.hoverTimer = this._after(FOLDER_DELAY, () => {
                press.hoverTimer = 0;
                this._setTarget(press, tile);
            });
        }
    }

    _turnPage(press) {
        this._hover(press, null);
        this.grid.goTo(this.grid.page + press.edge, true);
        press.slot = null;
        press.edgeTimer = this._after(this.vertical ? ROW_DELAY : EDGE_DELAY + 300, () => this._turnPage(press));
    }

    _setTarget(press, tile) {
        if (press.target === tile || (!press.target && !tile))
            return;
        if (press.target)
            press.target.setDropTarget(false);
        press.target = tile;
        if (tile)
            tile.setDropTarget(true);
    }

    _drop(x, y) {
        this._dragTo(x, y);
        const {target, slotTimer, slotGrid} = this._press;
        if (slotTimer) {
            this._cancelTimer(slotTimer);
            this._makeRoom(this._press, slotGrid);
        }
        const press = this._endPress(true);
        const {item, ghost, ids} = press, others = ids.slice(1);
        const apps = press.items.filter(i => i.kind === 'app').map(i => i.id);
        this._clearPicked();

        if (target && target.item.kind === 'folder' && target.item.id !== press.fromFolder) {
            this._shrinkInto(ghost, target);
            apps.forEach(id => this.model.addToFolder(target.item.id, id));
            this.refresh(true);
            this._showDragged(this.grid, ids);
        } else if (target && target.item.kind === 'app') {
            this._shrinkInto(ghost, target);
            const folder = this.model.createFolder([target.item.id, ...apps]);
            this.refresh(true);
            this._showDragged(this.grid, ids);
            this._openNewFolder(folder);
        } else if (press.placed) {
            const {grid} = press, inFolder = this.folder ? this.folder.id : null;
            if (press.fromFolder && !inFolder)
                apps.forEach(id => this.model.removeFromFolder(id));
            this.model.setOrder(grid.order.map(tile => tile.item.id), inFolder);
            this.refresh(true);
            if (inFolder)
                this._setGridReactive(false);
            this._land(ghost, grid, grid.tiles.get(item.id));
            this._showDragged(grid, others);
        } else if (press.fromFolder && !this.folder && !target) {
            apps.forEach(id => this.model.removeFromFolder(id));
            this.refresh(true);
            const tile = this.grid.tiles.get(item.id);
            this.grid.reveal(tile, true);
            this._land(ghost, this.grid, tile);
        } else {
            this._returnGhost(press);
            this._showDragged(press.grid, others);
        }
    }

    // A folder sorts under its own name, so follow it to its place, then open it to name it.
    _openNewFolder(folder) {
        this.grid.reveal(this.grid.tiles.get(folder.id), true);
        this._after(this.duration(380), () => {
            if (this.isOpen && !this.searchText())
                this._openFolder(folder.id, true);
        });
    }

    _cancelDrag() {
        const press = this._endPress(true);
        if (press.placed) {
            this._restoreOrder();
            press.tile = press.grid.tiles.get(press.item.id); // gone if it came out of a folder
        }
        this._clearPicked();
        this._returnGhost(press);
        this._showDragged(press.grid, press.ids.slice(1));
    }

    _returnGhost({ghost, grid, tile, fromFolder}) {
        if (tile) {
            grid.reveal(tile, true);
            this._land(ghost, grid, tile);
        } else {
            this._shrinkInto(ghost, this.grid.tiles.get(fromFolder));
        }
    }

    // The dragged icon glides to its tile, which then takes over.
    _land(ghost, grid, tile) {
        tile.hidden = true;
        tile.actor.remove_transition('opacity');
        tile.actor.opacity = 0;
        ghost.ease({...this._ghostPosition(...grid.iconCenter(tile)),
                    scale_x: 1, scale_y: 1, opacity: 255,
                    duration: this.duration(280), mode: EASE_OUT_CUBIC,
                    onStopped: () => {
                        ghost.destroy();
                        tile.hidden = false;
                        if (grid.tiles.get(tile.item.id) === tile)
                            tile.actor.opacity = 255;
                    }});
    }

    _shrinkInto(ghost, tile) {
        const place = tile && this.grid.isShown(tile)
            ? this._ghostPosition(...this.grid.iconCenter(tile)) : {};
        ghost.ease({...place, scale_x: 0.25, scale_y: 0.25, opacity: 0,
                    duration: this.duration(240), mode: EASE_OUT_CUBIC,
                    onStopped: () => ghost.destroy()});
    }

    destroy() {
        this.close(true);
        this._showWindows(true); // it may still have been fading out, which would have shown them later
        this._unwatchKeys();
        this._timers.forEach(id => GLib.source_remove(id));
        this._timers.clear();
        Main.layoutManager.disconnect(this._monitorsId);
        this.wallpaper.destroy();
        this.folder = null;
        this.grid = null;
        this.search = null;
        this.root.destroy();
    }
};
