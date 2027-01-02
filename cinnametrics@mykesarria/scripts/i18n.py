#!/usr/bin/env python3
"""CinnaMetrics gettext helper.

Extracts the deliberately small translation API used by this applet, writes a
standard POT, validates PO catalogs, and compiles GNU MO files without third
party Python modules. The resulting po/*.po files remain ordinary gettext
catalogs and are compatible with Cinnamon Spices translation tooling.
"""
from __future__ import annotations

import argparse
import ast
from dataclasses import dataclass
import gettext
import json
from pathlib import Path
import re
import shutil
import struct
from typing import Iterable

ROOT = Path(__file__).resolve().parent.parent
APPLET = ROOT / "files" / "cinnametrics@mykesarria"
PO_DIR = APPLET / "po"
METADATA = json.loads((APPLET / "metadata.json").read_text(encoding="utf-8"))
DOMAIN = METADATA["uuid"]
STRING = r'"(?:\\.|[^"\\])*"'


def decode_ts_string(raw: str) -> str:
    return json.loads(raw)


@dataclass(frozen=True)
class CatalogSpec:
    simple: frozenset[str]
    plurals: dict[str, str]


def _merge_plural(target: dict[str, str], singular: str, plural: str) -> None:
    previous = target.get(singular)
    if previous is not None and previous != plural:
        raise SystemExit(f"Conflicting plural forms for {singular!r}: {previous!r} vs {plural!r}")
    target[singular] = plural


def extract_ts() -> tuple[set[str], dict[str, str]]:
    messages: set[str] = set()
    plurals: dict[str, str] = {}
    for path in (ROOT / "src").rglob("*.ts"):
        text = path.read_text(encoding="utf-8")
        if path.name == "I18n.ts":
            block = re.search(r"const EN = \{(.*?)\}\s+as const;", text, re.S)
            if block:
                for match in re.finditer(rf"\b\w+:\s*(?P<s>{STRING})", block.group(1)):
                    messages.add(decode_ts_string(match.group("s")))
            # Status maps translated through this.tr(labels[key]) (battery and
            # network states): their values are msgids too.
            for block in re.finditer(r"const labels: Record<string, string> = \{(.*?)\};", text, re.S):
                for match in re.finditer(rf"(?:\b\w+|{STRING}):\s*(?P<s>{STRING})", block.group(1)):
                    messages.add(decode_ts_string(match.group("s")))
        patterns = [
            rf"\b(?:this\.)?i18n\.(?:tr|format)\(\s*(?P<s>{STRING})",
            rf"(?<!\.)\btext\(\s*(?P<s>{STRING})\s*\)",
        ]
        if path.name == "I18n.ts":
            patterns.append(rf"\bthis\.(?:tr|format)\(\s*(?P<s>{STRING})")
        for pattern in patterns:
            for match in re.finditer(pattern, text, re.S):
                messages.add(decode_ts_string(match.group("s")))
        for match in re.finditer(
            rf"\b(?:this\.)?i18n\.plural\(\s*(?P<a>{STRING})\s*,\s*(?P<b>{STRING})", text, re.S
        ):
            singular = decode_ts_string(match.group("a"))
            plural = decode_ts_string(match.group("b"))
            _merge_plural(plurals, singular, plural)
    return messages, plurals


def extract_python() -> tuple[set[str], dict[str, str]]:
    messages: set[str] = set()
    plurals: dict[str, str] = {}
    path = APPLET / "panel-editor.py"
    tree = ast.parse(path.read_text(encoding="utf-8"), filename=str(path))
    for node in ast.walk(tree):
        if not isinstance(node, ast.Call):
            continue
        # Transitional self.tr(pt, en): the second argument is the canonical
        # English gettext msgid. Runtime never selects the first argument.
        if isinstance(node.func, ast.Attribute) and node.func.attr == "tr" and len(node.args) >= 2:
            value = node.args[1]
            if isinstance(value, ast.Constant) and isinstance(value.value, str):
                messages.add(value.value)
        if isinstance(node.func, ast.Name) and node.func.id == "_" and node.args:
            value = node.args[0]
            if isinstance(value, ast.Constant) and isinstance(value.value, str):
                messages.add(value.value)
        if isinstance(node.func, ast.Name) and node.func.id == "_ngettext" and len(node.args) >= 2:
            a, b = node.args[:2]
            if all(isinstance(value, ast.Constant) and isinstance(value.value, str) for value in (a, b)):
                _merge_plural(plurals, a.value, b.value)
    return messages, plurals


def extract_schema() -> set[str]:
    schema = json.loads((APPLET / "settings-schema.json").read_text(encoding="utf-8"))
    messages: set[str] = set()
    layout = schema.get("layout", {})
    if isinstance(layout, dict):
        for value in layout.values():
            if isinstance(value, dict) and isinstance(value.get("title"), str):
                messages.add(value["title"])
    for value in schema.values():
        if not isinstance(value, dict):
            continue
        for key in ("description", "tooltip", "units"):
            text = value.get(key)
            if isinstance(text, str) and text:
                messages.add(text)
        options = value.get("options")
        if isinstance(options, dict):
            messages.update(str(label) for label in options)
        columns = value.get("columns")
        if isinstance(columns, list):
            for column in columns:
                if not isinstance(column, dict):
                    continue
                title = column.get("title")
                if isinstance(title, str) and title:
                    messages.add(title)
                opts = column.get("options")
                if isinstance(opts, dict):
                    messages.update(str(label) for label in opts)
    return messages



def extract_metadata() -> set[str]:
    metadata = json.loads((APPLET / "metadata.json").read_text(encoding="utf-8"))
    return {str(metadata[key]) for key in ("name", "description") if isinstance(metadata.get(key), str) and metadata[key]}

def extract_catalog() -> CatalogSpec:
    ts_messages, ts_plurals = extract_ts()
    py_messages, py_plurals = extract_python()
    plurals: dict[str, str] = {}
    for singular, plural in [*ts_plurals.items(), *py_plurals.items()]:
        _merge_plural(plurals, singular, plural)
    simple = ts_messages | py_messages | extract_schema() | extract_metadata()
    # A plural entry owns both source forms in gettext. These calls are not also
    # used through dgettext(), so standalone duplicates would be incorrect.
    simple.difference_update(plurals)
    simple.difference_update(plurals.values())
    return CatalogSpec(frozenset(simple), plurals)


def q(value: str) -> str:
    return json.dumps(value, ensure_ascii=False)


def write_pot(spec: CatalogSpec, path: Path) -> None:
    lines = [
        "# CinnaMetrics translation template.\n",
        'msgid ""\n', 'msgstr ""\n',
        '"Project-Id-Version: CinnaMetrics\\n"\n',
        '"Report-Msgid-Bugs-To: \\n"\n',
        '"POT-Creation-Date: 2026-09-16 00:00+0000\\n"\n',
        '"MIME-Version: 1.0\\n"\n',
        '"Content-Type: text/plain; charset=UTF-8\\n"\n',
        '"Content-Transfer-Encoding: 8bit\\n"\n',
        '\n',
    ]
    for message in sorted(spec.simple):
        lines.extend([f"msgid {q(message)}\n", 'msgstr ""\n', "\n"])
    for singular, plural in sorted(spec.plurals.items()):
        lines.extend([
            f"msgid {q(singular)}\n",
            f"msgid_plural {q(plural)}\n",
            'msgstr[0] ""\n',
            'msgstr[1] ""\n',
            "\n",
        ])
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text("".join(lines), encoding="utf-8")


@dataclass
class PoEntry:
    msgid: str
    msgstr: str = ""
    plural: str | None = None
    plural_strs: dict[int, str] | None = None


def unquote(raw: str) -> str:
    return json.loads(raw.strip())


def parse_po(path: Path) -> tuple[dict[str, str], dict[str, PoEntry]]:
    header: dict[str, str] = {}
    entries: dict[str, PoEntry] = {}
    current: dict[str, object] | None = None
    active: tuple[str, int | None] | None = None

    def finish() -> None:
        nonlocal current
        if current is None:
            return
        msgid = str(current.get("msgid", ""))
        msgstr = str(current.get("msgstr", ""))
        plural = current.get("plural")
        plural_strs = current.get("plural_strs") or {}
        if msgid == "":
            for line in msgstr.splitlines():
                if ":" in line:
                    key, value = line.split(":", 1)
                    header[key.strip()] = value.strip()
        else:
            entries[msgid] = PoEntry(
                msgid,
                msgstr,
                str(plural) if plural is not None else None,
                {int(k): str(v) for k, v in dict(plural_strs).items()},
            )
        current = None

    for raw_line in path.read_text(encoding="utf-8").splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#"):
            if not line:
                finish()
                active = None
            continue
        if line.startswith("msgid "):
            finish()
            current = {"msgid": unquote(line[6:]), "msgstr": "", "plural_strs": {}}
            active = ("msgid", None)
        elif line.startswith("msgid_plural "):
            assert current is not None
            current["plural"] = unquote(line[13:])
            active = ("plural", None)
        elif line.startswith("msgstr["):
            assert current is not None
            index = int(line.split("[", 1)[1].split("]", 1)[0])
            current["plural_strs"][index] = unquote(line.split(" ", 1)[1])
            active = ("plural_strs", index)
        elif line.startswith("msgstr "):
            assert current is not None
            current["msgstr"] = unquote(line[7:])
            active = ("msgstr", None)
        elif line.startswith('"') and current is not None and active is not None:
            value = unquote(line)
            key, index = active
            if key == "plural_strs":
                current[key][index] = current[key].get(index, "") + value
            else:
                current[key] = str(current.get(key, "")) + value
    finish()
    return header, entries


def mo_bytes(header: dict[str, str], entries: dict[str, PoEntry]) -> bytes:
    header_lines = [f"{key}: {value}" for key, value in header.items()]
    catalog: dict[str, str] = {"": "\n".join(header_lines) + ("\n" if header_lines else "")}
    for entry in entries.values():
        if entry.plural is not None:
            key = entry.msgid + "\0" + entry.plural
            values = entry.plural_strs or {}
            # GNU MO stores plural translations joined by NUL in index order.
            if not values:
                continue
            ordered = [values[index] for index in sorted(values)]
            if not all(ordered):
                continue
            catalog[key] = "\0".join(ordered)
        elif entry.msgstr:
            catalog[entry.msgid] = entry.msgstr
    keys = sorted(catalog)
    originals = [key.encode("utf-8") for key in keys]
    translations = [catalog[key].encode("utf-8") for key in keys]
    n = len(keys)
    header_size = 7 * 4
    orig_table = header_size
    trans_table = orig_table + n * 8
    data_offset = trans_table + n * 8
    orig_blob = b""
    orig_meta = []
    for value in originals:
        orig_meta.append((len(value), data_offset + len(orig_blob)))
        orig_blob += value + b"\0"
    trans_offset = data_offset + len(orig_blob)
    trans_blob = b""
    trans_meta = []
    for value in translations:
        trans_meta.append((len(value), trans_offset + len(trans_blob)))
        trans_blob += value + b"\0"
    out = [struct.pack("<7I", 0x950412DE, 0, n, orig_table, trans_table, 0, 0)]
    out.extend(struct.pack("<2I", *meta) for meta in orig_meta)
    out.extend(struct.pack("<2I", *meta) for meta in trans_meta)
    out.extend([orig_blob, trans_blob])
    return b"".join(out)


def compile_catalogs() -> None:
    locale_root = APPLET / "locale"
    if locale_root.exists():
        shutil.rmtree(locale_root)
    for po in sorted(PO_DIR.glob("*.po")):
        language = po.stem
        header, entries = parse_po(po)
        payload = mo_bytes(header, entries)
        target = locale_root / language / "LC_MESSAGES" / f"{DOMAIN}.mo"
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(payload)
        with target.open("rb") as stream:
            gettext.GNUTranslations(stream)


def placeholders(value: str) -> list[str]:
    return sorted(re.findall(r"%(?:s|d)", value))


def check_catalogs(spec: CatalogSpec) -> None:
    pot_path = PO_DIR / f"{DOMAIN}.pot"
    _, pot_entries = parse_po(pot_path)
    expected = set(spec.simple) | set(spec.plurals)
    actual = set(pot_entries)
    if expected != actual:
        missing = sorted(expected - actual)
        stale = sorted(actual - expected)
        raise SystemExit(f"POT out of date. Missing={missing[:12]} stale={stale[:12]}")
    for singular, plural in spec.plurals.items():
        entry = pot_entries.get(singular)
        if entry is None or entry.plural != plural:
            raise SystemExit(f"POT has incorrect plural entry for {singular!r}")

    po_files = sorted(PO_DIR.glob("*.po"))
    if not po_files:
        raise SystemExit("No PO catalogs found")
    for po in po_files:
        header, entries = parse_po(po)
        missing = sorted(expected - set(entries))
        stale = sorted(set(entries) - expected)
        if missing or stale:
            raise SystemExit(f"{po.name}: missing={missing[:12]} stale={stale[:12]}")
        for msgid in spec.simple:
            entry = entries[msgid]
            if entry.plural is not None:
                raise SystemExit(f"{po.name}: unexpected plural form for {msgid!r}")
            if not entry.msgstr:
                raise SystemExit(f"{po.name}: empty translation for {msgid!r}")
            if placeholders(msgid) != placeholders(entry.msgstr):
                raise SystemExit(f"{po.name}: placeholder mismatch for {msgid!r}")
        for singular, plural in spec.plurals.items():
            entry = entries[singular]
            if entry.plural != plural:
                raise SystemExit(f"{po.name}: wrong msgid_plural for {singular!r}")
            values = entry.plural_strs or {}
            if not values or any(not value for value in values.values()):
                raise SystemExit(f"{po.name}: incomplete plural translation for {singular!r}")
            # Each translated plural form must preserve all placeholders used by
            # its corresponding English source form. Our current catalogs use 2
            # forms, but the compiler supports additional forms too.
            for index, value in values.items():
                source = singular if index == 0 else plural
                if placeholders(source) != placeholders(value):
                    raise SystemExit(f"{po.name}: placeholder mismatch for plural {singular!r}[{index}]")
        if header.get("Language") != po.stem:
            raise SystemExit(f"{po.name}: Language header must be {po.stem}")
        if "Plural-Forms" not in header:
            raise SystemExit(f"{po.name}: missing Plural-Forms header")



def audit_source_i18n() -> None:
    """Reject known ways user-facing English can bypass gettext.

    Technical identifiers (CPU/RAM/PCI/GTT/VRAM and units) are intentionally
    language-neutral. Everything else used as a visible menu/schema/editor label
    must enter through I18n/Gettext and therefore the POT.
    """
    violations: list[str] = []
    technical = {"CPU", "RAM", "PCI", "GTT", "VRAM", "--", "--%", "+"}
    menu = (ROOT / "src" / "ui" / "MetricsMenu.ts").read_text(encoding="utf-8")
    if ".choose(" in menu:
        violations.append("MetricsMenu.ts: legacy choose() language switch remains")
    # Static row/group titles are visible before the first live value update.
    for lineno, line in enumerate(menu.splitlines(), 1):
        for pattern in (
            r"\bthis\.row\([^,]+,\s*" + STRING + r",\s*(?P<title>" + STRING + r")",
            r"\bthis\.group\([^,]+,\s*" + STRING + r",\s*(?P<title>" + STRING + r")",
            r"new\s+Popup\.PopupMenuItem\(\s*(?P<title>" + STRING + r")",
            r"new\s+St\.Label\(\{[^}]*\btext:\s*(?P<title>" + STRING + r")",
            r"\.set_text\(\s*(?P<title>" + STRING + r")\s*\)",
        ):
            for match in re.finditer(pattern, line):
                title = decode_ts_string(match.group("title"))
                if title and title not in technical:
                    violations.append(f"MetricsMenu.ts:{lineno}: raw visible literal {title!r}")
    # Python GTK labels/dialog titles must use _()/ngettext unless technical.
    py_path = APPLET / "panel-editor.py"
    tree = ast.parse(py_path.read_text(encoding="utf-8"), filename=str(py_path))
    for node in ast.walk(tree):
        if not isinstance(node, ast.Call):
            continue
        visible_arg = None
        if isinstance(node.func, ast.Attribute) and node.func.attr in {"set_text", "set_placeholder_text", "set_tooltip_text"} and node.args:
            visible_arg = node.args[0]
        for keyword in node.keywords:
            if keyword.arg in {"label", "title", "placeholder_text"}:
                visible_arg = keyword.value
        if isinstance(visible_arg, ast.Constant) and isinstance(visible_arg.value, str) and visible_arg.value and visible_arg.value not in technical:
            violations.append(f"panel-editor.py:{getattr(node, 'lineno', '?')}: raw visible literal {visible_arg.value!r}")
    if violations:
        raise SystemExit("i18n source audit failed:\n  " + "\n  ".join(violations[:30]))

def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--pot", action="store_true", help="regenerate the POT from source/schema")
    parser.add_argument("--check", action="store_true", help="validate POT and all PO catalogs")
    parser.add_argument("--compile", action="store_true", help="compile PO catalogs to applet-local locale/*.mo")
    parser.add_argument("--audit", action="store_true", help="reject user-visible strings that bypass gettext")
    args = parser.parse_args()
    spec = extract_catalog()
    if args.pot:
        write_pot(spec, PO_DIR / f"{DOMAIN}.pot")
    if args.check:
        check_catalogs(spec)
        audit_source_i18n()
    if args.compile:
        compile_catalogs()
    if args.audit:
        audit_source_i18n()
    if not (args.pot or args.check or args.compile or args.audit):
        parser.print_help()


if __name__ == "__main__":
    main()
