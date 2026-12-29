/* A two-pane start menu for the Cinnamon desktop environment similar to the Windows Vista menu that takes on the look of whatever desktop theme you use: Mint-L ("legacy"), Mint-Y, Mint-X, their dark and colored versions, and other themes
   Copyright (C) 2026 Yupy (https://github.com/Yupy/Retro-Start)
   GPL-3 or later */
const Applet = imports.ui.applet;
const AppFavorites = imports.ui.appFavorites;
const Cinnamon = imports.gi.Cinnamon;
const Clutter = imports.gi.Clutter;
const CMenu = imports.gi.CMenu;
const Gettext = imports.gettext;
const Gio = imports.gi.Gio;
const GLib = imports.gi.GLib;
const Gtk = imports.gi.Gtk;
const Main = imports.ui.main;
const Pango = imports.gi.Pango;
const PopupMenu = imports.ui.popupMenu;
const Settings = imports.ui.settings;
const St = imports.gi.St;
const Util = imports.misc.util;
const UUID = 'RetroStart@Yupy';

Gettext.bindtextdomain(UUID, GLib.get_user_data_dir() + '/locale');
// Texts come from this applet's own translation if there is one, then from the ones Linux Mint/Cinnamon already has
const CATALOGUES = ['cinnamon', 'nemo', 'cinnamon-control-center', 'nemo-extensions', 'mintmenu', 'mintinstall'];
for (let name of ['mintmenu', 'mintinstall']) Gettext.bindtextdomain(name, '/usr/share/linuxmint/locale');

const SAME_AS = {
    'All Programs': ['All Applications', 'All applications'], 'Programs': ['Applications'], 'Control Panel': ['System Settings'],
    'Default Programs': ['Preferred Applications', 'Preferred applications'], 'Help and Support': ['Help'], 'Recent Items': ['Recent files', 'Recent Files', 'Recent documents'],
    'E-mail': ['Email', 'Mail'], 'Start': ['Menu'], 'Start Search': ['Search'], 'Search the Internet': ['Search'], 'Run': ['Run a command', 'Run a Command'], 'Lock': ['Lock Screen', 'Lock screen'],
    'Pin to Start Menu': ['Add to favorites'], 'Unpin from Start Menu': ['Remove from favorites'], 'Remove from this list': ['Remove'], 'Edit programs': ['Edit menu'],
    'Reset the menu size': [['Size', 'Reset']], 'Nothing here yet': ['No recent documents', 'No Recent Documents', '(Empty)'], 'No items match your search.': ['No matching files', 'Nothing'],
};
const ENGLISH = /^(en|C|POSIX)([_.@]|$)/.test(GLib.get_language_names()[0]);
const known = {};

function lookUp(text) { for (let name of [UUID, ...CATALOGUES]) { let t = Gettext.dgettext(name, text); if (t !== text) return t; } return null; }
function _(text) {
    if (known[text]) return known[text];
    let t = lookUp(text);
    if (!t && !ENGLISH) for (let other of SAME_AS[text] || []) {
        let parts = [].concat(other).map(lookUp);
        if (parts.every(p => p)) { t = parts.join(': '); break; }
    }

    if (!t && !ENGLISH && SAME_AS[text] && Gettext.dgettext('cinnamon', '')) t = [].concat(SAME_AS[text][0]).join(': ');
    return known[text] = t || text;
}

const appsys = Cinnamon.AppSystem.get_default();
const FULL = St.IconType.FULLCOLOR, SYMBOLIC = St.IconType.SYMBOLIC;
const plain = s => (s || '').normalize('NFKD').replace(/\p{Grapheme_Extend}/gu, '').toLowerCase();
const px = n => Math.round(n * (global.ui_scale || 1));
const themed = names => new Gio.ThemedIcon({names: names.split(',')});

// Colors as [red, green, blue, alpha], each 0 to 255
const rgba = (c, a) => `rgba(${c[0]},${c[1]},${c[2]},${(a === undefined ? c[3] / 255 : a).toFixed(3)})`;
const light = c => (c[0] * 299 + c[1] * 587 + c[2] * 114) / 1000;
const apart = (a, b) => Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]) + Math.abs(a[2] - b[2]);
const over = (top, below) => { let a = top[3] / 255; return [0, 1, 2].map(i => Math.round(top[i] * a + below[i] * (1 - a))).concat(255); };
const textOn = c => light(c) > 150 ? [24, 24, 24, 255] : [255, 255, 255, 255];
function parsecolor(text, otherwise) {
    let m = (text || '').match(/[\d.]+/g);
    if (/^#[0-9a-f]{6}/i.test(text || '')) return [1, 3, 5].map(i => parseInt(text.substr(i, 2), 16)).concat(255);
    return m && m.length >= 3 ? m.slice(0, 3).map(v => Math.round(Number(v))).concat(m[3] !== undefined ? Math.round(Number(m[3]) * 255) : 255) : otherwise;
}
function toHsl([r, g, b]) {
    r /= 255; g /= 255; b /= 255; let hi = Math.max(r, g, b), lo = Math.min(r, g, b), l = (hi + lo) / 2, d = hi - lo; if (!d) return [0, 0, l];
    return [(hi === r ? (g - b) / d + (g < b ? 6 : 0) : hi === g ? (b - r) / d + 2 : (r - g) / d + 4) / 6, d / (1 - Math.abs(2 * l - 1)), l];
}
function fromHsl(h, s, l) { let f = n => { let k = (n + h * 12) % 12; return Math.round(255 * (l - s * Math.min(l, 1 - l) * Math.max(-1, Math.min(k - 3, 9 - k, 1)))); }; return [f(0), f(8), f(4)]; }

const OLD = {row: 'menu-application-button', side: 'menu-favorites-box', entry: 'menu-search-entry'};
const NEW = {row: 'appmenu-application-button', side: 'appmenu-sidebar', entry: 'appmenu-search-entry'};

let stockUsesNew = null;
function preferred() {
    if (stockUsesNew === null) { try { stockUsesNew = imports.byteArray.toString(GLib.file_get_contents(`${global.datadir}/applets/menu@cinnamon.org/applet.js`)[1]).includes('appmenu-'); } catch (e) { stockUsesNew = false; } }
    return stockUsesNew ? [NEW, OLD] : [OLD, NEW];
}

function readTheme() {
    let root = new St.BoxLayout({style_class: 'menu menu-bottom', visible: false}); Main.uiGroup.add_child(root);
    let col = c => [c.red, c.green, c.blue, c.alpha], none = [0, 0, 0, 0];
    let probe = (props, pseudo, inside) => { let w = new St.BoxLayout(props); if (pseudo) w.add_style_pseudo_class(pseudo); (inside || root).add_child(w); return w.get_theme_node(); };
    let bgOf = n => { let c = col(n.get_background_color()), [type, a] = n.get_background_gradient(); return c[3] < 8 && type !== St.GradientType.NONE ? col(a) : c; };
    let pictured = n => { try { return !!n.get_border_image() || !!n.get_background_image(); } catch (e) { return false; } };
    let edge = n => n.get_border_width(St.Side.TOP) > 0 ? col(n.get_border_color(St.Side.TOP)) : none;

    try {
        // Some themes put the text color on the lines and the background on the content, not on the menu itself...
        let menu = root.get_theme_node(), names = preferred(), content = new St.BoxLayout({style_class: 'popup-menu-content'}); root.add_child(content);
        let line = names.map(set => probe({style_class: set.row}, null, content)), fg = col(line[0].get_foreground_color()), own = bgOf(menu); if (own[3] < 8) own = bgOf(content.get_theme_node());
        let guess = light(fg) > 128 ? [40, 40, 40, 255] : [245, 245, 245, 255], bg = own[3] < 8 ? guess : over(own, guess);
        let t = {fg, bg, alpha: own[3], radius: menu.get_border_radius(St.Corner.TOPLEFT) / (global.ui_scale || 1)};
        for (let [i, set] of names.entries()) {
            let n = probe({style_class: set.row + '-selected'}, null, content), c = bgOf(n), seen = pictured(n) || (c[3] > 8 && apart(over(c, bg), bg) > 6) || (edge(n)[3] > 25 && apart(over(edge(n), bg), bg) > 20);
            if (!seen) continue;
            t.row = set.row; t.edges = [line[i], n].map(x => x.get_border_width(St.Side.TOP) / (global.ui_scale || 1)); t.pictured = pictured(n) || n.get_background_gradient()[0] !== St.GradientType.NONE; t.sel = c[3] > 8 ? over(c, bg) : null; t.selFg = col(n.get_foreground_color()); t.rowRadius = n.get_border_radius(St.Corner.TOPLEFT) / (global.ui_scale || 1); break;
        }

        for (let set of names) { let c = bgOf(probe({style_class: set.side})); if (c[3] > 8 && apart(over(c, bg), bg) > 6) { t.side = c; break; } }
        for (let set of names) {
            // The box always has the focus while the menu is open
            let e = new St.Entry({name: set.entry}); e.add_style_pseudo_class('focus'); root.add_child(e); let n = e.get_theme_node();
            if (!pictured(n) && bgOf(n)[3] < 8 && !edge(n)[3]) continue;
            t.entry = set.entry; t.entryFg = col(n.get_foreground_color()); t.entryPad = (n.get_padding(St.Side.LEFT) + n.get_border_width(St.Side.LEFT)) / (global.ui_scale || 1); break;
        }

        // The color the theme uses to stand out...
        let f = new St.Entry({name: t.entry || OLD.entry}); f.add_style_pseudo_class('focus'); root.add_child(f); let n = f.get_theme_node(), [ok, c] = n.lookup_color('selection-background-color', false);
        let tries = [ok ? col(c) : none, edge(n), bgOf(probe({style_class: 'popup-menu-item'}, 'active')), t.sel || none, bgOf(probe({style_class: 'popup-menu-item'}, 'active', probeBox(root)))].filter(x => x[3] > 100);
        t.accent = tries.find(x => { let [, s, l] = toHsl(x); return s > .2 && l > .12 && l < .92; }) || (t.sel && apart(t.sel, bg) > 60 ? t.sel : null) || [90, 110, 130, 255];
        return t;
    } finally { root.destroy(); }
}

function probeBox(root) { let b = new St.BoxLayout({style_class: 'popup-menu'}); root.add_child(b); return b; }

class Item {
    constructor(menu, {icon, title, note, style, action, preview, app, uri, bold, folder}) {
        Object.assign(this, {menu, action, preview, app, uri, folder, kind: style || 'row'});
        this.actor = new St.BoxLayout({reactive: true, x_expand: true, accessible_name: title});
        if (icon) { let holder = new St.BoxLayout({y_align: Clutter.ActorAlign.CENTER}); holder.add_child(icon); if (icon.icon_size > 0) holder.set_size(px(icon.icon_size), px(icon.icon_size)); this.actor.add_child(holder); }
        let lines = new St.BoxLayout({vertical: true, x_expand: true, y_align: Clutter.ActorAlign.CENTER});
        this.title = new St.Label({text: title, style_class: 'vm-title', style: bold ? 'font-weight: bold;' : null}); this.title.clutter_text.ellipsize = Pango.EllipsizeMode.END; lines.add_child(this.title);
        if (note) { let l = new St.Label({text: note, style_class: 'vm-note', opacity: 185}); l.clutter_text.ellipsize = Pango.EllipsizeMode.END; lines.add_child(l); }
        this.actor.add_child(lines); menu.paint(this, false);
        this.actor.connect('enter-event', () => { menu.select(this, true); return Clutter.EVENT_PROPAGATE; });
        this.actor.connect('leave-event', () => { if (menu.selected === this) menu.select(null); return Clutter.EVENT_PROPAGATE; });
        this.actor.connect('button-press-event', (a, e) => menu.onEdge(e) ? Clutter.EVENT_PROPAGATE : Clutter.EVENT_STOP);
        this.actor.connect('button-release-event', (a, e) => { let b = e.get_button(); if (b === 1) this.activate(); else if (b === 3) menu.contextFor(this); return Clutter.EVENT_STOP; });
    }
    highlight(on) { this.menu.paint(this, on); }
    activate() { if (this.action) this.action(this); }
}

class RetroStartApplet extends Applet.Applet {
    constructor(metadata, orientation, panelHeight, instanceId) {
        super(orientation, panelHeight, instanceId);
        this.metadata = metadata; this.orientation = orientation; this.instance_id = instanceId;
        try { this.setAllowedLayout(Applet.AllowedLayout.BOTH); } catch (e) { }
        this.set_applet_tooltip(_('Menu'));
        this.settings = new Settings.AppletSettings(this, metadata.uuid, instanceId);
        let stale = () => { this._stale = true; }, button = () => this._button(), both = () => { stale(); this._button(); };
        for (let [key, prop, changed] of [['overlay-key', 'overlayKey', () => this._keys()], ['usage', 'usage', () => { }],
            ['look', 'look', both], ['own-background', 'ownBackground'], ['own-text', 'ownText'], ['own-highlight', 'ownHighlight', both], ['highlight', 'highlightStyle'], ['opacity', 'opacity'], ['shade-links', 'shadeLinks'], ['text-size', 'textSize'], ['row-spacing', 'rowSpacing'],
            ['menu-width', 'menuWidth'], ['links-width', 'linksWidth'], ['auto-height', 'autoHeight'], ['menu-height', 'menuHeight'], ['drag-resize', 'dragResize'], ['icon-size', 'iconSize'], ['small-icon-size', 'smallSize'], ['link-icon-size', 'linkIconSize'],
            ['button-style', 'buttonStyle', button], ['orb-scale', 'orbScale', button], ['custom-orb', 'customOrb', button], ['button-icon', 'buttonIcon', button], ['button-icon-size', 'buttonIconSize', button], ['button-label', 'buttonLabel', button],
            ['open-view', 'openView'], ['programs-view', 'programsView'], ['search-top', 'searchTop'], ['links-left', 'linksLeft'], ['show-links', 'showLinks'], ['hover-open', 'hoverOpen'], ['hover-delay', 'hoverDelay'], ['animate', 'animate'],
            ['show-internet', 'showInternet'], ['show-email', 'showEmail'], ['show-pinned', 'showPinned'], ['bold-pinned', 'boldPinned'], ['show-descriptions', 'showDescriptions'], ['recent-count', 'recentCount'], ['search-files', 'searchFiles'], ['web-search', 'webSearch'],
            ['show-picture', 'showPicture'], ['picture-size', 'pictureSize'], ['picture-changes', 'pictureChanges'], ['picture-floats', 'pictureFloats'], ['my-links', 'myLinks'], ['power-action', 'powerAction'], ['show-power', 'showPower'], ['show-lock', 'showLock'], ['show-more', 'showMore'], ['red-power', 'redPower'],
            ...['user', 'documents', 'pictures', 'music', 'videos', 'downloads', 'games', 'recent', 'computer', 'network', 'control', 'defaults', 'help'].map(l => ['link-' + l, 'link_' + l])])
            this.settings.bind(key, prop, changed || stale);

        this.actor.connect('enter-event', () => { this._hover = true; this._orbState(); this._hoverTimer(true); return Clutter.EVENT_PROPAGATE; });
        this.actor.connect('leave-event', () => { this._hover = false; this._orbState(); this._hoverTimer(false); return Clutter.EVENT_PROPAGATE; });
        this.menuManager = new PopupMenu.PopupMenuManager(this);
        this._createMenu(orientation); this._stale = true;
        this._button(); this._keys();
        let extra = (label, icon, f) => { let i = new PopupMenu.PopupIconMenuItem(label, icon, SYMBOLIC); i.connect('activate', f); this._applet_context_menu.addMenuItem(i); };
        extra(_('Edit programs'), 'document-edit', () => this.editPrograms()); extra(_('Reset the menu size'), 'view-restore', () => this.resetSize());
        this._signals = [
            [appsys, appsys.connect('installed-changed', () => { this._programs = null; })],
            [AppFavorites.getAppFavorites(), AppFavorites.getAppFavorites().connect('changed', () => { if (this.menu.isOpen) this.refresh(); })],
            [Main.themeManager, Main.themeManager.connect('theme-set', () => { this._stale = true; this._later('theme', 250, () => this._button()); })],
        ];
        try { this._signals.push([appsys, appsys.connect('app-state-changed', (s, app) => { if (app.state === Cinnamon.AppState.RUNNING) this.count(app); })]); } catch (e) { }
    }

    _later(name, ms, f) { this._timers = this._timers || {}; this._forgetLater(name); this._timers[name] = GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => { delete this._timers[name]; f(); return GLib.SOURCE_REMOVE; }); }
    _forgetLater(name) { if (this._timers && this._timers[name]) { GLib.source_remove(this._timers[name]); delete this._timers[name]; } }

    // The button in the panel
    _button() {
        this.actor.destroy_all_children(); this.orb = null;
        let label = (this.buttonLabel || '').trim(), upright = this.orientation === St.Side.LEFT || this.orientation === St.Side.RIGHT;
        if (this.buttonStyle === 'icon') {
            this.actor.set_style_class_name('applet-box'); this.actor.set_style(null);
            let name = this.buttonIcon || 'start-here', symbolic = name.endsWith('-symbolic'), props = {icon_size: this.buttonIconSize, icon_type: symbolic ? SYMBOLIC : FULL, style_class: symbolic ? 'system-status-icon' : 'applet-icon', style: `icon-size: ${this.buttonIconSize}px;`, y_align: Clutter.ActorAlign.CENTER, x_align: Clutter.ActorAlign.CENTER, x_expand: upright};
            if (name.startsWith('/')) props.gicon = new Gio.FileIcon({file: Gio.file_new_for_path(name)}); else props.icon_name = name;
            this.actor.add_child(new St.Icon(props));
        } else {
            this.actor.set_style_class_name(label ? 'applet-box' : 'vm-start-button'); this.actor.set_style(null);
            this.holder = new Clutter.Actor({layout_manager: new Clutter.FixedLayout()});
            this.orb = new St.Icon({icon_type: FULL}); this.holder.add_child(this.orb); this.actor.add_child(this.holder);
            this._orbHue = this.buttonStyle === 'mint' ? [134, 190, 67, 255] : null;
            if (this.buttonStyle === 'orb') { try { this._orbHue = this.look === 'own' ? parsecolor(this.ownHighlight, null) : readTheme().accent; } catch (e) { global.logWarning(`${UUID}: ${e}`); } }
            this._orb();
        }
        if (label && !upright) this.actor.add_child(new St.Label({text: label, style_class: 'applet-label', y_align: Clutter.ActorAlign.CENTER}));
    }
    _orb() {
        let side = this.orientation === St.Side.LEFT || this.orientation === St.Side.RIGHT, room = this._panelHeight || 40, size = Math.round(room * this.orbScale / 100);
        if (side) size = Math.min(size, room);
        this.orb.icon_size = Math.round(size / (global.ui_scale || 1));
        this.holder.set_size(side ? room : size + px(6), side ? size + px(4) : room);
        // Anything taller than the panel stands out on the side that faces the desktop
        let y = this.orientation === St.Side.TOP ? Math.max(0, (room - size) / 2) : size > room ? room - size - px(1) + Math.round((size - room) * .25) : (room - size) / 2;
        this.orb.set_position(side ? (room - size) / 2 : px(2), side ? px(2) : Math.round(y));
        this._orbState();
    }
    _orbState() {
        if (!this.orb) return;
        let own = this.buttonStyle === 'picture' ? (this.customOrb || '').replace(/^file:\/\//, '') : '', state = this.menu && this.menu.isOpen ? 'pressed' : this._hover ? 'hover' : 'normal', mine = own && GLib.file_test(own, GLib.FileTest.EXISTS);
        this.orb.gicon = new Gio.FileIcon({file: Gio.file_new_for_path(mine ? own : this._orbFile(state))});
        this.orb.opacity = mine && state === 'pressed' ? 200 : 255;
    }

    // The round button in the wanted color
    _orbFile(state) {
        let source = `${this.metadata.path}/assets/orb-${state}.svg`, c = this._orbHue;
        let dir = GLib.build_filenamev([GLib.get_user_cache_dir(), UUID, this.metadata.version || '0']), path = `${dir}/orb-${state}-${c ? c.slice(0, 3).map(v => v.toString(16).padStart(2, '0')).join('') : 'blue'}.svg`;
        if (GLib.file_test(path, GLib.FileTest.EXISTS)) return path;
        try {
            let bytes = GLib.file_get_contents(source)[1], text = imports.byteArray.toString(bytes), [hue, strength] = c ? toHsl(c) : [0, 0];
            if (c) text = text.replace(/#[0-9a-f]{6}\b/gi, m => { let [, s, l] = toHsl(parsecolor(m)); return s ? '#' + fromHsl(hue, s * Math.min(1, strength / .35), l).map(v => v.toString(16).padStart(2, '0')).join('') : m; });
            GLib.mkdir_with_parents(dir, 0o755); GLib.file_set_contents(path, text); return path;
        } catch (e) { global.logWarning(`${UUID}: ${e}`); return source; }
    }

    _keys() {
        let toggle = () => { if (!Main.overview.visible && !Main.expo.visible) this.toggle(); };
        if (Main.keybindingManager.addXletHotKey) Main.keybindingManager.addXletHotKey(this, 'overlay-key', this.overlayKey, toggle);
        else Main.keybindingManager.addHotKey('overlay-key-' + this.instance_id, this.overlayKey, toggle);
    }

    _hoverTimer(on) { this._forgetLater('hover'); if (on && this.hoverOpen && !this.menu.isOpen) this._later('hover', this.hoverDelay, () => { if (!this.menu.isOpen && !this._applet_context_menu.isOpen) this.toggle(); }); }

    toggle() {
        this._forgetLater('hover');
        if (this._stale && !this.menu.isOpen) { this._fill(); this._stale = false; }
        if (this.menu.toggle_with_options) this.menu.toggle_with_options(false); else this.menu.toggle();
    }

    on_applet_clicked() { this.toggle(); }
    on_orientation_changed(orientation) { this.orientation = orientation; this._button(); }  // Cinnamon turns the menu itself
    on_panel_height_changed() { if (this.orb) this._orb(); }
    on_applet_removed_from_panel() {
        if (Main.keybindingManager.removeXletHotKey) Main.keybindingManager.removeXletHotKey(this, 'overlay-key'); else Main.keybindingManager.removeHotKey('overlay-key-' + this.instance_id);
        for (let [o, id] of this._signals) o.disconnect(id);
        for (let name of Object.keys(this._timers || {})) this._forgetLater(name);
        this._gone = true; this._destroyMenu(); this.settings.finalize();
    }

    editPrograms() { this.menu.close(false); Util.spawnCommandLine('cinnamon-menu-editor'); }
    resetSize() { for (let k of ['menu-width', 'links-width', 'menu-height', 'auto-height']) this.settings.setValue(k, this.settings.getDefaultValue(k)); this._stale = true; }

    // The look
    _prepareLook() {
        let glass = this.look === 'glass', t = null;
        if (!glass) {
            try { t = readTheme(); } catch (e) { global.logWarning(`${UUID}: could not read the theme: ${e}`); t = {fg: [230, 230, 230, 255], bg: [40, 40, 40, 255], alpha: 255, radius: 4, accent: [90, 110, 130, 255]}; }
            if (this.look === 'own') { let bg = parsecolor(this.ownBackground, t.bg), fg = parsecolor(this.ownText, textOn(bg)), hi = parsecolor(this.ownHighlight, t.accent); t = {fg, bg, alpha: bg[3], radius: 6, accent: hi, entryPad: 8, entryFg: fg, own: true}; }
            t.strong = this.look === 'own' || this.highlightStyle === 'strong' || !t.row;
            t.sideSeen = over(t.side || t.fg.slice(0, 3).concat(18), t.bg); if (!this.shadeLinks) t.sideSeen = t.bg;
            t.linkFg = Math.abs(light(t.fg) - light(t.sideSeen)) < 75 ? textOn(t.sideSeen) : t.fg;
            t.linkByTheme = !t.strong && (t.pictured || (t.sel && apart(t.sel, t.sideSeen) > 40));
            t.clear = t.own || this.opacity < 100;
        }
        this.glass = glass; this.T = t;
    }

    // Paints one line in its normal or chosen state
    paint(item, on) {
        let v = this.rowSpacing, pads = {row: [v, 6], small: [v, 6], inside: [v, 6, 22], choice: [v, 6, 46], all: [v + 2, 6], link: [v + 3, 9], flyout: [v + 1, 10]}[item.kind], T = this.T, a = item.actor;
        // A theme may draw an edge only around the chosen line, the padding makes up for it, so that nothing moves...
        let link = item.kind === 'link', byTheme = !this.glass && (link ? T.linkByTheme : !T.strong) && (on || !link), edges = byTheme || (T && T.linkByTheme) || (T && !T.strong) ? T.edges : null;
        if (edges) { let more = Math.max(...edges) - (byTheme ? edges[on ? 1 : 0] : 0); pads = pads.map(p => p + more); if (pads.length < 3) pads[2] = pads[1]; }
        let css = `padding: ${pads[0]}px ${pads[1]}px ${pads[0]}px ${pads[2] || pads[1]}px; margin: 0px; spacing: 7px;`;
        if (this.glass) { a.set_style_class_name(link ? 'vm-link' : 'vm-item'); if (on) a.add_style_pseudo_class('hover'); else a.remove_style_pseudo_class('hover'); a.set_style(css); return; }
        let name = 'vm-plain', fg = link ? T.linkFg : T.fg;
        if (byTheme) name = T.row + (on ? '-selected' : '');
        else if (on) { let c = T.strong ? T.accent : fg, back = T.strong ? rgba(c, 1) : rgba(c, .14); css += `background-color: ${back}; color: ${T.strong ? rgba(textOn(c), 1) : rgba(fg, 1)};`; }
        if (name === 'vm-plain') css += `border-radius: ${T.rowRadius === undefined ? 4 : T.rowRadius}px;` + (on ? '' : `color: ${rgba(fg, 1)};`);
        a.set_style_class_name(name); a.set_style(css);
    }

    _line(link) { return new St.Widget({style_class: this.glass ? (link ? 'vm-link-line' : 'vm-line') : 'vm-rule', style: this.glass ? null : `background-color: ${rgba(link ? this.T.linkFg : this.T.fg, .16)};`, x_expand: true}); }
    _heading(text) {
        let T = this.T, c = T && (Math.abs(light(T.accent) - light(T.bg)) > 60 ? T.accent : T.fg);
        return new St.Label({text, style_class: 'vm-heading', style: this.glass ? null : `color: ${rgba(c, 1)};`});
    }

    _createMenu(orientation) {
        this.menu = new Applet.AppletPopupMenu(this, orientation);
        this.menuManager.addMenu(this.menu);
        this.menu.connect('open-state-changed', (m, open) => this._opened(open));
        this.menu.actor.reactive = true;
        this.resizer = Applet.PopupResizeHandler ? new Applet.PopupResizeHandler(this.menu.actor, () => this.orientation, (w, h) => this._dragged(w, h), () => this.leftSide.width, () => this.frame.height) : null;
        this._fill();
    }

    _fill() {
        if (global.vitrineGlass) global.vitrineGlass.detach(this.menu.actor);
        this._attached = false; this._noFrameLater(); if (this.root) { this.select(null); this._noFrameLater(); this.root.destroy(); }
        this._prepareLook(); let glass = this.glass, T = this.T, scale = this.textSize / 100;
        this.menu.setCustomStyleClass(glass || T.clear ? 'vm-start-menu vm-clear' : 'vm-start-menu');
        if (this.resizer) this.resizer.inhibit_resizing = !this.dragResize;

        this.root = new St.Widget({layout_manager: new Clutter.FixedLayout(), style_class: glass ? 'vm-glass' : 'vm-themed'});
        this.frame = new St.BoxLayout({style_class: 'vm-frame'}); this.root.add_child(this.frame);
        this.frame.set_style(glass ? `font-size: ${(9 * scale).toFixed(1)}pt;` : `font-size: ${scale.toFixed(2)}em; padding: 8px; spacing: 8px;` + (T.clear ? `background-color: ${rgba(T.bg, this.opacity / 100)}; color: ${rgba(T.fg, 1)}; border: 1px solid ${rgba(T.fg, .22)}; border-radius: ${T.radius}px;` : ''));
        this.leftSide = new St.BoxLayout({vertical: true, style_class: 'vm-left-side', width: px(this.menuWidth)});
        this.pane = new St.BoxLayout({vertical: true, style_class: 'vm-pane', y_expand: true});
        this.scroll = new St.ScrollView({style_class: 'vm-scroll', y_expand: true, x_expand: true}); this.scroll.set_policy(St.PolicyType ? St.PolicyType.NEVER : Gtk.PolicyType.NEVER, St.PolicyType ? St.PolicyType.AUTOMATIC : Gtk.PolicyType.AUTOMATIC);
        this._wide(this.scroll);
        this.list = new St.BoxLayout({vertical: true, style_class: 'vm-list'}); this.scroll.add_actor(this.list); this.pane.add_child(this.scroll);
        this.pane.add_child(this._line());
        this.backIcon = new St.Icon({icon_type: glass ? FULL : SYMBOLIC, icon_size: 16});
        this.back = new Item(this, {icon: this.backIcon, title: _('All Programs'), style: 'all', bold: true, action: () => this.goBack()});
        this.pane.add_child(this.back.actor);

        this.search = new St.Entry({track_hover: true, can_focus: true, x_expand: true});
        if (glass) this.search.style_class = 'vm-search';
        else if (T.own || !T.entry) this.search.set_style(`padding: 6px 8px; border-radius: 4px; border: 1px solid ${rgba(T.fg, .28)}; background-color: ${rgba(T.fg, .07)}; color: ${rgba(T.fg, 1)}; caret-color: ${rgba(T.fg, 1)}; selection-background-color: ${rgba(T.accent, 1)}; width: ${this.menuWidth - 30}px;`);
        else { this.search.name = T.entry; this.search.set_style('width: 60px; margin: 0px;'); }
        this.search.set_secondary_icon(new St.Icon({icon_name: 'edit-find', icon_type: SYMBOLIC, icon_size: 14, style_class: glass ? 'vm-search-icon' : '', style: glass ? null : 'icon-size: 14px;'}));
        this.search.connect('secondary-icon-clicked', () => { this.search.set_text(''); });
        this.search.clutter_text.connect('text-changed', () => this._typed());
        this.search.clutter_text.connect('key-press-event', (a, e) => this._key(e));
        let box = new St.Widget({layout_manager: new Clutter.BinLayout(), x_expand: true});
        box.y_expand = true; box.y_expand = false;
        this.hint = new St.Label({text: _('Start Search'), style_class: 'vm-search-hint', x_expand: true, y_expand: true, x_align: Clutter.ActorAlign.START, y_align: Clutter.ActorAlign.CENTER});
        if (!glass) this.hint.set_style(`color: ${rgba(T.entryFg || T.fg, .55)}; margin-left: ${Math.round((T.entryPad || 8) + 2)}px;`);
        box.add_child(this.search); box.add_child(this.hint);
        this.searchRow = new St.BoxLayout({style: 'spacing: 6px;', x_expand: true}); this.searchRow.add_child(box);
        this.leftSide.add_child(this.pane); if (this.searchTop) this.leftSide.insert_child_at_index(this.searchRow, 0); else this.leftSide.add_child(this.searchRow);
        this.frame.add_child(this.leftSide);

        let P = this.pictureSize;
        this.rightSide = new St.BoxLayout({vertical: true, style_class: 'vm-right-side', width: px(this._linksWidth()), visible: this.showLinks});
        if (!glass) this.rightSide.set_style(`padding: ${this.shadeLinks ? 8 : 2}px ${this.shadeLinks ? 6 : 0}px; spacing: 4px;` + (this.shadeLinks ? `background-color: ${T.side ? rgba(T.side, (T.side[3] / 255) * (T.clear ? this.opacity / 100 : 1)) : rgba(T.fg, .07)}; border-radius: ${Math.min(12, Math.max(T.radius || 0, T.rowRadius || 0, 2))}px;` : ''));
        this.slot = new St.Widget({layout_manager: new Clutter.FixedLayout(), width: px(P), height: px(P), x_align: Clutter.ActorAlign.CENTER});
        this.picture = new St.Widget({layout_manager: new Clutter.FixedLayout(), width: px(P), height: px(P), reactive: true}); this.slot.add_child(this.picture);
        this.pictureFrame = new St.Widget({style_class: 'vm-picture-frame', width: px(P), height: px(P)}); this.picture.add_child(this.pictureFrame);
        if (!glass) this.pictureFrame.set_style(`border: 1px solid ${rgba(T.linkFg, .30)}; border-radius: 5px; ` + (this._floats() ? `background-color: ${rgba(over([...T.linkFg.slice(0, 3), 20], T.bg), 1)}; box-shadow: 0px 1px 4px 0px rgba(0,0,0,0.45);` : `background-color: ${rgba(T.linkFg, .08)};`));
        let inner = glass ? P * .75 : P - 8; this.userIcon = new St.Icon({icon_size: inner, icon_type: FULL}); this.userIcon.set_position(px((P - inner) / 2), px((P - inner) / 2)); this.picture.add_child(this.userIcon);
        let hover = P - 8; this.hoverIcon = new St.Icon({icon_size: hover, icon_type: FULL, opacity: 0}); this.hoverIcon.set_position(px(4), px(4)); this.picture.add_child(this.hoverIcon);
        this.links = new St.BoxLayout({vertical: true, style_class: 'vm-links'});
        this.linksScroll = new St.ScrollView({y_expand: true, x_expand: true, style_class: 'vm-scroll'}); this.linksScroll.set_policy(St.PolicyType ? St.PolicyType.NEVER : Gtk.PolicyType.NEVER, St.PolicyType ? St.PolicyType.AUTOMATIC : Gtk.PolicyType.AUTOMATIC); this.linksScroll.add_actor(this.links); this._wide(this.linksScroll);
        this.rightSide.add_child(this.slot); this.rightSide.add_child(this.linksScroll);
        // With the right side hidden the power buttons move next to the search box
        this.powerRow = this._powerRow(); (this.showLinks ? this.rightSide : this.searchRow).add_child(this.powerRow);
        if (this.linksLeft) this.frame.insert_child_at_index(this.rightSide, 0); else this.frame.add_child(this.rightSide);

        this.flyout = new St.BoxLayout({vertical: true, style_class: 'vm-flyout', visible: false, reactive: true}); this.root.add_child(this.flyout);
        if (!glass) this.flyout.set_style(`padding: 4px; background-color: ${rgba(T.bg, 1)}; color: ${rgba(T.fg, 1)}; border: 1px solid ${rgba(T.fg, .3)}; border-radius: ${Math.min(6, T.radius || 0)}px; font-size: ${scale.toFixed(2)}em;`);
        this.menu.addActor ? this.menu.addActor(this.root) : this.menu.box.add_child(this.root);
        this.selected = null; this.query = ''; this.mode = this.openView; this.expanded = new Set(); this.leftItems = []; this.rightItems = [];
    }

    _wide(view) {
        view.overlay_scrollbars = true;
        view.connect('notify::vscrollbar-visible', () => { let shown = view.vscrollbar_visible, root = this.root; GLib.idle_add(GLib.PRIORITY_DEFAULT, () => { if (root === this.root && !this._gone) view.overlay_scrollbars = !shown; return GLib.SOURCE_REMOVE; }); });
    }
    _noFrameLater() { if (this._frameLater) { GLib.source_remove(this._frameLater); this._frameLater = 0; } }
    _destroyMenu() {
        if (global.vitrineGlass) global.vitrineGlass.detach(this.menu.actor);
        this._attached = false; this.select(null); this._noFrameLater();
        this.menuManager.removeMenu(this.menu); this.menu.destroy();
    }

    _powerRow() {
        let row = new St.BoxLayout({style_class: 'vm-power-row'}), glass = this.glass, T = this.T, fg = T && (this.showLinks ? T.linkFg : T.fg);
        let add = (cls, picture, symbolic, tip, f, size, red) => {
            let b = new St.Button({style_class: 'vm-power ' + cls, reactive: true, track_hover: true, can_focus: false, accessible_name: tip});
            b.set_child(glass ? new St.Icon({gicon: new Gio.FileIcon({file: Gio.file_new_for_path(`${this.metadata.path}/assets/${picture}.svg`)}), icon_size: size}) : new St.Icon({gicon: themed(symbolic), icon_type: SYMBOLIC, icon_size: 16}));
            if (!glass) { let paint = () => { let on = b.hover; b.set_style(`padding: 7px ${cls === 'vm-power-arrow' ? 5 : 13}px; border-radius: ${Math.max(3, T.rowRadius || 0)}px; ` + (red ? `color: #ffffff; background-color: ${on ? '#e0523f' : '#c0392b'};` : `color: ${rgba(fg, 1)}; background-color: ${rgba(fg, on ? .24 : .11)};`)); }; b.connect('notify::hover', paint); paint(); }
            b.connect('clicked', f); row.add_child(b); return b;
        };
        if (!glass) row.set_style('spacing: 4px; padding: 0px;');
        this.arrow = null;
        if (this.showPower) add('vm-power-main', 'glyph-power', 'system-shutdown-symbolic', _('Shut Down'), () => this.power(this.powerAction), 16, this.redPower);
        if (this.showLock) add('vm-power-lock', 'glyph-lock', 'system-lock-screen-symbolic,changes-prevent-symbolic', _('Lock'), () => this.power('lock'), 16);
        if (this.showMore) this.arrow = add('vm-power-arrow', 'glyph-arrow', 'pan-end-symbolic,go-next-symbolic', _('More'), () => this._toggleFlyout(), 10);
        return row;
    }

    _toggleFlyout() {
        if (this.flyout.visible) { this.flyout.hide(); return; }
        this.flyout.destroy_all_children();
        for (let [label, what] of [[_('Switch User'), 'switch'], [_('Log Out'), 'logout'], [_('Lock'), 'lock'], null, [_('Restart'), 'restart'], [_('Suspend'), 'suspend'], [_('Shut Down'), 'shutdown']].map(x => x || []))
            this.flyout.add_child(label ? new Item(this, {title: label, style: 'flyout', action: () => this.power(what)}).actor : this._line());
        this.flyout.show();
        let [, w] = this.flyout.get_preferred_width(-1), [, h] = this.flyout.get_preferred_height(-1), [ax, ay] = this.arrow.get_transformed_position(), [rx, ry] = this.root.get_transformed_position();
        this.flyout.set_position(Math.round(Math.max(px(4), Math.min(ax - rx, this.frame.width - w - px(4)))), Math.round(ay - ry - h - px(4)));
    }

    power(what) {
        this.menu.close(false);
        let run = c => Util.spawnCommandLine(c);
        switch (what) {
        case 'shutdown': run('cinnamon-session-quit --power-off'); break;
        case 'restart': run('cinnamon-session-quit --reboot'); break;
        case 'logout': run('cinnamon-session-quit --logout'); break;
        case 'suspend': run('systemctl suspend'); break;
        case 'lock': if (Main.screensaverController) Main.screensaverController.lockScreen(true); else run('cinnamon-screensaver-command --lock'); break;
        case 'switch': if (GLib.getenv('XDG_SEAT_PATH')) run(`dbus-send --system --print-reply --dest=org.freedesktop.DisplayManager ${GLib.getenv('XDG_SEAT_PATH')} org.freedesktop.DisplayManager.Seat.SwitchToGreeter`); else if (GLib.find_program_in_path('gdmflexiserver')) run('gdmflexiserver'); break;
        }
    }

    // Opening, closing and size
    _opened(open) {
        this._orbState();
        if (!open) { this.flyout.hide(); this.select(null); return; }
        let frost = this.glass || (this.T.clear && this.opacity < 100);
        if (global.vitrineGlass && frost && !this._attached) { let r = this.glass ? 8 : this.T.radius; this._attached = global.vitrineGlass.attach(this.menu.actor, [0, 0, 0, 0], [r, r]); }
        if (!global.vitrineGlass) this._attached = false;
        if (this.glass) this.frame[(this._attached ? 'add' : 'remove') + '_style_class_name']('on-glass');
        this.mode = this.openView; this.expanded.clear(); this.query = ''; this.search.set_text(''); this._files = null;
        this.refresh(true); this._buildLinks(); this._size();
        let root = this.root; GLib.idle_add(GLib.PRIORITY_DEFAULT, () => { if (root === this.root && !this._gone && this.menu.isOpen && !this.query && !(this.resizer && this.resizer.resizingInProgress)) this._size(); return GLib.SOURCE_REMOVE; });
        global.stage.set_key_focus(this.search.clutter_text);
        let a = this.menu.actor;
        if (this.animate && a.ease) { a.opacity = 0; a.ease({opacity: 255, duration: 110, mode: Clutter.AnimationMode.EASE_OUT_QUAD}); }
    }
    _room() { let m = Main.layoutManager.findMonitorForActor(this.actor), upright = this.orientation === St.Side.LEFT || this.orientation === St.Side.RIGHT; return [m.width - (upright ? this._panelHeight : 0) - px(24), m.height - (upright ? 0 : this._panelHeight || 40) - px(24) - (this._floats() ? this._rise() : 0)]; }
    _rise() { return Math.round(px(this.pictureSize) * .44); }
    // As in Vista menu the picture stands out over the top edge of the menu
    // That needs free space above, so only with the panel at the bottom...
    _floats() { return this.showPicture && this.pictureFloats && this.showLinks && this.menu._orientation === St.Side.BOTTOM; }
    _placePicture() {
        let size = this.picture.height, above = 0, room = size;
        if (this._floats()) {
            for (let a = this.slot.get_parent(); a; a = a.get_parent()) {
                if (a instanceof St.Widget && a.get_stage()) { let n = a.get_theme_node(); above += n.get_padding(St.Side.TOP) + n.get_border_width(St.Side.TOP) + (a === this.menu.actor ? 0 : n.get_margin(St.Side.TOP)); }
                if (a === this.menu.actor) break;
            }
            room = Math.max(0, Math.round(size - this._rise() - above));
        }
        this.slot.set_height(room); this.picture.set_position(0, room - size);
    }
    _size() {
        this._placePicture();
        let [roomW, roomH] = this._room(), side = this.showLinks ? px(this._linksWidth() + 24) : px(18);
        this.leftSide.set_width(Math.max(px(160), Math.min(px(this.menuWidth), roomW - side)));
        this.frame.set_height(-1);
        let height = px(this.menuHeight);
        if (this.autoHeight) {
            // Long list of programs scrolls instead
            let [, left] = this.leftSide.get_preferred_height(-1), [, right] = this.showLinks ? this.rightSide.get_preferred_height(-1) : [0, 0];
            height = Math.max(right, Math.min(left, this.mode === 'home' ? px(640) : 0), px(this.showLinks ? 330 : 430)) + px(18);
        }
        this._setHeight = Math.min(roomH, height); this.frame.set_height(this._setHeight);
    }

    _linksWidth() { return Math.round(this.linksWidth * Math.max(1, this.textSize / 100)) + (this.linkIconSize ? this.linkIconSize + 7 : 0); }
    // User can pull an edge of the menu
    _dragged(width, height) {
        let [roomW, roomH] = this._room();
        width = Math.round(Math.max(px(160), Math.min(width, roomW - (this.showLinks ? px(this._linksWidth() + 24) : px(18))))); height = Math.round(Math.max(px(260), Math.min(height, roomH)));
        let taller = Math.abs(height - this._setHeight) > 3; this.leftSide.set_width(width); if (taller) this.frame.set_height(height);
        if (this.resizer && this.resizer.resizingInProgress) return;
        let s = global.ui_scale || 1; this.settings.setValue('menu-width', Math.round(width / s));
        if (taller) { this.settings.setValue('auto-height', false); this.settings.setValue('menu-height', Math.round(height / s)); this._setHeight = height; }
    }
    onEdge(event) { return !!(this.resizer && this.dragResize && !this.resizer._no_edges_draggable); }

    refresh(top) {
        this.select(null); this.leftItems = []; this.list.destroy_all_children(); this._context = null;
        let add = item => { this.list.add_child(item.actor); this.leftItems.push(item); return item; }, line = () => this.list.add_child(this._line()), head = t => this.list.add_child(this._heading(t));
        if (this.query) this._results(add, head); else if (this.mode === 'all') this._allPrograms(add); else if (this.mode === 'recent') this._recentFiles(add, head); else this._home(add, line);
        let home = this.mode === 'home' && !this.query;
        this.back.title.text = home ? _('All Programs') : this.mode === 'all' && this.openView === 'all' && !this.query ? _('Favorites') : _('Back');
        this.backIcon.gicon = this.glass ? new Gio.FileIcon({file: Gio.file_new_for_path(`${this.metadata.path}/assets/go-${home ? 'right' : 'left'}.svg`)}) : themed(home ? 'pan-end-symbolic,go-next-symbolic' : 'pan-start-symbolic,go-previous-symbolic');
        if (top) this.scroll.get_vscroll_bar().get_adjustment().set_value(0);
        if (this.query && this.leftItems.length) this.select(this.leftItems[0]);
    }

    appItem(app, size, extra) {
        let note = this.showDescriptions && size > this.smallSize ? app.get_description() : null;
        return new Item(this, Object.assign({app, note, icon: app.create_icon_texture(size), title: app.get_name(), preview: () => app.get_app_info() && app.get_app_info().get_icon(), action: () => this.launch(app)}, extra || {}));
    }

    _home(add, line) {
        let shown = new Set(), size = this.iconSize, bold = this.boldPinned;
        let preset = (label, type) => {
            let info = Gio.AppInfo.get_default_for_type(type, false), app = info && appsys.lookup_app(info.get_id()); if (!app || shown.has(app.get_id())) return;
            shown.add(app.get_id()); add(this.appItem(app, size, {title: label, note: app.get_name(), bold}));
        };
        if (this.showInternet) preset(_('Internet'), 'x-scheme-handler/http');
        if (this.showEmail) preset(_('E-mail'), 'x-scheme-handler/mailto');
        if (this.showPinned) for (let app of AppFavorites.getAppFavorites().getFavorites()) if (!shown.has(app.get_id())) { shown.add(app.get_id()); add(this.appItem(app, size, {bold})); }
        let often = this.frequent(shown); if (this.leftItems.length && often.length) line();
        for (let app of often) add(this.appItem(app, size));
    }
    frequent(skip) {
        let list = Object.entries(this.usage || {}).sort((a, b) => b[1][0] - a[1][0] || b[1][1] - a[1][1]).map(e => appsys.lookup_app(e[0])).filter(a => a && !skip.has(a.get_id()) && !(a.get_nodisplay && a.get_nodisplay()));
        // A new user has no history yet, so begin with programs most people need IMO
        for (let id of ['nemo.desktop', 'org.gnome.Terminal.desktop', 'xed.desktop', 'org.x.editor.desktop', 'org.gnome.gedit.desktop', 'org.gnome.Calculator.desktop', 'celluloid.desktop', 'rhythmbox.desktop', 'io.github.celluloid_player.Celluloid.desktop', 'org.gnome.Rhythmbox3.desktop', 'xviewer.desktop', 'pix.desktop', 'libreoffice-writer.desktop', 'mintinstall.desktop', 'cinnamon-settings.desktop']) {
            let app = appsys.lookup_app(id); if (app && !skip.has(id) && !list.includes(app)) list.push(app);
        }
        return list.slice(0, this.recentCount);
    }

    count(app) {
        let id = app.get_id(), u = Object.assign({}, this.usage || {});
        if (!id || id.startsWith('window:') || !app.get_app_info || !app.get_app_info()) return;
        u[id] = [(u[id] ? u[id][0] : 0) + 1, Math.floor(Date.now() / 1000)];
        let keys = Object.keys(u); if (keys.length > 60) for (let k of keys.sort((a, b) => u[a][0] - u[b][0] || u[a][1] - u[b][1]).slice(0, keys.length - 60)) delete u[k];
        this.usage = u;
    }
    forgetUsage() { this.usage = {}; }
    launch(app) { this.menu.close(false); app.open_new_window(-1); }
    open(uri) { this.menu.close(false); try { Gio.app_info_launch_default_for_uri(uri, global.create_app_launch_context()); } catch (e) { Main.notify(_('Start'), e.message); } }

    programs() {
        if (this._programs) return this._programs;
        let folders = [], all = new Map(), walk = (dir, into) => { let it = dir.iter(), t; while ((t = it.next()) !== CMenu.TreeItemType.INVALID) {
            if (t === CMenu.TreeItemType.ENTRY) { let app = appsys.lookup_app(it.get_entry().get_desktop_file_id()); if (app && !app.get_nodisplay()) { into.push(app); all.set(app.get_id(), app); } }
            else if (t === CMenu.TreeItemType.DIRECTORY && !it.get_directory().get_is_nodisplay()) walk(it.get_directory(), into);
        } };
        let it = appsys.get_tree().get_root_directory().iter(), t;
        while ((t = it.next()) !== CMenu.TreeItemType.INVALID) if (t === CMenu.TreeItemType.DIRECTORY && !it.get_directory().get_is_nodisplay()) {
            let d = it.get_directory(), apps = []; walk(d, apps);
            if (apps.length) folders.push({id: d.get_menu_id(), name: d.get_name(), icon: d.get_icon(), apps: [...new Set(apps)].sort((a, b) => a.get_name().localeCompare(b.get_name()))});
        }
        folders.sort((a, b) => a.name.localeCompare(b.name));
        return this._programs = {folders, all: [...all.values()]};
    }

    _allPrograms(add) {
        if (this.programsView === 'list') { for (let app of this.programs().all.slice().sort((a, b) => a.get_name().localeCompare(b.get_name()))) add(this.appItem(app, this.smallSize, {style: 'small'})); return; }
        for (let f of this.programs().folders) {
            let open = this.expanded.has(f.id);
            add(new Item(this, {icon: this.programsView === 'categories' ? new St.Icon({gicon: f.icon, icon_size: this.smallSize, icon_type: FULL}) : new St.Icon({icon_name: open ? 'folder-open' : 'folder', icon_size: this.smallSize, icon_type: FULL}), title: f.name, folder: f.id, style: 'small', preview: () => f.icon, action: () => { if (open) this.expanded.delete(f.id); else this.expanded.add(f.id); let at = this._scrollAt(); this.refresh(); this.select(this.leftItems.find(i => i.folder === f.id)); this._scrollAt(at); }}));
            if (open) for (let app of f.apps) add(this.appItem(app, this.smallSize, {style: 'inside'}));
        }
    }

    _scrollAt(value) { let a = this.scroll.get_vscroll_bar().get_adjustment(); if (value !== undefined) GLib.idle_add(GLib.PRIORITY_DEFAULT, () => { a.set_value(value); return GLib.SOURCE_REMOVE; }); return a.get_value(); }
    fileItem(file) {
        return new Item(this, {uri: file.uri, icon: new St.Icon({gicon: file.icon, icon_size: this.smallSize}), title: file.name, style: 'small', preview: () => file.icon, action: () => this.open(file.uri)});
    }
    recentFiles() {
        return Gtk.RecentManager.get_default().get_items().filter(i => !i.get_private_hint() && !i.get_display_name().startsWith('.')).sort((a, b) => b.get_modified() - a.get_modified()).map(i => ({name: i.get_display_name(), uri: i.get_uri(), icon: Gio.content_type_get_icon(i.get_mime_type() || 'application/octet-stream')}));
    }
    _recentFiles(add, head) { head(_('Recent Items')); let list = this.recentFiles().slice(0, 25); if (!list.length) head(_('Nothing here yet')); for (let f of list) add(this.fileItem(f)); }

    // Search
    _typed() {
        this.hint.visible = !this.search.get_text();
        this.query = this.search.get_text().trim();
        if (this.query && this.searchFiles && !this._files) this._gather();
        this.refresh(true);
    }

    // Lists the user's folders once per opening
    _gather() {
        this._files = []; let mine = this._files, D = GLib.UserDirectory, dirs = new Set([GLib.get_home_dir(), ...[D.DIRECTORY_DESKTOP, D.DIRECTORY_DOCUMENTS, D.DIRECTORY_DOWNLOAD, D.DIRECTORY_PICTURES, D.DIRECTORY_MUSIC, D.DIRECTORY_VIDEOS].map(d => GLib.get_user_special_dir(d)).filter(d => d)]);
        for (let path of dirs) Gio.file_new_for_path(path).enumerate_children_async('standard::name,standard::display-name,standard::icon,standard::is-hidden', Gio.FileQueryInfoFlags.NONE, GLib.PRIORITY_LOW, null, (dir, res) => {
            let en; try { en = dir.enumerate_children_finish(res); } catch (e) { return; }
            let more = () => en.next_files_async(200, GLib.PRIORITY_LOW, null, (o, r) => {
                let infos; try { infos = en.next_files_finish(r); } catch (e) { return; }
                for (let i of infos) if (!i.get_is_hidden()) mine.push({name: i.get_display_name(), uri: dir.get_child(i.get_name()).get_uri(), icon: i.get_icon()});
                if (infos.length && mine.length < 5000) more();
                else { en.close_async(GLib.PRIORITY_LOW, null, null); if (this._files === mine && this.menu.isOpen && this.query) { let keep = this.selected ? this.leftItems.indexOf(this.selected) : 0; this.refresh(); if (keep > 0) this.select(this.leftItems[keep]); } }
            });
            more();
        });
    }

    _results(add, head) {
        let q = plain(this.query), words = q.split(/\s+/), score = app => {
            let name = plain(app.get_name()); if (name.startsWith(q)) return 4;
            if (name.split(/[\s\-_.]+/).some(w => w.startsWith(q))) return 3; if (words.every(w => name.includes(w))) return 2;
            let info = app.get_app_info(), rest = plain([app.get_description(), info && info.get_commandline(), info && info.get_keywords && (info.get_keywords() || []).join(' '), info && info.get_generic_name && info.get_generic_name()].filter(x => x).join(' '));
            return words.every(w => rest.includes(w)) ? 1 : 0;
        };
        let used = this.usage || {}, uses = a => (used[a.get_id()] || [0])[0];
        let apps = this.programs().all.map(a => [score(a), a]).filter(x => x[0]).sort((a, b) => b[0] - a[0] || uses(b[1]) - uses(a[1]) || a[1].get_name().localeCompare(b[1].get_name())).slice(0, 8).map(x => x[1]);
        if (apps.length) { head(_('Programs')); for (let a of apps) add(this.appItem(a, this.smallSize, {style: 'small'})); }
        if (this.searchFiles) {
            let seen = new Set(), files = [...(this._files || []), ...this.recentFiles()].filter(f => { if (seen.has(f.uri)) return false; seen.add(f.uri); let n = plain(f.name); return words.every(w => n.includes(w)); }).slice(0, 9);
            if (files.length) { head(_('Files')); for (let f of files) add(this.fileItem(f)); }
        }
        let first = this.query.split(/\s+/)[0], home = this.query.replace(/^~/, GLib.get_home_dir());
        if (/^(\/|~)/.test(this.query) && GLib.file_test(home, GLib.FileTest.EXISTS)) { head(_('Open')); add(new Item(this, {icon: new St.Icon({icon_name: 'folder-open', icon_size: this.smallSize, icon_type: FULL}), title: home, style: 'small', action: () => this.open(GLib.filename_to_uri(home, null))})); }
        else if (/^[\w.+-]+$/.test(first) && GLib.find_program_in_path(first)) { head(_('Run')); add(new Item(this, {icon: new St.Icon({icon_name: 'system-run', icon_size: this.smallSize, icon_type: FULL}), title: this.query, style: 'small', action: () => { let c = this.query; this.menu.close(false); Util.spawnCommandLine(c); }})); }
        if (this.webSearch) { head(_('Internet')); add(new Item(this, {icon: new St.Icon({icon_name: 'web-browser', icon_size: this.smallSize, icon_type: FULL}), title: _('Search the Internet'), style: 'small', action: () => this.open(this.webSearch + encodeURIComponent(this.query))})); }
        if (!this.leftItems.length) head(_('No items match your search.'));
    }

    // Links
    _buildLinks() {
        this.links.destroy_all_children(); this.rightItems = []; if (!this.showLinks) return;
        let D = GLib.UserDirectory, run = c => () => { this.menu.close(false); Util.spawnCommandLine(c); }, size = this.linkIconSize, gap = false;
        let link = (label, icon, action) => {
            if (gap && this.links.get_n_children()) this.links.add_child(this._line(true)); gap = false;
            let gicon = icon.startsWith('/') ? new Gio.FileIcon({file: Gio.file_new_for_path(icon)}) : themed(icon), i = new Item(this, {title: label, style: 'link', icon: size ? new St.Icon({gicon, icon_size: size, icon_type: FULL}) : null, preview: () => gicon, action});
            this.links.add_child(i.actor); this.rightItems.push(i);
        };
        let folder = (on, id, label, icon) => { let p = on && GLib.get_user_special_dir(id); if (p && p !== GLib.get_home_dir()) link(label, icon, () => this.open(GLib.filename_to_uri(p, null))); };
        this.slot.visible = this.showPicture; this._userPicture();
        if (this.link_user) link(GLib.get_real_name() && GLib.get_real_name() !== 'Unknown' ? GLib.get_real_name() : GLib.get_user_name(), 'user-home', () => this.open(GLib.filename_to_uri(GLib.get_home_dir(), null)));
        folder(this.link_documents, D.DIRECTORY_DOCUMENTS, _('Documents'), 'folder-documents,folder'); folder(this.link_pictures, D.DIRECTORY_PICTURES, _('Pictures'), 'folder-pictures,folder'); folder(this.link_music, D.DIRECTORY_MUSIC, _('Music'), 'folder-music,folder'); folder(this.link_videos, D.DIRECTORY_VIDEOS, _('Videos'), 'folder-videos,folder'); folder(this.link_downloads, D.DIRECTORY_DOWNLOAD, _('Downloads'), 'folder-download,folder');
        if (this.link_games) link(_('Games'), 'applications-games', () => { this.mode = 'all'; this.search.set_text(''); let g = this.programs().folders.find(f => /games/i.test(f.id)); if (g) this.expanded.add(g.id); this.refresh(true); if (g) this.select(this.leftItems.find(i => i.folder === g.id)); });
        gap = true;
        for (let own of this.myLinks || []) if (own.title && own.target) link(own.title, own.icon || 'emblem-favorite,folder', () => this.openTarget(own.target));
        gap = true;
        if (this.link_recent) link(_('Recent Items'), 'folder-recent,document-open-recent,document-open-recent-symbolic,folder', () => { this.mode = 'recent'; this.search.set_text(''); this.refresh(true); });
        if (this.link_computer) link(_('Computer'), 'computer', () => this.open('computer:///')); if (this.link_network) link(_('Network'), 'network-workgroup', () => this.open('network:///'));
        gap = true;
        if (this.link_control) link(_('Control Panel'), 'preferences-system', run('cinnamon-settings')); if (this.link_defaults) link(_('Default Programs'), 'preferences-desktop-default-applications,preferences-desktop,preferences-other,applications-system,preferences-system', run('cinnamon-settings default'));
        if (this.link_help) link(_('Help and Support'), 'system-help,help-browser,gnome-help,help-contents,help-faq,help-browser-symbolic', GLib.find_program_in_path('mintwelcome') ? run('mintwelcome') : () => this.open('https://linuxmint.com/documentation.php'));
    }

    // User's own links
    openTarget(target) {
        let path = target.trim().replace(/^~(?=\/|$)/, GLib.get_home_dir());
        if (/^[a-z][a-z0-9+.-]+:/i.test(path)) this.open(path); else if (path.startsWith('/') && GLib.file_test(path, GLib.FileTest.EXISTS) && (GLib.file_test(path, GLib.FileTest.IS_DIR) || !GLib.file_test(path, GLib.FileTest.IS_EXECUTABLE))) this.open(GLib.filename_to_uri(path, null));
        else { this.menu.close(false); Util.spawnCommandLine(path); }
    }
    _userPicture() {
        let path = [GLib.get_home_dir() + '/.face', '/var/lib/AccountsService/icons/' + GLib.get_user_name()].find(p => GLib.file_test(p, GLib.FileTest.IS_REGULAR));
        this.userIcon.gicon = path ? new Gio.FileIcon({file: Gio.file_new_for_path(path)}) : new Gio.ThemedIcon({names: ['avatar-default', 'system-users']});
    }

    // The user picture turns into the icon of whatever the pointer is on
    _showIcon(gicon) {
        if (!this.showPicture || !this.pictureChanges || !this.showLinks) return;
        if (this._frameLater) { GLib.source_remove(this._frameLater); this._frameLater = 0; }
        let fade = (a, o) => { if (a.ease) a.ease({opacity: o, duration: 130, mode: Clutter.AnimationMode.EASE_OUT_QUAD}); else a.opacity = o; };
        if (gicon) { this.hoverIcon.gicon = gicon; fade(this.hoverIcon, 255); fade(this.userIcon, 0); fade(this.pictureFrame, 0); }
        else this._frameLater = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 90, () => { this._frameLater = 0; fade(this.hoverIcon, 0); fade(this.userIcon, 255); fade(this.pictureFrame, 255); return GLib.SOURCE_REMOVE; });
    }

    select(item, byPointer) {
        if (this.selected && this.selected !== item && !this.selected.gone) { try { this.selected.highlight(false); } catch (e) { } }
        this.selected = item || null;
        if (!item) { this._showIcon(null); return; }
        item.highlight(true); this._showIcon(item.preview ? item.preview() : null);
        if (!byPointer && this.leftItems.includes(item)) GLib.idle_add(GLib.PRIORITY_DEFAULT, () => { this._reveal(item); return GLib.SOURCE_REMOVE; });
    }
    _reveal(item) {
        if (this.selected !== item || !this.leftItems.includes(item)) return;
        let a = this.scroll.get_vscroll_bar().get_adjustment(), box = item.actor.get_allocation_box(), view = this.scroll.height;
        if (box.y1 < a.value) a.set_value(box.y1); else if (box.y2 > a.value + view) a.set_value(box.y2 - view);
    }
    goBack() {
        if (this.query) { this.mode = this.openView; this.search.set_text(''); return; }
        this.mode = this.mode === 'home' ? 'all' : 'home'; this.refresh(true);
    }
    _key(event) {
        let k = event.get_key_symbol(), onRight = this.rightItems.includes(this.selected), list = onRight ? this.rightItems : [...this.leftItems, this.back], at = list.indexOf(this.selected);
        // With the links on the left, the arrows to the sides change places
        if (this.linksLeft && !(this.selected && this.selected.folder)) k = k === Clutter.KEY_Right ? Clutter.KEY_Left : k === Clutter.KEY_Left ? Clutter.KEY_Right : k;
        switch (k) {
        case Clutter.KEY_Down: case Clutter.KEY_Tab: this.select(list[(at + 1) % list.length]); return Clutter.EVENT_STOP;
        case Clutter.KEY_Up: case Clutter.KEY_ISO_Left_Tab: this.select(list[(at <= 0 ? list.length : at) - 1]); return Clutter.EVENT_STOP;
        case Clutter.KEY_Right: if (this.query && !onRight && this.search.clutter_text.cursor_position !== -1) return Clutter.EVENT_PROPAGATE;
            if (this.selected && this.selected.folder) { if (!this.expanded.has(this.selected.folder)) this.selected.activate(); } else if (!onRight && !this.query && this.rightItems.length) this.select(this.rightItems[Math.min(Math.max(at, 0), this.rightItems.length - 1)]); return Clutter.EVENT_STOP;
        case Clutter.KEY_Left: if (this.query && !onRight) return Clutter.EVENT_PROPAGATE;
            if (onRight) this.select(this.leftItems[0] || this.back); else if (this.selected && this.selected.folder && this.expanded.has(this.selected.folder)) this.selected.activate(); return Clutter.EVENT_STOP;
        case Clutter.KEY_Return: case Clutter.KEY_KP_Enter: if (this.selected) this.selected.activate(); return Clutter.EVENT_STOP;
        case Clutter.KEY_Menu: if (this.selected) this.contextFor(this.selected); return Clutter.EVENT_STOP;
        case Clutter.KEY_Escape: if (this.flyout.visible) { this.flyout.hide(); return Clutter.EVENT_STOP; } if (this.query || this.mode !== this.openView) { this.mode = this.openView; if (this.query) this.search.set_text(''); else this.refresh(true); return Clutter.EVENT_STOP; } this.menu.close(false); return Clutter.EVENT_STOP;
        }
        return Clutter.EVENT_PROPAGATE;
    }

    // Right-click options
    contextFor(item) {
        if (this._context) { let same = this._context.item === item; for (let i of this._context.items) { i.actor.destroy(); this.leftItems = this.leftItems.filter(x => x !== i); } this._context = null; if (same) return; }
        if (!item.app || !this.leftItems.includes(item)) return;
        let app = item.app, fav = AppFavorites.getAppFavorites(), id = app.get_id(), file = app.get_app_info() && app.get_app_info().get_filename(), choices = [];
        choices.push(fav.isFavorite(id) ? [_('Unpin from Start Menu'), () => fav.removeFavorite(id)] : [_('Pin to Start Menu'), () => fav.addFavorite(id)]);
        let launchers = Main.AppletManager && Main.AppletManager.get_role_provider && Main.AppletManager.get_role_provider(Main.AppletManager.Roles.PANEL_LAUNCHER);
        if (launchers && launchers.acceptNewLauncher) choices.push([_('Add to panel'), () => { launchers.acceptNewLauncher(id); this.menu.close(false); }]);
        if (file) choices.push([_('Add to desktop'), () => { let src = Gio.file_new_for_path(file), dst = Gio.file_new_for_path(GLib.build_filenamev([GLib.get_user_special_dir(GLib.UserDirectory.DIRECTORY_DESKTOP) || GLib.get_home_dir(), src.get_basename()])); try { src.copy(dst, Gio.FileCopyFlags.NONE, null, null); dst.set_attribute_uint32('unix::mode', 0o755, Gio.FileQueryInfoFlags.NONE, null); } catch (e) { global.logWarning(`${UUID}: ${e.message}`); } this.menu.close(false); }]);
        if (this.mode === 'home' && !this.query && (this.usage || {})[id]) choices.push([_('Remove from this list'), () => { let u = Object.assign({}, this.usage); delete u[id]; this.usage = u; this.refresh(); }]);
        if (file && GLib.file_test('/usr/bin/cinnamon-remove-application', GLib.FileTest.EXISTS)) choices.push([_('Uninstall'), () => { this.menu.close(false); Util.spawn(['/usr/bin/cinnamon-remove-application', file]); }]);
        let place = this.list.get_children().indexOf(item.actor), at = this.leftItems.indexOf(item), items = choices.map(([title, action]) => new Item(this, {title, style: 'choice', action}));
        items.forEach((i, n) => { this.list.insert_child_at_index(i.actor, place + 1 + n); this.leftItems.splice(at + 1 + n, 0, i); });
        this._context = {item, items}; this.select(items[0]);
    }
}

function main(metadata, orientation, panelHeight, instanceId) { return new RetroStartApplet(metadata, orientation, panelHeight, instanceId); }
