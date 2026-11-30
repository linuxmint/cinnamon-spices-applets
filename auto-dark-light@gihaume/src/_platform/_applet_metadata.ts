import { read_text_file } from "./_file_reading.js";

/** The applet's `metadata.json`, available at import time. Not to be passed to Cinnamon's applet built-ins, which get the `metadata` given to `main` instead. */
export const metadata = JSON.parse(
    // From `files/<uuid>/<version>/platform/<this file>` to `files/<uuid>/metadata.json`
    await read_text_file(`${import.meta.url}/../../../metadata.json`),
) as typeof import("@metadata.json");
