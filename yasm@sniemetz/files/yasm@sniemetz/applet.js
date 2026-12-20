const Applet     = imports.ui.applet;
const Main       = imports.ui.main;
const PopupMenu  = imports.ui.popupMenu;
const Mainloop   = imports.mainloop;
const Settings   = imports.ui.settings;
const St         = imports.gi.St;
const Clutter    = imports.gi.Clutter;
const GLib       = imports.gi.GLib;
const Util       = imports.misc.util;
const Pango      = imports.gi.Pango;
const GdkPixbuf  = imports.gi.GdkPixbuf;
const Cogl       = imports.gi.Cogl;

// Derive AppletPath and UUID from this file's own location instead of
// hardcoding them, so a checkout can be installed under any UUID (e.g.
// yasm@local for local dev alongside the published yasm@sniemetz) without
// editing the source. GJS exposes the current script's absolute path in
// Error.stack as "@<path>:line:col"; the applet's directory name is its
// UUID by Cinnamon convention.
const AppletPath = (function() {
  const m = (new Error()).stack.match(/@(.*)\/applet\.js:/);
  return m ? m[1] : null;
})();
const UUID = AppletPath.split('/').pop();
const ALERT_NOTIFY_POLLS = 2;  // consecutive alert-level polls before a temp notification fires
imports.searchPath.unshift(AppletPath);

// Graph colors — edit here to retheme all canvas graphs at once.
// Values are [red, green, blue, alpha] in 0-1 range for Cairo.
const C = {
  ok:     [0.35, 0.90, 0.35, 0.85],  // green  — default / below warn
  warn:   [1.00, 0.75, 0.10, 0.90],  // amber  — warn threshold
  alert:  [1.00, 0.20, 0.20, 0.90],  // red    — alert threshold
  blue:   [0.40, 0.70, 1.00, 0.85],  // TX / disk I/O
  purple: [0.70, 0.50, 1.00, 0.85],  // RX
  draw:   [1.00, 0.40, 0.40, 0.85],  // battery draw / discharge
};

const { MetricsManager } = imports.lib.metricsManager;
const { parseList, _ } = imports.lib.util;
const fileutil      = imports.lib.fileutil;
const Discover      = imports.lib.discover;
const UptimeMetric  = imports.lib.metrics.uptime;
const BatteryMetric = imports.lib.metrics.battery;
const CpuMetric     = imports.lib.metrics.cpu;
const MemoryMetric  = imports.lib.metrics.memory;
const DiskMetric    = imports.lib.metrics.disk;
const NetworkMetric = imports.lib.metrics.network;
const FanMetric     = imports.lib.metrics.fan;
const ProcessMetric = imports.lib.metrics.processes;
const GpuMetric     = imports.lib.metrics.gpu;
const StripModule   = imports.lib.strip;

// set_text that skips the relayout when the text is unchanged (polling
// re-sends mostly identical strings every tick).
function setTextIfChanged(actor, text) {
  if (actor.get_text() !== text) actor.set_text(text);
}

var LaptopTooltip = class LaptopTooltip {
  constructor(owner, orientation) {
    this._owner       = owner;
    this._orientation = orientation;
    this._rowWidgets  = [];

    this._box = new St.BoxLayout({ vertical: true, reactive: false });
    this._box.add_style_class_name('yasm-tooltip');
    global.stage.add_actor(this._box);
    this._box.hide();

    this._eSig = owner.connect('enter-event', () => this._show());
    this._lSig = owner.connect('leave-event', () => this._box.hide());
    this._rSig = owner.connect('button-press-event', (_a, ev) => {
      if (ev.get_button() === 3 && this._box.visible) { this._box.hide(); }
      return Clutter.EVENT_PROPAGATE;
    });
  }

  // items: [{type:'text', html} | {type:'graph', left, right, series, height, mode}]
  // series: [{vals, color, dir, maxV}]  dir: 'up'(default)|'down'
  // mode: 'up'(default) | 'bidir' (center-split, series[0]=up series[1]=down) | 'stacked'
  setContent(items) {
    const cur = this._rowWidgets;
    if (cur.length === items.length && cur.every((rw, i) => rw.type === items[i].type)) {
      items.forEach((item, i) => this._updateRow(cur[i], item));
      return;
    }
    for (const rw of cur) {
      try { this._box.remove_actor(rw.actor); rw.actor.destroy(); } catch(e) {}
    }
    this._rowWidgets = [];
    for (const item of items) {
      const rw = this._createRow(item);
      this._box.add_actor(rw.actor);
      this._rowWidgets.push(rw);
    }
  }

  set_text(text) { this.setContent([{ type: 'text', html: text || '' }]); }

  // Disable the hover-to-show behaviour without destroying the tooltip.
  // Used by single-tile-mode: the collapsed source tile should surface
  // the strip overlay instead of its own tooltip, but setContent() calls
  // from the polling loop must still succeed on an inert tooltip.
  disableHover() {
    if (this._hoverDisabled) return;
    this._hoverDisabled = true;
    try { this._owner.disconnect(this._eSig); } catch(e) {}
    try { this._owner.disconnect(this._lSig); } catch(e) {}
    try { this._box.hide(); } catch(e) {}
  }

  // Imperative hide — called by SingleTileStrip when it closes, so inner
  // tile tooltips don't linger past the strip they belong to.
  hide() { try { this._box.hide(); } catch(e) {} }

  // Reposition relative to a different anchor rect than the owner tile's
  // own geometry. Used by single-tile-mode to place inner-tile tooltips
  // on the free side of the strip overlay rather than overlapping it.
  // Pass null to clear the override.
  setAnchor(anchor) { this._anchor = anchor; }

  _createRow(item) {
    if (item.type === 'text') {
      const lbl = new St.Label();
      lbl.add_style_class_name('yasm-tooltip-text');
      lbl.clutter_text.use_markup     = true;
      lbl.clutter_text.line_wrap      = true;
      lbl.clutter_text.line_wrap_mode = Pango.WrapMode.WORD_CHAR;
      try { lbl.clutter_text.set_markup(item.html || ''); } catch(e) { lbl.set_text(item.html || ''); }
      return { type: 'text', actor: lbl, lbl, html: item.html || '' };
    }
    // type === 'graph' — horizontal row: [leftLbl] [canvas] [rightLbl]
    const hbox = new St.BoxLayout({ vertical: false });
    hbox.add_style_class_name('yasm-graph-row');
    let _styles = "";
      if (item.marginTop) _styles += `margin-top: ${item.marginTop}px;`;
      if (item.marginBottom) _styles += `margin-bottom: ${item.marginBottom}px;`;
    if (_styles) hbox.set_style(_styles);
    const leftLbl = new St.Label({ text: item.left || '' });
    leftLbl.add_style_class_name('yasm-graph-label');
    leftLbl.clutter_text.ellipsize = Pango.EllipsizeMode.NONE;
    leftLbl.set_x_align(Clutter.ActorAlign.END);
    if (!item.left) leftLbl.hide();
    hbox.add_actor(leftLbl);

    const sh = { series: item.series || [], mode: item.mode || 'up', splitFrac: item.splitFrac };
    const canvas = new St.DrawingArea({ width: item.canvasWidth || 180, height: item.height || 20 });
    canvas.add_style_class_name('yasm-graph-canvas');
    if (item.dir) canvas.add_style_class_name(item.dir);
    canvas.connect('repaint', area => {
      const ctx = area.get_context();
      try { this._paintSeries(ctx, area.get_width(), area.get_height(), sh.series, sh.mode, sh.splitFrac); }
      finally { ctx.$dispose(); }
    });
    hbox.add_actor(canvas);

    const rightLbl = new St.Label({ text: item.right || '' });
    rightLbl.add_style_class_name('yasm-graph-label');
    rightLbl.clutter_text.ellipsize = Pango.EllipsizeMode.NONE;
    if (!item.right) rightLbl.hide();
    hbox.add_actor(rightLbl);

    return { type: 'graph', actor: hbox, leftLbl, canvas, rightLbl, sh };
  }

  _updateRow(rw, item) {
    if (item.type === 'text') {
      const html = item.html || '';
      if (rw.html === html) return;
      rw.html = html;
      try { rw.lbl.clutter_text.set_markup(html); }
      catch(e) { rw.lbl.set_text(html); }
    } else {
      setTextIfChanged(rw.leftLbl, item.left || '');
      if (item.left) { rw.leftLbl.show(); } else { rw.leftLbl.hide(); }
      setTextIfChanged(rw.rightLbl, item.right || '');
      if (item.right) { rw.rightLbl.show(); } else { rw.rightLbl.hide(); }
      rw.sh.series    = item.series || [];
      rw.sh.mode      = item.mode || 'up';
      rw.sh.splitFrac = item.splitFrac;
      rw.canvas.queue_repaint();
    }
  }

  _paintSeries(ctx, w, h, series, mode, splitFrac) {
    if (!series || series.length === 0) return;
    const barW = 1;
    const n    = Math.floor(w / barW);
    const p95  = arr => {
      const s = arr.filter(v => v != null && v > 0).sort((a, b) => a - b);
      return s.length ? (s[Math.floor(s.length * 0.95)] || s[s.length - 1]) : 0;
    };

    if (mode === 'bidir') {
      const mid = splitFrac !== undefined ? Math.round(splitFrac * h) : Math.round(h / 2);
      const [cr, cg, cb] = (series[0] && series[0].color) || [1, 1, 1];
      ctx.setSourceRGBA(cr, cg, cb, 0.2);
      ctx.rectangle(0, mid - 0.5, w, 1);
      ctx.fill();

      for (const s of series) {
        const [r, g, b, a] = s.color || [1, 1, 1, 0.85];
        ctx.setSourceRGBA(r, g, b, a);
        const vals = (s.vals || []).slice(-n);
        const maxV  = Math.max(p95(vals.filter(v => v != null)), 0.1);
        const avail = s.dir === 'down' ? (h - mid - 1) : (mid - 1);
        const sc    = v => Math.min(avail, Math.max(1, v / maxV * avail));
        const startX = w - vals.length * barW;
        vals.forEach((v, i) => {
          if (!v) return;
          const bh = sc(v);
          const x  = startX + i * barW;
          if (s.dir === 'down') { ctx.rectangle(x, mid,      barW, bh); }
          else                  { ctx.rectangle(x, mid - bh, barW, bh); }
          ctx.fill();
        });
      }

    } else if (mode === 'stacked') {
      const s0 = series[0] || {}, s1 = series[1] || {};
      const v0 = (s0.vals || []).slice(-n);
      const v1 = (s1.vals || []).slice(-n);
      const len = Math.max(v0.length, v1.length);
      const startX = w - len * barW;
      for (let i = 0; i < len; i++) {
        const a = v0[i] != null ? v0[i] : 0;
        const b = v1[i] != null ? v1[i] : 0;
        const total = (a + b) || 1;
        const h0 = Math.round((a / total) * h);
        const h1 = h - h0;
        const x  = startX + i * barW;
        if (h0 > 0) {
          const [r, g, bv, al] = s0.color || C.draw;
          ctx.setSourceRGBA(r, g, bv, al);
          ctx.rectangle(x, h - h0, barW, h0);
          ctx.fill();
        }
        if (h1 > 0) {
          const [r, g, bv, al] = s1.color || C.ok;
          ctx.setSourceRGBA(r, g, bv, al);
          ctx.rectangle(x, h - h0 - h1, barW, h1);
          ctx.fill();
        }
      }

    } else { // 'up' / 'down' — single series
      const s0 = series[0] || {};
      const vals = (s0.vals || []).slice(-n);
      const nonNull = vals.filter(v => v != null && v > 0);
      const maxV = s0.maxV !== undefined ? s0.maxV : Math.max(p95(nonNull), 0.1);
      const sc = v => Math.min(h - 1, Math.max(1, v / maxV * (h - 1)));
      const startX = w - vals.length * barW;
      const down = s0.dir === 'down';
      const defColor = s0.color || [1, 1, 1, 0.85];
      const thr = s0.thresholds;
      vals.forEach((v, i) => {
        if (v == null || v === 0) return;
        const bh = sc(v);
        let col;
        if (thr) {
          const lvl = thr.inverted
            ? (v <= thr.alert ? 'alert' : v <= thr.warn ? 'warn' : 'ok')
            : (v >= thr.alert ? 'alert' : v >= thr.warn ? 'warn' : 'ok');
          col = lvl === 'alert' ? C.alert
              : lvl === 'warn'  ? C.warn
              : defColor;
        } else {
          col = defColor;
        }
        ctx.setSourceRGBA(...col);
        ctx.rectangle(startX + i * barW, down ? 0 : h - bh, barW, bh);
        ctx.fill();
      });
    }
  }

  _show() {
    this._box.show();
    const [ox, oy] = this._owner.get_transformed_position();
    const [ow, oh] = this._owner.get_transformed_size();
    const [bw, bh] = this._box.get_size();
    const monitor  = Main.layoutManager.primaryMonitor;

    let x, y;
    const anchorRect = typeof this._anchor === 'function' ? this._anchor() : this._anchor;
    if (anchorRect) {
      // Single-tile-mode: anchor is the strip overlay. Place the tooltip on
      // whichever horizontal side has more room so it never covers the strip.
      const spaceRight = (monitor.x + monitor.width)  - (anchorRect.x + anchorRect.w);
      const spaceLeft  = anchorRect.x - monitor.x;
      if (spaceRight >= bw || spaceRight >= spaceLeft) {
        x = anchorRect.x + anchorRect.w;
      } else {
        x = anchorRect.x - bw;
      }
      y = oy; // align vertically with the hovered tile, not the strip
    } else if (this._orientation === St.Side.LEFT) {
      // Vertical panels: place the tooltip beside the tile so it doesn't
      // cover the panel or the icons above/below.
      x = ox + ow;
      y = oy;
    } else if (this._orientation === St.Side.RIGHT) {
      x = ox - bw;
      y = oy;
    } else {
      x = ox;
      y = this._orientation === St.Side.TOP ? oy + oh : oy - bh;
    }

    // Clamp so the whole tooltip stays on the primary monitor.
    x = Math.max(monitor.x, Math.min(x, monitor.x + monitor.width  - bw));
    y = Math.max(monitor.y, Math.min(y, monitor.y + monitor.height - bh));
    this._box.set_position(Math.round(x), Math.round(y));
    // Keep the tooltip above any later-added stage siblings (notably the
    // single-tile-mode strip overlay, which otherwise obscures the tooltip
    // for a tile that lives inside the strip).
    try {
      const parent = this._box.get_parent();
      if (parent && parent.set_child_above_sibling) {
        parent.set_child_above_sibling(this._box, null);
      }
    } catch(e) {}
  }

  destroy() {
    try { this._owner.disconnect(this._eSig); } catch(e) {}
    try { this._owner.disconnect(this._lSig); } catch(e) {}
    try { this._owner.disconnect(this._rSig); } catch(e) {}
    this._rowWidgets = [];
    global.stage.remove_actor(this._box);
    try { this._box.destroy(); } catch(e) {}
  }
};

// Maps section key → default icon filename
const ICON_FILES = {
  uptime: 'up_default.png', battery: 'bat_default.png', cpu: 'cpu_default.png',
  memory: 'mem_default.png', disk: 'disk_default.png', network: 'net_default.png',
  fan: 'fan_default.png', gpu: 'gpu_default.png',
};

var SECTIONS = [
  { key: 'uptime'  },
  { key: 'cpu'     },
  { key: 'battery' },
  { key: 'memory'  },
  { key: 'disk'    },
  { key: 'network' },
  { key: 'fan'     },
  { key: 'gpu'     },
];

// Load a PNG/SVG file into a Clutter.Actor using GdkPixbuf + Clutter.Image.
// Avoids St.Icon (goes through GTK icon theme) and CSS url() (unreliable in Clutter).
function makeIconActor(path, size) {
  try {
    const pb    = GdkPixbuf.Pixbuf.new_from_file_at_scale(path, size, size, true);
    const img   = new Clutter.Image();
    img.set_bytes(
      pb.get_pixels(),
      pb.get_has_alpha() ? Cogl.PixelFormat.RGBA_8888 : Cogl.PixelFormat.RGB_888,
      pb.get_width(), pb.get_height(), pb.get_rowstride()
    );
    const actor = new St.Widget({ width: size, height: size });
    actor.set_content(img);
    actor.set_y_align(Clutter.ActorAlign.CENTER);
    actor.add_style_class_name('yasm-tile-icon');
    return actor;
  } catch(e) {
    log(`[yasm] makeIconActor failed for ${path}: ${e}`);
    return null;
  }
}

class YasmApplet extends Applet.Applet {
  constructor(metadata, orientation, panelHeight, instanceId) {
    super(orientation, panelHeight, instanceId);
    // Advertise support for both horizontal and vertical panels — Cinnamon
    // reads this via getAllowedLayout(), NOT via metadata.json's
    // panel-orientation-support field (which is checked by nothing).
    this.setAllowedLayout(Applet.AllowedLayout.BOTH);
    this._orientation = orientation;

    this._instanceId = instanceId;
    this._alertStreaks = {};  // key → consecutive polls at alert level (see _alertSustained)
    this._rateLimits   = {};  // key → last-fire monotonic ms (see _rateLimit)
    this._launchHandles = new Set();
    this._settings = new Settings.AppletSettings(this, UUID, instanceId);
    this._bindSettings();
    this._pausedApplied = !!this._pollingPaused;   // state the UI/timers currently reflect
    this._autoScanIfEmpty();
    this._buildSections();

    // Master off switch: same setting as the General-tab toggle, kept in
    // sync both ways. Cinnamon appends its own About/Configure/Remove items
    // after anything added here.
    this._pauseMenuItem = new PopupMenu.PopupSwitchMenuItem(_("Pause polling"), !!this._pollingPaused);
    this._pauseMenuItem.connect('toggled', (item, state) => {
      if (state === !!this._pollingPaused) return;
      this._settings.setValue('polling-paused', state);
      // setValue may not fire the bind callback for our own write; the
      // handler is idempotent, so call it explicitly.
      this._pollingPaused = state;
      this._onPausedChanged();
    });
    this._applet_context_menu.addMenuItem(this._pauseMenuItem);

    this._manager = new MetricsManager(this, (data, history) => {
      this._updateSections(data, history);
    });

    this._startPolling();   // no-op while paused
  }

  // Cooldown-style rate limiter. Returns true (and starts the cooldown)
  // if `cooldownMs` has elapsed since the last successful fire for `key`;
  // returns false otherwise. Use _rateLimitReset(key) when the triggering
  // condition clears so the next re-entry can fire immediately.
  _rateLimit(key, cooldownMs) {
    const now = GLib.get_monotonic_time() / 1000;  // ms
    if ((now - (this._rateLimits[key] || 0)) <= cooldownMs) return false;
    this._rateLimits[key] = now;
    return true;
  }

  _rateLimitReset(key) { this._rateLimits[key] = 0; }

  // Counts consecutive polls with active=true; true once ALERT_NOTIFY_POLLS reached.
  // Any poll with active=false resets the streak.
  _alertSustained(key, active) {
    this._alertStreaks[key] = active ? (this._alertStreaks[key] || 0) + 1 : 0;
    return this._alertStreaks[key] >= ALERT_NOTIFY_POLLS;
  }

  _getColoredIconSize() {
    // Icons in compact mode are load-bearing (no text alongside), so a
    // 60% multiplier ends up dominating the panel. Shrink to 45% there.
    const mult = this._useCompactMode() ? 0.45 : 0.6;
    return Math.max(16, Math.round((this._panelHeight || 40) * mult));
  }


  _autoScanIfEmpty() {
    const empty = l => parseList(l).length === 0;
    if (empty(this._batteryList) || empty(this._netList) ||
        empty(this._fanHwmonList) || empty(this._cpuHwmonList) ||
        empty(this._diskList))
      this.refreshSources();
  }

  _bindSettings() {
    const bind = (key, prop, cb) => this._settings.bind(key, prop, cb || null);
    bind('refresh-interval', '_refreshInterval', () => this._restartPolling());
    bind('polling-paused',   '_pollingPaused',   () => this._onPausedChanged());
    bind('panel-separator',   '_separator');
    bind('compact-mode',      '_compactMode', () => this._rebuildSections());
    bind('single-tile-mode',        '_singleTileMode',       () => this._onSingleTileModeChanged());
    bind('single-tile-pick',        '_singleTileSource',     () => this._rebuildSections());
    bind('single-tile-custom-text', '_singleTileCustomText', () => this._rebuildSections());
    bind('uptime-load-label', '_uptimeLoadLabel');
    bind('battery-list',      '_batteryList',    () => this._restartManager());
    bind('net-list',         '_netList');
    bind('disk-list',        '_diskList');
    bind('fan-hwmon-list',   '_fanHwmonList', () => this._restartManager());
    bind('cpu-hwmon-list',   '_cpuHwmonList', () => this._restartManager());

    bind('load-warn',      '_loadWarn');
    bind('load-alert',     '_loadAlert');
    bind('cpu-temp-warn',  '_cpuTempWarn');
    bind('cpu-temp-alert', '_cpuTempAlert');
    bind('cpu-temp-alert-notify', '_cpuTempAlertNotify');
    bind('cpu-use-warn',   '_cpuUseWarn');
    bind('cpu-use-alert',  '_cpuUseAlert');
    bind('gpu-temp-warn',  '_gpuTempWarn');
    bind('gpu-temp-alert', '_gpuTempAlert');
    bind('gpu-temp-alert-notify', '_gpuTempAlertNotify');
    bind('gpu-show-igpu',      '_gpuShowIgpu',     () => {
      // Label fields depend on gpu-custom-labels only; reset it so they hide with the iGPU option
      if (!this._gpuShowIgpu && this._gpuCustomLabels) this._settings.setValue('gpu-custom-labels', false);
      this._rebuildSections();
    });
    bind('gpu-custom-labels',  '_gpuCustomLabels', () => this._rebuildSections());
    bind('gpu-label-igpu',     '_gpuLabelIgpu',    () => this._rebuildSections());
    bind('gpu-label-dgpu',     '_gpuLabelDgpu',    () => this._rebuildSections());
    bind('bat-warn',       '_batWarn');
    bind('bat-alert',      '_batAlert');

    for (const { key } of SECTIONS) {
      bind(`${key}-enabled`, `_${key}Enabled`);
      bind(`${key}-display`, `_${key}Display`, () => this._rebuildSections());
      bind(`${key}-label`,   `_${key}SectionLabel`, () => this._rebuildSections());
    }
    // Load avg display is a sub-control of the uptime tile, not a separate section
    bind('load-display', '_loadDisplay', () => this._rebuildSections());
  }

  // Called by the Refresh Sources button in settings
  refreshSources() {
    const bats   = Discover.discoverBatteries(fileutil);
    const ifaces = Discover.discoverNetInterfaces(fileutil);

    const newBats = bats.map(d => ({ enabled: true, device: d, label: '' }));
    this._settings.setValue('battery-list',
      Discover.mergeLists(newBats, parseList(this._batteryList), 'device'));

    const newIfaces = ifaces.map(i => ({ enabled: true, iface: i, label: '' }));
    this._settings.setValue('net-list',
      Discover.mergeLists(newIfaces, parseList(this._netList), 'iface'));

    const fanChips = FanMetric.findFanChips(fileutil);
    const newFans  = fanChips.map(c => ({ enabled: true, hwmon: String(c.hwmon), name: c.name }));
    this._settings.setValue('fan-hwmon-list',
      Discover.mergeHwmonLists(newFans, parseList(this._fanHwmonList)));

    const cpuChips = CpuMetric.findCpuTempChips(fileutil);
    const newCpu   = cpuChips.map(c => ({ enabled: true, hwmon: String(c.hwmon), name: c.name }));
    this._settings.setValue('cpu-hwmon-list',
      Discover.mergeHwmonLists(newCpu, parseList(this._cpuHwmonList)));

    const diskDevs = Discover.discoverDiskDevices(fileutil);
    const newDisks = diskDevs.map(d => ({ enabled: true, device: d }));
    this._settings.setValue('disk-list',
      Discover.mergeLists(newDisks, parseList(this._diskList), 'device'));
  }

  enableRapl() {
    const script = `${AppletPath}/setup-rapl.sh`;
    fileutil.spawnAsync(['pkexec', 'bash', script], result => {
      // result is null on error, stdout string on success
      this._restartTimeout = Mainloop.timeout_add_seconds(1, () => { this._restartTimeout = null; this._restartManager(); return GLib.SOURCE_REMOVE; });
    });
  }

  _isVertical() {
    return this._orientation === St.Side.LEFT || this._orientation === St.Side.RIGHT;
  }

  // Compact mode: icons only, no text labels. Triggers:
  //   - Vertical panel (always) — narrow panels cannot fit tile text.
  //   - compact-mode setting = 'icon' (user override on horizontal panels).
  // In text mode the per-tile `<section>-display` switch chooses icon vs
  // label; in compact mode the icon is forced on every tile regardless.
  _useCompactMode() {
    if (this._compactMode === 'text') return false;
    if (this._compactMode === 'icon') return true;
    return this._isVertical(); // 'auto'
  }

  on_orientation_changed(orientation) {
    this._orientation = orientation;
    this._rebuildSections();
  }

  on_panel_height_changed() {
    this._rebuildSections();
  }

  _rebuildSections() {
    this._destroyStrip();
    if (this._sections) {
      for (const { tooltip } of Object.values(this._sections))
        try { tooltip.destroy(); } catch(e) {}
    }
    this.actor.get_children().forEach(c => this.actor.remove_actor(c));
    this._buildSections();
    if (this._manager && !this._pollingPaused) this._manager.collect();
  }

  _buildSections() {
    // Always clean up first — constructor callbacks may have already built sections
    this._destroyStrip();
    if (this._sections) {
      for (const { tooltip } of Object.values(this._sections))
        try { tooltip.destroy(); } catch(e) {}
    }
    this.actor.get_children().forEach(c => this.actor.remove_actor(c));

    this._sections = {};
    const vertical       = this._isVertical();
    const compactUser    = this._useCompactMode();
    // In single-tile-mode the strip's inner tiles should always show both
    // icon and text — the strip is a floating overlay that's never
    // space-constrained, so forcing compact there would hide the labels
    // the user came to see. Compact styling then applies only to the
    // trigger tile built later in _applySingleTileMode().
    const willHaveStrip  = !!this._singleTileMode && this._enabledKeys().length > 1;
    const compact        = willHaveStrip ? false : compactUser;
    this.actor.vertical  = vertical;
    this.actor.add_style_class_name('yasm-box');

    for (const { key } of SECTIONS) {
      const sep = new St.Label({ text: this._separator || '  |  ' });
      sep.hide();
      sep.add_style_class_name('yasm-sep');
      sep.set_y_align(Clutter.ActorAlign.CENTER);
      sep.set_y_expand(true);
      this.actor.add_actor(sep);

      // Tile: BoxLayout containing [icon?] + label — the whole tile is one reactive actor
      const tile = new St.BoxLayout({ reactive: true, track_hover: true });
      tile.hide();
      tile.add_style_class_name('yasm-label');
      tile.add_style_class_name('threshold-ok');
      if (vertical) tile.add_style_class_name('yasm-label-vertical');
      if (compact)  tile.add_style_class_name('yasm-label-compact');
      tile.set_y_align(Clutter.ActorAlign.CENTER);

      const iconSize = this._getColoredIconSize();
      const pad = Math.max(1, Math.round(iconSize * 0.12));
      const brd = Math.max(1, Math.round(iconSize * 0.06));
      const spc = Math.max(2, Math.round(iconSize * 0.12));
      tile.set_style(`padding: ${pad}px ${pad + 2}px; border-width: ${brd}px;`);
      tile.spacing = spc;

      // Compact mode forces the icon on regardless of per-tile display switch,
      // since hiding both icon and text would produce an empty tile.
      const showIcon  = compact || !!this[`_${key}Display`];
      const iconPath  = showIcon ? `${AppletPath}/icons/${ICON_FILES[key]}` : null;
      const iconActor = iconPath ? makeIconActor(iconPath, iconSize) : null;
      if (iconActor) {
        // In compact mode, the uptime tile drops its clock icon so only the
        // load icon (added below) remains — clock face is redundant when the
        // uptime text is hidden anyway.
        if (compact && key === 'uptime') iconActor.hide();
        tile.add_actor(iconActor);
      } else {
        tile.add_actor(new St.Widget({ width: 0, height: iconSize }));
      }

      // Battery: pre-load both bat/ac images for dynamic charging-state swap
      let acIconImage  = null;
      let batIconImage = null;
      if (key === 'battery' && showIcon) {
        batIconImage = iconActor ? iconActor.get_content() : null;
        try {
          const pb = GdkPixbuf.Pixbuf.new_from_file_at_scale(
            `${AppletPath}/icons/ac_default.png`, iconSize, iconSize, true);
          acIconImage = new Clutter.Image();
          acIconImage.set_bytes(pb.get_pixels(),
            pb.get_has_alpha() ? Cogl.PixelFormat.RGBA_8888 : Cogl.PixelFormat.RGB_888,
            pb.get_width(), pb.get_height(), pb.get_rowstride());
        } catch(e) {}
      }

      // Uptime text label (time portion only, e.g. "1h 5m")
      const label = new St.Label({ text: '' });
      label.clutter_text.ellipsize = Pango.EllipsizeMode.END;
      label.add_style_class_name('yasm-tile-text');
      label.set_y_align(Clutter.ActorAlign.CENTER);
      if (compact) label.hide();
      tile.add_actor(label);

      // Uptime tile: separator + load icon/spacer + load label after the time value
      let loadLabel = null;
      if (key === 'uptime') {
        const sepActor = new St.Label({ text: ' | ' });
        sepActor.set_y_align(Clutter.ActorAlign.CENTER);
        if (compact) sepActor.hide();
        tile.add_actor(sepActor);

        const showLoadIcon = !!this._loadDisplay;
        const loadActor = showLoadIcon
          ? makeIconActor(`${AppletPath}/icons/load_default.png`, iconSize)
          : null;
        if (loadActor) {
          tile.add_actor(loadActor);
        } else {
          tile.add_actor(new St.Widget({ width: 0, height: iconSize }));
        }

        loadLabel = new St.Label({ text: '' });
        loadLabel.set_y_align(Clutter.ActorAlign.CENTER);
        if (compact) loadLabel.hide();
        tile.add_actor(loadLabel);
      }

      const tooltip = new LaptopTooltip(tile, this._orientation);
      tooltip.set_text('…loading…');

      if (key === 'uptime') {
        tile.connect('button-press-event', (actor, event) => {
          if (event.get_button() !== 1) return Clutter.EVENT_PROPAGATE;
          if (global.settings.get_boolean('panel-edit-mode')) return Clutter.EVENT_PROPAGATE;
          // In single-tile-mode the strip is a Cinnamon chrome actor that
          // currently holds the pointer context; spawning a new window
          // while it's up triggers Mutter's focus-steal prevention and
          // the terminal opens behind the foreground app. Close the
          // strip first so the terminal gets focus.
          if (this._strip) this._strip.close();
          this._launchAndRaise(['x-terminal-emulator', '-e', 'top'],
            /terminal|xterm|alacritty|konsole|kitty|tilix|wezterm/);
          return Clutter.EVENT_STOP;
        });
      }

      this.actor.add_actor(tile);
      this._sections[key] = { sep, tile, label, tooltip, loadLabel, iconActor, acIconImage, batIconImage };
    }

    this._applySingleTileMode();
    this._pausedTile = null;   // old actor was removed with the rebuild
    if (this._pollingPaused) this._showPausedView();
  }

  // ---- Pause (master off switch) -----------------------------------------

  _onPausedChanged() {
    const paused = !!this._pollingPaused;
    if (paused === !!this._pausedApplied) return;
    this._pausedApplied = paused;
    if (this._pauseMenuItem && this._pauseMenuItem.state !== paused)
      this._pauseMenuItem.setToggleState(paused);
    if (paused) {
      this._cancelPollingTimers();
      if (this._manager) this._manager.pause();
      this._showPausedView();
    } else {
      this._hidePausedView();
      if (this._manager) this._manager.resume();
      this._restartPolling();   // immediate collect repaints the tiles
    }
  }

  // While paused, one tile stands in for all of them: N identical
  // "paused" tiles would say nothing. It takes the first tile's place;
  // the single-tile trigger is hidden too, so the strip cannot open.
  // Click does nothing and there is no tooltip.
  _showPausedView() {
    if (this._pausedTile) return;
    if (this._strip) this._strip.close();
    for (const s of Object.values(this._sections || {})) {
      s.tile.hide();
      s.sep.hide();
    }
    if (this._trigger) this._trigger.tile.hide();

    const compact  = this._useCompactMode();
    const iconSize = this._getColoredIconSize();
    const tile = new St.BoxLayout({ reactive: false });
    tile.add_style_class_name('yasm-label');
    tile.add_style_class_name('threshold-ok');
    if (this._isVertical()) tile.add_style_class_name('yasm-label-vertical');
    if (compact)            tile.add_style_class_name('yasm-label-compact');
    tile.set_y_align(Clutter.ActorAlign.CENTER);
    // Vertical panels stretch children to panel width; shrink-wrap so the
    // border hugs the emoji instead of leaving blank space beside it.
    if (this._isVertical()) tile.set_x_align(Clutter.ActorAlign.CENTER);
    const pad = Math.max(1, Math.round(iconSize * 0.12));
    const brd = Math.max(1, Math.round(iconSize * 0.06));
    tile.set_style(`padding: ${pad}px ${pad + 2}px; border-width: ${brd}px;`);
    tile.spacing = Math.max(2, Math.round(iconSize * 0.12));

    const icon = new St.Label({ text: '\u23F8' });
    icon.add_style_class_name('yasm-tile-emoji');
    icon.set_y_align(Clutter.ActorAlign.CENTER);
    icon.set_style(
      `font-size: ${iconSize}px; ` +
      `font-family: "Noto Color Emoji", "Twemoji Mozilla", "Apple Color Emoji", "Segoe UI Emoji", sans-serif;`);
    tile.add_actor(icon);
    if (!compact) {
      const label = new St.Label({ text: _("paused") });
      label.add_style_class_name('yasm-tile-text');
      label.set_y_align(Clutter.ActorAlign.CENTER);
      // Explicit gap: tile.spacing alone does not separate the two here.
      label.set_style(`margin-left: ${Math.max(2, Math.round(iconSize * 0.2))}px;`);
      tile.add_actor(label);
    }
    this.actor.insert_child_at_index(tile, 0);
    this._pausedTile = tile;
  }

  _hidePausedView() {
    if (this._pausedTile) {
      try { this.actor.remove_actor(this._pausedTile); this._pausedTile.destroy(); } catch(e) {}
      this._pausedTile = null;
    }
    // Section tiles are re-shown by the next _updateSections; the trigger
    // tile is not touched there.
    if (this._trigger) this._trigger.tile.show();
  }

  // When the user turns off single-tile mode, reset the trigger-icon
  // dropdown back to 'auto'. This also hides the Custom-text entry
  // (which depends on single-tile-pick=custom-text) — otherwise it
  // would linger visible after mode is switched off, because Cinnamon's
  // schema dependency is single-condition only.
  _onSingleTileModeChanged() {
    if (!this._singleTileMode && this._singleTileSource !== 'auto') {
      // setValue triggers the single-tile-pick callback → rebuild runs
      // through that path; no explicit rebuild needed here.
      this._settings.setValue('single-tile-pick', 'auto');
      return;
    }
    this._rebuildSections();
  }

  _enabledKeys() {
    return SECTIONS.filter(({ key }) => !!this[`_${key}Enabled`]).map(({ key }) => key);
  }

  // Resolve the single-tile-source setting against the currently enabled
  // monitors. 'custom-text' is a sentinel for a static emoji/icon trigger that
  // doesn't mirror any section. 'auto', an unknown value, or a disabled
  // selection all fall back to the first enabled key. Returns null only
  // if nothing is enabled and 'custom-text' isn't chosen.
  _resolveSingleTileSource() {
    const choice = this._singleTileSource;
    if (choice === 'custom-text') return 'custom-text';
    const enabled = this._enabledKeys();
    if (enabled.length === 0) return null;
    if (choice && choice !== 'auto' && enabled.includes(choice)) return choice;
    return enabled[0];
  }

  _applySingleTileMode() {
    if (!this._singleTileMode) return;
    const enabled = this._enabledKeys();
    const source  = this._resolveSingleTileSource();
    if (!source) return;
    // In 'custom-text' mode the trigger is independent of the sections, so
    // one tile in the strip is still useful. For section-sourced mode
    // the trigger IS the one section, so a single enabled monitor
    // means nothing worth collapsing.
    if (source === 'custom-text' ? enabled.length === 0 : enabled.length <= 1) return;

    this._strip = new StripModule.SingleTileStrip(this);

    // Reparent every enabled tile (including the source) into the strip.
    // Separators are deliberately NOT reparented — a vertical overlay
    // doesn't need the per-tile text separators the horizontal panel uses.
    // The sep actors stay in the panel and are kept hidden via the
    // s.inStrip flag below. The tooltip ref lets the strip hide it on
    // close and reposition it on the free side of the strip.
    for (const key of enabled) {
      const s = this._sections[key];
      try { this.actor.remove_actor(s.tile); } catch(e) {}
      this._strip.addTile(null, s.tile, s.tooltip);
      s.inStrip = true;
    }

    // Build a lightweight trigger proxy that mirrors the source section's
    // icon + text each poll. Lives in the panel; hover + click wire into
    // the strip. Respects compact-mode independently of strip tiles.
    this._trigger = this._buildTriggerTile(source);
    this.actor.add_actor(this._trigger.tile);
    this._strip.attachTo(this._trigger.tile);
  }

  // Build the collapsed-view proxy tile. Mirrors the structural styling of
  // a normal section tile so the panel looks consistent, but holds no
  // metric logic — _syncTriggerTile() copies live state from the source
  // section each polling cycle.
  _buildTriggerTile(sourceKey) {
    const compact  = this._useCompactMode();
    const iconMult = compact ? 0.45 : 0.6;
    const iconSize = Math.max(16, Math.round((this._panelHeight || 40) * iconMult));

    const tile = new St.BoxLayout({ reactive: true, track_hover: true });
    tile.add_style_class_name('yasm-label');
    tile.add_style_class_name('threshold-ok');
    if (this._isVertical()) tile.add_style_class_name('yasm-label-vertical');
    if (compact)            tile.add_style_class_name('yasm-label-compact');
    tile.set_y_align(Clutter.ActorAlign.CENTER);

    const pad = Math.max(1, Math.round(iconSize * 0.12));
    const brd = Math.max(1, Math.round(iconSize * 0.06));
    const spc = Math.max(2, Math.round(iconSize * 0.12));
    tile.set_style(`padding: ${pad}px ${pad + 2}px; border-width: ${brd}px;`);
    tile.spacing = spc;

    // Custom source: user supplied emoji/text, or fall back to the YASM
    // icon. No per-poll mirroring happens in this mode.
    let iconActor = null;
    let emojiLabel = null;
    if (sourceKey === 'custom-text') {
      const custom = (this._singleTileCustomText || '').trim();
      if (custom) {
        emojiLabel = new St.Label({ text: custom });
        emojiLabel.add_style_class_name('yasm-tile-emoji');
        emojiLabel.set_y_align(Clutter.ActorAlign.CENTER);
        // Request an emoji-capable font explicitly — themes often default
        // to a Latin-only font, which renders emoji as .notdef boxes.
        emojiLabel.set_style(
          `font-size: ${iconSize}px; ` +
          `font-family: "Noto Color Emoji", "Twemoji Mozilla", "Apple Color Emoji", "Segoe UI Emoji", sans-serif;`
        );
        tile.add_actor(emojiLabel);
      } else {
        iconActor = makeIconActor(`${AppletPath}/icon.png`, iconSize);
        if (iconActor) tile.add_actor(iconActor);
        else           tile.add_actor(new St.Widget({ width: 0, height: iconSize }));
      }
    } else {
      iconActor = makeIconActor(`${AppletPath}/icons/${ICON_FILES[sourceKey]}`, iconSize);
      if (iconActor) tile.add_actor(iconActor);
      else           tile.add_actor(new St.Widget({ width: 0, height: iconSize }));
    }

    // Section-sourced trigger carries a text label that mirrors the
    // source each poll. Custom mode has no section to mirror, so no
    // label is added (the emoji / icon stands alone).
    let label = null;
    if (sourceKey !== 'custom-text') {
      label = new St.Label({ text: '' });
      label.clutter_text.ellipsize = Pango.EllipsizeMode.END;
      label.add_style_class_name('yasm-tile-text');
      label.set_y_align(Clutter.ActorAlign.CENTER);
      if (compact) label.hide();
      tile.add_actor(label);
    }

    return { tile, iconActor, emojiLabel, label, sourceKey, compact };
  }

  // Copy icon content, label text, and threshold class from the source
  // section onto the trigger tile. Called each poll from _updateSections.
  // No-op for custom trigger (nothing to mirror).
  _syncTriggerTile() {
    if (!this._trigger) return;
    if (this._trigger.sourceKey === 'custom-text') return;
    const src = this._sections[this._trigger.sourceKey];
    if (!src) return;
    if (this._trigger.iconActor && src.iconActor) {
      try {
        const content = src.iconActor.get_content();
        if (content) this._trigger.iconActor.set_content(content);
      } catch(e) {}
    }
    if (!this._trigger.compact && this._trigger.label) {
      try { this._trigger.label.set_text(src.label.get_text() || ''); } catch(e) {}
    }
    // Mirror threshold-* class from source tile
    const tt = this._trigger.tile;
    tt.remove_style_class_name('threshold-ok');
    tt.remove_style_class_name('threshold-warn');
    tt.remove_style_class_name('threshold-alert');
    for (const lvl of ['ok', 'warn', 'alert']) {
      if (src.tile.has_style_class_name(`threshold-${lvl}`)) {
        tt.add_style_class_name(`threshold-${lvl}`);
        break;
      }
    }
  }

  // Spawn argv and raise the next matching window ourselves. Needed in
  // single-tile-mode because clicking a strip tile sinks spawn-launched
  // windows to the back of the Mutter stack (focus-steal prevention
  // doesn't see the strip chrome as a legitimate user-action source).
  // Simpler to just raise it after the fact than fight focus-steal.
  // reClass: RegExp matched (case-insensitive) against wm_class.
  _launchAndRaise(argv, reClass) {
    const display = global.display;
    const handle = { sigId: 0, timeoutId: 0, raiseTimeoutId: 0 };
    const cleanup = () => {
      if (handle.sigId)          { try { display.disconnect(handle.sigId); }          catch(e) {} handle.sigId = 0; }
      if (handle.timeoutId)      { try { Mainloop.source_remove(handle.timeoutId); } catch(e) {} handle.timeoutId = 0; }
      if (handle.raiseTimeoutId) { try { Mainloop.source_remove(handle.raiseTimeoutId); } catch(e) {} handle.raiseTimeoutId = 0; }
      this._launchHandles.delete(handle);
    };
    handle.sigId = display.connect('window-created', (d, win) => {
      const cls = (win.get_wm_class() || '').toLowerCase();
      if (!reClass.test(cls)) return;
      // Disconnect + cancel the fallback timeout now; the raise is still in
      // flight on its own timer which cleanup() also cancels on removal.
      try { display.disconnect(handle.sigId); } catch(e) {}
      handle.sigId = 0;
      if (handle.timeoutId) { try { Mainloop.source_remove(handle.timeoutId); } catch(e) {} handle.timeoutId = 0; }
      // Defer activation one tick so the window is fully registered
      // before we touch it; activate() on a brand-new window can race.
      handle.raiseTimeoutId = Mainloop.timeout_add(50, () => {
        handle.raiseTimeoutId = 0;
        this._launchHandles.delete(handle);
        try {
          win.raise();
          win.activate(global.get_current_time());
        } catch(e) { log(`[yasm] raise/activate failed: ${e}`); }
        return false;
      });
    });
    handle.timeoutId = Mainloop.timeout_add(3000, () => {
      handle.timeoutId = 0;
      cleanup();
      return false;
    });
    this._launchHandles.add(handle);
    try { Util.spawn(argv); }
    catch(e) { cleanup(); log(`[yasm] spawn failed: ${e}`); }
  }

  _destroyStrip() {
    if (this._trigger) {
      try { this._trigger.tile.destroy(); } catch(e) {}
      this._trigger = null;
    }
    if (!this._strip) return;
    try {
      // Pull tiles out of the strip and destroy them explicitly. _buildSections
      // creates fresh tile actors into a new _sections map, so these pulled
      // tiles are orphaned once we return. Without an explicit destroy they
      // leak St actors + inner St.Labels / icons on every rebuild (orientation
      // change, panel-height change, settings edit).
      const pulled = this._strip.takeTiles();
      for (const { tile } of pulled) {
        if (tile) { try { tile.destroy(); } catch(e) {} }
      }
    } catch(e) {}
    try { this._strip.destroy(); } catch(e) {}
    this._strip = null;
  }

  _cancelPollingTimers() {
    if (this._timeout)      { Mainloop.source_remove(this._timeout);      this._timeout      = null; }
    if (this._earlyTimeout) { Mainloop.source_remove(this._earlyTimeout); this._earlyTimeout = null; }
  }

  _startPolling() {
    if (this._pollingPaused) return;
    this._safeCollect();
    // Second collect after 1.5s catches the async df result so disk tile
    // appears immediately rather than waiting for the first full interval.
    this._earlyTimeout = Mainloop.timeout_add(1500, () => {
      this._earlyTimeout = null;
      this._safeCollect();
      return GLib.SOURCE_REMOVE;
    });
    this._timeout = Mainloop.timeout_add_seconds(
      this._refreshInterval || 3,
      () => { this._safeCollect(); return GLib.SOURCE_CONTINUE; }
    );
  }

  _safeCollect() {
    try { this._manager.collect(); }
    catch(e) { log(`[yasm] collect error: ${e}\n${e.stack || ''}`); }
  }

  _restartPolling() {
    this._cancelPollingTimers();
    this._startPolling();
  }

  _restartManager() {
    // Abandon the old manager cleanly: its in-flight async subprocess
    // callbacks (df / nvidia-smi) still fire, but they can no
    // longer trigger UI updates against the live applet. Without this,
    // every battery/hwmon/net-list edit leaks a MetricsManager instance
    // + its circular buffers + any pending subprocess closures until
    // the callbacks drain.
    if (this._manager) { try { this._manager.finalize(); } catch(e) {} }
    this._manager = new MetricsManager(this, (data, history) => {
      this._updateSections(data, history);
    });
  }

  _applyThreshold(label, level) {
    label.remove_style_class_name('threshold-ok');
    label.remove_style_class_name('threshold-warn');
    label.remove_style_class_name('threshold-alert');
    label.add_style_class_name(`threshold-${level}`);
  }

  _buildText(key, dataText) {
    if (this[`_${key}Display`]) return dataText; // icon mode — no label prefix
    const lbl = (this[`_${key}SectionLabel`] || '').trim().slice(0, 20);
    return lbl ? `${lbl}: ${dataText}` : dataText;
  }

  _setSection(key, panelText, tooltipText) {
    const s = this._sections[key];
    setTextIfChanged(s.label, this._buildText(key, panelText));
    s.tooltip.set_text(tooltipText);
  }

  _updateSections(data, history) {
    const sepStr = this._separator || '';
    let prevVisible = false;

    for (const { key } of SECTIONS) {
      const enabled = !!this[`_${key}Enabled`];
      const s = this._sections[key];
      setTextIfChanged(s.sep, sepStr);

      let hasData = false;
      if (enabled) {
        switch (key) {
          case 'uptime':  hasData = this._updateUptimeSection(s, data, history);  break;
          case 'battery': hasData = this._updateBatterySection(s, data, history); break;
          case 'cpu':     hasData = this._updateCpuSection(s, data, history);     break;
          case 'memory':  hasData = this._updateMemorySection(s, data, history);  break;
          case 'disk':    hasData = this._updateDiskSection(s, data, history);    break;
          case 'fan':     hasData = this._updateFanSection(s, data, history);     break;
          case 'gpu':     hasData = this._updateGpuSection(s, data, history);     break;
          case 'network': hasData = this._updateNetworkSection(s, data, history); break;
        }
      }

      const show = enabled && hasData;
      if (show) { s.tile.show(); } else { s.tile.hide(); }

      // Separators: between sections horizontally; above sections vertically; hidden when empty.
      // In single-tile-mode the tile has been reparented into the strip and
      // its orphaned sep stays in the panel; force-hide it there.
      if (s.inStrip) {
        s.sep.hide();
      } else if (show && prevVisible && sepStr) {
        s.sep.show();
      } else {
        s.sep.hide();
      }
      if (show && !s.inStrip) prevVisible = true;
    }
    this._syncTriggerTile();
  }

  _updateUptimeSection(s, data, history) {
    if (!data.uptime) return false;
    const numCores = this._manager.getNumCores();
    const normLoad = data.uptime.load.avg1 / numCores;
    const loadLevel = normLoad >= ((this._loadAlert || 90) / 100) ? 'alert'
                    : normLoad >= ((this._loadWarn  || 70) / 100) ? 'warn' : 'ok';
    this._applyThreshold(s.tile, loadLevel);
    setTextIfChanged(s.label, this._buildText('uptime', UptimeMetric.formatUptimeOnly(data.uptime.uptime)));
    if (s.loadLabel)
      setTextIfChanged(s.loadLabel, UptimeMetric.formatLoadOnly(
        data.uptime.load, this._loadDisplay ? '' : this._uptimeLoadLabel));
    // Build uptime+load text manually so numCores sits right under Load:
    const up = data.uptime.uptime;
    const upParts = [];
    if (up.days > 0) upParts.push(`${up.days}d`);
    upParts.push(`${String(up.hours).padStart(2,'0')}h`);
    upParts.push(`${String(up.minutes).padStart(2,'0')}m`);
    const ld = data.uptime.load;
    const uptimeTxt = [
      `<b>Uptime</b>  ${upParts.join(' ')}`,
      `<b>Load:</b>   ${ld.avg1.toFixed(2)} / ${ld.avg5.toFixed(2)} / ${ld.avg15.toFixed(2)}`,
      `        ${numCores} cores`,
    ].join('\n');
    const procTxt = (typeof ProcessMetric !== 'undefined'
      ? ProcessMetric.formatTooltip(data.processes) : '') + `\n\n<i>${_("Click to open top")}</i>`;
    // Structure: [uptime text] [load graph, no labels] [processes]
    s.tooltip.setContent([
      { type: 'text', html: uptimeTxt },
      { type: 'graph', left: '1min\navg', right: `${ld.avg1.toFixed(2)}`,
        height: 20, marginTop: 8, marginBottom: 12,
        series: [{ vals: history.loadAvg.values(),
          color: C.ok,
          thresholds: { warn: (this._loadWarn || 70) / 100 * numCores,
                        alert: (this._loadAlert || 90) / 100 * numCores } }] },
      { type: 'text', html: procTxt },
    ]);
    return true;
  }

  _updateBatterySection(s, data, history) {
    if (!data.battery) return false;
    const bat        = data.battery;
    const pct        = bat.capacityPct;
    const isCharging = bat.isCharging;
    const isFull     = bat.isFull;
    const isOnAC     = bat.isOnAC;

    // Dynamic icon swap: AC icon whenever on AC (charging OR full),
    // battery icon only while actually discharging.
    if (s.iconActor) {
      const targetImg = isOnAC ? s.acIconImage : s.batIconImage;
      if (targetImg) s.iconActor.set_content(targetImg);
    }

    // Tile text: pct% + context-specific watt value
    const batLevel = pct <= (this._batAlert || 15) ? 'alert'
                   : pct <= (this._batWarn  || 30) ? 'warn' : 'ok';
    this._applyThreshold(s.tile, batLevel);
    let tileWatt;
    if (isCharging)     tileWatt = bat.usageW != null ? `≈${Math.round(bat.usageW)}W` : `+${bat.powerW.toFixed(1)}W`;
    else if (isFull)    tileWatt = bat.usageW != null ? `≈${Math.round(bat.usageW)}W` : `AC`;
    else                tileWatt = `-${bat.powerW.toFixed(1)}W`;
    setTextIfChanged(s.label, this._buildText('battery', `${pct}% | ${tileWatt}`));

    const { pctVals, avgDrawW, drawVals, chargeVals } = this._manager.getBatSparklines();
    const pctToLbl = ` ${String(pct).padStart(3)}% `;

    // Watt graph right label
    let wattRight;
    if (isCharging)     wattRight = `+${bat.powerW.toFixed(1)}W`;
    else if (isFull)    wattRight = `0.0W`;
    else {
      wattRight = `-${bat.powerW.toFixed(1)}W`;
      if (avgDrawW) {
        wattRight += `\nø ${avgDrawW.toFixed(1)}W`;
        const remH = bat.energyWh / avgDrawW;
        if (remH > 0) wattRight += `\n~${BatteryMetric.formatTimeHours(remH)}`;
      }
    }

    // Usage breakdown for AC tooltip (both charging and full — the
    // RAPL-based estimate is meaningful whenever we're on AC).
    const usageLines = [];
    if (isOnAC && bat.usageDetail) {
      const d = bat.usageDetail;
      usageLines.push('');
      usageLines.push(`<b>≈ ${_("Usage")}</b>`);
      if (d.pkgWatt != null) usageLines.push(`${_("CPU pkg:").padEnd(10)}${d.pkgWatt.toFixed(1)}W`);
      if (d.gpuOff)          usageLines.push(`${_("GPU:").padEnd(10)}${_("off")}`);
      else if (d.gpuWatt)    usageLines.push(`${_("GPU:").padEnd(10)}${d.gpuWatt.toFixed(1)}W`);
      usageLines.push(`${_("DRAM:").padEnd(10)}~${d.dram}W`);
      if (d.display)         usageLines.push(`${_("Display:").padEnd(10)}~${d.display}W`);
      usageLines.push(`${_("Total:").padEnd(10)}≈${Math.round(bat.usageW)}W`);
    } else if (isOnAC && bat.raplAvail === false) {
      usageLines.push('');
      usageLines.push(`<i>${_("CPU power unavailable — click\n\"Enable CPU power monitoring\"\nin Power settings")}</i>`);
    }

    const headerText = isCharging ? `<b>${_("Power — AC")}</b>`
                    : isFull     ? `<b>${_("Power — AC (full)")}</b>`
                    :              `<b>${_("Power — Battery")}</b>`;
    const graphLeft  = isCharging ? `${_("AC↑")}\n${_("(3hrs)")}\n${_("Draw↓")}`
                    : isFull     ? _("(3hrs)")
                    :              `${_("(3hrs)")}\n${_("Draw↓")}`;
    const graphSplit = isCharging ? 1/3 : isFull ? 0.5 : 0.05;
    s.tooltip.setContent([
      { type: 'text', html: headerText },
      { type: 'graph', left: `${String(pctVals.find(v => v != null) ?? '').padStart(3)}%\n(6hrs)`, right: pctToLbl,
        height: 20, marginBottom: 8, marginTop: 8,
        series: [{ vals: pctVals, color: C.ok, maxV: 100,
          thresholds: { warn: this._batWarn || 30, alert: this._batAlert || 15,
                        inverted: true } }] },
      { type: 'graph', left: graphLeft, right: wattRight,
        height: 30, splitFrac: graphSplit, marginBottom: 12, mode: 'bidir',
        series: [
          { vals: chargeVals, color: C.ok,   dir: 'up'   },
          { vals: drawVals,   color: C.draw, dir: 'down' },
        ] },
      { type: 'text',
        html: BatteryMetric.formatTooltip(bat, bat.tempC) + usageLines.join('\n') },
    ]);
    return true;
  }

  _updateCpuSection(s, data, history) {
    if (!data.cpu) return false;
    const tempLevel = data.cpu.packageC >= (this._cpuTempAlert || 85) ? 'alert'
                    : data.cpu.packageC >= (this._cpuTempWarn  || 70) ? 'warn' : 'ok';
    this._applyThreshold(s.tile, tempLevel);
    const cpuSustained = this._alertSustained('cpuTempAlert', tempLevel === 'alert');
    if (tempLevel === 'alert' && this._cpuTempAlertNotify !== false) {
      if (cpuSustained && this._rateLimit('cpuTempAlert', 30000)) {
        try {
          Util.spawn(['notify-send', '-u', 'critical', '-i', 'dialog-warning',
             _("CPU Temperature"), _("CPU temp critical: %d°C").replace('%d', Math.round(data.cpu.packageC))]);
        } catch(e) {}
      }
    } else if (tempLevel !== 'alert') {
      this._rateLimitReset('cpuTempAlert');
    }
    setTextIfChanged(s.label, this._buildText('cpu', CpuMetric.formatPanel(data.cpu.cpuPct, data.cpu.packageC)));
    // Build core table inline so graphs can be placed above it
    const coreHdr = CpuMetric.coreHeader();
    const nTemps  = (data.cpu.coresC || []).length;
    const coreRows = (data.cpu.coreBreakdowns || []).map((b, i) => {
      const pt   = nTemps > 0 ? data.cpu.coresC[i % nTemps] : undefined;
      const temp = pt != null ? `${Math.round(pt)}°C`.padStart(6) : '     —';
      return `${('C' + i).padEnd(6)} ${(b.usr + '%').padStart(5)} ${(b.sys + '%').padStart(5)} ${(b.iowt + '%').padStart(6)} ${temp}`;
    });
    // Structure: [Package heading] [temp graph] [usage% graph] [core table]
    s.tooltip.setContent([
      { type: 'text', html: `<b>${_("Package")}</b>` },
      { type: 'graph', marginTop: 8,
        left: `${_("Temp:")}`, right: `${String(Math.round(data.cpu.packageC)).padStart(3)}°C`, height: 20,
        series: [{ vals: history.cpuPackageC.values(),
          color: C.ok, maxV: 100,
          thresholds: { warn: this._cpuTempWarn || 70, alert: this._cpuTempAlert || 85 } }] },
      { type: 'graph', marginTop: 8, marginBottom: 12,
        left: `${_("CPU:")} `, right: `${String(Math.round(data.cpu.cpuPct)).padStart(3)}%`, height: 20,
        series: [{ vals: history.cpuPct.values(),
          color: C.ok,
          thresholds: { warn: this._cpuUseWarn || 50, alert: this._cpuUseAlert || 80 } }] },
      { type: 'text', html: [coreHdr, ...coreRows].join('\n') },
    ]);
    return true;
  }

  _updateMemorySection(s, data, history) {
    if (!data.memory) return false;
    setTextIfChanged(s.label, this._buildText('memory', MemoryMetric.formatPanel(data.memory)));
    const usedVals = history.memPct.values();
    const freeVals = usedVals.map(v => 100 - v);
    // Structure: [stacked graph] [memory text]
    s.tooltip.setContent([
      { type: 'text', html: `<b>${_("Memory")}</b>` },
      { type: 'graph',
        left:  `${Math.round(data.memory.usedPct)}%\n${_("used")}`,
        right: `${data.memory.availableG.toFixed(1)}G\n${_("free")}`,
        height: 20, mode: 'stacked', marginBottom: 12, marginTop: 9,
        series: [
          { vals: usedVals, color: [1, 0.4, 0.4, 0.85] },
          { vals: freeVals, color: C.ok },
        ] },
      { type: 'text', html: MemoryMetric.formatTooltip(data.memory, null) },
    ]);
    return true;
  }

  _updateDiskSection(s, data, history) {
    if (!data.disk) return false;
    const enabledDevs = parseList(this._diskList)
      .filter(d => d.enabled).map(d => d.device);
    const dfDisks = enabledDevs.length > 0
      ? data.disk.dfDisks.filter(d => enabledDevs.includes(DiskMetric.parentDevice(d.name)))
      : data.disk.dfDisks;
    if (dfDisks.length === 0) return false;
    const diskRates   = data.diskRates || [];
    const nvmeTemps   = DiskMetric.readNvmeTemps(fileutil);
    const parentRates = diskRates.filter(r => DiskMetric.parentDevice(r.name) === r.name);
    const totalBps    = parentRates.reduce((sum, r) => sum + r.readBytesPerSec + r.writeBytesPerSec, 0);
    setTextIfChanged(s.label, this._buildText('disk', DiskMetric.formatPanel(dfDisks, diskRates)));
    // Structure: [I/O graph] [disk text]
    s.tooltip.setContent([
      { type: 'text', html: `<b>${_("Disks")}</b>` },
      { type: 'graph', marginBottom: 12, marginTop: 8,
        left: _("I/O"), right: DiskMetric.humanBps(totalBps), height: 20,
        series: [{ vals: history.diskIo.values(), color: C.blue }] },
      { type: 'text', html: DiskMetric.formatTooltip(dfDisks, diskRates, null, nvmeTemps) },
    ]);
    return true;
  }

  _updateFanSection(s, data, _history) {
    if (!data.fan) return false;
    setTextIfChanged(s.label, this._buildText('fan', FanMetric.formatPanel(data.fan)));
    s.tooltip.setContent([
      { type: 'text', html: FanMetric.formatTooltip(data.fan) },
    ]);
    return true;
  }

  _updateGpuSection(s, data, history) {
    if (!data.gpu || data.gpu.length === 0) return false;
    const primary = data.gpu.find(g => g.type !== 'intel') || data.gpu[0];
    const gpuTempC = primary.tempC;
    const gpuTempLevel = gpuTempC != null && gpuTempC >= (this._gpuTempAlert || 85) ? 'alert'
                      : gpuTempC != null && gpuTempC >= (this._gpuTempWarn  || 70) ? 'warn' : 'ok';
    const gpuSustained = this._alertSustained('gpuTempAlert', gpuTempLevel === 'alert');
    if (gpuTempLevel === 'alert' && this._gpuTempAlertNotify !== false) {
      if (gpuSustained && this._rateLimit('gpuTempAlert', 30000)) {
        try {
          Util.spawn(['notify-send', '-u', 'critical', '-i', 'dialog-warning',
             _("GPU Temperature"), _("GPU temp critical: %d°C").replace('%d', Math.round(gpuTempC))]);
        } catch(e) {}
      }
    } else if (gpuTempLevel !== 'alert') {
      this._rateLimitReset('gpuTempAlert');
    }
    const igpu = primary.type !== 'intel' ? data.gpu.find(g => g.type === 'intel') : null;
    setTextIfChanged(s.label, this._buildText('gpu', GpuMetric.formatPanelMulti(primary, igpu, {
      showIgpu: !!this._gpuShowIgpu, useCustom: !!this._gpuCustomLabels,
      labelI: this._gpuLabelIgpu || '', labelD: this._gpuLabelDgpu || '' })));
    const hasDiscrete = data.gpu.some(g => g.type !== 'intel');
    const gpuItems = [];
    if (hasDiscrete) {
      const busyPct = primary.busyPct != null ? primary.busyPct : 0;
      gpuItems.push({
        type: 'graph', left: _("Busy"), right: `${busyPct}%`,
        height: 20, marginTop: 8, marginBottom: 8,
        series: [{ vals: history.gpuPct.values(), color: C.ok,
          thresholds: { warn: 50, alert: 80 } }]
      });
    }
    gpuItems.push({ type: 'text', html: GpuMetric.formatTooltip(data.gpu) });
    s.tooltip.setContent(gpuItems);
    return true;
  }

  _updateNetworkSection(s, data, history) {
    if (!data.netRates) return false;
    const enabledIfaces = parseList(this._netList)
      .filter(n => n.enabled).map(n => n.iface);
    const rates = enabledIfaces.length > 0
      ? data.netRates.filter(r => enabledIfaces.includes(r.name))
      : data.netRates;
    if (rates.length === 0) return false;
    const totalTx = rates.reduce((sum, r) => sum + r.txBytesPerSec, 0);
    const totalRx = rates.reduce((sum, r) => sum + r.rxBytesPerSec, 0);
    setTextIfChanged(s.label, this._buildText('network', NetworkMetric.formatPanel(rates)));
    // Structure: [TX↑/RX↓ bidir graph] [per-interface text]
    s.tooltip.setContent([
      { type: 'text', html: `<b>${_("Network")}</b>` },
      { type: 'graph', left: _("TX↑"), right: NetworkMetric.humanRate(totalTx),
        height: 20, marginTop: 8,
        series: [{ vals: history.netTx.values(), color: C.blue }] },
      { type: 'graph', left: _("RX↓"), right: NetworkMetric.humanRate(totalRx),
        height: 20, dir: "down", marginBottom: 12,
        series: [{ vals: history.netRx.values(), color: C.purple, dir: 'down' }] },
      { type: 'text', html: NetworkMetric.formatTooltip(rates, null, null) },
    ]);
    return true;
  }

  on_applet_removed_from_panel() {
    if (this._restartTimeout) { Mainloop.source_remove(this._restartTimeout); this._restartTimeout = null; }
    if (this._earlyTimeout)   { Mainloop.source_remove(this._earlyTimeout);   this._earlyTimeout   = null; }
    if (this._timeout)        { Mainloop.source_remove(this._timeout);         this._timeout        = null; }
    // Cancel any pending _launchAndRaise watchers so their window-created
    // signal and timeouts don't fire against a torn-down applet instance.
    for (const handle of this._launchHandles) {
      if (handle.sigId)          { try { global.display.disconnect(handle.sigId); }    catch(e) {} }
      if (handle.timeoutId)      { try { Mainloop.source_remove(handle.timeoutId); }   catch(e) {} }
      if (handle.raiseTimeoutId) { try { Mainloop.source_remove(handle.raiseTimeoutId); } catch(e) {} }
    }
    this._launchHandles.clear();
    if (this._manager) { try { this._manager.finalize(); } catch(e) {} }
    this._destroyStrip();
    if (this._sections) {
      for (const { tooltip } of Object.values(this._sections))
        try { tooltip.destroy(); } catch(e) {}
    }
    this._settings.finalize();
  }
}

function main(metadata, orientation, panelHeight, instanceId) {
  return new YasmApplet(metadata, orientation, panelHeight, instanceId);
}
