const Gio = imports.gi.Gio;
const GLib = imports.gi.GLib;

const BACKGROUND_SCHEMA = "org.cinnamon.desktop.background";
const SLIDESHOW_SCHEMA = "org.cinnamon.desktop.background.slideshow";

var WallpaperManager = class WallpaperManager {
    constructor() {
        const schemaSource = Gio.SettingsSchemaSource.get_default();
        this._bgSettings = schemaSource && schemaSource.lookup(BACKGROUND_SCHEMA, true)
            ? new Gio.Settings({ schema_id: BACKGROUND_SCHEMA })
            : null;
        this._slideshowSettings = schemaSource && schemaSource.lookup(SLIDESHOW_SCHEMA, true)
            ? new Gio.Settings({ schema_id: SLIDESHOW_SCHEMA })
            : null;
    }

    apply(isDark, options) {
        if (!this._bgSettings || !options.enabled) {
            return;
        }

        if (options.mode === "slideshow") {
            const folder = isDark ? options.folderDark : options.folderLight;
            this._applySlideshow(folder, options.intervalMinutes, options.randomOrder);
        } else {
            const file = isDark ? options.imageDark : options.imageLight;
            this._applySingleImage(file);
        }
    }

    _normalizePath(rawPath) {
        if (!rawPath || typeof rawPath !== "string") {
            return "";
        }
        let cleaned = rawPath.trim();
        if (cleaned.startsWith("file://")) {
            try {
                const decoded = GLib.filename_from_uri(cleaned)[0];
                if (decoded) {
                    cleaned = decoded;
                }
            } catch (e) {
                cleaned = cleaned.replace(/^file:\/\//, "");
            }
        }
        if (cleaned.startsWith("~")) {
            cleaned = cleaned.replace(/^~/, GLib.get_home_dir());
        }
        return cleaned;
    }

    _toFileUri(rawPath) {
        const path = this._normalizePath(rawPath);
        if (!path) {
            return "";
        }
        return GLib.filename_to_uri(path, null);
    }

    _toDirectorySource(rawPath) {
        const path = this._normalizePath(rawPath);
        if (!path) {
            return "";
        }
        return `directory://${path}`;
    }

    _applySingleImage(rawPath) {
        const uri = this._toFileUri(rawPath);
        if (!uri) {
            return;
        }

        if (this._bgSettings.settings_schema.has_key("picture-uri-list")) {
            this._updatePictureUriList((entry) => {
                entry["picture-uri"] = GLib.Variant.new_string(uri);
                entry["slideshow"] = GLib.Variant.new_boolean(false);
                return entry;
            });
        }

        if (this._bgSettings.settings_schema.has_key("picture-uri")) {
            this._bgSettings.set_string("picture-uri", uri);
        }

        if (this._slideshowSettings && this._slideshowSettings.settings_schema.has_key("slideshow-enabled")) {
            this._slideshowSettings.set_boolean("slideshow-enabled", false);
        }
    }

    _applySlideshow(rawFolder, intervalMinutes, randomOrder) {
        const source = this._toDirectorySource(rawFolder);
        if (!source) {
            return;
        }

        if (this._slideshowSettings) {
            if (this._slideshowSettings.settings_schema.has_key("delay") && intervalMinutes > 0) {
                this._slideshowSettings.set_int("delay", intervalMinutes);
            }
            if (this._slideshowSettings.settings_schema.has_key("random-order")) {
                this._slideshowSettings.set_boolean("random-order", Boolean(randomOrder));
            }
        }

        if (this._bgSettings.settings_schema.has_key("picture-uri-list")) {
            this._updatePictureUriList((entry) => {
                entry["slideshow"] = GLib.Variant.new_boolean(true);
                entry["slideshow-source"] = GLib.Variant.new_string(source);
                return entry;
            });
            return;
        }

        if (this._slideshowSettings) {
            if (this._slideshowSettings.settings_schema.has_key("image-source")) {
                this._slideshowSettings.set_string("image-source", source);
            }
            if (this._slideshowSettings.settings_schema.has_key("slideshow-enabled")) {
                this._slideshowSettings.set_boolean("slideshow-enabled", true);
            }
        }
    }

    _updatePictureUriList(mutator) {
        const current = this._bgSettings.get_value("picture-uri-list").deep_unpack();
        let entries = Array.isArray(current) && current.length > 0 ? current : [{}];

        const updatedEntries = entries.map((rawEntry) => {
            const entry = {};
            for (const key of Object.keys(rawEntry)) {
                entry[key] = rawEntry[key];
            }
            return mutator(entry);
        });

        const variantList = new GLib.Variant("aa{sv}", updatedEntries);
        this._bgSettings.set_value("picture-uri-list", variantList);
    }

    destroy() {
        this._bgSettings = null;
        this._slideshowSettings = null;
    }
};
