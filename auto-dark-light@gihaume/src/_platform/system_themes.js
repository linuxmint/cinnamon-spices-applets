import { Gsettings } from "./_gsettings.js";

const _KEYS_MAPPING = /** @type {const} */ ({
    color_scheme: ["org.x.apps.portal", "color-scheme", "s"],
    mouse_pointer: ["org.cinnamon.desktop.interface", "cursor-theme", "s"],
    applications: ["org.cinnamon.desktop.interface", "gtk-theme", "s"],
    icons: ["org.cinnamon.desktop.interface", "icon-theme", "s"],
    desktop: ["org.cinnamon.theme", "name", "s"],
});

export function create_system_themes() {
    return new Gsettings(_KEYS_MAPPING);
}
