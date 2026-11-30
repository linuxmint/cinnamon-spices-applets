import GLib from "gi://GLib";
import { metadata } from "./_applet_metadata.js";

const Gettext = imports.gettext;

Gettext.bindtextdomain(metadata.uuid, `${GLib.get_user_data_dir()}/locale`);

/** Translates the given text in the currently set system language using the applet's gettext domain. */
export function _(text: string): string {
    return Gettext.dgettext(metadata.uuid, text);
}
