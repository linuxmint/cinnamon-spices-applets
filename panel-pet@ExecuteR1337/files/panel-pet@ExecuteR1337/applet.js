// Panel Pet: a still picture or a GIF in the panel, with optional idle animation, hover reactions and click reactions

const Applet = imports.ui.applet;
const Settings = imports.ui.settings;
const Main = imports.ui.main;
const Clutter = imports.gi.Clutter;
const Cogl = imports.gi.Cogl;
const GdkPixbuf = imports.gi.GdkPixbuf;
const Gio = imports.gi.Gio;
const GLib = imports.gi.GLib;
const St = imports.gi.St;
const Gettext = imports.gettext;

const UUID = "panel-pet@ExecuteR1337";
Gettext.bindtextdomain(UUID, GLib.get_home_dir() + "/.local/share/locale");
function _(text) {
    return Gettext.dgettext(UUID, text);
}

const MAX_FRAMES = 300;
const MIN_DELAY = 20;       // ms, fastest frame the applet will play
const STILL_DELAY = 600;    // ms a still click image stays up at 1x speed
const DEFAULT_TITLE = "Slime Chomski";

// Counts the frames of a GIF by walking its block structure. GdkPixbuf
// does not expose this, and without it we could not tell where the loop ends.
function gifFrameCount(path) {
    const [ok, data] = GLib.file_get_contents(path);
    if (!ok || data.length < 13 || String.fromCharCode(data[0], data[1], data[2]) !== "GIF")
        return 0;
    let p = 13;
    if (data[10] & 0x80)
        p += 3 * 2 ** ((data[10] & 7) + 1);     // global color table
    const skipSubBlocks = () => {
        while (p < data.length && data[p] !== 0)
            p += data[p] + 1;
        p++;
    };
    let count = 0;
    while (p < data.length) {
        const block = data[p++];
        if (block === 0x3B) {                       // trailer
            break;
        } else if (block === 0x21) {                // extension
            p++;
            skipSubBlocks();
        } else if (block === 0x2C) {                // image
            if (p + 9 > data.length)
                break;
            const flags = data[p + 8];
            p += 9;
            if (flags & 0x80)
                p += 3 * 2 ** ((flags & 7) + 1);  // local color table
            p++;                                    // LZW code size
            skipSubBlocks();
            count++;
        } else {
            break;                                  // corrupt file
        }
    }
    return count;
}

class PanelPetApplet extends Applet.Applet {
    constructor(metadata, orientation, panelHeight, instanceId) {
        super(orientation, panelHeight, instanceId);
        this.setAllowedLayout(Applet.AllowedLayout.BOTH);   // horizontal and vertical panels

        this._metadata = metadata;
        this._orientation = orientation;

        // Each slot is null or { frames: [{ image, delay }], width, height }
        this._slots = { idle: null, hover: null, click: null };
        this._mainIsBundled = true;
        this._loadedFor = null;     // panel size the frames were loaded for
        this._aspect = 1;
        this._size = [0, 0];

        this._mode = "idle";        // "idle" | "hover" | "click"
        this._frameIndex = 0;
        this._clickLoopsLeft = 0;
        this._timerId = 0;
        this._hovered = false;

        this._proc = null;
        this._procTimeoutId = 0;
        this._procTimedOut = false;
        this._procCancel = null;
        this._lastMessage = -1;

        this._pic = new Clutter.Actor({
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._pic.set_content_gravity(Clutter.ContentGravity.RESIZE_ASPECT);
        this.actor.add_child(this._pic);

        this._bindSettings(metadata.uuid, instanceId);

        this.actor.connect("enter-event", () => {
            this._onHover(true);
            return Clutter.EVENT_PROPAGATE;
        });
        this.actor.connect("leave-event", () => {
            this._onHover(false);
            return Clutter.EVENT_PROPAGATE;
        });
        this.actor.connect("style-changed", () => this._updateSize());

        this._updateFilter();
        this._updateTooltip();
        this._reloadAll();
    }

    _bindSettings(uuid, instanceId) {
        const s = this.settings = new Settings.AppletSettings(this, uuid, instanceId);

        // General
        s.bind("image", "image", () => this._reloadAll());
        s.bind("size-percent", "sizePercent", () => this._updateSize());
        s.bind("pixel-art", "pixelArt", () => this._updateFilter());
        s.bind("idle-animate", "idleAnimate", () => this._refreshMode());
        s.bind("idle-speed", "idleSpeed", () => this._schedule());

        // Hover
        s.bind("hover-tooltip", "hoverTooltip", () => this._updateTooltip());
        s.bind("tooltip-text", "tooltipText", () => this._updateTooltip());
        s.bind("hover-image-on", "hoverImageOn", () => this._reloadSlot("hover"));
        s.bind("hover-image", "hoverImage", () => this._reloadSlot("hover"));
        s.bind("hover-speed", "hoverSpeed", () => this._schedule());

        // Click
        s.bind("click-anim-on", "clickAnimOn", () => this._reloadSlot("click"));
        s.bind("click-image", "clickImage", () => this._reloadSlot("click"));
        s.bind("click-speed", "clickSpeed");
        s.bind("click-loops", "clickLoops");
        s.bind("click-message-on", "clickMessageOn");
        s.bind("message-title", "messageTitle");
        s.bind("messages", "messages");
        s.bind("click-command-on", "clickCommandOn");
        s.bind("command", "command");
        s.bind("command-timeout", "commandTimeout");
        s.bind("command-output-on", "commandOutputOn");
        s.bind("command-title", "commandTitle");
        s.bind("command-lines", "commandLines");
        s.bind("command-template", "commandTemplate");
    }

    // ---------- image loading ----------

    _pathFromSetting(value) {
        if (!value || value.trim() === "")
            return null;
        value = value.trim().replace(/^~(?=\/|$)/, GLib.get_home_dir());
        return Gio.File.new_for_commandline_arg(value).get_path();   // plain path or file:// URI
    }

    _bundled(name) {
        return `${this._metadata.path}/frames/${name}.gif`;
    }

    // Same file on disk, even when reached through a symlink.
    _sameFile(a, b) {
        try {
            const id = p => Gio.File.new_for_path(p).query_info("id::file", Gio.FileQueryInfoFlags.NONE, null)
                .get_attribute_string("id::file");
            return id(a) === id(b);
        } catch (e) {
            return false;
        }
    }

    // bytes can be passed in when the caller already read them, to avoid a second copy.
    _toImage(pixbuf, bytes = pixbuf.read_pixel_bytes()) {
        const image = new Clutter.Image();
        image.set_bytes(
            bytes,
            pixbuf.get_has_alpha() ? Cogl.PixelFormat.RGBA_8888 : Cogl.PixelFormat.RGB_888,
            pixbuf.get_width(),
            pixbuf.get_height(),
            pixbuf.get_rowstride()
        );
        return image;
    }

    // Downscale to panel size. Smaller images stay as they are and the GPU
    // scales them up, which is free and keeps pixel art sharp.
    _fit(pixbuf, scale) {
        if (scale >= 1)
            return pixbuf;
        const w = Math.max(1, Math.round(pixbuf.get_width() * scale));
        const h = Math.max(1, Math.round(pixbuf.get_height() * scale));
        return pixbuf.scale_simple(w, h, GdkPixbuf.InterpType.BILINEAR);
    }

    // Loads a still picture (one frame) or a GIF (all frames with their timing).
    _loadImage(path) {
        try {
            const { limit, vertical } = this._loadedFor;

            if (/\.svgz?$/i.test(path)) {   // vectors are rendered right at panel size
                const pb = vertical
                    ? GdkPixbuf.Pixbuf.new_from_file_at_scale(path, limit, -1, true)
                    : GdkPixbuf.Pixbuf.new_from_file_at_scale(path, -1, limit, true);
                return {
                    frames: [{ image: this._toImage(pb), delay: STILL_DELAY }],
                    width: pb.get_width(), height: pb.get_height(),
                };
            }

            const anim = GdkPixbuf.PixbufAnimation.new_from_file(path);
            const width = anim.get_width();
            const height = anim.get_height();
            const scale = Math.min(1, limit / (vertical ? width : height));

            const frames = anim.is_static_image()
                ? [{ image: this._toImage(this._fit(anim.get_static_image(), scale)), delay: STILL_DELAY }]
                : this._gifFrames(path, anim, scale);
            return { frames, width, height };
        } catch (e) {
            global.logError(`[Panel Pet] cannot load ${path}: ${e.message}`);
            return null;
        }
    }

    _gifFrames(path, anim, scale) {
        const still = () => [{ image: this._toImage(this._fit(anim.get_static_image(), scale)), delay: STILL_DELAY }];
        let count = gifFrameCount(path);
        if (count < 2)
            return still();
        if (count > MAX_FRAMES) {
            global.logWarning(`[Panel Pet] ${path} has ${count} frames, using the first ${MAX_FRAMES}`);
            count = MAX_FRAMES;
        }

        try {
            // Step through the animation on a virtual clock starting at 0.
            const time = new GLib.TimeVal({ tv_sec: 0, tv_usec: 0 });
            const iter = anim.get_iter(time);
            const frames = [];
            let elapsed = 0;
            let prevBytes = null;

            for (let i = 0; i < count; i++) {
                const rawDelay = iter.get_delay_time();   // -1 = show forever
                const delay = rawDelay < 0 ? 1000 : Math.max(MIN_DELAY, rawDelay);
                const pixbuf = this._fit(iter.get_pixbuf(), scale);
                const bytes = pixbuf.read_pixel_bytes();

                // An identical frame just extends the previous one: less memory, fewer wake-ups.
                if (prevBytes && bytes.equal(prevBytes)) {
                    frames[frames.length - 1].delay += delay;
                } else {
                    frames.push({ image: this._toImage(pixbuf, bytes), delay });
                    prevBytes = bytes;
                }

                if (rawDelay < 0)
                    break;
                elapsed += rawDelay;
                time.tv_sec = Math.floor(elapsed / 1000);
                time.tv_usec = (elapsed % 1000) * 1000;
                iter.advance(time);
            }
            return frames;
        } catch (e) {
            global.logError(`[Panel Pet] cannot animate ${path}, showing it still: ${e.message}`);
            return still();
        }
    }

    // Loads one slot. Hover and click images are only loaded while their feature
    // is on; the bundled ones are only used together with the bundled pet.
    _loadSlot(name) {
        let slot = null;
        if (name === "idle") {
            const user = this._pathFromSetting(this.image);
            if (user && !this._sameFile(user, this._bundled("idle")))   // picking the slime's own file = the slime
                slot = this._loadImage(user);
            this._mainIsBundled = !slot;
            if (!slot)
                slot = this._loadImage(this._bundled("idle"));
        } else {
            const on = name === "hover" ? this.hoverImageOn : this.clickAnimOn;
            if (on) {
                const user = this._pathFromSetting(name === "hover" ? this.hoverImage : this.clickImage);
                if (user)
                    slot = this._loadImage(user);
                if (!slot && this._mainIsBundled)
                    slot = this._loadImage(this._bundled(name));
            }
        }
        this._slots[name] = slot;
    }

    _reloadAll() {
        this._stopTimer();
        this._loadedFor = { limit: this._availableThickness(), vertical: this._isVertical() };
        this._loadSlot("idle");
        this._loadSlot("hover");
        this._loadSlot("click");

        const idle = this._slots.idle;
        this._aspect = idle ? idle.width / idle.height : 1;
        this._updateSize();
        this._publishFlags();
        this._setMode(this._restingMode());
    }

    _reloadSlot(name) {
        if (!this._loadedFor)
            return;
        this._loadSlot(name);
        this._publishFlags();
        this._setMode(this._restingMode());
    }

    // Hidden settings that tell the Configure window whether the loaded images
    // are animated, so it can hide speed options that would do nothing.
    _publishFlags() {
        const animated = slot => !!(slot && slot.frames.length > 1);
        this._setFlag("image-animated", animated(this._slots.idle));
        this._setFlag("hover-animated", animated(this._slots.hover));
    }

    _setFlag(key, value) {
        try {
            if (this.settings.getValue(key) !== value)
                this.settings.setValue(key, value);
        } catch (e) {
            global.logError(`[Panel Pet] cannot update ${key}: ${e.message}`);
        }
    }

    // Reload only when the panel got thicker or turned, since frames may have been
    // downscaled for the old size. A thinner panel just scales them down.
    _onPanelGeometryChanged() {
        const lf = this._loadedFor;
        if (!lf || lf.vertical !== this._isVertical() || this._availableThickness() > lf.limit)
            this._reloadAll();
        else
            this._updateSize();
    }

    // ---------- size and look ----------

    _isVertical() {
        return this._orientation === St.Side.LEFT || this._orientation === St.Side.RIGHT;
    }

    _availableThickness() {
        let t = this._panelHeight || 24;
        const node = this.actor.peek_theme_node();   // null until styled
        if (node) {
            t -= this._isVertical()
                ? node.get_horizontal_padding() + node.get_border_width(St.Side.LEFT) + node.get_border_width(St.Side.RIGHT)
                : node.get_vertical_padding() + node.get_border_width(St.Side.TOP) + node.get_border_width(St.Side.BOTTOM);
        }
        return Math.max(8, Math.floor(t));
    }

    _updateSize() {
        const thickness = this._availableThickness();
        const pct = Math.max(20, Math.min(100, this.sizePercent || 100)) / 100;
        let w, h;
        if (this._isVertical()) {
            w = Math.max(8, Math.round(thickness * pct));
            h = Math.max(8, Math.round(w / this._aspect));
        } else {
            h = Math.max(8, Math.round(thickness * pct));
            w = Math.max(8, Math.round(h * this._aspect));
        }
        if (w === this._size[0] && h === this._size[1])
            return;
        this._size = [w, h];
        this._pic.set_size(w, h);
    }

    _updateFilter() {
        const f = this.pixelArt ? Clutter.ScalingFilter.NEAREST : Clutter.ScalingFilter.TRILINEAR;
        this._pic.set_content_scaling_filters(f, f);
    }

    _updateTooltip() {
        const text = (this.tooltipText || "").trim();
        const show = this.hoverTooltip && text !== "";
        this.set_applet_tooltip(show ? text : "");
        if (this._applet_tooltip)
            this._applet_tooltip.preventShow = !show;
    }

    // ---------- reset buttons (called by the Configure window) ----------

    resetImage() {
        this.settings.setValue("image", "");
        this._reloadAll();
    }

    resetHoverImage() {
        this.settings.setValue("hover-image", "");
        this._reloadSlot("hover");
    }

    resetClickImage() {
        this.settings.setValue("click-image", "");
        this._reloadSlot("click");
    }

    // ---------- playback ----------

    _frames() {
        const slot = this._slots[this._mode] || this._slots.idle;
        return slot ? slot.frames : [];
    }

    _speed() {
        const v = this._mode === "idle" ? this.idleSpeed
            : this._mode === "hover" ? this.hoverSpeed
            : this.clickSpeed;
        return Math.max(0.1, Math.min(10, v || 1));
    }

    _isAnimating() {
        const n = this._frames().length;
        if (this._mode === "click")
            return n > 0;                    // even a still click image must time out
        if (this._mode === "idle" && !this.idleAnimate)
            return false;                    // GIF frozen on its first frame, no timer
        return n > 1;
    }

    _restingMode() {
        return this._hovered && this.hoverImageOn && this._slots.hover ? "hover" : "idle";
    }

    _setMode(mode) {
        this._mode = mode;
        this._frameIndex = 0;
        this._showFrame();
        this._schedule();
    }

    // After the idle switch changes: restart from the first frame, without cutting a click short.
    _refreshMode() {
        if (this._mode === "click")
            return;
        this._setMode(this._restingMode());
    }

    _showFrame() {
        const frames = this._frames();
        const image = frames.length ? frames[this._frameIndex % frames.length].image : null;
        if (this._pic.get_content() !== image)
            this._pic.set_content(image);
    }

    _stopTimer() {
        if (this._timerId) {
            GLib.source_remove(this._timerId);
            this._timerId = 0;
        }
    }

    // One timer per frame, so each frame can have its own delay (as GIFs do).
    _schedule() {
        this._stopTimer();
        if (!this._isAnimating())
            return;
        const frame = this._frames()[this._frameIndex];
        const delay = Math.max(MIN_DELAY, Math.round(frame.delay / this._speed()));
        this._timerId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, delay, () => {
            this._timerId = 0;
            this._advance();
            return GLib.SOURCE_REMOVE;
        });
    }

    _advance() {
        this._frameIndex++;
        if (this._frameIndex >= this._frames().length) {
            if (this._mode === "click" && --this._clickLoopsLeft <= 0) {
                this._setMode(this._restingMode());
                return;
            }
            this._frameIndex = 0;
        }
        this._showFrame();
        this._schedule();
    }

    // ---------- hover ----------

    _onHover(state) {
        this._hovered = state;
        if (this._mode === "click")
            return;   // let the click reaction finish
        const mode = this._restingMode();
        if (mode !== this._mode)
            this._setMode(mode);
    }

    // ---------- click ----------

    on_applet_clicked(event) {
        if (this.clickAnimOn && this._slots.click) {
            this._clickLoopsLeft = Math.max(1, this.clickLoops || 1);
            this._setMode("click");
        }
        if (this.clickMessageOn)
            this._showMessage();
        if (this.clickCommandOn)
            this._runCommand();
    }

    _showMessage() {
        const list = (Array.isArray(this.messages) ? this.messages : [])
            .map(m => (m && m.text ? String(m.text).trim() : ""))
            .filter(Boolean);
        if (!list.length)
            return;
        let i = Math.floor(Math.random() * list.length);
        if (list.length > 1 && i === this._lastMessage)
            i = (i + 1) % list.length;           // never the same message twice in a row
        this._lastMessage = i;
        Main.notify(this.messageTitle || DEFAULT_TITLE, list[i]);
    }

    // Runs in the background so a slow command never freezes the panel.
    _runCommand() {
        const cmd = (this.command || "").trim();
        if (!cmd)
            return;
        const wantOutput = this.commandOutputOn;
        if (this._proc) {
            if (wantOutput)
                Main.notify(this.commandTitle || DEFAULT_TITLE, _("Still busy with the last command."));
            return;
        }

        const flags = wantOutput
            ? Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_MERGE
            : Gio.SubprocessFlags.STDOUT_SILENCE | Gio.SubprocessFlags.STDERR_SILENCE;
        // setsid puts the command in its own process group, so a timeout can
        // stop it together with everything it started.
        let proc;
        try {
            proc = Gio.Subprocess.new(["setsid", "/bin/sh", "-c", cmd], flags);
        } catch (e) {
            global.logError(`[Panel Pet] cannot start command: ${e.message}`);
            return;
        }
        this._proc = proc;
        this._procTimedOut = false;
        this._procCancel = new Gio.Cancellable();

        const timeout = Math.max(1, this.commandTimeout || 30);
        this._procTimeoutId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, timeout, () => {
            this._procTimeoutId = 0;
            this._procTimedOut = true;
            this._killCommand();
            return GLib.SOURCE_REMOVE;
        });

        if (wantOutput) {
            proc.communicate_utf8_async(null, this._procCancel, (p, res) => {
                let out = "";
                try {
                    [, out] = p.communicate_utf8_finish(res);
                } catch (e) {
                    if (!this._procTimedOut)
                        out = _("(could not read output: %s)").format(e.message);
                }
                this._finishCommand(p, out, true);
            });
        } else {
            proc.wait_async(this._procCancel, (p, res) => {
                try {
                    p.wait_finish(res);
                } catch (e) { /* cancelled */ }
                this._finishCommand(p, "", false);
            });
        }
    }

    // Stops the command's whole process group and stops waiting for it.
    _killCommand() {
        const proc = this._proc;
        if (!proc)
            return;
        const pid = proc.get_identifier();
        if (pid) {
            try {
                Gio.Subprocess.new(["kill", "-TERM", "--", `-${pid}`],
                    Gio.SubprocessFlags.STDOUT_SILENCE | Gio.SubprocessFlags.STDERR_SILENCE);
            } catch (e) { /* already gone */ }
        }
        proc.force_exit();
        if (this._procCancel)
            this._procCancel.cancel();
    }

    // Forgets the running command and its timeout.
    _clearCommand() {
        this._proc = null;
        this._procCancel = null;
        if (this._procTimeoutId) {
            GLib.source_remove(this._procTimeoutId);
            this._procTimeoutId = 0;
        }
    }

    _finishCommand(proc, out, wantOutput) {
        if (this._proc !== proc)
            return;                       // applet was removed meanwhile
        this._clearCommand();
        if (!wantOutput)
            return;

        const code = this._procTimedOut ? "timeout"
            : proc.get_if_exited() ? String(proc.get_exit_status())
            : "killed";
        const n = this.commandLines || 1;
        const tail = (out || "").replace(/\s+$/, "").split("\n").slice(-n).join("\n") || _("(no output)");
        const body = (this.commandTemplate || "{output}")
            .replace(/\\n/g, "\n")
            .replace(/\{output\}/g, () => tail)
            .replace(/\{code\}/g, () => code);
        Main.notify(this.commandTitle || DEFAULT_TITLE, body);
    }

    // ---------- panel events ----------

    on_panel_height_changed() {
        this._onPanelGeometryChanged();
    }

    on_orientation_changed(orientation) {
        this._orientation = orientation;
        this._onPanelGeometryChanged();
    }

    on_applet_removed_from_panel() {
        this._stopTimer();
        this._killCommand();
        this._clearCommand();
        this.settings.finalize();
        this._slots = { idle: null, hover: null, click: null };
        this._pic.set_content(null);
    }
}

function main(metadata, orientation, panelHeight, instanceId) {
    return new PanelPetApplet(metadata, orientation, panelHeight, instanceId);
}
