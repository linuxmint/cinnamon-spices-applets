import { Gsettings } from "./_gsettings.js";

const _KEYS_MAPPING = /** @type {const} */ ({
    is_slideshow: [
        "org.cinnamon.desktop.background.slideshow",
        "slideshow-enabled",
        "b",
    ],
    slideshow_source: [
        "org.cinnamon.desktop.background.slideshow",
        "image-source",
        "s",
    ],
    /** In minutes. */
    slideshow_delay: [
        "org.cinnamon.desktop.background.slideshow",
        "delay",
        "i",
    ],
    is_slideshow_random: [
        "org.cinnamon.desktop.background.slideshow",
        "random-order",
        "b",
    ],
    /** While a slideshow plays, its current image, overwritten at its next one. */
    picture_file: ["org.cinnamon.desktop.background", "picture-uri", "s"],
    picture_aspect: ["org.cinnamon.desktop.background", "picture-options", "s"],
    color_shading: [
        "org.cinnamon.desktop.background",
        "color-shading-type",
        "s",
    ],
    primary_color: ["org.cinnamon.desktop.background", "primary-color", "s"],
    secondary_color: [
        "org.cinnamon.desktop.background",
        "secondary-color",
        "s",
    ],
});

export function create_system_backgrounds() {
    return new Gsettings(_KEYS_MAPPING);
}
