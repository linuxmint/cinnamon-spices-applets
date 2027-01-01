// 主题下拉选项维护：扫描可用主题 → 写回 settings-schema.json + 运行态 setOptions。
// 对话框读的是实例 json 里的 options，只改 schema 文件不够，必须同步调 setOptions。
const Gio = imports.gi.Gio;
const GLib = imports.gi.GLib;
const ByteArray = imports.byteArray;
const C = require('./constants');

function ThemeOptions(applet) {
    this._applet = applet;
}

ThemeOptions.prototype = {
    // 异步扫描：回调里带 done()，把后续写 schema 的动作串起来。
    // 原来 spawn_sync 同步跑，主题目录多/盘慢时点设置按钮会卡住整个面板。
    // 统一走 applet._runCmd（Gio.Subprocess + 超时 + 日志）：GLib.spawn_async
    // 在 GJS 里参数顺序不同且没有完成回调，别用（见 DEVNOTES）。
    _scanAsync: function(done) {
        let applet = this._applet;
        let finish = function() {
            try { if (done) done(); } catch (e) {}
        };
        try {
            applet._runCmd(['python3', applet._appletMetadata.path + '/scripts/scan_themes.py'], finish);
        } catch (e) {
            global.logError("QS scan themes: " + e.message);
            finish();
        }
    },

    update: function(callback) {
        this._updateSchemaNow(
            function() { try { if (callback) callback(); } catch (e) {} });
    },

    _updateSchemaNow: function(finish, presetThemes) {
        let applet = this._applet;
        let self = this;
        // 所有退出路径必须走 done()：_openSettings 靠这个回调开设置窗口，
        // 提前 return 漏掉会导致按钮点了没反应（!changed 是常态路径）。
        let done = function() { try { if (finish) finish(); } catch (e0) {} };
        try {
            let schemaDir = Gio.File.new_for_path(applet._appletMetadata.path);
            try {
                let info = schemaDir.query_info('access::can-write', Gio.FileQueryInfoFlags.NONE, null);
                if (!info.get_attribute_boolean('access::can-write')) {
                    global.log("QS _updateSettingsSchema: read-only install dir, skipping");
                    done();
                    return;
                }
            } catch (e) { done(); return; }

            let themeFile = Gio.File.new_for_path(C.THEMES_CACHE_FILE);
            if (!themeFile.query_exists(null)) {
                // 缓存还没有：异步扫，扫完接着往下走
                self._scanAsync(function() { self._updateSchemaNow(finish); });
                return;
            }
            let themes = presetThemes;
            if (!themes) {
                let [ok, content] = themeFile.load_contents(null);
                if (!ok || !content) {
                    global.log("QS _updateSettingsSchema: failed to read theme file");
                    done();
                    return;
                }
                themes = JSON.parse(ByteArray.toString(content));
            }
            if (!themes.cinnamon) {
                self._scanAsync(function() {
                    try {
                        let [rok, rcontent] = themeFile.load_contents(null);
                        if (rok && rcontent) {
                            self._updateSchemaNow(finish, JSON.parse(ByteArray.toString(rcontent)));
                            return;
                        }
                    } catch (e) {
                        global.logError("QS rescan themes: " + e.message);
                    }
                    self._updateSchemaNow(finish, themes);
                });
                return;
            }

            let schemaFile = Gio.File.new_for_path(applet._appletMetadata.path + '/settings-schema.json');
            if (!schemaFile.query_exists(null)) {
                global.log("QS _updateSettingsSchema: schema file not found");
                done();
                return;
            }
            let [sok, scontent] = schemaFile.load_contents(null);
            if (!sok || !scontent) {
                global.log("QS _updateSettingsSchema: failed to read schema file");
                done();
                return;
            }
            let schema = JSON.parse(ByteArray.toString(scontent));

            let themeKeys = {
                'dark-gtk-theme': themes.gtk,
                'light-gtk-theme': themes.gtk,
                'dark-icon-theme': themes.icon,
                'light-icon-theme': themes.icon,
                'dark-cursor-theme': themes.cursor,
                'light-cursor-theme': themes.cursor,
                'dark-cinnamon-theme': themes.cinnamon,
                'light-cinnamon-theme': themes.cinnamon
            };

            let changed = false;
            for (let key in themeKeys) {
                if (schema[key] && schema[key].type === 'combobox') {
                    let opts = { '(None)': '' };
                    let list = themeKeys[key] || [];
                    for (let i = 0; i < list.length; i++) {
                        opts[list[i]] = list[i];
                    }
                    if (JSON.stringify(schema[key].options) !== JSON.stringify(opts)) {
                        schema[key].options = opts;
                        changed = true;
                    }
                    try {
                        if (applet._settings) applet._settings.setOptions(key, opts);
                    } catch (e2) {}
                }
            }
            if (!changed) { done(); return; }

            let tmp = schemaFile.get_path() + '.tmp';
            let f = Gio.File.new_for_path(tmp);
            let out = f.replace(null, false, Gio.FileCreateFlags.REPLACE_DESTINATION, null);
            out.write(JSON.stringify(schema, null, 4), null);
            out.close(null);
            GLib.rename(tmp, schemaFile.get_path());
        } catch (e) {
            global.logError("QS _updateSettingsSchema: " + e.message);
        }
        done();
    }
};
module.exports = ThemeOptions;
