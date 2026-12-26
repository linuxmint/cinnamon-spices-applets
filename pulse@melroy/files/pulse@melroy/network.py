"""Read cumulative traffic and link state for physical Linux interfaces."""

from pathlib import Path

from hardware import physical_devices, read


NETWORK_PATH = Path("/sys/class/net")
COUNTERS = {
    "rx": "rx_bytes",
    "tx": "tx_bytes",
    "rx_dropped": "rx_dropped",
    "tx_dropped": "tx_dropped",
    "rx_errors": "rx_errors",
    "tx_errors": "tx_errors",
}


def read_counter(path):
    value = read(path)
    return int(value) if value.isascii() and value.isdecimal() else None


def traffic_counters():
    counters = {}
    for line in read(Path("/proc/net/dev")).splitlines():
        name, _, data = line.rpartition(":")
        fields = data.split()
        if not name or len(fields) != 16:
            continue
        try:
            counters[name.strip()] = {
                "rx": int(fields[0]), "rx_errors": int(fields[2]),
                "tx": int(fields[8]), "tx_errors": int(fields[10]), "tx_dropped": int(fields[11]),
            }
        except ValueError:
            continue
    return counters


def network_samples():
    try:
        interfaces = physical_devices(NETWORK_PATH)
    except OSError:
        return []

    traffic = traffic_counters() if interfaces else {}
    samples = []
    for interface in interfaces:
        status = read(interface / "operstate") or "unknown"
        counters = traffic.get(interface.name)
        if counters is None:
            counters = {
                name: read_counter(interface / "statistics" / counter)
                for name, counter in COUNTERS.items()
            }
        else:
            # /proc/net/dev includes rx_missed_errors in its receive drop column.
            counters["rx_dropped"] = read_counter(interface / "statistics/rx_dropped")
        if counters["rx"] is None and counters["tx"] is None:
            continue

        speed = read_counter(interface / "speed") if status == "up" else None
        samples.append({
            "id": interface.name,
            "name": interface.name,
            "status": status,
            "speed_mbps": speed or None,
            "wireless": (interface / "wireless").is_dir() or (interface / "phy80211").exists(),
            **counters,
        })
    return samples
