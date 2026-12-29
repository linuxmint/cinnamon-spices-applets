const Gio = imports.gi.Gio;
const GLib = imports.gi.GLib;

const CINNAMON_INTERFACE_SCHEMA = "org.cinnamon.desktop.interface";
const CINNAMON_THEME_SCHEMA = "org.cinnamon.theme";
const XAPPS_PORTAL_SCHEMA = "org.x.apps.portal";
const GNOME_INTERFACE_SCHEMA = "org.gnome.desktop.interface";

var ThemeManager = class ThemeManager {
    constructor() {
        const schemaSource = Gio.SettingsSchemaSource.get_default();

        this._cinnamonInterface = this._newSettings(schemaSource, CINNAMON_INTERFACE_SCHEMA);
        this._cinnamonTheme = this._newSettings(schemaSource, CINNAMON_THEME_SCHEMA);
        this._portalSettings = this._newSettings(schemaSource, XAPPS_PORTAL_SCHEMA);
        this._gnomeInterface = this._newSettings(schemaSource, GNOME_INTERFACE_SCHEMA);

        this._portalSignalId = null;
        this._applyingInternal = false;
    }

    _newSettings(schemaSource, schemaId) {
        if (schemaSource && schemaSource.lookup(schemaId, true)) {
            return new Gio.Settings({ schema_id: schemaId });
        }
        return null;
    }

    isDarkMode() {
        if (this._portalSettings && this._portalSettings.settings_schema.has_key("color-scheme")) {
            return this._portalSettings.get_string("color-scheme") === "prefer-dark";
        }
        if (this._gnomeInterface && this._gnomeInterface.settings_schema.has_key("color-scheme")) {
            return this._gnomeInterface.get_string("color-scheme") === "prefer-dark";
        }
        return false;
    }

    connectExternalColorSchemeChange(callback) {
        this.disconnectExternalColorSchemeChange();
        if (!this._portalSettings || !this._portalSettings.settings_schema.has_key("color-scheme")) {
            return;
        }
        this._portalSignalId = this._portalSettings.connect("changed::color-scheme", () => {
            if (this._applyingInternal) {
                return;
            }
            callback(this.isDarkMode());
        });
    }

    disconnectExternalColorSchemeChange() {
        if (this._portalSettings && this._portalSignalId) {
            this._portalSettings.disconnect(this._portalSignalId);
            this._portalSignalId = null;
        }
    }

    applyThemes(isDark, config) {
        this._applyingInternal = true;
        try {
            const scheme = isDark ? "prefer-dark" : "prefer-light";

            if (this._portalSettings && this._portalSettings.settings_schema.has_key("color-scheme")) {
                if (this._portalSettings.get_string("color-scheme") !== scheme) {
                    this._portalSettings.set_string("color-scheme", scheme);
                }
            }

            if (this._gnomeInterface && this._gnomeInterface.settings_schema.has_key("color-scheme")) {
                const gnomeScheme = isDark ? "prefer-dark" : "default";
                if (this._gnomeInterface.get_string("color-scheme") !== gnomeScheme) {
                    this._gnomeInterface.set_string("color-scheme", gnomeScheme);
                }
            }

            if (this._cinnamonInterface) {
                if (config.gtkTheme && this._cinnamonInterface.settings_schema.has_key("gtk-theme")) {
                    try {
                        Gio.Subprocess.new(
                            ["gsettings", "set", CINNAMON_INTERFACE_SCHEMA, "gtk-theme", config.gtkTheme],
                            Gio.SubprocessFlags.NONE
                        );
                    } catch (e) {
                        this._cinnamonInterface.set_string("gtk-theme", config.gtkTheme);
                    }
                }
                if (config.iconTheme && this._cinnamonInterface.settings_schema.has_key("icon-theme")) {
                    this._cinnamonInterface.set_string("icon-theme", config.iconTheme);
                }
                if (config.cursorTheme && this._cinnamonInterface.settings_schema.has_key("cursor-theme")) {
                    this._cinnamonInterface.set_string("cursor-theme", config.cursorTheme);
                }
            }

            if (this._cinnamonTheme && config.cinnamonTheme && this._cinnamonTheme.settings_schema.has_key("name")) {
                this._cinnamonTheme.set_string("name", config.cinnamonTheme);
            }
        } finally {
            this._applyingInternal = false;
        }
    }

    captureCurrentThemes() {
        return {
            gtkTheme: this._cinnamonInterface ? this._cinnamonInterface.get_string("gtk-theme") : "",
            cinnamonTheme: this._cinnamonTheme ? this._cinnamonTheme.get_string("name") : "",
            iconTheme: this._cinnamonInterface ? this._cinnamonInterface.get_string("icon-theme") : "",
            cursorTheme: this._cinnamonInterface ? this._cinnamonInterface.get_string("cursor-theme") : "",
        };
    }

    listInstalledThemes() {
        const home = GLib.get_home_dir();
        const themeDirs = [
            "/usr/share/themes",
            `${home}/.themes`,
            `${home}/.local/share/themes`,
        ];
        const iconDirs = [
            "/usr/share/icons",
            `${home}/.icons`,
            `${home}/.local/share/icons`,
        ];

        const gtkThemes = new Set();
        const cinnamonThemes = new Set();
        const iconThemes = new Set();
        const cursorThemes = new Set();

        for (const baseDir of themeDirs) {
            this._scanDirectory(baseDir, (name, fullPath) => {
                if (
                    this._dirExists(`${fullPath}/gtk-3.0`) ||
                    this._dirExists(`${fullPath}/gtk-4.0`) ||
                    this._fileExists(`${fullPath}/index.theme`)
                ) {
                    gtkThemes.add(name);
                }
                if (this._dirExists(`${fullPath}/cinnamon`)) {
                    cinnamonThemes.add(name);
                }
            });
        }

        for (const baseDir of iconDirs) {
            this._scanDirectory(baseDir, (name, fullPath) => {
                if (this._dirExists(`${fullPath}/cursors`)) {
                    cursorThemes.add(name);
                }
                if (this._fileExists(`${fullPath}/index.theme`)) {
                    iconThemes.add(name);
                }
            });
        }

        return {
            gtk: Array.from(gtkThemes).sort(),
            cinnamon: Array.from(cinnamonThemes).sort(),
            icons: Array.from(iconThemes).sort(),
            cursors: Array.from(cursorThemes).sort(),
        };
    }

    _scanDirectory(path, visitor) {
        const dir = Gio.File.new_for_path(path);
        if (!dir.query_exists(null)) {
            return;
        }
        try {
            const enumerator = dir.enumerate_children(
                "standard::name,standard::type",
                Gio.FileQueryInfoFlags.NONE,
                null
            );
            let info;
            while ((info = enumerator.next_file(null)) !== null) {
                const fileType = info.get_file_type();
                if (fileType === Gio.FileType.DIRECTORY || fileType === Gio.FileType.SYMBOLIC_LINK) {
                    const name = info.get_name();
                    if (!name.startsWith(".")) {
                        visitor(name, `${path}/${name}`);
                    }
                }
            }
            enumerator.close(null);
        } catch (e) {
            global.logError(`[DayNight Theme Sync] Failed to scan ${path}: ${e.message}`);
        }
    }

    _dirExists(path) {
        const file = Gio.File.new_for_path(path);
        return file.query_exists(null) &&
            file.query_file_type(Gio.FileQueryInfoFlags.NONE, null) === Gio.FileType.DIRECTORY;
    }

    _fileExists(path) {
        const file = Gio.File.new_for_path(path);
        return file.query_exists(null);
    }

    destroy() {
        this.disconnectExternalColorSchemeChange();
        this._cinnamonInterface = null;
        this._cinnamonTheme = null;
        this._portalSettings = null;
        this._gnomeInterface = null;
    }
};
