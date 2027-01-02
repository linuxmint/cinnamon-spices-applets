// SPDX-License-Identifier: GPL-2.0-or-later
const Gettext = imports.gettext;
const GLib = imports.gi.GLib;
const UUID = "smart-tray@miknatr";

Gettext.bindtextdomain(UUID, GLib.build_filenamev([GLib.get_user_data_dir(), "locale"]));

function _(text) {
    return Gettext.dgettext(UUID, text);
}

function ngettext(one, many, count) {
    return Gettext.dngettext(UUID, one, many, count);
}
