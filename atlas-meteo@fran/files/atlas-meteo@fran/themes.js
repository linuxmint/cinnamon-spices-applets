/*
 * Atlas Meteo — colour themes. The rules are at the end of stylesheet.css (".m15-t-<id>").
 * top, bottom, accent: swatch in the menu. ink, muted, rain: colours of the curves drawn with Cairo.
 */

// Marks a text that is translated later, when displayed. The catalogue's translation tool (xgettext) recognises this name.
const gettext = s => s;

const THEMES = {
    night: { name: gettext("Night"), top: "#1c2d48", bottom: "#0e1626", accent: "#4fc3f7", light: false,
        ink: [1.00, 1.00, 1.00], muted: [0.56, 0.64, 0.75], rain: [0.44, 0.82, 1.00] },
    graphite: { name: gettext("Graphite"), top: "#2f3237", bottom: "#1a1c1f", accent: "#8ab4f8", light: false,
        ink: [1.00, 1.00, 1.00], muted: [0.64, 0.66, 0.69], rain: [0.44, 0.82, 1.00] },
    black: { name: gettext("Black"), top: "#0e0e10", bottom: "#000000", accent: "#d6d6da", light: false,
        ink: [1.00, 1.00, 1.00], muted: [0.59, 0.59, 0.62], rain: [0.44, 0.82, 1.00] },
    aurora: { name: gettext("Aurora"), top: "#143c3c", bottom: "#0a1b20", accent: "#56d6b0", light: false,
        ink: [1.00, 1.00, 1.00], muted: [0.56, 0.69, 0.68], rain: [0.44, 0.82, 1.00] },
    dusk: { name: gettext("Dusk"), top: "#47303f", bottom: "#1d141f", accent: "#f2a27a", light: false,
        ink: [1.00, 1.00, 1.00], muted: [0.72, 0.63, 0.68], rain: [0.44, 0.82, 1.00] },
    lavender: { name: gettext("Lavender"), top: "#312d50", bottom: "#15132a", accent: "#b3a1f2", light: false,
        ink: [1.00, 1.00, 1.00], muted: [0.65, 0.63, 0.77], rain: [0.44, 0.82, 1.00] },
    daylight: { name: gettext("Daylight"), top: "#cfe1f2", bottom: "#a6c4e0", accent: "#075a96", light: true,
        ink: [0.06, 0.13, 0.23], muted: [0.20, 0.29, 0.37], rain: [0.03, 0.31, 0.55] },
    paper: { name: gettext("Paper"), top: "#efeae0", bottom: "#dcd4c4", accent: "#86460c", light: true,
        ink: [0.16, 0.13, 0.10], muted: [0.34, 0.30, 0.24], rain: [0.03, 0.31, 0.55] },
};

var exports_ = { THEMES };
