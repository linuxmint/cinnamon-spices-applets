import Gio from "gi://Gio";

/** @import GLib from 'gi://GLib' */

/**
 * @param {string} uri
 * @returns {Promise<string>} The file contents.
 * @throws {GLib.Error} If the file cannot be read or contains invalid UTF-8 data.
 */
export async function read_text_file(uri) {
    const file = Gio.File.new_for_uri(uri);

    /** @type {Promise<ReturnType<typeof file.load_contents_finish>[1]>} */
    const promise = new Promise(
        (resolve, reject) =>
            void file.load_contents_async(null, (_, result) => {
                try {
                    const [, bytes] = file.load_contents_finish(result);
                    resolve(bytes);
                } catch (error) {
                    reject(error);
                }
            }),
    );
    const bytes = await promise;
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
}
