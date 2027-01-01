"""Produce read-only snapshots for the Cinnamon applet."""

import json
import os
from concurrent.futures import ThreadPoolExecutor
from contextlib import ExitStack
from functools import lru_cache
from pathlib import Path
import math
import re
import subprocess
import sys
import tempfile
import time
from diagnostics import amd_gpu_name, diagnostics_sample
from hardware import entries, metadata, nvidia_executable, physical_devices, read, refresh_inventory, resolved
from inference import InferenceDiscovery, group_listeners, local_listeners, poll_listeners
from memory import memory_sample
from network import network_samples


def number(value, divisor=1):
    try:
        result = float(value) / divisor
    except ValueError:
        return None
    return result if math.isfinite(result) else None


def sensor(path, divisor=1):
    return number(read(path), divisor)


def hwmon(directory):
    return {metadata(path / "name"): path for path in entries(directory, "hwmon*")}


@lru_cache(maxsize=1)
def cpu_model_name():
    try:
        with open("/proc/cpuinfo", encoding="utf-8", errors="replace") as info:
            for line in info:
                field, _, value = line.partition(":")
                if field.strip() == "model name" and value.strip():
                    return value.strip()
    except OSError:
        pass
    return None


def cpu_sample():
    with open("/proc/stat", "rb") as stats:
        ticks = [int(value) for value in stats.readline().split()[1:9]]
    sensors = hwmon(Path("/sys/class/hwmon"))
    cpu = sensors.get("k10temp") or sensors.get("coretemp")
    socket = sensors.get("amd_hsmp_hwmon")
    return {
        "name": cpu_model_name(),
        "total": sum(ticks),
        "idle": ticks[3] + ticks[4],
        "temperature": sensor(cpu / "temp1_input", 1000) if cpu else None,
        "watts": sensor(socket / "power1_input", 1_000_000) if socket else None,
    }


def amd_gpus():
    for card in entries(Path("/sys/class/drm"), "card*"):
        device = card / "device"
        if not re.fullmatch(r"card\d+", card.name) or metadata(device / "vendor") != "0x1002":
            continue
        monitor = hwmon(device / "hwmon").get("amdgpu")
        hotspot = None
        if monitor:
            for label in entries(monitor, "temp*_label"):
                if metadata(label).lower() == "junction":
                    hotspot = sensor(label.with_name(label.name.replace("_label", "_input")), 1000)
                    break
        yield {
            "id": resolved(device).name,
            "name": amd_gpu_name(device),
            "busy": sensor(device / "gpu_busy_percent"),
            "vram": sensor(device / "mem_info_vram_used", 1024**3),
            "watts": sensor(monitor / "power1_average", 1_000_000) if monitor else None,
            "hotspot": hotspot,
        }


def nvidia_gpus(executable):
    try:
        result = subprocess.run(
            [executable, "--query-gpu=index,name,utilization.gpu,memory.used,power.draw,temperature.gpu",
             "--format=csv,noheader,nounits"],
            capture_output=True, text=True, timeout=0.7, check=True,
        )
    except (OSError, subprocess.SubprocessError):
        return []
    gpus = []
    for line in result.stdout.splitlines():
        fields = [field.strip() for field in line.split(",")]
        if len(fields) == 6:
            index, name, busy, vram, watts, temperature = fields
            gpus.append({
                "id": f"nvidia-{index}", "name": name, "busy": number(busy),
                "vram": number(vram, 1024), "watts": number(watts),
                "temperature": number(temperature),
            })
    return gpus


def disk_temperature(path):
    device = path / "device"
    monitor = next(iter(hwmon(device).values()), None)
    if monitor is None:
        monitor = next(iter(hwmon(device / "hwmon").values()), None)
    return sensor(monitor / "temp1_input", 1000) if monitor else None


def disk_samples():
    for path in physical_devices(Path("/sys/block")):
        if read(path / "size") == "0":
            continue
        stats = read(path / "stat").split()
        if len(stats) < 10:
            continue
        yield {
            "id": path.name,
            "name": metadata(path / "device/model") or path.name,
            "read": int(stats[2]) * 512,
            "written": int(stats[6]) * 512,
            "busy_ms": int(stats[9]),
        }


def inference_snapshot(port, probe_pool, discovery):
    if port < 0:
        return []
    if port:
        return poll_listeners(([("127.0.0.1", port, "llama.cpp", True, None)], {}), probe_pool)
    if discovery is not None:
        return discovery.poll(probe_pool)
    return poll_listeners(group_listeners(local_listeners()), probe_pool)


ALL_HARDWARE = frozenset("cpu gpu disks temperatures network memory pressure health cooling pcie".split())


def read_details(categories, disks):
    diagnostics = {}
    if categories & {"cooling", "pcie"}:
        diagnostics = diagnostics_sample("cooling" in categories, "pcie" in categories)
    temperatures = {name: disk_temperature(Path("/sys/block") / name) for name in disks}
    return diagnostics, temperatures


# Allow two samples at the longest supported refresh interval (10 seconds).
DETAILS_MAX_AGE = 25


class BackgroundDetails:
    """Keep at most one slow sensor read in flight across stream requests."""

    def __init__(self):
        self.future = None
        self.key = None
        self.latest = ({}, {})
        self.next_refresh = 0
        self.started = None
        self.expires = None

    def sample(self, pool, now, categories, disks):
        key = (categories, disks)
        if self.future is not None and self.future.done():
            self.latest = self.future.result()
            # A late result can contain measurements taken before the stall.
            self.expires = self.started + DETAILS_MAX_AGE
            self.future = None
        if self.expires is not None and now >= self.expires:
            self.latest = ({}, {})
        if key != self.key:
            # Keep readings shared by both selections while the new ones load.
            diagnostics, temperatures = self.latest
            self.latest = (
                {k: v for k, v in diagnostics.items() if k in categories},
                {k: v for k, v in temperatures.items() if k in disks},
            )
            if self.future is not None:
                return self.latest
            self.key = key
            if not any(self.latest):
                self.expires = None
            self.next_refresh = 0
        if self.future is None and now >= self.next_refresh and (categories or disks):
            self.started = now
            self.future = pool.submit(read_details, categories, disks)
            self.next_refresh = now + 5
        return self.latest

    def pending(self, now, categories):
        """A completed scan may legitimately return empty sensor lists."""
        diagnostics, _ = self.latest
        if categories.issubset(diagnostics) or self.future is None:
            return False
        if self.expires is not None and now >= self.expires:
            return False
        return now - self.started < DETAILS_MAX_AGE


def snapshot(port, pool, probe_pool, discovery, enabled=ALL_HARDWARE, background=None):
    inference = pool.submit(inference_snapshot, port, probe_pool, discovery) if port >= 0 else None
    refresh_inventory()
    executable = nvidia_executable() if "gpu" in enabled else None
    nvidia = pool.submit(nvidia_gpus, executable) if executable else None
    timestamp = time.monotonic()
    cpu = cpu_sample() if "cpu" in enabled else {}
    amd = list(amd_gpus()) if "gpu" in enabled else []
    disks = list(disk_samples()) if "disks" in enabled else []
    names = tuple(disk["id"] for disk in disks) if "temperatures" in enabled else ()
    categories = enabled & {"cooling", "pcie"}
    if background is None:
        diagnostics, temperatures = read_details(categories, names)
    else:
        diagnostics, temperatures = background.sample(pool, timestamp, categories, names)
        if background.pending(timestamp, categories):
            diagnostics = {**diagnostics, "pending": True}
    memory = None
    if enabled & {"memory", "pressure", "health"}:
        memory = memory_sample("memory" in enabled, "pressure" in enabled, "health" in enabled)
    network = network_samples() if "network" in enabled else []
    servers = inference.result() if inference else []
    for disk in disks:
        disk["temperature"] = temperatures.get(disk["id"])
    return {
        "time": timestamp, "cpu": cpu, "gpus": amd + (nvidia.result() if nvidia else []),
        "disks": disks, "network": network, "memory": memory,
        "diagnostics": diagnostics, "inference": servers or [], "discovery_pending": servers is None,
    }


_published_servers = None
_next_heartbeat = 0


def publish_inference(servers, pending=False):
    global _published_servers, _next_heartbeat
    runtime = os.environ.get("XDG_RUNTIME_DIR")
    if not runtime:
        return
    # Only the authentication settings consume this file. Keep live rates on stdout.
    protected = []
    for server in servers:
        if server.get("authentication"):
            settings = {key: server[key] for key in ("id", "engine", "authentication", "has_token")}
            settings["status"] = server.get("authentication_status", server["status"])
            protected.append(settings)
    payload = {"servers": protected, "discovery_pending": pending}
    now = time.monotonic()
    if payload == _published_servers and now < _next_heartbeat:
        return

    temporary = None
    try:
        with tempfile.NamedTemporaryFile(mode="w", dir=runtime, delete=False) as file:
            temporary = Path(file.name)
            json.dump({"time": now, **payload}, file)
        temporary.replace(Path(runtime) / "pulse-inference.json")
        _published_servers = payload
        _next_heartbeat = now + 10  # Settings discard snapshots after 25 seconds.
    except OSError:
        if temporary is not None:
            temporary.unlink(missing_ok=True)


def emit_snapshot(port, pool, probe_pool, discovery, publish, enabled=ALL_HARDWARE, background=None):
    sample = snapshot(port, pool, probe_pool, discovery, enabled, background)
    if publish:
        publish_inference(sample["inference"], sample["discovery_pending"])
    print(json.dumps(sample, allow_nan=False), flush=True)


def stream_snapshots(requests, port, pool, publish):
    background = BackgroundDetails()
    with ExitStack() as inference:
        probe_pool = discovery = None
        active = None
        for request in requests:
            command, separator, fields = request.rstrip("\n").partition(" ")
            if command not in {"sample", "hardware"}:
                continue
            enabled = frozenset(fields.split()) if separator else ALL_HARDWARE
            wanted = command == "sample" and port >= 0
            if wanted != active:
                inference.close()
                probe_pool = discovery = None
                if wanted:
                    probe_pool = inference.enter_context(ThreadPoolExecutor(max_workers=16))
                    if port == 0:
                        discovery = inference.enter_context(InferenceDiscovery())
                elif publish:
                    # Clear stale endpoints once. No heartbeat while suspended.
                    publish_inference([], pending=port >= 0)
                active = wanted
            emit_snapshot(port if wanted else -1, pool, probe_pool, discovery,
                          publish and wanted, enabled, background)


if __name__ == "__main__":
    port = int(sys.argv[1])
    options = sys.argv[2:]
    with ThreadPoolExecutor(max_workers=3) as pool:
        if "--stream" in options:
            stream_snapshots(sys.stdin, port, pool, "--publish" in options)
        else:
            with ThreadPoolExecutor(max_workers=16) as probe_pool:
                emit_snapshot(port, pool, probe_pool, None, "--publish" in options)
