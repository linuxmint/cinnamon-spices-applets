// SPDX-License-Identifier: GPL-3.0-or-later
namespace CinnaMetrics {
  export type IconKind = "cpu" | "memory" | "temperature" | "download" | "upload" | "network" | "storage" | "wifi" | "fan" | "gpu" | "battery" | "power" | "hardware" | "refresh";
  export type PanelStyle = "icons" | "icons-labels" | "text";
  export interface AppearanceOptions {
    readonly iconSource: "applet" | "system" | "none";
    readonly panelStyle: PanelStyle;
    readonly popupIcons: boolean;
    readonly iconFallback: boolean;
    /** Zero follows the panel's symbolic icon size; otherwise logical pixels. */
    readonly iconSize: number;
    readonly systemNames: Readonly<Partial<Record<IconKind, string>>>;
    /** Horizontal panels: keep each value at its widest recent width (stable, but uneven gaps). */
    readonly fixedWidths?: boolean;
  }
  export const DEFAULT_APPEARANCE: AppearanceOptions = {
    iconSource: "applet", panelStyle: "icons", popupIcons: true,
    iconFallback: true, iconSize: 0, systemNames: {},
  };
  export interface IconSpec { readonly file: string; readonly names: readonly string[]; }
  /** Named icons are probed in the very same theme St uses, not assumed present. */
  export const ICON_CATALOG: Readonly<Record<IconKind, IconSpec>> = {
    cpu: { file: "cpu-symbolic.svg", names: ["cpu-symbolic", "processor-symbolic", "chip-symbolic", "utilities-system-monitor-symbolic", "xsi-cpu-symbolic"] },
    memory: { file: "memory-symbolic.svg", names: ["memory-symbolic", "ram-symbolic", "media-flash-symbolic", "xsi-ram-symbolic"] },
    temperature: { file: "temperature-symbolic.svg", names: ["temperature-symbolic", "sensors-temperature-symbolic", "thermometer-symbolic", "gnome-sensors-applet-symbolic", "xsi-temperature-symbolic"] },
    download: { file: "download-symbolic.svg", names: ["network-receive-symbolic", "go-down-symbolic", "xsi-network-receive-symbolic", "xsi-go-down-symbolic", "xsi-go-down"] },
    upload: { file: "upload-symbolic.svg", names: ["network-transmit-symbolic", "go-up-symbolic", "xsi-network-transmit-symbolic", "xsi-go-up-symbolic", "xsi-go-up"] },
    network: { file: "network-symbolic.svg", names: ["network-wired-symbolic", "network-workgroup-symbolic", "xsi-network-wired-symbolic"] },
    storage: { file: "storage-symbolic.svg", names: ["drive-harddisk-solidstate-symbolic", "drive-harddisk-symbolic", "xsi-drive-harddisk-solidstate-symbolic", "xsi-drive-harddisk-symbolic"] },
    wifi: { file: "wifi-symbolic.svg", names: ["network-wireless-symbolic", "network-wireless-signal-excellent-symbolic", "xsi-network-wireless-symbolic"] },
    fan: { file: "fan-symbolic.svg", names: ["fan-symbolic", "sensors-fan-symbolic", "xsi-fan-symbolic"] },
    gpu: { file: "gpu-symbolic.svg", names: ["video-display-symbolic", "gpu-symbolic", "computer-symbolic", "xsi-video-display-symbolic"] },
    battery: { file: "battery-symbolic.svg", names: ["battery-good-symbolic", "battery-symbolic", "battery-full-symbolic", "xsi-battery-symbolic"] },
    power: { file: "power-symbolic.svg", names: ["power-profile-balanced-symbolic", "battery-level-100-charging-symbolic", "system-shutdown-symbolic", "xsi-power-profile-balanced-symbolic", "xsi-power-symbolic"] },
    hardware: { file: "hardware-symbolic.svg", names: ["preferences-system-symbolic", "computer-symbolic", "xsi-emblem-system-symbolic"] },
    refresh: { file: "refresh-symbolic.svg", names: ["view-refresh-symbolic", "xsi-view-refresh-symbolic", "xsi-view-refresh"] },
  };
  export type IconChoice = { readonly type: "theme"; readonly name: string }
    | { readonly type: "file"; readonly path: string } | { readonly type: "text" };
  export function validIconName(input: string | undefined): string | null {
    const name = (input ?? "").trim();
    // Preferences accept icon-theme names, never paths, URIs or shell commands.
    return /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(name) && name !== "." && name !== ".." ? name : null;
  }
  export function chooseIcon(kind: IconKind, options: AppearanceOptions, path: string,
    hasIcon: (name: string) => boolean, fileExists: (name: string) => boolean): IconChoice {
    if (options.iconSource === "none") return { type: "text" };
    const spec = ICON_CATALOG[kind];
    if (options.iconSource === "system") {
      const custom = validIconName(options.systemNames[kind]);
      const candidates = custom ? [custom, ...spec.names] : spec.names;
      for (const name of Array.from(new Set(candidates))) if (hasIcon(name)) return { type: "theme", name };
      if (!options.iconFallback) return { type: "text" };
    }
    const file = `${path.replace(/\/$/, "")}/icons/${spec.file}`;
    return path && fileExists(file) ? { type: "file", path: file } : { type: "text" };
  }
  export function hardwareIcon(chip: string): IconKind {
    if (/^(coretemp|k10temp|zenpower|cpu_thermal|cpu-thermal)/i.test(chip)) return "cpu";
    if (/^(nvme|drivetemp)/i.test(chip)) return "storage";
    if (/^(spd5118|jc42)/i.test(chip)) return "memory";
    if (/^(iwlwifi|ath|mt76)/i.test(chip)) return "wifi";
    if (/^(amdgpu|nouveau|nvidia)/i.test(chip)) return "gpu";
    return "temperature";
  }
  export function effectiveIconSize(configured: number, automatic: number, available = Infinity): number {
    const auto = Number.isFinite(automatic) && automatic > 0 ? automatic : 16;
    const size = configured > 0 && Number.isFinite(configured)
      ? Math.max(12, Math.min(32, Math.round(configured))) : Math.max(12, Math.min(64, Math.round(auto)));
    // A size chosen for a tall panel would be cut off by a thinner one.
    return available > 0 ? Math.max(12, Math.min(size, Math.floor(available))) : size;
  }
}
