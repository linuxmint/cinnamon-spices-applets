"""Short-lived sysfs inventory shared by the collector's hardware readers."""

from functools import lru_cache
import shutil
import time


def read(path):
    try:
        # Most sysfs attributes contain just one short line.
        with path.open("rb", buffering=0) as file:
            return file.read().decode(errors="replace").strip()
    except OSError:
        return ""


@lru_cache(maxsize=1)
def nvidia_executable():
    return shutil.which("nvidia-smi")


metadata = lru_cache(maxsize=512)(read)


@lru_cache(maxsize=128)
def entries(directory, pattern):
    return sorted(directory.glob(pattern))


@lru_cache(maxsize=64)
def resolved(path):
    return path.resolve()


@lru_cache(maxsize=8)
def physical_devices(directory):
    return [path for path in entries(directory, "*") if (path / "device").exists()]


_next_refresh = 0


def refresh_inventory():
    """Expire paths and labels together. Sensor values always use uncached reads."""
    global _next_refresh
    now = time.monotonic()
    if now >= _next_refresh:
        nvidia_executable.cache_clear()
        metadata.cache_clear()
        entries.cache_clear()
        resolved.cache_clear()
        physical_devices.cache_clear()
        _next_refresh = now + 15
