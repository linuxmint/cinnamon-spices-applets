// Traduções: os textos do código estão em inglês e a tradução vem do arquivo .mo do idioma do sistema
// (po/<idioma>.po -> ~/.local/share/locale/<idioma>/LC_MESSAGES/metro-menu@marcos.mo).
// Parte do Metro Menu (Cinnamon). Módulo carregado por applet.js via imports.ui.appletManager.applets.
const Gettext = imports.gettext;
const GLib = imports.gi.GLib;

var UUID = "metro-menu@marcos";

Gettext.bindtextdomain(UUID, GLib.get_user_data_dir() + "/locale");

var _ = (str) => {
    if (!str) return str;
    const own = Gettext.dgettext(UUID, str);   // primeiro o idioma do applet; depois o do próprio Cinnamon
    return own !== str ? own : Gettext.gettext(str);
};

// texto com valores: fmt(_("Hello, %s!"), name); aceita %s, %d, %%, e posições (%1$s) para o tradutor reordenar
var fmt = function (str) {
    const args = Array.prototype.slice.call(arguments, 1);
    let i = 0;
    return String(str).replace(/%(?:(\d+)\$)?([sd%])/g, (m, pos, kind) => {
        if (kind === "%") return "%";
        const v = args[pos ? Number(pos) - 1 : i++];
        return v === undefined ? "" : String(v);
    });
};
