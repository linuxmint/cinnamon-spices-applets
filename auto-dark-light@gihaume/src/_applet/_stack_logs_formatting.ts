import GLib from "gi://GLib";

const _BUNDLE_PATH = GLib.Uri.parse(
    import.meta.url,
    GLib.UriFlags.NONE,
).get_path();
const _BUNDLE_FILE_NAME = GLib.path_get_basename(_BUNDLE_PATH);
const _APPLET_DIR_PATH = GLib.path_get_dirname(_BUNDLE_PATH);

/** @returns The stack with each reference to the applet's files, which embeds the user's home path, cut down to the file name */
export function shorten_applet_paths(stack: string): string {
    return (
        stack
            // First, as the bundle's URL contains the folder path
            .replaceAll(import.meta.url, _BUNDLE_FILE_NAME)
            .replaceAll(`${_APPLET_DIR_PATH}/`, "")
    );
}
