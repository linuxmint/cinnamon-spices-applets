// SPDX-License-Identifier: GPL-3.0-or-later
namespace CinnaMetrics {
  const PanelSt = imports.gi.St;
  const PanelClutter = imports.gi.Clutter;
  const PanelMainloop = imports.mainloop;
  const PanelGLib = imports.gi.GLib;
  interface PanelCell {
    readonly box: any;
    readonly icon: any;
    readonly label: any;
    config: PanelMetricConfig;
    lastText: string;
    currentAlert: MetricAlertState;
    pulseSource: number | null;
    lastPulseTimestamp: number | null;
    readonly width: WidthReserve;
    /** Inline font-size applied to fit a vertical panel, or null. */
    fitStyle: string | null;
  }

  /**
   * Sliding-window maximum of a value label's natural width. Reserving it keeps
   * the applet from changing width on every sample ("5.74 KiB/s" -> "12.0 KiB/s"),
   * while a reading that stays narrower for a whole window lets the cell shrink.
   */
  export class WidthReserve {
    private readonly samples: number[] = [];
    constructor(private readonly windowSize = 12) {}
    push(width: number): number {
      if (Number.isFinite(width) && width > 0) {
        this.samples.push(Math.ceil(width));
        if (this.samples.length > this.windowSize) this.samples.shift();
      }
      return this.current();
    }
    current(): number { return this.samples.length ? Math.max(...this.samples) : 0; }
    reset(): void { this.samples.length = 0; }
  }

  export function isVerticalPanelOrientation(orientation: number): boolean {
    return orientation === PanelSt.Side.LEFT || orientation === PanelSt.Side.RIGHT;
  }

  /** Dynamic layout: topology changes only when the user changes panel-layout. */
  export class PanelView {
    private fixedWidths = false;
    /** Panel thickness in px (width of a vertical panel); 0 = unknown. */
    private thickness = 0;
    readonly actor: any;
    private cells: PanelCell[] = [];
    private readonly placeholder: any;
    private layoutSignature = "";
    private lastSpacing = -1;
    private disposed = false;
    private vertical = false;

    constructor(private readonly icons: IconService, private readonly registry: MetricRegistry, private readonly i18n: I18n,
      orientation: number = PanelSt.Side.TOP) {
      this.vertical = isVerticalPanelOrientation(orientation);
      this.actor = new PanelSt.BoxLayout({ style_class: "cinnametrics-panel", reactive: false, vertical: this.vertical,
        x_align: PanelClutter.ActorAlign.CENTER });
      if (this.vertical) this.actor.add_style_class_name("cinnametrics-panel-vertical");
      this.placeholder = new PanelSt.Label({ text: "CinnaMetrics ...", style_class: "applet-label",
        x_align: PanelClutter.ActorAlign.CENTER, y_align: PanelClutter.ActorAlign.CENTER, reactive: false });
      this.actor.add(this.placeholder, { x_align: PanelSt.Align.MIDDLE, x_fill: false, y_align: PanelSt.Align.MIDDLE, y_fill: false });
    }

    /** Vertical panels: values wider than the panel shrink their font to fit. */
    setPanelThickness(pixels: number): void {
      const value = Number.isFinite(pixels) && pixels > 0 ? Math.round(pixels) : 0;
      if (value === this.thickness) return;
      this.thickness = value;
      for (const cell of this.cells) cell.lastText = "";
    }
    private fitVertical(cell: PanelCell): void {
      if (typeof cell.label.get_preferred_width !== "function") return;
      // Never set an empty inline style: St logs a CSS parser CRITICAL for "".
      if (cell.fitStyle) { cell.label.set_style(null); cell.fitStyle = null; }
      if (!this.vertical || this.thickness <= 0) return;
      const available = this.thickness - 4;
      const natural = Number(cell.label.get_preferred_width(-1)?.[1]);
      if (!Number.isFinite(natural) || natural <= available || available <= 0) return;
      // The vertical value is 0.85em; scale it down, but never below 0.6em.
      const size = Math.max(0.6, 0.85 * available / natural);
      cell.fitStyle = `font-size: ${size.toFixed(2)}em;`;
      cell.label.set_style(cell.fitStyle);
    }

    setOrientation(orientation: number): void {
      if (this.disposed) return;
      const vertical = isVerticalPanelOrientation(orientation);
      if (vertical === this.vertical) return;
      this.vertical = vertical;
      this.actor.set_vertical(vertical);
      if (vertical) this.actor.add_style_class_name("cinnametrics-panel-vertical");
      else this.actor.remove_style_class_name("cinnametrics-panel-vertical");
      for (const cell of this.cells) {
        cell.box.set_vertical(vertical);
        if (vertical) cell.box.add_style_class_name("cinnametrics-panel-metric-vertical");
        else cell.box.remove_style_class_name("cinnametrics-panel-metric-vertical");
        cell.lastText = ""; // vertical values/labels are deliberately compacted
        this.releaseWidth(cell);
        if (cell.fitStyle) { cell.label.set_style(null); cell.fitStyle = null; }
      }
      this.lastSpacing = -1;
    }

    private rebuild(layout: readonly PanelMetricConfig[]): void {
      const keep = new Map(this.cells.map(cell => [cell.config.uid, cell]));
      const next: PanelCell[] = [];
      for (const config of layout) {
        if (!config.enabled) continue;
        let cell = keep.get(config.uid);
        if (cell) {
          keep.delete(config.uid);
          // A different metric/format in the same row must not inherit the old width.
          if (cell.config.metric !== config.metric || cell.config.format !== config.format || cell.config.labelMode !== config.labelMode) this.releaseWidth(cell);
          cell.config = config;
        }
        else {
          const box = new PanelSt.BoxLayout({ style_class: "cinnametrics-panel-metric", reactive: false, vertical: this.vertical,
            x_align: PanelClutter.ActorAlign.CENTER });
          if (this.vertical) box.add_style_class_name("cinnametrics-panel-metric-vertical");
          const icon = this.icons.create();
          icon.x_align = PanelClutter.ActorAlign.CENTER;
          const label = new PanelSt.Label({ text: "", style_class: "applet-label cinnametrics-panel-value",
            x_align: PanelClutter.ActorAlign.CENTER, y_align: PanelClutter.ActorAlign.CENTER, reactive: false });
          label.clutter_text.ellipsize = 0;
          // Values hug their icon; the reserved slack goes after the value
          // (before the next metric), never between icon and number.
          if (PanelClutter.ActorAlign.START !== undefined) label.clutter_text.x_align = PanelClutter.ActorAlign.START;
          box.add(icon, { x_align: PanelSt.Align.MIDDLE, x_fill: false, y_align: PanelSt.Align.MIDDLE, y_fill: false });
          box.add(label, { x_align: PanelSt.Align.MIDDLE, x_fill: false, y_align: PanelSt.Align.MIDDLE, y_fill: false });
          this.actor.add(box, { x_align: PanelSt.Align.MIDDLE, x_fill: false, y_align: PanelSt.Align.MIDDLE, y_fill: false });
          cell = { box, icon, label, config, lastText: "", currentAlert: { severity: "normal", spike: false },
            pulseSource: null, lastPulseTimestamp: null, width: new WidthReserve(), fitStyle: null };
        }
        next.push(cell);
      }
      for (const cell of keep.values()) {
        if (cell.pulseSource !== null) PanelMainloop.source_remove(cell.pulseSource);
        cell.box.destroy();
      }
      // Index zero is the empty-layout placeholder. Reorder existing actors, not metrics.
      next.forEach((cell, index) => this.actor.set_child_at_index(cell.box, index + 1));
      this.cells = next;
    }

    /** Horizontal panels only: vertical cells are stacked and already compact. */
    private reserveWidth(cell: PanelCell): void {
      if (this.vertical || !this.fixedWidths || typeof cell.label.get_preferred_width !== "function") return;
      // Measure the text's own width (Clutter includes margins in the preferred
      // size, so drop the previous slack first or the cell could never shrink).
      this.clearForcedWidth(cell);
      const natural = Number(cell.label.get_preferred_width(-1)?.[1]);
      const reserved = cell.width.push(natural);
      // The slack is a right MARGIN, outside the label's box: the spike pill and
      // any background hug the text, and the label's own min/natural sizes stay
      // untouched (forcing them made ClutterBoxLayout log CRITICALs).
      const slack = Number.isFinite(natural) && reserved > natural ? Math.round(reserved - natural) : 0;
      if (slack > 0) cell.label.margin_right = slack;
    }
    private clearForcedWidth(cell: PanelCell): void {
      if (cell.label.min_width_set) cell.label.min_width_set = false;
      if (cell.label.natural_width_set) cell.label.natural_width_set = false;
      if (cell.label.margin_right) cell.label.margin_right = 0;
    }
    private releaseWidth(cell: PanelCell): void {
      cell.width.reset();
      this.clearForcedWidth(cell);
    }

    private metricAppearance(config: PanelMetricConfig, appearance: AppearanceOptions): AppearanceOptions {
      if (config.icon === 1) return { ...appearance, iconSource: "applet" };
      if (config.icon === 2) return { ...appearance, iconSource: "system" };
      return appearance;
    }

    private updateAlertVisual(cell: PanelCell, state: MetricAlertState | null | undefined,
      snapshotTimestamp: number, alerts: AlertOptions): void {
      cell.currentAlert = state ?? { severity: "normal", spike: false };
      // Sustained severity belongs to the metric as a whole; a sudden-rise
      // pulse briefly takes priority on BOTH icon and value (red + bold, no
      // background). While it runs they carry only the spike class; afterwards
      // the sustained attention/warning/critical class is restored, so a
      // 55% -> 78% RAM jump flashes red before settling to amber.
      const pulse = (on: boolean): void => {
        for (const actor of [cell.icon, cell.label]) {
          applyAlertSeverity(actor, on ? null : cell.currentAlert);
          applyAlertSpike(actor, on);
        }
      };
      if (cell.pulseSource !== null) {
        // A re-render of the same snapshot (settings/orientation/theme) must not
        // restart or visually mask a pulse already in progress. Refresh the icon
        // severity above, but keep sustained severity off the value until timeout.
        if (state?.spike && cell.lastPulseTimestamp === snapshotTimestamp) { pulse(true); return; }
        PanelMainloop.source_remove(cell.pulseSource);
        cell.pulseSource = null;
      }
      if (state?.spike && cell.lastPulseTimestamp !== snapshotTimestamp) {
        cell.lastPulseTimestamp = snapshotTimestamp;
        // Do not rely on CSS source-order to decide whether spike red or the
        // sustained level wins: make the states mutually exclusive on the value.
        pulse(true);
        const duration = alerts.pulseStyle === "normal" ? 1000 : 700;
        cell.pulseSource = PanelMainloop.timeout_add(duration, () => {
          cell.pulseSource = null;
          if (this.disposed) return PanelGLib.SOURCE_REMOVE;
          pulse(false);
          return PanelGLib.SOURCE_REMOVE;
        });
        return;
      }
      pulse(false);
    }

    update(snapshot: MetricsSnapshot, options: ViewOptions, appearance: AppearanceOptions,
      layoutInput: readonly PanelMetricConfig[], automaticSize = 16,
      alertStates: ReadonlyMap<string, MetricAlertState> = new Map(), alerts: AlertOptions = defaultAlertOptions()): void {
      if (this.disposed) return;
      const layout = normalizePanelLayout(layoutInput);
      const signature = JSON.stringify(layout);
      if (signature !== this.layoutSignature) {
        this.layoutSignature = signature;
        this.rebuild(layout);
      }
      const fixedWidths = appearance.fixedWidths === true;
      if (fixedWidths !== this.fixedWidths) {
        // Off: drop every reservation so gaps are equal again. On: re-measure from now.
        this.fixedWidths = fixedWidths;
        for (const cell of this.cells) { this.releaseWidth(cell); cell.lastText = ""; }
      }
      const spacing = Math.max(1, Math.min(6, Math.round(options.panelSpacing) || 2));
      if (spacing !== this.lastSpacing) {
        // Horizontal panels have room for wider gaps. Vertical panels trade a
        // little vertical breathing room for the ability to fit more metrics.
        this.actor.set_style(`spacing: ${spacing * (this.vertical ? 2 : 4)}px;`);
        this.lastSpacing = spacing;
      }
      syncLightBackgroundClass(this.actor);
      const readings = dynamicPanelReadings(snapshot, options, layout, this.registry, this.i18n);
      const accessible: string[] = [];
      // Explicit per-item choices beat global defaults, including global text/none.
      const iconVisibility = readings.map(reading => reading.config.icon === 1 || reading.config.icon === 2 ||
        (reading.config.icon === 0 && appearance.panelStyle !== "text" && appearance.iconSource !== "none"));
      const ambiguous = ambiguousPanelReadings(readings, iconVisibility);
      // Icon sizes are logical pixels; themes pad .system-status-icon 1px on each side.
      const scale = Math.max(1, global.ui_scale || 1);
      const available = this.thickness > 0 ? this.thickness / scale - (this.vertical ? 2 : 0) : Infinity;
      const iconSize = effectiveIconSize(appearance.iconSize, automaticSize, available);
      for (let index = 0; index < this.cells.length; index++) {
        const cell = this.cells[index];
        const reading = readings[index];
        if (!reading) { cell.box.hide(); continue; }
        const cfg = reading.config;
        const iconVisible = iconVisibility[index];
        const hasIcon = this.icons.apply(cell.icon, reading.icon, this.metricAppearance(reading.config, appearance),
          iconSize, iconVisible);
        const mode = cfg.labelMode;
        const showLabel = mode === 1 || (mode === 0 && (appearance.panelStyle !== "icons" || !hasIcon || ambiguous.has(index)));
        let text: string;
        if (this.vertical) {
          const value = compactVerticalMetricValue(withoutAlarmMarker(reading.value), reading.definition?.valueKind ?? null);
          // Keep vertical panels narrow: icons already identify the metric. When
          // labels are explicitly requested (or needed as icon fallback), put a
          // short label above the value instead of expanding the panel width.
          const prefix = compactVerticalMetricLabel(cfg.label || reading.prefix);
          text = showLabel ? `${prefix}\n${value}` : value;
        } else text = showLabel ? `${reading.prefix} ${withoutAlarmMarker(reading.value)}` : withoutAlarmMarker(reading.value);
        const alertState = reading.definition ? alertStates.get(reading.definition.id) : null;
        if (cell.lastText !== text) {
          cell.label.set_text(text); cell.lastText = text;
          if (this.vertical) this.fitVertical(cell); else this.reserveWidth(cell);
        }
        // Accessibility and the hover summary always keep the unabridged value.
        const severityText = alertSeverityText(alertState, this.i18n);
        cell.box.accessible_name = `${reading.prefix} ${reading.value}${severityText ? ` (${severityText})` : ""}`;
        accessible.push(cell.box.accessible_name);
        this.updateAlertVisual(cell, alertState, snapshot.timestamp, alerts);
        if (!cell.box.visible) cell.box.show();
      }
      const shown = readings.length > 0;
      this.placeholder.visible = !shown;
      if (!shown && this.placeholder.get_text() !== "CinnaMetrics") this.placeholder.set_text("CinnaMetrics");
      this.actor.accessible_name = accessible.join("  ") || "CinnaMetrics";
    }

    destroy(): void {
      if (this.disposed) return;
      this.disposed = true;
      for (const cell of this.cells) if (cell.pulseSource !== null) PanelMainloop.source_remove(cell.pulseSource);
      this.actor.destroy(); this.cells = [];
    }
  }
}
