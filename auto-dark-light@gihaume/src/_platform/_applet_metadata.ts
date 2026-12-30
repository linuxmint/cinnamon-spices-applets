import GLib from "gi://GLib";

import { read_text_file } from "./_file_reading.js";

/** The applet's `metadata.json`, available at import time. Not to be passed to Cinnamon's applet built-ins, which get the `metadata` given to `main` instead. */
export const metadata = JSON.parse(
    await read_text_file(
        // Relative to the bundle, which sits next to `metadata.json`
        GLib.Uri.resolve_relative(
            import.meta.url,
            "metadata.json",
            GLib.UriFlags.NONE,
        ),
    ),
) as typeof import("@metadata.json");
