#!/usr/bin/python3
"""Makes launchers for apps that don't come with one.

    launchers.py scan [FOLDER...]   add the AppImages in these folders, and drop the ones that are gone
    launchers.py add FILE           add one AppImage, program, script or .desktop file
    launchers.py remove ID          remove a launcher made here

Prints the result as JSON. The name and icon of an AppImage are read from the file system inside it;
nothing in it is ever run. The launchers are ordinary .desktop files, marked with X-CinnaPad keys.
"""
import json
import os
import re
import resource
import shutil
import struct
import subprocess
import sys
import tempfile
import time

DATA = os.environ.get("XDG_DATA_HOME") or os.path.expanduser("~/.local/share")
APPS = os.path.join(DATA, "applications")
ICONS = os.path.join(DATA, "cinnapad", "icons")
GROUP = "[Desktop Entry]"
MAX_ICON = 8 * 1024 * 1024
SETTLE = 4  # seconds a file must be unchanged, so that a download in progress is left alone
# what to take over from the launcher inside an AppImage, besides the name in every language
KEEP = ("Comment", "GenericName", "Categories", "Keywords", "StartupWMClass", "StartupNotify", "Terminal")


class Problem(Exception):
    """Something to tell the user; the text is a code that the applet translates."""


# ---- .desktop files ----

def read_entry(path):
    """The keys of the main group of a .desktop file."""
    keys, inside = {}, False
    with open(path, encoding="utf-8", errors="replace") as file:
        for line in file:
            line = line.strip()
            if line.startswith("["):
                inside = line == GROUP
            elif inside and "=" in line and not line.startswith("#"):
                key, _, value = line.partition("=")
                keys.setdefault(key.strip(), value.strip())
    return keys


def clean(value):
    return re.sub(r"[\x00-\x1f\x7f]", " ", value).strip()


def escape(value):
    return value.replace("\\", "\\\\")


def exec_path(path):
    """A path as the first word of an Exec line."""
    if re.fullmatch(r"[\w@+=:,./-]+", path, re.A):
        return path
    quoted = re.sub(r'(["`$\\])', r"\\\1", path).replace("%", "%%")
    return escape(f'"{quoted}"')


def write_entry(path, keys):
    os.makedirs(APPS, exist_ok=True)
    temporary = path + ".new"
    with open(temporary, "w", encoding="utf-8") as file:
        file.write(GROUP + "\n" + "".join(f"{k}={v}\n" for k, v in keys.items()))
    os.replace(temporary, path)


def own_launchers():
    """{id: keys} of the launchers made here."""
    found = {}
    for name in os.listdir(APPS) if os.path.isdir(APPS) else []:
        if name.startswith("cinnapad-") and name.endswith(".desktop"):
            keys = read_entry(os.path.join(APPS, name))
            if "X-CinnaPad-File" in keys:
                found[name] = keys
    return found


def file_of(keys):
    return keys["X-CinnaPad-File"].replace("\\\\", "\\")


def has_other_launcher(path):
    """Whether something else, such as another AppImage tool, already made a launcher for this file."""
    folders = [DATA] + (os.environ.get("XDG_DATA_DIRS") or "/usr/local/share:/usr/share").split(":")
    for folder in folders:
        folder = os.path.join(folder, "applications")
        for name in os.listdir(folder) if os.path.isdir(folder) else []:
            if not name.endswith(".desktop"):
                continue
            try:
                with open(os.path.join(folder, name), encoding="utf-8", errors="replace") as file:
                    text = file.read()
            except OSError:
                continue
            if "X-CinnaPad-File=" not in text and \
                    re.search(r"^Exec=.*" + re.escape(path) + r"(\"|'|\s|$)", text, re.M):
                return True
    return False


# ---- what kind of file ----

def start_of(path, size=64):
    with open(path, "rb") as file:
        return file.read(size)


def is_appimage(path):
    if not os.path.isfile(path):
        return False
    start = start_of(path)
    return start[:4] == b"\x7fELF" and (start[8:10] == b"AI" or path.lower().endswith(".appimage"))


def is_program(path):
    start = start_of(path)
    return start[:4] == b"\x7fELF" or start[:2] == b"#!"


def stamp(path):
    info = os.stat(path)
    return f"{int(info.st_mtime)}-{info.st_size}"


def make_executable(path):
    if not os.access(path, os.X_OK):
        os.chmod(path, os.stat(path).st_mode | 0o100)


# ---- looking inside an AppImage ----

def squashfs_offset(path):
    """The file system starts where the program that mounts it ends."""
    head = start_of(path)
    if head[4] == 2:
        offset, = struct.unpack_from("<Q", head, 40)
        size, count = struct.unpack_from("<HH", head, 58)
    else:
        offset, = struct.unpack_from("<I", head, 32)
        size, count = struct.unpack_from("<HH", head, 46)
    return offset + size * count


def unpack(path, target, *names):
    """Takes single files out of an AppImage. Names may have wildcards."""
    def limits():
        resource.setrlimit(resource.RLIMIT_FSIZE, (MAX_ICON * 2, MAX_ICON * 2))
    subprocess.run(["unsquashfs", "-n", "-q", "-f", "-d", target, "-o", str(squashfs_offset(path)), path, *names],
                   stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=60, check=False,
                   preexec_fn=limits)


def inside(root, name, path):
    """The real file behind a name in an unpacked AppImage, following links but never out of it."""
    name = name.lstrip("/")
    for _ in range(10):
        full = os.path.join(root, name)
        if not os.path.lexists(full):
            unpack(path, root, name)
        if os.path.islink(full):
            link = os.readlink(full)
            name = os.path.normpath(link.lstrip("/") if link.startswith("/")
                                    else os.path.join(os.path.dirname(name), link))
            if name.startswith(".."):
                return None
            continue
        # a folder on the way may be a link as well
        if os.path.isfile(full) and os.path.realpath(full).startswith(os.path.realpath(root) + os.sep):
            return full
        return None
    return None


def image_type(path):
    start = start_of(path, 1024)
    if start.startswith(b"\x89PNG"):
        return ".png"
    if b"<svg" in start or (start.lstrip().startswith(b"<?xml") and b"svg" in start):
        return ".svg"
    return None


def look_inside(path, icon_base):
    """The launcher keys of an AppImage, and the path its icon was saved to. Either can be empty."""
    if not shutil.which("unsquashfs"):
        return {}, None
    with tempfile.TemporaryDirectory(prefix="cinnapad-") as folder:
        root = os.path.join(folder, "app")
        try:
            unpack(path, root, "*.desktop", "*.png", "*.svg", ".DirIcon")
            names = sorted(os.listdir(root)) if os.path.isdir(root) else []
            desktop = next((n for n in names if n.endswith(".desktop")), None)
            desktop = desktop and inside(root, desktop, path)
            keys = read_entry(desktop) if desktop else {}
            wanted = os.path.basename(keys.get("Icon", ""))
            candidates = [wanted + e for e in (".svg", ".png", "") if wanted] + [".DirIcon"] + \
                [n for n in names if n.endswith((".png", ".svg"))]
            for name in candidates:
                source = inside(root, name, path) if name in names else None
                kind = source and os.path.getsize(source) <= MAX_ICON and image_type(source)
                if kind:
                    os.makedirs(ICONS, exist_ok=True)
                    for old in (".png", ".svg"):
                        if os.path.exists(icon_base + old):
                            os.remove(icon_base + old)
                    shutil.copyfile(source, icon_base + kind)
                    return keys, icon_base + kind
            return keys, None
        except (OSError, subprocess.SubprocessError, struct.error):
            return {}, None


# ---- making launchers ----

def title_from(path):
    """A readable name from a file name such as My_App-1.2.3-x86_64.AppImage."""
    name = re.sub(r"\.(appimage|sh|py|run|bin|desktop)$", "", os.path.basename(path), flags=re.I)
    short = re.sub(r"[-_. ]?(v?\d+(\.\d+)+.*|x86[-_]64.*|amd64.*|aarch64.*|arm64.*|linux.*)$", "", name, flags=re.I)
    return clean(re.sub(r"[-_]+", " ", short or name)) or name


def free_id(name, taken):
    """Ids come from the app's name, so that a new version takes the place of the old one."""
    slug = re.sub(r"[^a-z0-9]+", "-", name.lower()).strip("-") or "app"
    number = 1
    while True:
        app_id = f"cinnapad-{slug}{'' if number == 1 else f'-{number}'}.desktop"
        if app_id not in taken and not os.path.exists(os.path.join(APPS, app_id)):
            return app_id
        number += 1


def icon_base(app_id):
    return os.path.join(ICONS, app_id[:-len(".desktop")])


def marks(source, path):
    return {"X-CinnaPad-Source": source, "X-CinnaPad-File": escape(path), "X-CinnaPad-Stamp": stamp(path)}


def add_appimage(path, source, taken=()):
    with tempfile.TemporaryDirectory(prefix="cinnapad-") as folder:
        keys, icon = look_inside(path, os.path.join(folder, "icon"))
        name = clean(keys.get("Name", "")) or title_from(path)
        app_id = free_id(name, taken)
        entry = {"Type": "Application", "Name": name}
        entry.update({k: clean(v) for k, v in keys.items() if re.fullmatch(r"Name\[[\w@.]+\]", k) and clean(v)})
        entry.update({k: clean(keys[k]) for k in KEEP if clean(keys.get(k, ""))})
        # keep the options that the app's own launcher has, such as %U for opening files
        options = re.match(r"""\s*("[^"]*"|\S+)(.*)""", clean(keys.get("Exec", "")))
        entry["Exec"] = exec_path(path) + (" " + options[2].strip() if options and options[2].strip() else "")
        entry["TryExec"] = escape(path)
        entry["Icon"] = "application-x-executable"
        if icon:
            os.makedirs(ICONS, exist_ok=True)
            entry["Icon"] = icon_base(app_id) + os.path.splitext(icon)[1]
            shutil.copyfile(icon, entry["Icon"])
    entry.setdefault("Categories", "Utility;")
    make_executable(path)
    write_entry(os.path.join(APPS, app_id), {**entry, **marks(source, path)})
    return app_id, name


def refresh(app_id, keys):
    """The file was replaced by another version. Keeps the launcher, which may have been edited."""
    path = file_of(keys)
    _, icon = look_inside(path, icon_base(app_id))
    if icon and os.path.dirname(keys.get("Icon", "")) == ICONS:
        keys["Icon"] = icon
    make_executable(path)
    write_entry(os.path.join(APPS, app_id), {**keys, "X-CinnaPad-Stamp": stamp(path)})


def forget(app_id):
    for path in (os.path.join(APPS, app_id), icon_base(app_id) + ".png", icon_base(app_id) + ".svg"):
        if os.path.exists(path):
            os.remove(path)


def appimages_in(folder):
    """The AppImages in a folder and in the folders directly inside it."""
    places = [folder]
    with os.scandir(folder) as entries:
        places += sorted(e.path for e in entries if e.is_dir() and not e.name.startswith("."))[:200]
    for place in places:
        try:
            with os.scandir(place) as entries:
                for entry in sorted(entries, key=lambda e: e.name.lower()):
                    if entry.name.lower().endswith(".appimage") and entry.is_file() and is_appimage(entry.path):
                        yield entry.path
        except OSError:
            continue


# ---- commands ----

def scan(folders):
    folders = [os.path.abspath(os.path.expanduser(f)) for f in folders]
    present = [f for f in folders if os.path.isdir(f)]
    within = lambda path, places: any(path.startswith(f.rstrip("/") + "/") for f in places)
    files, waiting = [], False
    for folder in present:
        for path in appimages_in(folder):
            if time.time() - os.stat(path).st_mtime < SETTLE:
                waiting = True
            elif path not in files:
                files.append(path)

    added, removed = [], []
    own = own_launchers()
    for app_id, keys in own.items():
        path = file_of(keys)
        if keys.get("X-CinnaPad-Source") != "folder":
            continue
        # a folder that is missing altogether may be on a drive that isn't connected now
        if not within(path, folders) or (within(path, present) and not os.path.exists(path)):
            forget(app_id)
            removed.append(app_id)
    own = own_launchers()
    known = {file_of(keys): (app_id, keys) for app_id, keys in own.items()}
    for path in files:
        try:
            if path in known:
                app_id, keys = known[path]
                if keys.get("X-CinnaPad-Stamp") != stamp(path):
                    refresh(app_id, keys)
            elif not has_other_launcher(path):
                added.append(add_appimage(path, "folder", own)[0])
        except OSError as error:
            print(f"{path}: {error}", file=sys.stderr)
    return {"added": added, "removed": removed, "waiting": waiting}


def add(path):
    path = os.path.abspath(os.path.expanduser(path))
    if not os.path.isfile(path):
        raise Problem("not-found")
    own = own_launchers()
    if any(file_of(keys) == path for keys in own.values()) or has_other_launcher(path):
        raise Problem("exists")

    if path.endswith(".desktop"):
        keys = read_entry(path)
        if keys.get("Type", "Application") != "Application" or not keys.get("Exec") or not keys.get("Name"):
            raise Problem("not-runnable")
        app_id = free_id(keys["Name"], own)
        with open(path, encoding="utf-8", errors="replace") as file:
            text = file.read()
        extra = "".join(f"{k}={v}\n" for k, v in marks("manual", path).items())
        os.makedirs(APPS, exist_ok=True)
        with open(os.path.join(APPS, app_id), "w", encoding="utf-8") as file:
            file.write(re.sub(r"^\[Desktop Entry\]\s*$\n?", lambda m: GROUP + "\n" + extra, text, count=1, flags=re.M))
        return {"id": app_id, "name": clean(keys["Name"]), "edit": False}

    if is_appimage(path):
        app_id, name = add_appimage(path, "manual", own)
        return {"id": app_id, "name": name, "edit": False}

    if not is_program(path):
        raise Problem("not-runnable")
    name = title_from(path)
    app_id = free_id(name, own)
    make_executable(path)
    write_entry(os.path.join(APPS, app_id), {
        "Type": "Application", "Name": name, "Exec": exec_path(path), "TryExec": escape(path),
        "Path": escape(os.path.dirname(path)), "Icon": "application-x-executable", "Terminal": "false",
        "Categories": "Utility;", **marks("manual", path)})
    return {"id": app_id, "name": name, "edit": True}


def main(command, *arguments):
    try:
        if command == "scan":
            result = scan(arguments)
        elif command == "add":
            result = add(arguments[0])
        else:
            if arguments[0] in own_launchers():
                forget(arguments[0])
            result = {}
    except Problem as problem:
        result = {"error": str(problem)}
    except OSError as error:
        result = {"error": "failed", "detail": str(error)}
    print(json.dumps(result))


if __name__ == "__main__":
    main(*sys.argv[1:])
