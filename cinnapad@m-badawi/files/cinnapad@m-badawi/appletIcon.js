// Icons for the panel and the dock. A setting holds "builtin:<name>", a file path or a theme icon name.
const Gio = imports.gi.Gio;

function resolveIcon(value, dir) {
    return value.startsWith('builtin:') ? `${dir}/icons/${value.slice(8)}.svg` : value;
}

function setAppletIcon(applet, value, dir) {
    const icon = resolveIcon(value, dir);
    const symbolic = /-symbolic(\.svg)?$/.test(icon);
    if (icon.startsWith('/')) {
        if (!Gio.File.new_for_path(icon).query_exists(null))
            applet.set_applet_icon_symbolic_path(`${dir}/icons/grid-symbolic.svg`);
        else if (symbolic)
            applet.set_applet_icon_symbolic_path(icon);
        else
            applet.set_applet_icon_path(icon);
    } else if (symbolic) {
        applet.set_applet_icon_symbolic_name(icon);
    } else {
        applet.set_applet_icon_name(icon);
    }
}
