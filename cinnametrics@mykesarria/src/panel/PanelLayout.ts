// SPDX-License-Identifier: GPL-3.0-or-later
namespace CinnaMetrics {
  export type PanelMetricIconMode = 0 | 1 | 2 | 3; // global, applet, system, none
  export type PanelMetricFormat = 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9; // auto, %, bytes, GiB, MiB, temp, rate, number, GB, MB
  export type PrecisionProfile = "clean" | "standard" | "high";
  export interface PanelMetricConfig {
    readonly uid: string;
    readonly labelMode: 0 | 1 | 2; // inherit, show, hide
    readonly metric: string;
    readonly enabled: boolean;
    readonly label: string;
    readonly showLabel: boolean;
    readonly icon: PanelMetricIconMode;
    readonly format: PanelMetricFormat;
    readonly precision: number;
  }

  export const PANEL_LAYOUT_VERSION = 4;

  function bool(value: unknown, fallback: boolean): boolean { return typeof value === "boolean" ? value : fallback; }
  function integer(value: unknown, min: number, max: number, fallback: number): number {
    if (value === undefined || value === null || value === "") return fallback;
    const number = Math.round(Number(value));
    return Number.isFinite(number) ? Math.max(min, Math.min(max, number)) : fallback;
  }
  function cleanMetric(value: unknown): string {
    const text = typeof value === "string" ? value.trim() : "";
    return text.length <= 1024 ? text : text.slice(0, 1024);
  }
  function cleanLabel(value: unknown): string {
    const text = typeof value === "string" ? value.trim() : "";
    return text.length <= 80 ? text : text.slice(0, 80);
  }

  export function normalizePanelLayout(value: unknown): readonly PanelMetricConfig[] {
    if (!Array.isArray(value)) return [];
    const result: PanelMetricConfig[] = [];
    const usedIds = new Set<string>();
    for (const raw of value.slice(0, 64)) {
      if (!raw || typeof raw !== "object") continue;
      const row = raw as Record<string, unknown>;
      const metric = cleanMetric(row.metric);
      if (!metric) continue;
      let uid = typeof row.uid === "string" && /^[A-Za-z0-9_-]{1,120}$/.test(row.uid) ? row.uid : `legacy-${result.length}`;
      const baseUid = uid;
      let duplicate = 0;
      while (usedIds.has(uid)) uid = `${baseUid.slice(0, 105)}-copy-${++duplicate}`;
      usedIds.add(uid);
      const labelMode = integer(row.labelMode, 0, 2, bool(row.showLabel, false) ? 1 : 0) as 0 | 1 | 2;
      result.push({ uid, labelMode, metric, enabled: bool(row.enabled, true), label: cleanLabel(row.label), showLabel: bool(row.showLabel, false),
        icon: integer(row.icon, 0, 3, 0) as PanelMetricIconMode,
        format: integer(row.format, 0, 9, 0) as PanelMetricFormat,
        precision: integer(row.precision, -1, 3, -1) });
    }
    return result;
  }

  let nextUid = 0;
  export function newPanelUid(): string { return `metric-${Date.now().toString(36)}-${(++nextUid).toString(36)}`; }

  export function defaultMetricPrecision(metric: string): number {
    const id = metric.toLowerCase();
    // Temperatures and percentages are glanceable status values: integers are
    // cleaner by default. Users can still opt into 1-3 decimals per metric.
    if (id.includes("temperature") || /(?:^|\.)(?:usage|percent|utilization|quality|health|capacity)(?:\.|$)/.test(id)) return 0;
    // Preserve useful fractional detail for clocks, byte quantities and load.
    if (/(?:frequency|clock)/.test(id) || /bytes(?:\.|$)/.test(id) || /^cpu\.load\./.test(id)) return 2;
    if (/latency/.test(id) || /(?:power|energy)/.test(id)) return 1;
    if (/(?:voltage|current)/.test(id)) return 2;
    return 0;
  }

  export function defaultPanelMetric(metric: string, label = ""): PanelMetricConfig {
    return { uid: newPanelUid(), labelMode: 0, metric, enabled: true, label, showLabel: false, icon: 0, format: 0,
      precision: -1 };
  }

  /** Upgrade only the untouched v2 stock layout. Customized layouts are never
   * rewritten: users who deliberately chose the selected/primary sensor keep it. */
  export function migrateDefaultTemperatureV3(input: readonly PanelMetricConfig[]): readonly PanelMetricConfig[] {
    const layout = normalizePanelLayout(input);
    const oldStock = ["cpu.total.usage", "memory.used.percent", "temperature.selected", "network.selected.download", "network.selected.upload"];
    const untouched = layout.length === oldStock.length && layout.every((row, index) => row.metric === oldStock[index]
      && row.enabled && !row.label && row.labelMode === 0 && !row.showLabel && row.icon === 0 && row.format === 0 && row.precision === 0);
    if (!untouched) return layout;
    return layout.map(row => row.metric === "temperature.selected"
      ? { ...row, metric: "temperature.cpu.average", precision: 0 }
      : row);
  }


  /** v4 turns the former implicit numeric defaults into a real inheritance
   * state. Values which differed from the old default remain explicit. */
  export function migrateDefaultPrecisionV4(input: readonly PanelMetricConfig[]): readonly PanelMetricConfig[] {
    return normalizePanelLayout(input).map(row => row.precision === defaultMetricPrecision(row.metric)
      ? { ...row, precision: -1 } : row);
  }

  export interface LegacyPanelOptions {
    readonly showCpu: boolean; readonly showMemory: boolean; readonly showTemperature: boolean; readonly showNetwork: boolean;
    readonly memoryFormat: "percent" | "used" | "used-total";
  }
  export function migrateLegacyPanel(options: LegacyPanelOptions): readonly PanelMetricConfig[] {
    const layout: PanelMetricConfig[] = [];
    if (options.showCpu) layout.push(defaultPanelMetric("cpu.total.usage"));
    if (options.showMemory) layout.push(defaultPanelMetric(options.memoryFormat === "used" ? "memory.used.bytes"
      : options.memoryFormat === "used-total" ? "memory.used-total" : "memory.used.percent"));
    if (options.showTemperature) layout.push(defaultPanelMetric("temperature.cpu.average"));
    if (options.showNetwork) {
      layout.push(defaultPanelMetric("network.selected.download"));
      layout.push(defaultPanelMetric("network.selected.upload"));
    }
    return layout;
  }

  /** Popup toggling preserves customization. Re-activation appends after the active items.
   * Imported duplicates are treated as one checkbox: all copies hide/show together. */
  export function toggleMetricInLayout(input: readonly PanelMetricConfig[], metric: string): readonly PanelMetricConfig[] {
    const layout = normalizePanelLayout(input);
    const matching = layout.filter(row => row.metric === metric);
    if (matching.some(row => row.enabled)) return layout.map(row => row.metric === metric ? { ...row, enabled: false } : row);
    if (matching.length) return [...layout.filter(row => row.metric !== metric), ...matching.map(row => ({ ...row, enabled: true }))];
    if (layout.length >= 64) return layout; // Never evict somebody else's customized metric.
    return [...layout, defaultPanelMetric(metric)];
  }

  export function panelLayoutEquals(a: readonly PanelMetricConfig[], b: readonly PanelMetricConfig[]): boolean {
    return JSON.stringify(a) === JSON.stringify(b);
  }
  export function pinnedMetricIds(layout: readonly PanelMetricConfig[]): ReadonlySet<string> {
    return new Set(layout.filter(row => row.enabled).map(row => row.metric));
  }
}
