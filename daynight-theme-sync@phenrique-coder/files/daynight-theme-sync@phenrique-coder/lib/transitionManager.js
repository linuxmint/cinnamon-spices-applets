const Cinnamon = imports.gi.Cinnamon;
const Clutter = imports.gi.Clutter;
const Cogl = imports.gi.Cogl;
const GdkPixbuf = imports.gi.GdkPixbuf;
const Gio = imports.gi.Gio;
const GLib = imports.gi.GLib;
const St = imports.gi.St;
const Main = imports.ui.main;

const FALLBACK_SETTLE_MS = 650;
const POST_THEME_NATIVE_MS = 160;
const POST_THEME_APPS_MS = 380;

var TransitionManager = class TransitionManager {
    constructor() {
        this._overlay = null;
        this._settleTimeoutId = null;
        this._themeContext = null;
        this._themeChangedId = null;
        this._inProgress = false;
    }

    runWithTransition(enabled, durationMs, hasSlowApps, applyCallback) {
        if (!enabled || this._inProgress) {
            applyCallback();
            return;
        }

        this._inProgress = true;
        const tmpPath = `${GLib.get_tmp_dir()}/daynight-transition-${GLib.get_monotonic_time()}.png`;

        try {
            const screenshot = new Cinnamon.Screenshot();
            screenshot.screenshot(false, tmpPath, false, (_obj, success) => {
                if (!success) {
                    this._cleanupFile(tmpPath);
                    this._inProgress = false;
                    applyCallback();
                    return;
                }

                const shown = this._showOverlayFromFile(tmpPath);
                this._cleanupFile(tmpPath);

                const duration = Math.max(150, Math.min(1500, durationMs || 450));

                if (shown) {
                    const postThemeDelay = hasSlowApps ? POST_THEME_APPS_MS : POST_THEME_NATIVE_MS;
                    this._armFadeOutWait(postThemeDelay, duration);
                }

                applyCallback();

                if (!shown) {
                    this._inProgress = false;
                }
            });
        } catch (e) {
            global.logError(`[DayNight Theme Sync] Transition failed: ${e.message}`);
            this._cleanupFile(tmpPath);
            this._inProgress = false;
            applyCallback();
        }
    }

    _showOverlayFromFile(filePath) {
        try {
            const pixbuf = GdkPixbuf.Pixbuf.new_from_file(filePath);
            const image = new Clutter.Image();
            const format = pixbuf.get_has_alpha()
                ? Cogl.PixelFormat.RGBA_8888
                : Cogl.PixelFormat.RGB_888;

            image.set_data(
                pixbuf.get_pixels(),
                format,
                pixbuf.get_width(),
                pixbuf.get_height(),
                pixbuf.get_rowstride()
            );

            this._destroyOverlay();

            this._overlay = new Clutter.Actor({
                x: 0,
                y: 0,
                width: global.stage.width,
                height: global.stage.height,
                reactive: false,
                opacity: 255,
            });
            this._overlay.set_content(image);

            Main.uiGroup.add_child(this._overlay);
            Main.uiGroup.set_child_above_sibling(this._overlay, null);
            return true;
        } catch (e) {
            global.logError(`[DayNight Theme Sync] Overlay creation failed: ${e.message}`);
            this._destroyOverlay();
            return false;
        }
    }

    _armFadeOutWait(postThemeDelay, duration) {
        this._clearWaiters();

        this._themeContext = St.ThemeContext.get_for_stage(global.stage);
        if (this._themeContext) {
            this._themeChangedId = this._themeContext.connect("changed", () => {
                this._disconnectThemeContext();
                this._scheduleFadeAfter(postThemeDelay, duration);
            });
        }

        const fallbackDelay = Math.max(FALLBACK_SETTLE_MS, postThemeDelay + 300);
        this._scheduleFadeAfter(fallbackDelay, duration);
    }

    _scheduleFadeAfter(delayMs, duration) {
        if (this._settleTimeoutId) {
            GLib.source_remove(this._settleTimeoutId);
            this._settleTimeoutId = null;
        }

        this._settleTimeoutId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, delayMs, () => {
            this._settleTimeoutId = null;
            this._disconnectThemeContext();

            if (!this._overlay) {
                this._inProgress = false;
                return GLib.SOURCE_REMOVE;
            }

            Main.uiGroup.set_child_above_sibling(this._overlay, null);
            this._overlay.ease({
                opacity: 0,
                duration,
                mode: Clutter.AnimationMode.EASE_IN_OUT_CUBIC,
                onComplete: () => {
                    this._destroyOverlay();
                    this._inProgress = false;
                },
            });
            return GLib.SOURCE_REMOVE;
        });
    }

    _disconnectThemeContext() {
        if (this._themeContext && this._themeChangedId) {
            this._themeContext.disconnect(this._themeChangedId);
            this._themeChangedId = null;
        }
    }

    _clearWaiters() {
        this._disconnectThemeContext();
        if (this._settleTimeoutId) {
            GLib.source_remove(this._settleTimeoutId);
            this._settleTimeoutId = null;
        }
    }

    _cleanupFile(filePath) {
        try {
            const file = Gio.File.new_for_path(filePath);
            if (file.query_exists(null)) {
                file.delete(null);
            }
        } catch (e) {
            // Ignore temporary file cleanup errors
        }
    }

    _destroyOverlay() {
        if (this._overlay) {
            this._overlay.remove_all_transitions();
            const parent = this._overlay.get_parent();
            if (parent) {
                parent.remove_child(this._overlay);
            }
            this._overlay.destroy();
            this._overlay = null;
        }
    }

    destroy() {
        this._clearWaiters();
        this._themeContext = null;
        this._destroyOverlay();
        this._inProgress = false;
    }
};
