#!/usr/bin/env python3
"""Compare the dictation languages of the applet with those of whisper.cpp.

whisper.cpp keeps its languages in a table (`g_lang` in src/whisper.cpp) and
offers no way to ask for them. The applet keeps the codes of that table, in
the order of their numbers, in files/whisper-scribe@Hafer-Nil/languages.json.
This script reads the table and tells whether that file is up to date. It is a
development tool and not part of the installed applet. Run it when a new
whisper.cpp is released:

    tools/check-languages.py [--write] [path-or-url-of-whisper.cpp]

--write replaces languages.json. Without a source it reads the current one from
GitHub. The exit status is 1 if languages.json differs.
"""

import argparse
import json
import re
import sys
import urllib.request
from pathlib import Path

SOURCE = "https://raw.githubusercontent.com/ggml-org/whisper.cpp/master/src/whisper.cpp"
LANGUAGES = Path(__file__).resolve().parent.parent / "files/whisper-scribe@Hafer-Nil/languages.json"
ROW = re.compile(r'\{\s*"(\w+)",\s*\{\s*(\d+),\s*"([^"]+)"\s*,?\s*\}\s*\}')


def read_source(location):
    if location.startswith("http"):
        with urllib.request.urlopen(location, timeout=30) as response:
            return response.read().decode("utf-8")
    return Path(location).read_text(encoding="utf-8")


def whisper_codes(text):
    """The codes of the g_lang table, ordered by number."""
    start = text.index("g_lang = {")
    table = text[start:text.index("\n};", start)]
    rows = sorted((int(number), code) for code, number, _name in ROW.findall(table))
    if not rows or [number for number, _code in rows] != list(range(len(rows))):
        sys.exit("The language table was not found or has gaps: has whisper.cpp changed its layout?")
    return [code for _number, code in rows]


def main():
    parser = argparse.ArgumentParser(description="Compare languages.json with the language table of whisper.cpp.")
    parser.add_argument("source", nargs="?", default=SOURCE, help="path or URL of whisper.cpp (default: GitHub)")
    parser.add_argument("--write", action="store_true", help="replace languages.json")
    arguments = parser.parse_args()
    codes = whisper_codes(read_source(arguments.source))
    ours = json.loads(LANGUAGES.read_text(encoding="utf-8"))
    print(f"whisper.cpp: {len(codes)} languages, languages.json: {len(ours)}")
    if codes == ours:
        print("languages.json is up to date")
        return
    for number, code in enumerate(codes):
        if number >= len(ours) or ours[number] != code:
            print(f"differs from number {number}: {code}")
            break
    if arguments.write:
        LANGUAGES.write_text(json.dumps(codes, indent=4) + "\n", encoding="utf-8")
        print("languages.json written")
    else:
        sys.exit(1)


main()
