// A blurred and darkened copy of the wallpaper. It is blurred once, at a small size, and then stretched by the
// graphics card, so showing it costs nothing while the grid is animating.
const Gio = imports.gi.Gio;
const GLib = imports.gi.GLib;
const GdkPixbuf = imports.gi.GdkPixbuf;
const Clutter = imports.gi.Clutter;
const Cogl = imports.gi.Cogl;
const Meta = imports.gi.Meta;
const Main = imports.ui.main;

const FULL_BLUR = 30; // the strength at which a picture 320 pixels wide is blurred by 7 pixels

const HELPER = `${imports.ui.appletManager.appletMeta['cinnapad@m-badawi'].path}/image.py`;
const HELPER_SECONDS = 20;

// Runs image.py, which decodes and encodes pictures outside Cinnamon: the library for that can hang for good,
// and here it would freeze the whole desktop. callback(bytes, error); stopped when cancelled or after a while.
function runHelper(args, input, cancel, callback) {
    let proc;
    try {
        proc = Gio.Subprocess.new(['python3', '-I', HELPER, ...args], Gio.SubprocessFlags.STDOUT_PIPE |
            Gio.SubprocessFlags.STDERR_PIPE | (input ? Gio.SubprocessFlags.STDIN_PIPE : 0));
    } catch (e) {
        callback(null, e);
        return;
    }
    let late = false, done = false;
    // looks every 100 ms whether it was cancelled
    let left = HELPER_SECONDS * 10;
    GLib.timeout_add(GLib.PRIORITY_DEFAULT, 100, () => {
        if (done)
            return GLib.SOURCE_REMOVE;
        late = --left <= 0;
        if (!late && !cancel.is_cancelled())
            return GLib.SOURCE_CONTINUE;
        proc.force_exit();
        return GLib.SOURCE_REMOVE;
    });
    proc.communicate_async(input, null, (p, res) => {
        done = true;
        let out = null, error = null;
        try {
            const [, stdout, stderr] = proc.communicate_finish(res);
            if (late)
                throw new Error('it took too long');
            if (!proc.get_successful())
                throw new Error(imports.byteArray.toString(stderr.toArray()).trim().split('\n').pop() || 'the helper failed');
            out = stdout;
        } catch (e) {
            error = e;
        }
        callback(out, error);
    });
}

var BlurredWallpaper = class BlurredWallpaper {
    constructor() {
        this._dim = 0;
        this._blurStrength = FULL_BLUR;
        this.file = null;     // the same picture as a file, for the window, which has round corners
        this.onChanged = null;
        this.content = new Clutter.Image();
        this._settings = new Gio.Settings({schema_id: 'org.cinnamon.desktop.background'});
        // Since Cinnamon 6.8, every screen can have its own wallpaper, kept in picture-uri-list.
        this._hasList = this._settings.settings_schema.has_key('picture-uri-list');
        const keys = ['picture-uri', 'picture-options', 'primary-color'];
        if (this._hasList)
            keys.push('picture-uri-list', 'background-mode');
        this._ids = keys.map(key => this._settings.connect('changed::' + key, () => this.refresh()));
        // what Cinnamon 6.8 actually shows, also during a slideshow
        const manager = Main.backgroundManager;
        this._managerId = manager && typeof manager.getBackgroundSummary === 'function'
            ? manager.connect('changed', () => this.check()) : 0;
        this._aspect = 16 / 9;
        this._cancel = null;
        this._fileMonitor = null;
        this._monitorTimer = 0;
        this._loadedAs = null; // what the picture was made from, see _signature()
        this._screen = {index: 0, x: 0, y: 0, width: 1920, height: 1080};
    }

    // screen: the monitor it's shown on; width and height: of the area to cover; dim: how much to darken,
    // 0 to 1; blur: strength, 0 to 40
    configure(screen, width, height, dim, blur) {
        const aspect = width / height;
        const sameScreen = ['index', 'x', 'y', 'width', 'height'].every(key => screen[key] === this._screen[key]);
        this._screen = {index: screen.index, x: screen.x, y: screen.y, width: screen.width, height: screen.height};
        if (this._loaded && sameScreen && Math.abs(aspect - this._aspect) < 0.01 && dim === this._dim &&
                blur === this._blurStrength && (blur || width === this._screenWidth)) {
            this.check();
            return;
        }
        this._aspect = aspect;
        this._dim = dim;
        this._blurStrength = blur;
        this._screenWidth = width;
        // A weaker blur needs a more detailed picture, and without blur it has to be a sharp one.
        this._width = !blur ? width : blur < 20 ? 640 : 320;
        this.refresh();
    }

    // Makes the picture again if the wallpaper is no longer the one it was made from. Cheap enough
    // to call each time the grid opens.
    check() {
        if (this._loaded && this._signature(this._source()) !== this._loadedAs)
            this.refresh();
    }

    // The wallpaper of this screen: {uri, options, color, area, part}. area is the size the picture
    // covers, part the place of this screen in it: the whole desktop when one picture is spread over all screens.
    _source() {
        const screen = this._screen;
        const own = {x: 0, y: 0, width: screen.width, height: screen.height};
        let uri = this._settings.get_string('picture-uri');
        let options = this._settings.get_string('picture-options');
        let color = this._settings.get_string('primary-color');
        let area = own, part = own;
        if (!this._hasList)
            return {uri, options, color, area, part};

        const mode = this._settings.get_string('background-mode');
        const manager = Meta.MonitorManager.get();
        const isThisScreen = connector => connector && manager.get_monitor_for_connector(connector) === screen.index;
        let entries = [];
        try {
            entries = this._settings.get_value('picture-uri-list').recursiveUnpack();
        } catch (e) {
            global.logWarning('CinnaPad: cannot read the wallpaper list: ' + e.message);
        }
        const entry = (mode === 'independent' &&
            (entries.find(e => isThisScreen(e.connector)) || entries.find(e => e.index === screen.index))) ||
            entries[0] || {};
        uri = entry['picture-uri'] || uri;
        options = entry['picture-options'] || options;
        color = entry['primary-color'] || color;
        // the picture that is on the screen right now, which a slideshow changes
        const proxy = Main.backgroundManager && Main.backgroundManager._daemonProxy;
        const shown = proxy && proxy.rendered_layout ? proxy.rendered_layout.deepUnpack()[1] : [];
        const now = (mode === 'independent' && shown.find(([connector]) => isThisScreen(connector))) || shown[0];
        if (now && now[2])
            uri = now[2];
        if (mode === 'spanned') {
            const monitors = Main.layoutManager.monitors;
            const left = Math.min(...monitors.map(m => m.x)), top = Math.min(...monitors.map(m => m.y));
            area = {x: 0, y: 0, width: Math.max(...monitors.map(m => m.x + m.width)) - left,
                height: Math.max(...monitors.map(m => m.y + m.height)) - top};
            part = {x: screen.x - left, y: screen.y - top, width: screen.width, height: screen.height};
        }
        return {uri, options, color, area, part};
    }

    // Changes when the wallpaper does, also when a new picture is saved under the same name.
    _signature(source) {
        let changed = 0;
        if (source.uri && source.uri.startsWith('file://')) {
            try {
                changed = Gio.File.new_for_uri(source.uri).query_info('time::modified', 0, null)
                    .get_attribute_uint64('time::modified');
            } catch (e) {
                changed = -1; // missing
            }
        }
        return JSON.stringify([source, changed]);
    }

    // Notices a new picture saved under the same name, as Firefox does with "Set as wallpaper".
    _watch(uri) {
        if (this._watched === uri)
            return;
        this._unwatch();
        this._watched = uri;
        if (!uri || !uri.startsWith('file://'))
            return;
        try {
            this._fileMonitor = Gio.File.new_for_uri(uri).monitor_file(0, null);
            this._fileMonitor.connect('changed', () => {
                if (this._monitorTimer)
                    GLib.source_remove(this._monitorTimer);
                // a file that is being written changes many times
                this._monitorTimer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 500, () => {
                    this._monitorTimer = 0;
                    this.check();
                    return GLib.SOURCE_REMOVE;
                });
            });
        } catch (e) {
            this._fileMonitor = null;
        }
    }

    _unwatch() {
        if (this._monitorTimer)
            GLib.source_remove(this._monitorTimer);
        this._monitorTimer = 0;
        if (this._fileMonitor)
            this._fileMonitor.cancel();
        this._fileMonitor = null;
        this._watched = null;
    }

    refresh() {
        if (!this._width) // not configured yet
            return;
        if (this._cancel)
            this._cancel.cancel();
        const cancel = this._cancel = new Gio.Cancellable();
        const source = this._source0 = this._source();
        this._loadedAs = this._signature(source);
        this._loaded = true;
        this._watch(source.uri);

        if (!source.uri || source.options === 'none') {
            this._plain();
            return;
        }
        // a part of a bigger picture needs that much more of it
        const share = Math.max(1, source.area.width / source.part.width);
        const width = Math.round((this._width > 640 ? this._width : this._width * 2) * share);
        runHelper(['load', source.uri, String(width)], null, cancel, (bytes, error) => {
            if (cancel.is_cancelled())
                return;
            try {
                if (error)
                    throw error;
                const data = bytes.toArray();
                const [w, h, channels, stride] = new Uint32Array(data.slice(0, 16).buffer);
                this._blur(GdkPixbuf.Pixbuf.new_from_bytes(new GLib.Bytes(data.subarray(16)), GdkPixbuf.Colorspace.RGB,
                    channels === 4, 8, w, h, stride));
            } catch (e) {
                this._failed(e, cancel);
            }
        });
    }

    _failed(e, cancel) {
        if (cancel.is_cancelled())
            return;
        global.logWarning('CinnaPad: cannot load the wallpaper: ' + e.message);
        this._plain();
    }

    _plain() {
        const [ok, c] = Clutter.Color.from_string(this._source0 ? this._source0.color : '');
        this.content.set_bytes(new Uint8Array((ok ? [c.red, c.green, c.blue] : [30, 30, 36]).map(v => v * (1 - this._dim))),
            Cogl.PixelFormat.RGB_888, 1, 1, 3);
        this.file = null;
        if (this.onChanged)
            this.onChanged();
    }

    _show(pixbuf) {
        this.content.set_bytes(pixbuf.get_pixels(),
            pixbuf.has_alpha ? Cogl.PixelFormat.RGBA_8888 : Cogl.PixelFormat.RGB_888,
            pixbuf.width, pixbuf.height, pixbuf.rowstride);
        this._save(pixbuf);
    }

    _save(pixbuf) {
        const dir = GLib.build_filenamev([GLib.get_user_cache_dir(), 'cinnapad']);
        // a new name each time, because Cinnamon caches pictures by name
        const file = `${dir}/backdrop-${GLib.get_monotonic_time()}.png`;
        const cancel = this._cancel;
        GLib.mkdir_with_parents(dir, 0o755);
        runHelper(['save', file, ...[pixbuf.width, pixbuf.height, pixbuf.n_channels, pixbuf.rowstride].map(String)],
            new GLib.Bytes(pixbuf.get_pixels()), cancel, (bytes, error) => {
                if (cancel.is_cancelled()) { // a newer picture is on its way
                    GLib.unlink(file);
                    return;
                }
                if (error)
                    global.logWarning('CinnaPad: cannot save the backdrop: ' + error.message);
                else
                    this._deleteFiles(dir, file);
                this.file = error ? null : file;
                if (this.onChanged)
                    this.onChanged();
            });
    }

    _deleteFiles(dir, keep) {
        const list = Gio.File.new_for_path(dir).enumerate_children('standard::name', 0, null);
        let info;
        while ((info = list.next_file(null))) {
            if (info.get_name().startsWith('backdrop-') && `${dir}/${info.get_name()}` !== keep)
                GLib.unlink(`${dir}/${info.get_name()}`);
        }
        list.close(null);
    }

    _blur(pixbuf) {
        const {x, y, w, h} = this._crop(pixbuf.width, pixbuf.height);
        const outW = this._width, outH = Math.max(1, Math.round(outW / this._aspect));
        const cropped = pixbuf.new_subpixbuf(x, y, w, h);
        if (!this._blurStrength) {
            const opacity = Math.round(255 * (1 - this._dim));
            this._show(cropped.composite_color_simple(outW, outH, GdkPixbuf.InterpType.BILINEAR, opacity, 64, 0, 0));
            return;
        }
        const small = cropped.scale_simple(outW, outH, GdkPixbuf.InterpType.BILINEAR);
        const radius = Math.max(1, Math.round(7 * this._blurStrength / FULL_BLUR * outW / 320));

        const src = small.get_pixels(), channels = small.n_channels, stride = small.rowstride;
        let a = new Float32Array(outW * outH * 3), b = new Float32Array(a.length);
        for (let y = 0; y < outH; y++)
            for (let x = 0; x < outW; x++)
                for (let c = 0; c < 3; c++)
                    a[(y * outW + x) * 3 + c] = src[y * stride + x * channels + c];

        for (let pass = 0; pass < 3; pass++) { // three box blurs are close to a gaussian
            boxBlur(a, b, outW, outH, 3, outW * 3, radius);
            boxBlur(b, a, outH, outW, outW * 3, 3, radius);
        }
        // a little noise hides the banding that stretching would otherwise show in dark areas
        const out = new Uint8Array(a.length);
        for (let i = 0; i < a.length; i++)
            out[i] = Math.max(0, Math.min(255, a[i] * (1 - this._dim) + Math.random()));
        this._show(GdkPixbuf.Pixbuf.new_from_bytes(new GLib.Bytes(out), GdkPixbuf.Colorspace.RGB, false, 8,
            outW, outH, outW * 3));
    }

    // The part of the picture that this screen shows, in the shape of the area to cover.
    _crop(width, height) {
        const {options, area, part} = this._source0;
        let sx, sy;
        if (options === 'stretched') {
            sx = area.width / width;
            sy = area.height / height;
        } else { // like "zoom", which fills the screen
            sx = sy = Math.max(area.width / width, area.height / height);
        }
        let x = ((width * sx - area.width) / 2 + part.x) / sx, y = ((height * sy - area.height) / 2 + part.y) / sy;
        let w = part.width / sx, h = part.height / sy;
        // the window can have another shape than the screen
        if (w / h > this._aspect * sy / sx) {
            const narrower = h * this._aspect * sy / sx;
            x += (w - narrower) / 2;
            w = narrower;
        } else {
            const lower = w / (this._aspect * sy / sx);
            y += (h - lower) / 2;
            h = lower;
        }
        x = Math.max(0, Math.round(x));
        y = Math.max(0, Math.round(y));
        return {x, y, w: Math.max(1, Math.min(width - x, Math.round(w))), h: Math.max(1, Math.min(height - y, Math.round(h)))};
    }

    destroy() {
        if (this._cancel)
            this._cancel.cancel();
        this._unwatch();
        if (this._managerId)
            Main.backgroundManager.disconnect(this._managerId);
        this._ids.forEach(id => this._settings.disconnect(id));
    }
};

// Blurs `lines` lines of `length` pixels; `step` is the distance between pixels in a line and
// `lineStep` the distance between lines.
function boxBlur(src, dst, length, lines, step, lineStep, radius) {
    const size = radius * 2 + 1;
    const last = length - 1;
    for (let line = 0; line < lines; line++) {
        for (let c = 0; c < 3; c++) {
            const base = line * lineStep + c;
            let sum = 0;
            for (let i = -radius; i <= radius; i++)
                sum += src[base + Math.max(0, Math.min(last, i)) * step];
            for (let i = 0; i < length; i++) {
                dst[base + i * step] = sum / size;
                sum += src[base + Math.min(last, i + radius + 1) * step] -
                       src[base + Math.max(0, i - radius) * step];
            }
        }
    }
}
