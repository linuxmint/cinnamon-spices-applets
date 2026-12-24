/*
 * Atlas Meteo — release notes, from the newest to the oldest.
 * To be completed with each new version: the first one must match metadata.json.
 * Each line starts with its type: "new", "improved" or "fixed".
 */

// Marks a text that is translated later, when displayed. The catalogue's translation tool (xgettext) recognises this name.
const gettext = s => s;

const NEWS = [
    { version: "1.9", date: "2026-12-24", title: gettext("Every country on the map"), notes: [
        ["new", gettext("Click anywhere on the globe to see the forecast there, in any country.")],
        ["improved", gettext("The globe moves straight to the chosen city and zooms in on it.")],
        ["improved", gettext("No more umbrella in the panel when it is already raining: the weather icon shows it.")],
        ["improved", gettext("The button on the map now shows the whole country, wherever you are.")],
        ["improved", gettext("Ready for Linux Mint 27 and Cinnamon 6.8.")],
        ["fixed", gettext("Texts no longer overlap when the page scrolls on a small screen.")],
        ["fixed", gettext("On first launch, the country of the suggested city is now shown.")],
        ["fixed", gettext("Several copies of the applet can now use different units, themes or languages.")],
    ] },
    { version: "1.8", date: "2026-12-24", title: gettext("Tooltips"), notes: [
        ["new", gettext("Hover over a weather icon or the confidence bars to see what they mean.")],
    ] },
    { version: "1.7", date: "2026-12-24", title: gettext("Colour themes"), notes: [
        ["new", gettext("Eight colour themes, including two light ones: click the palette next to the size slider.")],
    ] },
    { version: "1.6", date: "2026-12-24", title: gettext("Release notes"), notes: [
        ["new", gettext("Release notes: click the version number to see what has changed.")],
        ["improved", gettext("Brighter size slider, easier to spot and to grab.")],
    ] },
    { version: "1.5", date: "2026-12-24", title: gettext("The window at your size"), notes: [
        ["new", gettext("Three window sizes: compact, medium and full, with the slider at the bottom right.")],
        ["new", gettext("Compact view: current weather, rain in the next hour and the next 5 days at a glance.")],
    ] },
    { version: "1.4", date: "2026-12-24", title: gettext("More reliable, everywhere"), notes: [
        ["new", gettext("“Report a problem” page: it prepares a report for GitHub, without your places or searches.")],
        ["improved", gettext("Better display on small screens and on Cinnamon 6.0.")],
        ["fixed", gettext("The window closes properly when the applet is removed from the panel.")],
    ] },
    { version: "1.3", date: "2026-12-24", title: gettext("Six languages"), notes: [
        ["new", gettext("German, Spanish, Italian and Portuguese, in addition to English and French.")],
        ["fixed", gettext("Cinnamon could crash when the map was closed right after being opened.")],
    ] },
    { version: "1.2", date: "2026-12-24", title: gettext("Official warnings and your units"), notes: [
        ["new", gettext("Official weather warnings in Europe and the United States.")],
        ["new", gettext("Choice of units and time format, according to your region by default.")],
        ["new", gettext("Keyboard shortcut, weather in words and monochrome icon in the panel.")],
        ["improved", gettext("Backup forecast from MET Norway, and refresh as soon as the network is back.")],
    ] },
    { version: "1.1", date: "2026-12-24", title: gettext("The world on a globe"), notes: [
        ["new", gettext("Animated globe and weather of the main cities worldwide.")],
        ["new", gettext("New name, Atlas Meteo, and new logo.")],
    ] },
    { version: "1.0", date: "2026-12-14", title: gettext("First version"), notes: [
        ["new", gettext("15-day forecast, rain in the next hour, confidence index and map of France.")],
    ] },
];

const TYPES = { new: gettext("New"), improved: gettext("Improved"), fixed: gettext("Fixed") };

var exports_ = { NEWS, TYPES };
