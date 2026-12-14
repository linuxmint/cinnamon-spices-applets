// Translations. Texts that the applet has no translation for may exist in Cinnamon's own.
const Gettext = imports.gettext;
const GLib = imports.gi.GLib;

const DOMAIN = 'cinnapad@m-badawi';
Gettext.bindtextdomain(DOMAIN, GLib.get_user_data_dir() + '/locale');

function _(text) {
    const own = Gettext.dgettext(DOMAIN, text);
    return own !== text ? own : Gettext.gettext(text);
}

function ngettext(singular, plural, n) {
    return Gettext.dngettext(DOMAIN, singular, plural, n);
}
