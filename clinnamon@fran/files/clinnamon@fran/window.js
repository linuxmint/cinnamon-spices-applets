/*
 * Clinnamon — detached windows.
 *
 * A detached window is a floating, draggable panel (Cinnamon "chrome", kept
 * above normal windows) showing either the usage view or a chat. Any number
 * can be open; each has its own size, position and, for chats, its own
 * conversation and model. Their layout is saved in the "windows" setting and
 * restored when Cinnamon starts.
 */

const Main = imports.ui.main;
const St = imports.gi.St;
const Clutter = imports.gi.Clutter;
const GLib = imports.gi.GLib;
const Cinnamon = imports.gi.Cinnamon;
const Meta = imports.gi.Meta;
const DND = imports.ui.dnd;

const EDGE = 7;            // px of the border that resizes the window
const MIN_W = 340, MIN_CHAT_H = 160;
const CURSORS = {
    n: "RESIZE_TOP", s: "RESIZE_BOTTOM", e: "RESIZE_RIGHT", w: "RESIZE_LEFT",
    ne: "RESIZE_TOP_RIGHT", nw: "RESIZE_TOP_LEFT", se: "RESIZE_BOTTOM_RIGHT", sw: "RESIZE_BOTTOM_LEFT",
};
// The applet's own files: the way of Cinnamon 6.8, or the older one that 6.6 still needs.
const Extension = imports.ui.extension;
const Me = Extension.getCurrentExtension ? Extension.getCurrentExtension().imports : null;
const local = name => (Me ? Me[name] : require("./" + name + ".js")).exports_;
const U = local("util");
const { _, label } = U;
const Usage = local("usage");
const Chat = local("chat");

let _nextId = 1;

class FloatingWindow {
    /* state: { kind: "usage"|"chat", x, y, size, w, h, model, prompt, theme, view } */
    constructor(applet, state) {
        this._applet = applet;
        this.id = _nextId++;
        this.kind = state.kind === "chat" ? "chat" : "usage";
        this._size = typeof state.size === "number" ? state.size : 0;
        this._theme = U.THEMES[state.theme] ? state.theme : null;   // null: follows the popup
        let d = U.sizeFor(this._size);
        this._w = typeof state.w === "number" ? state.w : d.width;
        this._h = typeof state.h === "number" ? state.h : d.chatHeight;
        this._cursor = null;
        this._op = null;
        this._kbGrab = false;
        this._signals = [];

        this.actor = new St.BoxLayout({ vertical: true, style_class: "cu-root cu-window", reactive: true });
        U.applyThemeClass(this.actor, this.themeKey());

        // title bar = drag handle
        let title = new St.BoxLayout({ style_class: "cu-titlebar", reactive: true });
        title.add_child(new St.Icon({ icon_name: this.kind === "chat" ? "user-available-symbolic" : "utilities-system-monitor-symbolic",
                                      style_class: "cu-title-icon", y_align: Clutter.ActorAlign.CENTER }));
        this._titleLabel = label("", "cu-window-title");
        this._titleLabel.y_align = Clutter.ActorAlign.CENTER;
        title.add_child(this._titleLabel);
        title.add_child(new St.Widget({ x_expand: true }));
        if (this.kind === "usage")
            title.add_child(U.iconButton("view-refresh-symbolic", _("Update the usage percentages now (otherwise automatic every few minutes)"), () => applet._refresh()));
        title.add_child(U.iconButton("window-close-symbolic", _("Close this window"), () => applet._closeWindow(this)));
        title.connect("button-press-event", (a, e) => this._startDrag(e));
        this.actor.add_child(title);

        if (this.kind === "chat" && state.view) {
            // a conversation moved out of the popup: keep it as it is
            this.view = state.view;
            let p = this.view.actor.get_parent();
            if (p) p.remove_child(this.view.actor);
            this.view.actor.visible = true;
            this.view.setOptions({
                isVisible: () => true,
                isWatched: () => this._kbGrab,   // open, but maybe not looked at
                onEntryPress: entry => this._grabKeyboard(entry),
                onModelChanged: () => applet._saveWindows(),
                onPromptChanged: () => applet._saveWindows(),
                onCwdChanged: () => applet._saveWindows(),
            });
        } else if (this.kind === "chat") {
            this.view = new Chat.ChatView(applet, {
                model: state.model || "",
                prompt: state.prompt,
                cwd: state.cwd || null,
                isVisible: () => true,
                isWatched: () => this._kbGrab,   // open, but maybe not looked at
                onEntryPress: entry => this._grabKeyboard(entry),
                onModelChanged: () => applet._saveWindows(),
                onPromptChanged: () => applet._saveWindows(),
                onCwdChanged: () => applet._saveWindows(),
            });
        } else {
            this.view = new Usage.UsageView(applet, () => this.themeKey());
        }
        this.actor.add_child(this.view.actor);

        this.controls = new U.WindowControls(null, null, null, this.themeKey(), key => this.setOwnTheme(key),
                                             () => applet.configureApplet());
        this.actor.add_child(this.controls.panel);
        this.actor.add_child(this.controls.actor);

        this.updateTitle();
        this._applyGeometry();

        // file drops: Cinnamon's XDND handler calls handleDragOver() on our delegate
        if (this.kind === "chat") {
            this.actor._delegate = this;
            this._dropId = "win-" + this.id;
            applet._drop.register(this._dropId, {
                enter: () => this._dropEntered(),
                leave: () => this._dropEnd(),
                files: m => { this._dropEnd(); this.view.addFiles(m.uris); this.raise(); },
            });
        }

        Main.layoutManager.addChrome(this.actor, { visibleInFullscreen: false, affectsStruts: false });
        U.setDirection(this.actor);   // after: being added gives it the desktop's direction
        this._place(state.x, state.y);

        // give the keyboard back to other windows as soon as focus leaves us
        this._signals.push([global.stage, global.stage.connect("notify::key-focus", () => this._checkFocus())]);
        this._signals.push([global.display, global.display.connect("notify::focus-window", () => this._releaseKeyboard())]);
        // bring to front on any click inside the window
        this.actor.connect("captured-event", (a, e) => {
            let t = e.type();
            if (this._op) return Clutter.EVENT_PROPAGATE;
            if (t === Clutter.EventType.MOTION) { this._setCursor(this._edgeAt(e)); return Clutter.EVENT_PROPAGATE; }
            if (t === Clutter.EventType.LEAVE) {
                let [x, y] = e.get_coords();
                if (!this._inside(x, y)) this._setCursor(null);
                return Clutter.EVENT_PROPAGATE;
            }
            if (t === Clutter.EventType.BUTTON_PRESS) {
                this.raise();
                if (this.kind === "chat") this.view.acknowledge();
                let edge = this._edgeAt(e);
                if (edge && e.get_button() === 1) { this._beginOp(e, edge); return Clutter.EVENT_STOP; }
                let src = e.get_source();
                let entry = this.kind === "chat" && src ? this.view.entryAt(src) : null;
                if (entry) this._grabKeyboard(entry);
            }
            return Clutter.EVENT_PROPAGATE;
        });
        this.actor.connect("key-press-event", (a, e) => {
            if (e.get_key_symbol() === Clutter.KEY_Escape) { this._releaseKeyboard(); return Clutter.EVENT_STOP; }
            return Clutter.EVENT_PROPAGATE;
        });
    }

    get state() {
        return { kind: this.kind, x: Math.round(this.actor.x), y: Math.round(this.actor.y), size: this._size,
                 w: this._w, h: this.kind === "chat" ? this._h : undefined,
                 model: this.kind === "chat" ? this.view.model : undefined,
                 prompt: this.kind === "chat" ? this.view.prompt : undefined,
                 cwd: this.kind === "chat" ? this.view.cwd || undefined : undefined,
                 theme: this._theme || undefined };
    }

    raise() {
        let p = this.actor.get_parent();
        if (p) p.set_child_above_sibling(this.actor, null);
    }

    updateTitle() {
        let plan = this._applet._planName();
        this._titleLabel.text = this.kind === "chat" ? _("Claude Code chat") : (plan ? _("Clinnamon") + " · " + plan : _("Clinnamon"));
    }

    /* Each window has its own theme once one is picked in it; until then it
       follows the popup's (the applet setting). */
    themeKey() {
        return this._theme || this._applet.theme;
    }

    setOwnTheme(key) {
        this._theme = U.THEMES[key] ? key : null;
        this._applet._saveWindows();
        this.setTheme(key);
    }

    /* the popup's theme changed: only windows without a theme of their own follow */
    followTheme(key) {
        if (!this._theme) this.setTheme(key);
    }

    setTheme(key) {
        U.applyThemeClass(this.actor, key);
        this.controls.setTheme(key);
        if (this.kind === "usage") this.view.render();
    }

    render() {
        if (this.kind === "usage") this.view.render();
        this.updateTitle();
    }

    updateContext() {
        if (this.kind === "chat") this.view.updateContext();
    }

    _applyGeometry() {
        if (this.kind === "chat") this.view.setSize(this._w, this._h);
        else this.view.setWidth(this._w);
    }

    _place(x, y) {
        let mon = Main.layoutManager.primaryMonitor;
        if (typeof x !== "number" || typeof y !== "number") {
            // cascade new windows from the top-right corner
            let n = this._applet._windows.length;
            let w = this._w;
            x = mon.x + mon.width - w - 40 - (n % 8) * 40;
            y = mon.y + 60 + (n % 8) * 40;
        }
        this.actor.set_position(Math.round(x), Math.round(y));
        GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => { this._keepOnScreen(); return GLib.SOURCE_REMOVE; });
    }

    _keepOnScreen() {
        if (!this.actor || !this.actor.get_parent()) return;
        let [w, h] = this.actor.get_size();
        let mons = Main.layoutManager.monitors;
        let cx = this.actor.x + Math.min(w, 80), cy = this.actor.y + 10;
        let mon = mons.find(m => cx >= m.x && cx < m.x + m.width && cy >= m.y && cy < m.y + m.height) || Main.layoutManager.primaryMonitor;
        let x = Math.max(mon.x, Math.min(this.actor.x, mon.x + mon.width - w));
        let y = Math.max(mon.y, Math.min(this.actor.y, mon.y + mon.height - h));
        if (x !== this.actor.x || y !== this.actor.y) this.actor.set_position(Math.round(x), Math.round(y));
    }

    /* ------------------------------------------------------------ drag */

    _startDrag(event) {
        if (event.get_button() !== 1 || this._op) return Clutter.EVENT_PROPAGATE;
        if (this._edgeAt(event)) return Clutter.EVENT_PROPAGATE;   // the border resizes
        this._beginOp(event, "move");
        return Clutter.EVENT_STOP;
    }

    _inside(x, y) {
        let [ax, ay] = this.actor.get_transformed_position();
        return x >= ax && y >= ay && x < ax + this.actor.width && y < ay + this.actor.height;
    }

    /* Which border is under the pointer: "n", "se", ... or null. */
    _edgeAt(event) {
        let [x, y] = event.get_coords();
        let [ax, ay] = this.actor.get_transformed_position();
        let rx = x - ax, ry = y - ay, w = this.actor.width, h = this.actor.height;
        if (rx < 0 || ry < 0 || rx >= w || ry >= h) return null;
        let c = EDGE * 2;   // corners are easier to catch
        let v = ry < EDGE ? "n" : ry >= h - EDGE ? "s" : "";
        let hz = rx < EDGE ? "w" : rx >= w - EDGE ? "e" : "";
        if (v && !hz) hz = rx < c ? "w" : rx >= w - c ? "e" : "";
        if (hz && !v) v = ry < c ? "n" : ry >= h - c ? "s" : "";
        let edge = v + hz;
        if (this.kind === "usage") edge = edge.replace(/[ns]/, "");   // its height follows its content
        return edge || null;
    }

    _setCursor(edge) {
        if (edge === this._cursor) return;
        this._cursor = edge;
        if (edge) global.set_cursor(Cinnamon.Cursor[CURSORS[edge]]);
        else global.unset_cursor();
    }

    /* Move or resize. While it lasts the window holds a modal grab, so it keeps
       receiving the pointer even when it moves faster than the window. */
    _beginOp(event, what) {
        this._releaseKeyboard();
        if (!Main.pushModal(this.actor)) return;
        let [sx, sy] = event.get_coords();
        let x0 = this.actor.x, y0 = this.actor.y, w0 = this._w, h0 = this._h;
        let extraW = this.actor.width - w0;          // window frame around the view
        this._op = what;
        if (what === "move") { global.set_cursor(Cinnamon.Cursor.DND_MOVE); this.actor.opacity = 235; }
        else {
            this._setCursor(what);
            // St redraws a blurred box-shadow in software at every size change
            // (6 fps instead of 27 here): drop it while resizing.
            this.actor.add_style_class_name("cu-resizing");
        }
        let mon = Main.layoutManager.primaryMonitor;

        let id = global.stage.connect("captured-event", (a, e) => {
            let t = e.type();
            if (t === Clutter.EventType.MOTION) {
                let [x, y] = e.get_coords();
                let dx = Math.round(x - sx), dy = Math.round(y - sy);
                if (what === "move") {
                    this.actor.set_position(x0 + dx, y0 + dy);
                } else {
                    let nx = x0, ny = y0, nw = w0, nh = h0;
                    let maxW = mon.width - extraW, maxH = mon.height - 200;
                    if (what.includes("e")) nw = w0 + dx;
                    if (what.includes("w")) nw = w0 - dx;
                    if (what.includes("s")) nh = h0 + dy;
                    if (what.includes("n")) nh = h0 - dy;
                    nw = Math.max(MIN_W, Math.min(maxW, nw));
                    nh = Math.max(MIN_CHAT_H, Math.min(maxH, nh));
                    if (what.includes("w")) nx = x0 + (w0 - nw);
                    if (what.includes("n")) ny = y0 + (h0 - nh);
                    this._w = nw; this._h = nh;
                    this._pending = [nx, ny];
                    if (!this._later) this._later = Meta.later_add(Meta.LaterType.BEFORE_REDRAW, () => {
                        this._later = 0;
                        this._applyGeometry();
                        this.actor.set_position(this._pending[0], this._pending[1]);
                        return false;
                    });
                }
                return Clutter.EVENT_STOP;
            }
            if (t === Clutter.EventType.BUTTON_RELEASE || (t === Clutter.EventType.KEY_PRESS && e.get_key_symbol() === Clutter.KEY_Escape)) {
                global.stage.disconnect(id);
                Main.popModal(this.actor);
                this._op = null;
                this.actor.opacity = 255;
                this.actor.remove_style_class_name("cu-resizing");
                this._cursor = null;
                global.unset_cursor();
                this._keepOnScreen();
                this._applet._saveWindows();
                return Clutter.EVENT_STOP;
            }
            return Clutter.EVENT_STOP;
        });
        this._opSignal = id;
    }

    /* ------------------------------------------------------------ file drops
       A file dragged from the file manager over this window: an invisible
       helper window takes our place in the input region to receive the drop. */

    handleDragOver(source, actor, x, y, time) {
        if (this.kind !== "chat" || source !== Main.xdndHandler) return DND.DragMotionResult.CONTINUE;
        if (!this._dropActive) {
            this._dropActive = true;
            this.actor.add_style_class_name("cu-drop-target");
            this.view._entry.hint_text = _("Drop to attach");
            let [ax, ay] = this.actor.get_transformed_position();
            Main.layoutManager._chrome.modifyActorParams(this.actor, { affectsInputRegion: false });
            this._applet._drop.show(this._dropId, ax, ay, this.actor.width, this.actor.height);
            // if the helper never sees the drag (it went elsewhere), give up
            this._dropTimer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 1500, () => { this._dropTimer = 0; this._dropEnd(); return GLib.SOURCE_REMOVE; });
        }
        return DND.DragMotionResult.COPY_DROP;
    }

    _dropEntered() {
        if (this._dropTimer) { GLib.source_remove(this._dropTimer); this._dropTimer = 0; }
    }

    _dropEnd() {
        if (this._dropTimer) { GLib.source_remove(this._dropTimer); this._dropTimer = 0; }
        if (!this._dropActive) return;
        this._dropActive = false;
        this._applet._drop.hide(this._dropId);
        try { Main.layoutManager._chrome.modifyActorParams(this.actor, { affectsInputRegion: true }); } catch (e) { }
        this.actor.remove_style_class_name("cu-drop-target");
        this.view._entry.hint_text = this.view._attachments.length ? _("Add a message, or send the attachments…") : _("Ask Claude Code…");
    }

    /* ------------------------------------------------------------ keyboard
       Chrome actors do not receive key events until Cinnamon's stage takes
       the X keyboard focus: do that only while the chat entry is being used. */

    _grabKeyboard(entry) {
        if (!this._kbGrab) {
            global.stage_input_mode = Cinnamon.StageInputMode.FOCUSED;
            this._kbGrab = true;
        }
        entry.grab_key_focus();
    }

    _checkFocus() {
        if (!this._kbGrab) return;
        let f = global.stage.key_focus;
        if (!f || !this.actor.contains(f)) this._releaseKeyboard();
    }

    _releaseKeyboard() {
        if (!this._kbGrab) return;
        this._kbGrab = false;
        if (global.stage_input_mode === Cinnamon.StageInputMode.FOCUSED)
            global.stage_input_mode = Cinnamon.StageInputMode.NORMAL;
        let f = global.stage.key_focus;
        if (f && this.actor.contains(f)) global.stage.set_key_focus(null);
    }

    destroy() {
        if (this._dropId) { this._dropEnd(); this._applet._drop.unregister(this._dropId); }
        if (this._later) { Meta.later_remove(this._later); this._later = 0; }
        if (this._op) {
            global.stage.disconnect(this._opSignal);
            Main.popModal(this.actor);
            this._op = null;
        }
        if (this._cursor) global.unset_cursor();
        this._releaseKeyboard();
        for (let [obj, id] of this._signals) { try { obj.disconnect(id); } catch (e) { } }
        this._signals = [];
        if (this.view.destroy) this.view.destroy();
        Main.layoutManager.removeChrome(this.actor);
        this.actor.destroy();
    }
}

var exports_ = { FloatingWindow };
