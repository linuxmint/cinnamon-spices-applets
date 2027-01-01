const Mainloop = imports.mainloop;

const Gio = imports.gi.Gio;
const GLib = imports.gi.GLib;
const ByteArray = imports.byteArray;
const C = require('./constants');
const { REFRESH_MIN_HZ, REFRESH_MAX_HZ } = C;

// 判断"当前就是高刷档"的容差（Hz）：xrandr 报 119.98/143.99 这类
// 带小数的标称值，用整数设置 120/144 比对时必须容差，否则永远判不中
const RATE_TOLERANCE = 2;

// 屏幕刷新率切换：xrandr 只读一次当前输出与可选档位，再切到目标档。
// 目标档来自设置（关闭态 / 启动态两条），实际生效档取"离目标最近"的
// 已有档位——用户填 120 而屏幕只有 119.88 时也能切过去，不会静默失败。
function RefreshRateController(applet) {
    this._applet = applet;
    this._timers = [];
    this._busy = false;
}

RefreshRateController.prototype = {
    __proto__: null,

    // xrandr 仅 X11 可用；Wayland 下整项不出现在开关里
    available: function() {
        if (this._applet._isWayland) return false;
        try { return this._applet._platform.has('xrandr'); } catch (e) { return false; }
    },

    _target: function(key) {
        try {
            let v = parseFloat(this._applet._settings.getValue(key));
            if (!isNaN(v) && v > 0) return v;
        } catch (e) {}
        return null;
    },

    // 解析 xrandr --query：找第一个带 '*' 的活动输出，取它当前分辨率那一行
    // 的全部刷新率（其他分辨率行的档位对当前模式无效，不能混用）
    _parse: function(text) {
        let lines = String(text || '').split('\n');
        let output = '';
        let isPrimary = false;
        let fallback = null;
        for (let i = 0; i < lines.length; i++) {
            let line = lines[i];
            let om = line.match(/^(\S+)\s+connected\b/);
            if (om) {
                output = om[1];
                isPrimary = line.indexOf(' primary ') !== -1;
                continue;
            }
            if (!output || line.indexOf('*') === -1) continue;
            let mm = line.match(/^\s+(\d+x\d+)\s+(.*)$/);
            if (!mm) continue;
            let mode = mm[1];
            let rates = [];
            let current = null;
            let tokens = mm[2].split(/\s+/);
            for (let t = 0; t < tokens.length; t++) {
                let rm = tokens[t].match(/^([\d.]+)([*+]*)$/);
                if (!rm) continue;
                let v = parseFloat(rm[1]);
                if (isNaN(v)) continue;
                rates.push(v);
                if (rm[2].indexOf('*') !== -1) current = v;
            }
            if (current === null || rates.length === 0) continue;
            let found = { output: output, mode: mode, current: current, rates: rates };
            if (isPrimary) return found;
            if (!fallback) fallback = found;
        }
        return fallback;
    },

    _nearest: function(rates, target) {
        let best = null;
        let bestD = Infinity;
        for (let i = 0; i < rates.length; i++) {
            let d = Math.abs(rates[i] - target);
            if (d < bestD) { bestD = d; best = rates[i]; }
        }
        return best;
    },

    // 取活动输出那一整段（含它的所有模式行）：下拉候选要覆盖该输出
    // 支持的全部刷新率，而不只是当前分辨率那一行
    _blockOf: function(text) {
        let lines = String(text || '').split('\n');
        let start = -1;
        for (let i = 0; i < lines.length; i++) {
            if (!/^\S+\s+connected\b/.test(lines[i])) continue;
            if (start === -1) start = i;
            if (lines[i].indexOf(' primary ') !== -1) { start = i; break; }
        }
        if (start === -1) return null;
        let om = lines[start].match(/^(\S+)\s+connected\b/);
        let block = [];
        for (let j = start + 1; j < lines.length; j++) {
            if (/^\S+\s+(connected|disconnected|unknown connection)\b/.test(lines[j])) break;
            block.push(lines[j]);
        }
        return { output: om[1], lines: block };
    },

    _collectRates: function(text) {
        let blk = this._blockOf(text);
        if (!blk) return [];
        let seen = {};
        let rates = [];
        for (let i = 0; i < blk.lines.length; i++) {
            let mm = blk.lines[i].match(/^\s+\d+x\d+\s+(.*)$/);
            if (!mm) continue;
            let tokens = mm[1].split(/\s+/);
            for (let t = 0; t < tokens.length; t++) {
                let rm = tokens[t].match(/^([\d.]+)([*+]*)$/);
                if (!rm) continue;
                let raw = parseFloat(rm[1]);
                if (isNaN(raw)) continue;
                // xrandr 会报 59.94/119.88/143.99 这类 NTSC/时钟误差值，
                // 同一档位常有 8~10 个近似数。按整数归并，下拉里不出现
                // 一串 59.81/59.89/59.93/59.94…（xrandr --rate 取最近档，
                // 填整数同样能切中）
                let v = Math.round(raw);
                if (!(v >= REFRESH_MIN_HZ && v <= REFRESH_MAX_HZ)) continue;
                if (seen[v]) continue;
                seen[v] = true;
                rates.push(v);
            }
        }
        rates.sort(function(a, b) { return a - b; });
        return rates;
    },

    _labelOf: function(v) {
        return v.toString() + ' Hz';
    },

    // 用屏幕实际支持的档位重建两个刷新率下拉（同 theme_options 的做法：
    // 写回 settings-schema.json + 运行态 setOptions，缺一不可）
    updateOptions: function(done) {
        let self = this;
        let finish = function() { try { if (done) done(); } catch (e) {} };
        if (!this.available()) { finish(); return; }
        try {
            this._applet._runCmd(['xrandr', '--query'], function(out) {
                try {
                    self._writeSchemaOptions(self._collectRates(out));
                } catch (e) {
                    global.logError("QS refresh options: " + e.message);
                }
                finish();
            });
        } catch (e2) {
            global.logError("QS refresh scan: " + e2.message);
            finish();
        }
    },

    _writeSchemaOptions: function(rates) {
        if (!rates || rates.length < 2) return;
        let applet = this._applet;
        let keys = ['refresh-rate-normal', 'refresh-rate-high'];
        let opts = {};
        for (let i = 0; i < rates.length; i++) {
            opts[this._labelOf(rates[i])] = String(rates[i]);
        }
        for (let i = 0; i < keys.length; i++) {
            try {
                if (applet._settings) applet._settings.setOptions(keys[i], opts);
            } catch (e) {}
            // 已存的值若不在新档位里（换到低刷屏后常见的 120 → 无此项），
            // 下拉会显示空白/错项，这里改成最接近的现有档位
            try {
                if (applet._settings) {
                    let cur = parseFloat(applet._settings.getValue(keys[i]));
                    if (!isNaN(cur) && !opts[this._labelOf(Math.round(cur))]) {
                        let near = this._nearest(rates, cur);
                        if (near !== null) applet._settings.setValue(keys[i], String(near));
                    }
                }
            } catch (e2) {}
        }

        let schemaPath = applet._appletMetadata.path + '/settings-schema.json';
        let schemaFile = Gio.File.new_for_path(schemaPath);
        if (!schemaFile.query_exists(null)) return;
        try {
            let info = schemaFile.query_info('access::can-write', Gio.FileQueryInfoFlags.NONE, null);
            if (!info.get_attribute_boolean('access::can-write')) {
                global.log("QS refresh options: read-only install dir, schema not rewritten");
                return;
            }
        } catch (e) {
            return;
        }
        let [ok, content] = schemaFile.load_contents(null);
        if (!ok || !content) return;
        let schema;
        try {
            schema = JSON.parse(ByteArray.toString(content));
        } catch (e) {
            global.logError("QS refresh schema parse: " + e.message);
            return;
        }
        let changed = false;
        for (let i = 0; i < keys.length; i++) {
            if (schema[keys[i]] && schema[keys[i]].type === 'combobox') {
                if (JSON.stringify(schema[keys[i]].options) !== JSON.stringify(opts)) {
                    schema[keys[i]].options = opts;
                    changed = true;
                }
            }
        }
        if (!changed) return;
        let tmp = schemaPath + '.tmp';
        let f = Gio.File.new_for_path(tmp);
        let out = f.replace(null, false, Gio.FileCreateFlags.REPLACE_DESTINATION, null);
        out.write(JSON.stringify(schema, null, 4), null);
        out.close(null);
        GLib.rename(tmp, schemaPath);
        global.log("QS refresh options: " + rates.length + " rates from display");
    },

    // 读当前档位并刷新开关外观（构建后调一次、切换确认后调一次）。
    // expect 传入时做一次落地校验：命令 exit=0 却不生效的情况（驱动忽略
    // --rate）以前完全静默，只在日志里留个痕迹
    sync: function(expect) {
        let self = this;
        if (!this.available()) return;
        let high = this._target('refresh-rate-high');
        this._applet._runCmd(['xrandr', '--query'], function(out) {
            let info = self._parse(out);
            if (!info) return;
            if (expect !== null && expect !== undefined &&
                Math.abs(info.current - expect) > RATE_TOLERANCE) {
                global.logError("QS refresh: still " + info.current + "Hz after switching to " +
                                expect + "Hz (xrandr reported success)");
            }
            let on = high !== null && Math.abs(info.current - high) <= RATE_TOLERANCE;
            try { self._applet._toggleMgr.setToggleState('refresh', on); } catch (e) {}
        });
    },

    toggle: function() {
        let self = this;
        if (!this.available() || this._busy) return;
        let high = this._target('refresh-rate-high');
        let low = this._target('refresh-rate-normal');
        if (high === null || low === null) {
            global.logError("QS refresh: rate settings invalid");
            return;
        }
        this._busy = true;
        this._applet._runCmd(['xrandr', '--query'], function(out) {
            let info = self._parse(out);
            if (!info) {
                self._busy = false;
                global.logError("QS refresh: no active output found");
                return;
            }
            let isHigh = Math.abs(info.current - high) <= RATE_TOLERANCE;
            let want = isHigh ? low : high;
            let rate = self._nearest(info.rates, want);
            if (rate === null) {
                self._busy = false;
                global.logError("QS refresh: no rate candidates");
                return;
            }
            global.log("QS refresh: " + info.output + " " + info.current +
                       "Hz -> " + rate + "Hz (want " + want + ")");
            // 必须同时给 --mode：NVIDIA 等驱动对"只给 --rate"会静默忽略
            // （exit=0 但屏幕档位不变，正是旧实现"点了没反应"的原因）
            self._applet._runCmd(
                ['xrandr', '--output', info.output, '--mode', info.mode,
                 '--rate', String(rate)],
                function() {
                    // 给合成器/驱动 400ms 落定再回读，避免读到旧值把开关翻回去
                    self._timers.push(Mainloop.timeout_add(400, function() {
                        self._busy = false;
                        self.sync(rate);
                        return false;
                    }));
                });
        });
    },

    destroy: function() {
        for (let i = 0; i < this._timers.length; i++) {
            try { Mainloop.source_remove(this._timers[i]); } catch (e) {}
        }
        this._timers = [];
        this._busy = false;
    }
};

module.exports = { RefreshRateController: RefreshRateController };
