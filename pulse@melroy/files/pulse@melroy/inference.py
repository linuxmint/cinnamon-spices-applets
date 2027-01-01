"""Discover local inference listeners and read their public telemetry."""

from http.client import HTTPException
import json
import math
import os
from pathlib import Path
import re
import stat
import subprocess
import sys
import time
from threading import Event, Thread, local
from urllib.error import HTTPError
from urllib.request import HTTPRedirectHandler, ProxyHandler, Request, build_opener

from credentials import lookup_token, normalize_token


PROBE_THREAD = local()
DISCOVERY_INTERVAL = 5
STUDIO_REFRESH_INTERVAL = 15
UNKNOWN_RETRY_INTERVAL = 60


DEFAULT_PORTS = {
    5000: None, 7000: None, 7001: None, 8000: "vLLM", 8001: None,
    8080: "llama.cpp", 8081: None, 11434: "Ollama", 30000: "SGLang",
}
PROCESS_ENGINES = {
    "llama-server": "llama.cpp", "llama-server-vulkan": "llama.cpp",
    "ollama": "Ollama", "vllm": "vLLM", "VLLM::EngineCore": "vLLM",
    "unsloth": "Unsloth Studio", "sglang-server": "SGLang",
}


class LocalMetricsOnly(HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


def request(opener, base, path, token=None):
    try:
        req = Request(base + path)
        if token:
            req.add_unredirected_header("Authorization", f"Bearer {token}")
        with opener.open(req, timeout=0.25) as response:
            return response.status, response.read(1024 * 1024).decode("utf-8", "replace")
    except HTTPError as error:
        return error.code, ""
    except (OSError, HTTPException, ValueError):
        return 0, ""


def as_json(body, expected):
    try:
        value = json.loads(body)
    except (ValueError, RecursionError):
        value = None
    if isinstance(value, expected):
        return value
    return {} if expected is dict else []


def engine_for(pid):
    try:
        proc = Path("/proc") / pid
        cmd = (proc / "cmdline").read_bytes().split(b"\0")
        for raw in cmd[:8]:
            name = Path(raw.decode(errors="replace")).name
            if name in PROCESS_ENGINES:
                return PROCESS_ENGINES[name]
            if name.startswith(("sglang.launch_server", "sglang.srt.entrypoints")):
                return "SGLang"
            if name.startswith("vllm.entrypoints"):
                return "vLLM"
    except OSError:
        pass
    return None


def studio_parent(pid):
    """Identify a same-user llama.cpp child launched from Studio's install."""
    if not pid:
        return None
    proc = Path("/proc") / pid
    try:
        uid = os.getuid()
        if proc.stat().st_uid != uid:
            return None
        parent = re.search(r"^PPid:\s+(\d+)$", (proc / "status").read_text(), re.M)
        if not parent or (Path("/proc") / parent[1]).stat().st_uid != uid:
            return None
        if engine_for(parent[1]) != "Unsloth Studio":
            return None
        executable = (proc / "exe").resolve(strict=True)
        if executable.name == "llama-server" and executable.is_relative_to(Path.home() / ".unsloth/llama.cpp"):
            return parent[1]
    except OSError:
        pass
    return None


def owns_listener(target):
    """Match the live loopback listener to a socket still held by its owner."""
    host, port, _, _, pid = target
    if not pid or host not in {"127.0.0.1", "[::1]"}:
        return False
    sockets = listener_signature()
    if sockets is None:
        return target in local_listeners(port)

    # /proc prints each 32-bit address word in native byte order.
    address = 0x7f000001 if host == "127.0.0.1" else 1
    word = address.to_bytes(4, sys.byteorder).hex().upper()
    prefix = "" if host == "127.0.0.1" else "0" * 24
    endpoint = f"{prefix}{word}:{port:04X}".encode()
    matches = [inode for local, inode in sockets if local == endpoint]
    if len(matches) != 1:
        return False

    owner_socket = f"socket:[{matches[0].decode()}]"
    try:
        for fd in (Path("/proc") / pid / "fd").iterdir():
            try:
                if os.readlink(fd) == owner_socket:
                    return True
            except FileNotFoundError:
                continue  # Another thread closed this descriptor.
    except OSError:
        pass
    return False


def managed_backend_token(target):
    """Use Studio's private key only for its own verified loopback child."""
    _, port, _, _, pid = target
    if not studio_parent(pid) or not owns_listener(target):
        return None
    proc = Path("/proc") / pid
    auth_dir = Path.home() / ".unsloth/studio/auth"
    try:
        uid = os.getuid()
        argv = (proc / "cmdline").read_bytes().decode().rstrip("\0").split("\0")
        options = dict(zip(argv, argv[1:]))
        if options.get("--port") != str(port):
            return None
        key = Path(options.get("--api-key-file", ""))
        if key.parent != auth_dir or not re.fullmatch(r"llama_api_key_[a-f0-9]+", key.name):
            return None
        directory = auth_dir.stat()
        if auth_dir.resolve(strict=True) != auth_dir or directory.st_uid != uid or directory.st_mode & 0o077:
            return None

        fd = os.open(key, os.O_RDONLY | os.O_NONBLOCK | os.O_CLOEXEC | os.O_NOFOLLOW)
        with os.fdopen(fd, "rb") as file:
            metadata = os.fstat(file.fileno())
            if not stat.S_ISREG(metadata.st_mode) or metadata.st_uid != uid or metadata.st_mode & 0o077:
                return None
            raw = file.read(8193)
        return normalize_token(raw.decode("ascii")) if len(raw) <= 8192 else None
    except (OSError, UnicodeError, ValueError):
        return None


def listener_signature():
    """Detect TCP listener changes, including a new socket on the same port."""
    sockets = set()
    for table in ("/proc/net/tcp", "/proc/net/tcp6"):
        try:
            with open(table, "rb") as rows:
                if b"local_address" not in next(rows, b""):
                    return None
                for row in rows:
                    fields = row.split()
                    if fields[3] == b"0A":  # TCP_LISTEN
                        sockets.add((fields[1], fields[9]))  # address:port, inode
        except FileNotFoundError:
            if table == "/proc/net/tcp6" and not Path("/proc/net/if_inet6").exists():
                continue
            return None
        except (OSError, IndexError):
            return None
    return sockets


def local_listeners(port_filter=None):
    return scan_owners(port_filter) or []


def scan_owners(port_filter=None):
    """Limit discovery to recognised process owners and known local ports."""
    command = ["ss", "-H", "-lntp"]
    if port_filter is not None:
        command.extend(["sport", "=", f":{port_filter}"])
    try:
        result = subprocess.run(command, capture_output=True,
                                text=True, timeout=0.25, check=True)
    except (OSError, subprocess.SubprocessError):
        return None
    targets = {}
    for line in result.stdout.splitlines():
        fields = line.split()
        if len(fields) < 5:
            continue
        address, _, port_text = fields[3].rpartition(":")
        if not port_text.isdecimal():
            continue
        port = int(port_text)
        address = address.strip("[]")
        if address not in {"127.0.0.1", "::1", "0.0.0.0", "::", "*"}:
            continue
        pids = sorted(set(re.findall(r"pid=(\d+)", line)))
        engine = next((name for pid in pids if (name := engine_for(pid))), None)
        if engine is None and port not in DEFAULT_PORTS:
            continue
        host = "[::1]" if address in {"::", "::1"} else "127.0.0.1"
        # A listener's owner identifies dual-stack aliases before probing, even
        # when only one address is authenticated and reveals the metrics format.
        key = (tuple(pids) if pids else host, port)
        if key not in targets or host == "127.0.0.1":
            owner = None
            if len(pids) == 1 and engine and address in {"127.0.0.1", "::1"}:
                owner = pids[0]
            targets[key] = (host, port, engine or DEFAULT_PORTS.get(port), bool(engine), owner)

    return sorted(targets.values(), key=lambda target: (not target[3], target[1]))[:16]


def samples(body, metric, mode=None):
    pattern = rf"^{re.escape(metric)}(?:\{{([^\n]*)\}})?[ \t]+([^\s]+)"
    result = []
    for labels, raw in re.findall(pattern, body, re.M):
        try:
            value = float(raw)
        except ValueError:
            continue
        if mode and not re.search(rf'(?:^|,)mode="{re.escape(mode)}"(?:,|$)', labels):
            continue
        if math.isfinite(value) and value >= 0:
            model = re.search(r'(?:^|,)model_name="([^"]+)"', labels)
            result.append((model[1] if model else None, value))
    return result


def valid_number(value):
    try:
        return value if isinstance(value, (int, float)) and math.isfinite(value) else None
    except OverflowError:
        return None  # JSON integers can exceed the range of a double.


def reading_sum(values):
    # Sum as doubles so a large integer subtotal cannot overflow conversion mid-sum.
    return valid_number(sum(values, 0.0)) if values else None


def total(body, metric):
    values = samples(body, metric)
    return valid_number(sum(value for _, value in values)) if values else None


def decoded_slots(slots):
    counters = {}
    for slot in slots:
        slot_id, task = slot.get("id"), slot.get("id_task")
        token = slot.get("next_token")
        if isinstance(token, list):
            token = token[0] if token else None
        decoded = valid_number(token.get("n_decoded")) if isinstance(token, dict) else None
        if isinstance(slot_id, int) and isinstance(task, int) and decoded is not None:
            counters[f"{slot_id}:{task}"] = decoded
    return counters


def probe(target, *, rescan=None):
    host, port, hint, confirmed, owner = target
    base = f"http://{host}:{port}"
    # Reuse the opener on this worker to avoid allocating handlers on every poll.
    opener = getattr(PROBE_THREAD, "opener", None)
    if opener is None:
        opener = build_opener(ProxyHandler({}), LocalMetricsOnly())
        PROBE_THREAD.opener = opener
    result = {"id": base, "telemetry_id": base, "port": port, "engine": hint}

    token = None
    keyring_status = None
    authorization_required = False
    authentication = False
    managed = False

    def get(path):
        nonlocal token, keyring_status, authorization_required, authentication, managed
        status, response = request(opener, base, path, token)
        if status in {401, 403} and not authentication:
            authentication = True
            token, keyring_status = lookup_token(base)
            if not token and hint == "llama.cpp" and owner:
                token = managed_backend_token(target)
                managed = bool(token)
            if token:
                status, response = request(opener, base, path, token)
        if status == 0 and rescan is not None:
            rescan.set()
        if status in {401, 403}:
            authorization_required = True
        return status, response

    def annotated(server):
        managed_ok = managed and not authorization_required
        if authorization_required:
            # Public counters can remain usable when a protected route rejects the token.
            failure = "token-rejected" if token else keyring_status or "auth"
            server["authentication_status"] = failure
            if server["status"] != "online":
                server["status"] = failure
        return result | server | {
            "authentication": authentication and not managed_ok,
            "has_token": bool(token) and not managed,
            "managed_authentication": managed_ok,
        }

    _, metrics = get("/metrics")
    if "llamacpp:" in metrics or hint == "llama.cpp":
        _, raw_slots = get("/slots")
        payload = as_json(raw_slots, (list, dict))
        if isinstance(payload, dict):
            payload = [payload]
        slots = [slot for slot in payload
                 if isinstance(slot, dict) and isinstance(slot.get("is_processing"), bool)]
        active = [slot for slot in slots if slot["is_processing"]]
        rates = [valid_number(timing.get("predicted_per_second"))
                 for slot in active if isinstance(timing := slot.get("timings"), dict)]
        rates = [value for value in rates if value is not None]
        generated = total(metrics, "llamacpp:tokens_predicted_total")
        if slots or generated is not None:
            return annotated({
                "engine": hint if confirmed else "llama.cpp",
                "status": "online", "generated": generated,
                "active": len(active) if slots else total(metrics, "llamacpp:requests_processing"),
                "throughput": reading_sum(rates),
                "slots": decoded_slots(active),
            })
    if "vllm:" in metrics:
        counters = samples(metrics, "vllm:generation_tokens_total")
        if counters:
            models = {model for model, _ in counters if model}
            return annotated({
                "engine": "vLLM", "status": "online",
                "generated": valid_number(sum(value for _, value in counters)),
                "active": total(metrics, "vllm:num_requests_running"),
                "model": next(iter(models)) if len(models) == 1 else None,
            })
    if hint == "SGLang" or "sglang:" in metrics:
        decode = samples(metrics, "sglang:realtime_tokens_total", "decode")
        _, body = get("/v1/loads")
        loads = as_json(body, (list, dict))
        if isinstance(loads, dict):
            loads = loads.get("loads", loads.get("ranks", [loads]))
        if isinstance(loads, list):
            counts = []
            running = []
            for load in loads:
                if not isinstance(load, dict):
                    continue
                active = valid_number(load.get("num_running_reqs"))
                if active is not None:
                    running.append(active)
                moments = load.get("decode_moments")
                if isinstance(moments, list) and len(moments) > 5:
                    count = valid_number(moments[5])
                    if count is not None:
                        counts.append(count)
            if counts:
                return annotated({"engine": "SGLang", "status": "online",
                                 "generated": reading_sum(counts),
                                 "active": reading_sum(running)})
        if decode:
            return annotated({
                "engine": "SGLang", "status": "online",
                "generated": valid_number(sum(value for _, value in decode)),
                "active": total(metrics, "sglang:num_running_reqs"),
            })
    if hint == "Ollama":
        _, body = get("/api/ps")
        models = as_json(body, dict).get("models")
        if isinstance(models, list):
            model = next((item.get("name") for item in models
                          if isinstance(item, dict) and isinstance(item.get("name"), str)), None)
            return annotated({"status": "no-metrics", "model": model})
    if hint == "Unsloth Studio":
        get("/api/inference/status")
    if confirmed or authorization_required:
        return annotated({"engine": hint or "Inference", "status": "no-metrics"})
    return None


def group_listeners(targets):
    studios = {target[4] for target in targets if target[4] and target[2] == "Unsloth Studio"}
    backends = {}
    primary = []
    for target in targets:
        parent = studio_parent(target[4]) if target[2] == "llama.cpp" else None
        if parent in studios:
            backends.setdefault(parent, []).append(target)
        else:
            primary.append(target)
    return primary, backends


class InferenceDiscovery:
    """Refresh listener identities independently of the metric sampler."""

    def __init__(self):
        self.state = None
        self.last_signature = None
        self.retry_after = {}
        self.first_scan = Event()
        self.rescan = Event()
        self.stop = Event()
        self.thread = Thread(target=self.scan, name="pulse-discovery", daemon=True)

    def __enter__(self):
        self.thread.start()
        return self

    def __exit__(self, *_):
        self.stop.set()
        self.thread.join()

    def scan(self):
        previous = None
        self.rescan.set()  # Identify owners once at startup, even without /proc.
        while not self.stop.is_set():
            signature = listener_signature()
            changed = signature is not None and signature != previous
            if changed or self.rescan.is_set():
                self.rescan.clear()
                targets = scan_owners()
                if targets is None:
                    self.rescan.set()  # Retry next cycle even without readable socket tables.
                else:
                    self.state = group_listeners(targets), {}, signature
                    previous = signature
                self.first_scan.set()
            self.stop.wait(DISCOVERY_INTERVAL)

    def poll(self, probe_pool):
        # Overlap startup with hardware sampling, without blocking on repeated failures.
        if self.state is None:
            self.first_scan.wait(timeout=0.3)
        if self.state is None:
            return None
        listeners, routes, signature = self.state
        # Only the sampler updates cooldowns. Unrelated listener churn and
        # repeated owner scans should not restart probes on a quiet port.
        if signature is not self.last_signature:
            changed = (signature or set()) ^ (self.last_signature or set())
            ports = {int(address[-4:], 16) for address, _ in changed}
            self.retry_after = {target: deadline for target, deadline in self.retry_after.items()
                                if target[1] not in ports and target in listeners[0]}
            self.last_signature = signature
        return poll_listeners(listeners, probe_pool, routes=routes, rescan=self.rescan,
                              retry_after=self.retry_after)


def poll_listeners(listeners, probe_pool, *, routes=None, rescan=None, retry_after=None):
    primary, backends = listeners
    if retry_after:
        now = time.monotonic()
        primary = [target for target in primary if retry_after.get(target, 0) <= now]

    if not primary:
        return []

    def preferred_probe(target):
        # Each primary has one worker per sample. Only remember successful routes.
        preferred = routes.get(target) if routes is not None else None
        failed_child = None
        if preferred:
            child, studio, expires = preferred
            if time.monotonic() < expires:
                backend = probe(child, rescan=rescan)
                if backend and backend["status"] == "online":
                    return studio_sample(studio, backend)
                failed_child = child
            del routes[target]

        studio = probe(target, rescan=rescan)
        if target[2] != "Unsloth Studio" or (studio and studio["status"] == "online"):
            return studio
        for child in backends.get(target[4], ()):
            if child == failed_child:
                continue
            backend = probe(child, rescan=rescan)
            if backend and backend["status"] == "online":
                if routes is not None:
                    routes[target] = child, studio, time.monotonic() + STUDIO_REFRESH_INTERVAL
                return studio_sample(studio, backend)
        return studio

    # The collector already runs inference concurrently with hardware sampling.
    if len(primary) == 1:
        results = [preferred_probe(primary[0])]
    else:
        results = probe_pool.map(preferred_probe, primary)
    servers = []
    for target, server in zip(primary, results):
        if server is not None:
            servers.append(server)
            if retry_after:
                retry_after.pop(target, None)
        elif retry_after is not None and not target[3]:
            retry_after[target] = time.monotonic() + UNKNOWN_RETRY_INTERVAL
    return servers


def studio_sample(studio, backend):
    # Keep Studio's identity and keyring target, but use the backend for counter deltas.
    return studio | {
        key: backend.get(key) for key in
        ("telemetry_id", "generated", "status", "active", "throughput", "slots")
    } | {
        "authentication_status": studio.get("authentication_status", studio["status"]),
        "managed_authentication": backend["managed_authentication"],
    }
