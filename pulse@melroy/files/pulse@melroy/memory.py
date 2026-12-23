"""Read system memory, swap, and pressure counters from Linux."""

from pathlib import Path

from hardware import entries


def _read(path):
    try:
        return path.read_text()
    except OSError:
        return ""


def _nonnegative_int(value):
    try:
        parsed = int(value)
    except ValueError:
        return None
    return parsed if parsed >= 0 else None


def _meminfo():
    values = {}
    wanted = {"MemTotal", "MemAvailable", "SwapTotal", "SwapFree"}
    for line in _read(Path("/proc/meminfo")).splitlines():
        key, _, raw = line.partition(":")
        fields = raw.split()
        if key in wanted and len(fields) == 2 and fields[1] == "kB":
            value = _nonnegative_int(fields[0])
            if value is not None:
                values[key] = value * 1024
    return values


def _pressure(resource):
    for line in _read(Path("/proc/pressure") / resource).splitlines():
        fields = line.split()
        if fields and fields[0] == "some":
            for field in fields[1:]:
                key, _, raw = field.partition("=")
                if key == "avg10":
                    try:
                        value = float(raw)
                    except ValueError:
                        return None
                    return value if 0 <= value <= 100 else None
    return None


def _zram_used():
    # mem_used_total includes the allocator's overhead as well as payloads.
    total = None
    for device in entries(Path("/sys/block"), "zram*"):
        fields = _read(device / "mm_stat").split()
        if len(fields) >= 3:
            value = _nonnegative_int(fields[2])
            if value is not None:
                total = (total or 0) + value
    return total


def _ecc_count(name):
    total = None
    for controller in entries(Path("/sys/devices/system/edac/mc"), "mc[0-9]*"):
        value = _nonnegative_int(_read(controller / name))
        if value is not None:
            total = (total or 0) + value
    return total


def memory_sample(usage=True, pressure=True, health=True):
    info = _meminfo() if usage or pressure else {}
    swap_total = info.get("SwapTotal")
    swap_free = info.get("SwapFree")
    return {
        "total": info.get("MemTotal"),
        "available": info.get("MemAvailable"),
        "swap_total": swap_total,
        "swap_used": max(0, swap_total - swap_free)
        if swap_total is not None and swap_free is not None else None,
        "zram_used": _zram_used() if pressure else None,
        "pressure": _pressure("memory") if pressure else None,
        "io_pressure": _pressure("io") if health else None,
        "ecc_corrected": _ecc_count("ce_count") if health else None,
        "ecc_uncorrected": _ecc_count("ue_count") if health else None,
    }
