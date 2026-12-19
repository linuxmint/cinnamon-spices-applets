// A blurred and darkened copy of the wallpaper. It is blurred once, at a small size, and then stretched by the
// graphics card, so showing it costs nothing while the grid is animating.
const Gio = imports.gi.Gio;
const GLib = imports.gi.GLib;
const GdkPixbuf = imports.gi.GdkPixbuf;
const Clutter = imports.gi.Clutter;
const Cogl = imports.gi.Cogl;

const FULL_BLUR = 30; // the strength at which a picture 320 pixels wide is blurred by 7 pixels

var BlurredWallpaper = class BlurredWallpaper {
    constructor() {
        this._dim = 0;
        this._blurStrength = FULL_BLUR;
        this.file = null;     // the same picture as a file, for the window, which has round corners
        this.onChanged = null;
        this.content = new Clutter.Image();
        this._settings = new Gio.Settings({schema_id: 'org.cinnamon.desktop.background'});
        this._ids = ['picture-uri', 'picture-options', 'primary-color'].map(key =>
            this._settings.connect('changed::' + key, () => this.refresh()));
        this._aspect = 16 / 9;
        this._cancel = null;
    }

    // width and height: of the area to cover; dim: how much to darken, 0 to 1; blur: strength, 0 to 40
    configure(width, height, dim, blur) {
        const aspect = width / height;
        if (this._loaded && Math.abs(aspect - this._aspect) < 0.01 && dim === this._dim &&
                blur === this._blurStrength && (blur || width === this._screenWidth))
            return;
        this._aspect = aspect;
        this._dim = dim;
        this._blurStrength = blur;
        this._screenWidth = width;
        // A weaker blur needs a more detailed picture, and without blur it has to be a sharp one.
        this._width = !blur ? width : blur < 20 ? 640 : 320;
        this.refresh();
    }

    refresh() {
        if (this._cancel)
            this._cancel.cancel();
        const cancel = this._cancel = new Gio.Cancellable();
        const uri = this._settings.get_string('picture-uri');
        this._loaded = true;

        if (!uri || this._settings.get_string('picture-options') === 'none') {
            this._plain();
            return;
        }
        Gio.File.new_for_uri(uri).read_async(0, cancel, (file, res) => {
            try {
                const stream = file.read_finish(res);
                GdkPixbuf.Pixbuf.new_from_stream_at_scale_async(stream, this._width > 640 ? this._width : this._width * 2, -1, true, cancel,
                    (source, result) => {
                        try {
                            this._blur(GdkPixbuf.Pixbuf.new_from_stream_finish(result));
                        } catch (e) {
                            this._failed(e, cancel);
                        }
                        stream.close_async(0, null, null);
                    });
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
        const [ok, c] = Clutter.Color.from_string(this._settings.get_string('primary-color'));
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
        try {
            GLib.mkdir_with_parents(dir, 0o755);
            this._deleteFiles(dir);
            pixbuf.savev(file, 'png', [], []);
            this.file = file;
        } catch (e) {
            global.logWarning('CinnaPad: cannot save the backdrop: ' + e.message);
            this.file = null;
        }
        if (this.onChanged)
            this.onChanged();
    }

    _deleteFiles(dir) {
        const list = Gio.File.new_for_path(dir).enumerate_children('standard::name', 0, null);
        let info;
        while ((info = list.next_file(null))) {
            if (info.get_name().startsWith('backdrop-'))
                GLib.unlink(`${dir}/${info.get_name()}`);
        }
        list.close(null);
    }

    _blur(pixbuf) {
        // crop to the shape of the screen, like the "zoom" wallpaper mode
        let w = pixbuf.width, h = pixbuf.height;
        if (w / h > this._aspect)
            w = Math.round(h * this._aspect);
        else
            h = Math.round(w / this._aspect);
        const outW = this._width, outH = Math.max(1, Math.round(outW / this._aspect));
        const cropped = pixbuf.new_subpixbuf((pixbuf.width - w) >> 1, (pixbuf.height - h) >> 1, w, h);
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

    destroy() {
        if (this._cancel)
            this._cancel.cancel();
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
