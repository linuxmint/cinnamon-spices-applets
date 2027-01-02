// Optional native CSS regression; run with Cinnamon St/Muffin libraries available.
imports.gi.versions.St = '1.0';
const St = imports.gi.St;
const GLib = imports.gi.GLib;
const context = St.ThemeContext.new();
const theme = new St.Theme({ fallback_stylesheet: '/usr/share/cinnamon/theme/cinnamon.css' });
theme.load_stylesheet('/usr/share/cinnamon/theme/cinnamon.css');
theme.load_stylesheet(GLib.build_filenamev([GLib.get_current_dir(), 'files', 'cinnametrics@mykesarria', 'stylesheet.css']));
context.set_theme(theme);
function node(parent, classes, type = St.Widget.$gtype) {
    return St.ThemeNode.new(context, parent, parent ? null : theme, type, null, classes, null, 'font-size: 10pt;', true);
}
function equal(actual, expected) { if (actual !== expected) throw new Error(`expected ${expected}, got ${actual}`); }
const stage = node(null, 'stage');
const root = node(stage, 'cinnametrics-menu cinnametrics-compact');
let parent = root;
for (let depth = 0; depth < 3; depth++) {
    if (depth) {
        parent = node(parent, 'popup-sub-menu', St.ScrollView.$gtype);
        for (const side of [St.Side.LEFT, St.Side.RIGHT]) {
            equal(parent.get_margin(side), 0);
            equal(parent.get_padding(side), 0);
            equal(parent.get_border_width(side), 0);
        }
    }
    const row = node(parent, 'popup-menu-item');
    for (const side of [St.Side.LEFT, St.Side.RIGHT]) {
        equal(row.get_padding(side), 12);
        equal(row.get_margin(side), 0);
    }
    equal(row.get_padding(St.Side.TOP), 4);
    equal(row.get_length('spacing'), 5);
}
const normalRoot = node(stage, 'cinnametrics-menu');
const normalRow = node(normalRoot, 'popup-menu-item');
equal(normalRow.get_length('spacing'), 6);
const noIconRoot = node(stage, 'cinnametrics-menu cinnametrics-no-icons');
const noIconRow = node(noIconRoot, 'popup-menu-item');
equal(noIconRow.get_length('spacing'), 0);
const viewport = node(root, 'cinnametrics-scroll', St.ScrollView.$gtype);
// The theme's 68px edge fade made the last visible readings look disabled.
const faded = node(root, 'vfade cinnametrics-scroll', St.ScrollView.$gtype);
equal(faded.get_length('-st-vfade-offset'), 24);
const bar = node(viewport, '', St.ScrollBar.$gtype);
equal(bar.get_width(), 8);
equal(bar.get_padding(St.Side.RIGHT), 0);

const appletBox = node(stage, 'applet-box');
const panel = node(appletBox, 'cinnametrics-panel');
const metric = node(panel, 'cinnametrics-panel-metric');
const panelValue = node(metric, 'applet-label cinnametrics-panel-value cinnametrics-alert-critical', St.Label.$gtype);
const color = panelValue.get_foreground_color();
equal(color.red, 0xff);
equal(color.green, 0x6b);
equal(color.blue, 0x61);
const hoverBox = node(stage, 'applet-box');
const lightPanel = node(hoverBox, 'cinnametrics-panel cinnametrics-on-light');
const lightValue = node(node(lightPanel, 'cinnametrics-panel-metric'), 'applet-label cinnametrics-panel-value cinnametrics-alert-critical', St.Label.$gtype);
const light = lightValue.get_foreground_color();
equal(light.red, 0xc0); equal(light.green, 0x26); equal(light.blue, 0x1f);
const lightMenu = node(stage, 'cinnametrics-menu cinnametrics-on-light');
const lightRowValue = node(node(lightMenu, 'cinnametrics-metric-row'), 'cinnametrics-alert-attention', St.Label.$gtype);
equal(lightRowValue.get_foreground_color().red, 0x7a);
const spike = node(metric, 'applet-label cinnametrics-panel-value cinnametrics-alert-spike', St.Label.$gtype);
// Spike: red text only, no background, on dark and light themes.
const spikeFg = spike.get_foreground_color(), spikeBg = spike.get_background_color();
equal(spikeFg.red, 0xff); equal(spikeFg.green, 0x5c); equal(spikeBg.alpha, 0);
const lightSpike = node(node(lightPanel, 'cinnametrics-panel-metric'), 'applet-label cinnametrics-panel-value cinnametrics-alert-spike', St.Label.$gtype);
const lightSpikeFg = lightSpike.get_foreground_color();
equal(lightSpikeFg.red, 0xb3); equal(lightSpikeFg.green, 0x00); equal(lightSpike.get_background_color().alpha, 0);
const spikeIcon = node(metric, 'cinnametrics-symbolic-icon cinnametrics-alert-spike', St.Icon.$gtype);
equal(spikeIcon.get_foreground_color().green, 0x5c);
const calm = node(metric, 'applet-label cinnametrics-panel-value', St.Label.$gtype);
for (const side of [St.Side.LEFT, St.Side.RIGHT]) { equal(spike.get_padding(side), 0); equal(calm.get_padding(side), 0); }
equal(metric.get_length('spacing'), 4);
print('Native St theme geometry: PASS (root, two submenu depths, scrollbar, alert label specificity, light theme, red spike on dark/light)');
