// SPDX-License-Identifier: GPL-3.0-or-later
namespace CinnaMetrics {
  export type TelemetryQuality = "direct" | "derived" | "fallback";
  export interface TelemetryProvenance { readonly source: string; readonly quality: TelemetryQuality; }
  export interface CpuTimes { readonly fields: readonly number[]; readonly idle: number; readonly total: number; }
  export interface CpuCoreMetrics {
    readonly id: string; readonly label: string; readonly percent: number | null;
    readonly frequencyMHz?: number | null; readonly frequencySource?: TelemetryProvenance | null;
  }
  export interface CpuMetrics {
    readonly percent: number | null; readonly cores: readonly CpuCoreMetrics[];
    readonly frequencyAverageMHz?: number | null;
    readonly load1?: number | null; readonly load5?: number | null; readonly load15?: number | null;
    readonly uptimeSeconds?: number | null;
  }
  export interface MemoryMetrics {
    readonly totalBytes: number; readonly usedBytes: number; readonly availableBytes: number;
    readonly percent: number; readonly estimatedAvailable: boolean;
    readonly swapTotalBytes: number; readonly swapUsedBytes: number; readonly swapPercent: number | null;
  }
  export interface NetworkCounters { readonly rxBytes: number; readonly txBytes: number; }
  export interface WirelessMetrics { readonly signalDbm: number | null; readonly qualityPercent: number | null; }
  export interface NetworkInterface extends NetworkCounters {
    readonly name: string; readonly index: string; readonly physical: boolean; readonly state: string;
    readonly rxBytesPerSecond: number | null; readonly txBytesPerSecond: number | null;
    readonly speedMbps?: number | null; readonly speedCapable?: boolean; readonly wireless?: boolean;
    readonly wirelessSignalDbm?: number | null; readonly wirelessQualityPercent?: number | null;
    /** /proc/net/wireless quality is a WEXT heuristic; dBm is the stronger signal measurement. */
    readonly wirelessQualityEstimated?: boolean;
  }
  export interface NetworkMetrics {
    readonly interfaces: readonly NetworkInterface[]; readonly selected: readonly string[];
    readonly rxBytesPerSecond: number | null; readonly txBytesPerSecond: number | null;
    readonly rxBytesTotal: number | null; readonly txBytesTotal: number | null;
  }
  export interface DefaultRoute { readonly name: string; readonly metric: number; readonly family: 4 | 6; }

  export type SensorKind = "temperature" | "fan" | "voltage" | "current" | "power" | "energy" | "frequency" | "humidity";
  export type SensorUnit = "celsius" | "rpm" | "volts" | "amps" | "watts" | "joules" | "megahertz" | "percent";
  /** "suspended": the device is in runtime power management and was deliberately not probed. */
  export type ReadingStatus = "ok" | "unavailable" | "fault" | "disabled" | "invalid" | "suspended";
  export interface SensorDefinition {
    readonly id: string; readonly providerId: string;
    readonly groupId: string; readonly group: string; readonly devicePath: string;
    readonly label: string; readonly kind: SensorKind; readonly unit: SensorUnit; readonly sourcePath: string;
    /** GPUs only: PCI runtime PM state, checked first because reading a sensor would wake a sleeping GPU. */
    readonly runtimeStatusPath?: string;
    readonly faultPath?: string; readonly enablePath?: string; readonly alarmPaths: readonly string[];
    readonly sourceQuality?: TelemetryQuality; readonly sourceItem?: "input" | "average";
    readonly max?: number; readonly critical?: number;
  }
  export interface SensorReading {
    readonly sensor: SensorDefinition; readonly value: number | null; readonly status: ReadingStatus;
    readonly alarm: boolean;
    /** Not on screen, so not read again: the value of an earlier sample. */
    readonly reused?: boolean;
  }
  export interface HardwareMetrics { readonly sensors: readonly SensorReading[]; }

  export interface FilesystemInfo {
    readonly totalBytes: number;
    /** Space available to unprivileged users (statvfs f_bavail), as df "Available". */
    readonly freeBytes: number;
    /** Blocks in use (f_blocks - f_bfree), as df "Used". Excludes root-reserved free space. */
    readonly usedBytes?: number;
  }
  export interface DiskDeviceMetrics {
    readonly major: number; readonly minor: number; readonly name: string; readonly stableId: string;
    readonly readBytesPerSecond: number | null; readonly writeBytesPerSecond: number | null;
    readonly readsPerSecond: number | null; readonly writesPerSecond: number | null;
    readonly utilizationPercent: number | null; readonly readBytesTotal: number; readonly writeBytesTotal: number;
    readonly readLatencyMs?: number | null; readonly writeLatencyMs?: number | null;
    readonly parentName?: string | null; readonly displayName?: string | null;
    readonly utilizationSource?: TelemetryProvenance | null;
  }
  export interface MountStorageMetrics {
    readonly path: string; readonly source: string | null; readonly fsType: string | null; readonly deviceName: string | null;
    /** Mounted read-only (an install ISO, a ro snapshot): "full" is expected, never an alert. */
    readonly readOnly?: boolean;
    readonly totalBytes: number | null; readonly usedBytes: number | null; readonly freeBytes: number | null; readonly usedPercent: number | null;
  }
  export interface RootStorageMetrics extends MountStorageMetrics {
    readonly readBytesPerSecond: number | null; readonly writeBytesPerSecond: number | null;
    readonly readsPerSecond: number | null; readonly writesPerSecond: number | null; readonly utilizationPercent: number | null;
    readonly readLatencyMs?: number | null; readonly writeLatencyMs?: number | null;
    readonly parentName?: string | null; readonly displayName?: string | null;
    readonly utilizationSource?: TelemetryProvenance | null;
  }
  export interface StorageMetrics {
    readonly root: RootStorageMetrics | null; readonly devices: readonly DiskDeviceMetrics[];
    readonly mounts?: readonly MountStorageMetrics[];
  }


  export type GpuCapability = "usage" | "memory.used" | "memory.total" | "memory.usage" | "memory.shared.used" | "memory.shared.total"
    | "clock.core" | "clock.requested" | "clock.memory" | "temperature" | "power" | "fan.rpm" | "fan.percent";
  export interface GpuDeviceMetrics {
    readonly id: string; readonly card: string; readonly vendor: string; readonly driver: string | null; readonly name: string;
    readonly pciAddress: string | null;
    readonly usagePercent: number | null; readonly memoryUsedBytes: number | null; readonly memoryTotalBytes: number | null;
    readonly memoryUsagePercent?: number | null; readonly memoryKind?: "vram" | "gtt" | "shared" | null;
    readonly sharedMemoryUsedBytes?: number | null; readonly sharedMemoryTotalBytes?: number | null;
    /** Actual/resolved GPU clock when the driver exposes it. 0 MHz is a valid idle value. */
    readonly coreClockMHz: number | null;
    /** Requested/current target clock, distinct from the resolved clock on Intel i915/Xe. */
    readonly requestedCoreClockMHz?: number | null;
    readonly memoryClockMHz: number | null;
    readonly temperatureCelsius: number | null; readonly powerWatts: number | null; readonly fanRpm: number | null; readonly fanPercent: number | null;
    readonly fanPercentKind?: "speed" | "pwm" | null; readonly capabilities?: readonly GpuCapability[];
    readonly telemetry?: Readonly<Record<string, TelemetryProvenance>>;
    /** PCI runtime PM state from power/runtime_status. A suspended GPU is not probed,
     * so its readings are null and resolve to the "suspended" status. */
    readonly runtimeStatus?: "active" | "suspended" | null;
  }
  export interface GpuMetrics {
    readonly devices: readonly GpuDeviceMetrics[];
    /** Not on screen, so not read again: the values of an earlier sample. */
    readonly reused?: boolean;
  }

  export interface PowerDomainMetrics {
    readonly id: string; readonly name: string; readonly energyJoules: number | null; readonly powerWatts: number | null;
  }
  export interface PowercapMetrics {
    readonly domains: readonly PowerDomainMetrics[]; readonly packagePowerWatts: number | null;
  }


  export type BatteryCapability = "capacity" | "status" | "energy.now" | "energy.full" | "energy.design" | "power"
    | "health" | "cycles" | "remaining" | "voltage" | "current";
  export interface BatteryDeviceMetrics {
    readonly id: string; readonly name: string; readonly manufacturer: string | null; readonly model: string | null; readonly status: string;
    readonly capacityPercent: number | null; readonly energyNowWh: number | null; readonly energyFullWh: number | null;
    readonly energyFullDesignWh: number | null; readonly powerWatts: number | null; readonly voltageVolts: number | null;
    readonly currentAmps: number | null; readonly cycleCount: number | null; readonly healthPercent: number | null;
    readonly timeToEmptySeconds: number | null; readonly timeToFullSeconds: number | null;
    readonly capabilities?: readonly BatteryCapability[];
  }
  export interface BatteryMetrics { readonly batteries: readonly BatteryDeviceMetrics[]; }

  export interface MetricsSnapshot {
    readonly cpu: CpuMetrics | null; readonly memory: MemoryMetrics | null;
    readonly network: NetworkMetrics | null; readonly storage: StorageMetrics | null; readonly hardware: HardwareMetrics;
    readonly gpu?: GpuMetrics | null; readonly battery?: BatteryMetrics | null; readonly powercap?: PowercapMetrics | null;
    readonly timestamp: number; readonly errors: readonly string[];
  }
  /**
   * What is on screen. Firmware-backed sensors can cost several milliseconds of
   * CPU each, so readings nobody sees are only refreshed in the background.
   */
  export interface SampleDemand {
    /** The popup is open: every reading is visible. */
    readonly everything: boolean;
    /** Metric ids shown in the panel; an explicitly chosen sensor counts as `sensor:<id>`. */
    readonly metrics: ReadonlySet<string>;
  }
  export interface SystemReader {
    readText(path: string): Promise<string | null>;
    listFileNames(path: string): Promise<readonly string[]>;
    /** Resolves one sysfs symlink to an absolute, lexically canonical path. */
    readLink(path: string): Promise<string | null>;
    queryFilesystem(path: string): Promise<FilesystemInfo | null>;
    /** Optional direct subprocess execution. No shell is involved. */
    runCommand?(argv: readonly string[]): Promise<string | null>;
    monotonicSeconds(): number;
    dispose(): void;
  }
  export interface TimerHost {
    now(): number;
    schedule(milliseconds: number, callback: () => void): number;
    cancel(id: number): void;
  }
  export interface AppletMetadata { readonly uuid: string; readonly path?: string; readonly name?: string; }
  export interface ViewOptions {
    readonly temperatureSensor: string; readonly temperatureUnit: "celsius" | "fahrenheit";
    readonly networkInterface: string; readonly rateUnit: "bytes" | "bits";
    readonly memoryFormat: "percent" | "used" | "used-total";
    readonly showCpu: boolean; readonly showMemory: boolean; readonly showNetwork: boolean;
    readonly showTemperature: boolean; readonly panelSpacing: number; readonly precisionProfile: PrecisionProfile;
  }
}
