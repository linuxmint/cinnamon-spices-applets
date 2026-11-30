"""Writes the timezone location database, generated from the system's `zone.tab`, as the applet's source file `src/@platform/timezone_location/_database.js`."""

import re
from pathlib import Path

THIS_FILE_DIR = Path(__file__).parent
OUTPUT_FILE = THIS_FILE_DIR / '../src/@platform/timezone_location/_database.js'


# Getting system timezones with their geographical coordinates from OS' database
# Source: https://github.com/linuxmint/cinnamon-settings-daemon/blob/eec27984940dfb11904b02228357f430b585c41f/plugins/color/generate-tz-header.py

INPUT_FILE = Path('/usr/share/zoneinfo/zone.tab')
REGEX = re.compile(r"([+-]{1}[0-9]{2})([0-9]{2})([0-9]*)([+-]{1}[0-9]{3})([0-9]{2})([0-9]*)")

data = {}

for line in INPUT_FILE.read_text().splitlines():
    line = line.strip()
    if not line or line.startswith("#"):
        continue

    coords, tz = line.split('\t')[1:3]
    m = REGEX.search(coords)
    if not m:
        print(f"Skipping zone with unexpected coords format: {coords!r} (zone: {tz})")
        continue
    lat_deg, lat_min, lat_sec, long_deg, long_min, long_sec = m.groups()

    lat = float(lat_deg + str((int(lat_min) / 60.0) + ((int(lat_sec) if lat_sec else 0) / 3600.0))[1:])
    long = float(long_deg + str((int(long_min) / 60.0) + ((int(long_sec) if long_sec else 0) / 3600.0))[1:])

    data[tz] = [lat, long]

del INPUT_FILE, REGEX


# Writing results to a TypeScript file

output = """\
// automatically generated

/**
 * `latitude` in 3-decimal degrees North (°N)
 *
 * `longitude` in 3-decimal degrees East (°E)
 *
 * @type {Record<string, [latitude: number, longitude: number]>}
 */
export const database = {
"""
output += "".join(
    f"    '{zone}': [{latitude:.3f}, {longitude:.3f}],\n"
    for zone, (latitude, longitude) in sorted(data.items())
)
output += "};\n"

OUTPUT_FILE.write_text(output)
