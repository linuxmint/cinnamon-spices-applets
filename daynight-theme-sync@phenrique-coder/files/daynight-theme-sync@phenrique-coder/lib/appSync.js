const GLib = imports.gi.GLib;
const Gio = imports.gi.Gio;
const ByteArray = imports.byteArray;

const VSCODE_BUILTIN_THEMES = [
    "Default Light Modern",
    "Default Dark Modern",
    "Default Light+",
    "Default Dark+",
    "Default High Contrast",
    "Default High Contrast Light",
    "Quiet Light",
    "Solarized Light",
    "Solarized Dark",
    "Monokai",
    "Monokai Dimmed",
    "Kimbie Dark",
    "Tomorrow Night Blue",
    "Abyss",
    "Red",
];

const ZED_BUILTIN_THEMES = [
    "One Light",
    "One Dark",
    "Ayu Light",
    "Ayu Dark",
    "Ayu Mirage",
    "Gruvbox Light",
    "Gruvbox Light Hard",
    "Gruvbox Light Soft",
    "Gruvbox Dark",
    "Gruvbox Dark Hard",
    "Gruvbox Dark Soft",
    "Solarized Light",
    "Solarized Dark",
    "Rosé Pine Dawn",
    "Rosé Pine",
    "Rosé Pine Moon",
];

var AppSync = class AppSync {
    detectAppsAndThemes() {
        const home = GLib.get_home_dir();
        const configDir = GLib.get_user_config_dir();
        const dataDir = GLib.get_user_data_dir();

        const hasVscode = this._anyPathExists([
            `${configDir}/Code/User/settings.json`,
            `${configDir}/Code - Insiders/User/settings.json`,
            `${home}/.var/app/com.visualstudio.code/config/Code/User/settings.json`,
            `${home}/.vscode/extensions`,
        ]) || Boolean(GLib.find_program_in_path("code"));

        const hasAntigravity = this._anyPathExists([
            `${configDir}/Antigravity/User/settings.json`,
            `${configDir}/Antigravity IDE/User/settings.json`,
            `${home}/.antigravity-ide/extensions`,
            `${home}/.antigravity/extensions`,
        ]) || Boolean(GLib.find_program_in_path("antigravity")) || Boolean(GLib.find_program_in_path("agy"));

        const hasZed = this._anyPathExists([
            `${configDir}/zed/settings.json`,
            `${configDir}/zed/themes`,
            `${dataDir}/zed/extensions/installed`,
        ]) || Boolean(GLib.find_program_in_path("zed")) || Boolean(GLib.find_program_in_path("zeditor"));

        const hasAlacritty = this._anyPathExists([
            `${configDir}/alacritty/alacritty.toml`,
            `${configDir}/alacritty`,
        ]) || Boolean(GLib.find_program_in_path("alacritty"));

        const hasKitty = this._anyPathExists([
            `${configDir}/kitty/kitty.conf`,
            `${configDir}/kitty`,
        ]) || Boolean(GLib.find_program_in_path("kitty"));

        const hasGhostty = this._anyPathExists([
            `${configDir}/ghostty/config`,
            `${configDir}/ghostty`,
        ]) || Boolean(GLib.find_program_in_path("ghostty"));

        return {
            detected: {
                vscode: hasVscode,
                antigravity: hasAntigravity,
                zed: hasZed,
                alacritty: hasAlacritty,
                kitty: hasKitty,
                ghostty: hasGhostty,
            },
            themes: {
                vscode: hasVscode
                    ? this._scanVSCodeStyleThemes([
                        `${home}/.vscode/extensions`,
                        `${home}/.vscode-insiders/extensions`,
                        "/usr/share/code/resources/app/extensions",
                    ], VSCODE_BUILTIN_THEMES)
                    : [],
                antigravity: hasAntigravity
                    ? this._scanVSCodeStyleThemes([
                        `${home}/.antigravity-ide/extensions`,
                        `${home}/.antigravity/extensions`,
                    ], VSCODE_BUILTIN_THEMES)
                    : [],
                zed: hasZed
                    ? this._scanZedThemes([
                        `${configDir}/zed/themes`,
                        `${dataDir}/zed/extensions/installed`,
                    ], ZED_BUILTIN_THEMES)
                    : [],
                ghostty: hasGhostty
                    ? this._scanFileNameThemes([
                        "/usr/share/ghostty/themes",
                        `${configDir}/ghostty/themes`,
                    ])
                    : [],
            },
        };
    }

    _anyPathExists(paths) {
        for (const p of paths) {
            if (Gio.File.new_for_path(p).query_exists(null)) {
                return true;
            }
        }
        return false;
    }

    _readJsonSync(filePath) {
        const file = Gio.File.new_for_path(filePath);
        if (!file.query_exists(null)) {
            return null;
        }
        try {
            const [ok, bytes] = file.load_contents(null);
            if (!ok) {
                return null;
            }
            const text = this._decode(bytes);
            const cleanText = text
                .replace(/("(?:[^"\\]|\\.)*")|\/\*[\s\S]*?\*\/|\/\/.*/g, (m, g1) => g1 || "")
                .replace(/,\s*([}\]])/g, "$1");
            return JSON.parse(cleanText);
        } catch (e) {
            return null;
        }
    }

    _listChildren(dirPath) {
        const result = [];
        const dir = Gio.File.new_for_path(dirPath);
        if (!dir.query_exists(null)) {
            return result;
        }
        try {
            const enumerator = dir.enumerate_children(
                "standard::name,standard::type",
                Gio.FileQueryInfoFlags.NONE,
                null
            );
            let info;
            while ((info = enumerator.next_file(null)) !== null) {
                const name = info.get_name();
                if (!name.startsWith(".")) {
                    result.push({ name, type: info.get_file_type(), path: `${dirPath}/${name}` });
                }
            }
            enumerator.close(null);
        } catch (e) {
            // Ignore unreadable directories
        }
        return result;
    }

    _scanVSCodeStyleThemes(extensionDirs, builtins) {
        const themes = new Set(builtins);
        for (const baseDir of extensionDirs) {
            for (const entry of this._listChildren(baseDir)) {
                if (entry.type !== Gio.FileType.DIRECTORY && entry.type !== Gio.FileType.SYMBOLIC_LINK) {
                    continue;
                }
                const pkg = this._readJsonSync(`${entry.path}/package.json`);
                const contributed = pkg && pkg.contributes && Array.isArray(pkg.contributes.themes)
                    ? pkg.contributes.themes
                    : [];
                for (const theme of contributed) {
                    const name = theme.id || theme.label;
                    if (name && typeof name === "string") {
                        themes.add(name);
                    }
                }
            }
        }
        return Array.from(themes).sort();
    }

    _scanZedThemes(baseDirs, builtins) {
        const themes = new Set(builtins);
        const jsonFiles = [];

        for (const dir of baseDirs) {
            for (const entry of this._listChildren(dir)) {
                if (entry.type === Gio.FileType.REGULAR && entry.name.endsWith(".json")) {
                    jsonFiles.push(entry.path);
                } else if (entry.type === Gio.FileType.DIRECTORY || entry.type === Gio.FileType.SYMBOLIC_LINK) {
                    const nestedThemesDir = `${entry.path}/themes`;
                    for (const nested of this._listChildren(nestedThemesDir)) {
                        if (nested.type === Gio.FileType.REGULAR && nested.name.endsWith(".json")) {
                            jsonFiles.push(nested.path);
                        }
                    }
                }
            }
        }

        for (const filePath of jsonFiles) {
            const data = this._readJsonSync(filePath);
            if (data && Array.isArray(data.themes)) {
                for (const t of data.themes) {
                    if (t && typeof t.name === "string" && t.name.trim() !== "") {
                        themes.add(t.name);
                    }
                }
            }
        }
        return Array.from(themes).sort();
    }

    _scanFileNameThemes(dirs) {
        const themes = new Set();
        for (const dir of dirs) {
            for (const entry of this._listChildren(dir)) {
                if (entry.type === Gio.FileType.REGULAR) {
                    themes.add(entry.name);
                }
            }
        }
        return Array.from(themes).sort();
    }
    syncThemes(isDark, options) {
        if (!options || !options.enabled) {
            return;
        }

        if (options.zedEnabled) {
            const theme = isDark ? options.zedDark : options.zedLight;
            this._updateZedTheme(theme);
        }

        if (options.vscodeEnabled) {
            const theme = isDark ? options.vscodeDark : options.vscodeLight;
            this._updateVSCodeTheme(theme);
        }

        if (options.antigravityEnabled) {
            const theme = isDark ? options.antigravityDark : options.antigravityLight;
            this._updateAntigravityTheme(theme);
        }

        if (options.alacrittyEnabled) {
            const theme = isDark ? options.alacrittyDark : options.alacrittyLight;
            this._updateAlacrittyTheme(theme);
        }

        if (options.kittyEnabled) {
            const theme = isDark ? options.kittyDark : options.kittyLight;
            this._updateKittyTheme(theme);
        }

        if (options.ghosttyEnabled) {
            const theme = isDark ? options.ghosttyDark : options.ghosttyLight;
            this._updateGhosttyTheme(theme);
        }
    }

    _decode(bytes) {
        if (typeof TextDecoder !== "undefined") {
            return new TextDecoder("utf-8").decode(bytes);
        }
        return ByteArray.toString(bytes);
    }

    _encode(text) {
        if (typeof TextEncoder !== "undefined") {
            return new TextEncoder().encode(text);
        }
        return ByteArray.fromString(text);
    }

    _updateZedTheme(themeName) {
        if (!themeName || themeName.trim() === "") {
            return;
        }

        const zedPath = `${GLib.get_user_config_dir()}/zed/settings.json`;
        this._updateJsonFile(zedPath, (jsonObj) => {
            if (typeof jsonObj.theme === "object" && jsonObj.theme !== null) {
                jsonObj.theme.mode = "system";
            } else {
                jsonObj["theme"] = themeName;
            }
            return jsonObj;
        });
    }

    _updateVSCodeTheme(themeName) {
        if (!themeName || themeName.trim() === "") {
            return;
        }

        const paths = [
            `${GLib.get_user_config_dir()}/Code/User/settings.json`,
            `${GLib.get_user_config_dir()}/Code - Insiders/User/settings.json`,
            `${GLib.get_home_dir()}/.var/app/com.visualstudio.code/config/Code/User/settings.json`,
        ];

        for (const p of paths) {
            this._updateJsonStringKey(p, "workbench.colorTheme", themeName);
        }
    }

    _updateAntigravityTheme(themeName) {
        if (!themeName || themeName.trim() === "") {
            return;
        }

        const paths = [
            `${GLib.get_user_config_dir()}/Antigravity/User/settings.json`,
            `${GLib.get_user_config_dir()}/Antigravity IDE/User/settings.json`,
        ];

        for (const p of paths) {
            this._updateJsonStringKey(p, "workbench.colorTheme", themeName);
        }
    }

    _updateAlacrittyTheme(themeName) {
        if (!themeName || themeName.trim() === "") {
            return;
        }

        const configPath = `${GLib.get_user_config_dir()}/alacritty/alacritty.toml`;
        const file = Gio.File.new_for_path(configPath);
        if (!file.query_exists(null)) {
            return;
        }

        file.load_contents_async(null, (f, res) => {
            try {
                const [ok, contents] = f.load_contents_finish(res);
                if (!ok) {
                    return;
                }
                let text = this._decode(contents);

                if (text.includes("import = [")) {
                    text = text.replace(/import\s*=\s*\[.*?\]/s, `import = ["${themeName}"]`);
                } else {
                    text = `import = ["${themeName}"]\n` + text;
                }

                f.replace_contents_async(
                    this._encode(text),
                    null,
                    false,
                    Gio.FileCreateFlags.NONE,
                    null,
                    null
                );
            } catch (e) {
                global.logError(`[DayNight Theme Sync] Failed updating Alacritty config: ${e.message}`);
            }
        });
    }

    _updateKittyTheme(themeName) {
        if (!themeName || themeName.trim() === "") {
            return;
        }

        try {
            Gio.Subprocess.new(
                ["kitty", "@", "set-colors", "-a", "-c", themeName],
                Gio.SubprocessFlags.NONE
            );
        } catch (e) {
            // Kitty may not be installed or remote control may not be active
        }
    }

    _updateGhosttyTheme(themeName) {
        if (!themeName || themeName.trim() === "") {
            return;
        }

        const configPath = `${GLib.get_user_config_dir()}/ghostty/config`;
        const file = Gio.File.new_for_path(configPath);
        if (!file.query_exists(null)) {
            return;
        }

        file.load_contents_async(null, (f, res) => {
            try {
                const [ok, contents] = f.load_contents_finish(res);
                if (!ok) {
                    return;
                }
                let text = this._decode(contents);

                if (/^theme\s*=/m.test(text)) {
                    text = text.replace(/^theme\s*=.*$/m, `theme = ${themeName}`);
                } else {
                    text += `\ntheme = ${themeName}\n`;
                }

                f.replace_contents_async(
                    this._encode(text),
                    null,
                    false,
                    Gio.FileCreateFlags.NONE,
                    null,
                    null
                );
            } catch (e) {
                global.logError(`[DayNight Theme Sync] Failed updating Ghostty config: ${e.message}`);
            }
        });
    }

    _updateJsonStringKey(filePath, keyName, value) {
        const file = Gio.File.new_for_path(filePath);
        if (!file.query_exists(null)) {
            return;
        }

        file.load_contents_async(null, (f, res) => {
            try {
                const [ok, contents] = f.load_contents_finish(res);
                if (!ok) {
                    return;
                }

                const text = this._decode(contents);
                const escapedKey = keyName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
                const escapedValue = JSON.stringify(value);
                const keyRegex = new RegExp(`("${escapedKey}"\\s*:\\s*)"(?:[^"\\\\]|\\\\.)*"`);

                let updatedText;
                if (keyRegex.test(text)) {
                    updatedText = text.replace(keyRegex, `$1${escapedValue}`);
                } else {
                    const lastBrace = text.lastIndexOf("}");
                    if (lastBrace === -1) {
                        return;
                    }
                    const before = text.slice(0, lastBrace).trimEnd();
                    const needsComma = before.length > 0 && !before.endsWith("{") && !before.endsWith(",");
                    const comma = needsComma ? "," : "";
                    updatedText = `${before}${comma}\n  "${keyName}": ${escapedValue}\n${text.slice(lastBrace)}`;
                }

                if (updatedText !== text) {
                    f.replace_contents_async(
                        this._encode(updatedText),
                        null,
                        false,
                        Gio.FileCreateFlags.NONE,
                        null,
                        null
                    );
                }
            } catch (e) {
                global.logError(`[DayNight Theme Sync] Failed updating JSON key in ${filePath}: ${e.message}`);
            }
        });
    }

    _updateJsonFile(filePath, updateFn) {
        const file = Gio.File.new_for_path(filePath);
        if (!file.query_exists(null)) {
            return;
        }

        file.load_contents_async(null, (f, res) => {
            try {
                const [ok, contents] = f.load_contents_finish(res);
                if (!ok) {
                    return;
                }

                const text = this._decode(contents);
                let jsonObj;
                try {
                    const cleanText = text
                        .replace(/("(?:[^"\\]|\\.)*")|\/\*[\s\S]*?\*\/|\/\/.*/g, (m, g1) => g1 || "")
                        .replace(/,\s*([}\]])/g, "$1");
                    jsonObj = JSON.parse(cleanText);
                } catch (e) {
                    global.logError(`[DayNight Theme Sync] Skipping invalid JSON file ${filePath}: ${e.message}`);
                    return;
                }

                jsonObj = updateFn(jsonObj);
                const updatedText = JSON.stringify(jsonObj, null, 2);
                f.replace_contents_async(
                    this._encode(updatedText),
                    null,
                    false,
                    Gio.FileCreateFlags.NONE,
                    null,
                    null
                );
            } catch (e) {
                global.logError(`[DayNight Theme Sync] Failed updating JSON file ${filePath}: ${e.message}`);
            }
        });
    }
};
