// SPDX-License-Identifier: GPL-2.0-or-later
const Applet = imports.ui.applet;
const PopupMenu = imports.ui.popupMenu;
const Mainloop = imports.mainloop;
const Main = imports.ui.main;
const Tooltips = imports.ui.tooltips;
const St = imports.gi.St;
const Clutter = imports.gi.Clutter;
const Gio = imports.gi.Gio;
const GLib = imports.gi.GLib;
const Gtk = imports.gi.Gtk;

const Me = imports.ui.extension.getCurrentExtension?.();
const loadModule = Me ? name => Me.imports[name] : require;
const {isPending, prettyName, isUnstableName} = loadModule("identity");
const {_, ngettext} = loadModule("i18n");
const CENTER = Clutter.ActorAlign.CENTER;
const ACTIVE = 0, UNAVAILABLE = 1, INACTIVE = 2;

function glyph(name, size = 16) {
    return new St.Icon({icon_name: name + "-symbolic", icon_type: St.IconType.SYMBOLIC,
        icon_size: size, y_align: CENTER});
}

function label(text) {
    return new St.Label({text, y_align: CENTER, x_expand: true});
}

function button(name, child, style, onClick) {
    let actor = new St.Button({child, style_class: style, can_focus: true,
        track_hover: true, x_fill: true, accessible_name: name});
    actor.connect("clicked", onClick);
    return actor;
}

function preview(app) {
    let name = app.entry?.proxy?.icon_name;
    if (name && name.includes("/")) {
        let gicon = new Gio.FileIcon({file: Gio.File.new_for_path(name)});
        return new St.Icon({gicon, icon_size: 18, y_align: CENTER});
    }
    let theme = Gtk.IconTheme.get_default();
    let fallback = app.id.startsWith("xembed:steam_app_") ? "applications-games" : "application-x-executable";
    for (let candidate of [name, prettyName(app.id), fallback]) {
        if (candidate && theme.lookup_icon(candidate, 18, 0)) {
            return new St.Icon({icon_name: candidate, icon_size: 18, y_align: CENTER,
                icon_type: candidate.endsWith("-symbolic") ? St.IconType.SYMBOLIC : St.IconType.FULLCOLOR});
        }
    }
    return glyph("view-grid", 18);
}

var TrayPopup = class TrayPopup {
    constructor(applet) {
        this.applet = applet;
        this.manager = new PopupMenu.PopupMenuManager(applet);
        this.menu = new Applet.AppletPopupMenu(applet, applet.orientation);
        // Keep pinned icons in the menu's focus scope, but anchor to the arrow.
        this.menu.sourceActor = applet.manager_container;
        this.menu.actor.connect("show", () => {
            let [x, y] = applet._chevron.get_transformed_position();
            this.menu.shiftToPosition(applet.manager_container.vertical ? y : x + applet._chevron.width / 2);
        });
        this.menu.setCustomStyleClass("smart-tray");
        this.manager.addMenu(this.menu);

        this.home = new St.BoxLayout({vertical: true});
        this.menu.addActor(this.home);
        this.notice = label(_("Remove the other tray from the panel"));
        this.notice.style_class = "smart-tray-note";
        this.notice.hide();
        this.home.add_actor(this.notice);

        this.layoutManager = new Clutter.GridLayout({column_spacing: 2, row_spacing: 2});
        this.grid = new St.Widget({layout_manager: this.layoutManager, x_align: CENTER});
        let gridBox = new St.BoxLayout({vertical: true});
        gridBox.add_actor(this.grid);
        this.gridScroll = this._scrollView(gridBox);
        this.home.add_actor(this.gridScroll);
        this.empty = label(_("No hidden icons"));
        this.empty.style_class = "smart-tray-empty";
        this.home.add_actor(this.empty);

        this.home.add_actor(new St.Widget({style_class: "smart-tray-line"}));
        let footer = new St.BoxLayout({style_class: "smart-tray-bar"});
        footer.add_actor(glyph("preferences-system", 15));
        footer.add_actor(label(_("Manage icons")));
        footer.add_actor(glyph("go-next", 14));
        this.home.add_actor(button(_("Manage icons"), footer, "smart-tray-link", () => this._page(true)));

        this.editor = new St.BoxLayout({vertical: true, visible: false, style_class: "smart-tray-editor"});
        this.menu.addActor(this.editor);
        let back = new St.BoxLayout({style_class: "smart-tray-bar"});
        back.add_actor(glyph("go-previous"));
        back.add_actor(label(_("Show on panel")));
        this.editor.add_actor(button(_("Back to hidden icons"), back, "smart-tray-link smart-tray-title",
            () => this._page(false)));
        this.editor.add_actor(new St.Widget({style_class: "smart-tray-line"}));

        this.list = new St.BoxLayout({vertical: true});
        this.scroll = this._scrollView(this.list);
        this.editor.add_actor(this.scroll);

        this.menu.connect("open-state-changed", (_, open) => {
            applet._cancelHoverOpen();
            if (open) {
                this._sizePage();
                if (applet.openOnHover) applet._startLeaveWatch();
            } else {
                if (applet.drag.entry?.icon?.inOverflow) applet.drag.cancel();
                applet._stopLeaveWatch();
                this.menu.passEvents = false;
                if (this.editor.visible) this._page(false);
            }
        });

        let ctx = applet._applet_context_menu;
        ctx.addAction(_("Manage icons"), () => {
            ctx.close(false);
            this._page(true);
            this.menu.open(false);
        });
        let actions = new PopupMenu.PopupSubMenuMenuItem(_("All icons"));
        actions.menu.addAction(_("Show all on panel"), () => applet.setAllHidden(false));
        actions.menu.addAction(_("Hide all"), () => applet.setAllHidden(true));
        this._forgetAction = actions.menu.addAction(_("Forget inactive apps"), () => this._forgetInactive());
        ctx.addMenuItem(actions);
        applet.signals.connect(ctx, "open-state-changed", () => this.refresh());
        this.layout();
    }

    _scrollView(child) {
        let scroll = new St.ScrollView({x_fill: true, y_fill: true});
        scroll.set_policy(St.PolicyType.NEVER, St.PolicyType.AUTOMATIC);
        scroll.set_clip_to_allocation(true);
        scroll.add_actor(child);
        let bar = scroll.get_vscroll_bar();
        bar.connect("scroll-start", () => { this.menu.passEvents = true; });
        bar.connect("scroll-stop", () => { this.menu.passEvents = false; });
        return scroll;
    }

    layout() {
        let a = this.applet;
        let icons = a.ordered(true).filter(e => e.icon.isVisible);
        // A maximum of five columns gives six icons two rows of three.
        let rows = Math.max(1, Math.ceil(icons.length / a.columns));
        let columns = Math.ceil(icons.length / rows);
        // Removing and immediately reattaching a mapped XEmbed actor can
        // lose the compositor's clone. Move existing cells in place.
        let keep = new Set(icons.map(e => e.icon.actor));
        for (let child of this.grid.get_children()) {
            if (!keep.has(child)) this.grid.remove_child(child);
        }
        icons.forEach((entry, i) => {
            let actor = entry.icon.actor;
            let x = i % columns, y = Math.floor(i / columns);
            if (!actor.get_parent()) {
                this.layoutManager.attach(actor, x, y, 1, 1);
            } else {
                let cell = this.layoutManager.get_child_meta(this.grid, actor);
                if (cell.left_attach !== x) cell.left_attach = x;
                if (cell.top_attach !== y) cell.top_attach = y;
            }
            // St follows child order for Tab, independently of grid coordinates.
            if (this.grid.get_child_at_index(i) !== actor) this.grid.set_child_at_index(actor, i);
        });
        this.gridScroll.visible = icons.length > 0;
        this.empty.visible = icons.length === 0;
        // The editor has its own fixed header. Hiding its scroll view to
        // measure it while a switch has focus would dismiss the whole menu.
        if (this.menu.isOpen && this.home.visible) this._sizePage();
        let count = ngettext("%d hidden icon", "%d hidden icons", icons.length).format(icons.length);
        a._chevronTooltip.set_text(count);
        a._chevron.accessible_name = count;
        a._chevronCount.set_text(String(icons.length));
        a._chevronCount.visible = a.showCount && icons.length > 0;
    }

    apps() {
        let a = this.applet;
        let apps = new Map();
        let live = new Set();
        for (let entry of Object.values(a.entries)) {
            // Another applet can display a live icon instead of us.
            live.add(entry.id);
            if (!entry.icon) continue;
            let name = a._displayName(entry.id);
            let native = entry.proxy?.name;
            if (native && native.toLowerCase() === name) name = native;
            apps.set(entry.id, {id: entry.id, entry, name, group: ACTIVE});
        }
        // A tray handover can remove the clients themselves. Also wait for
        // newly registered XApp icons to acquire their IDs before cleanup.
        let xappReady = !a._otherXApp && !live.has(null);
        for (let id of [...a._getList("hidden-list"), ...a._getList("shown-list"), ...a._getList("icon-order")]) {
            if (apps.has(id) || isPending(id) || isUnstableName(id)) continue;
            let canCheck = id.startsWith("xembed:") ? a.dispatcher : xappReady;
            let group = canCheck && !live.has(id) ? INACTIVE : UNAVAILABLE;
            apps.set(id, {id, name: a._displayName(id), group});
        }
        return [...apps.values()].sort((x, y) => x.group - y.group ||
            GLib.utf8_collate(x.name.toLowerCase(), y.name.toLowerCase()));
    }

    _forgetInactive(id = null) {
        // The app or its tray may have changed since the menu opened.
        let ids = this.apps().filter(app => app.group === INACTIVE && (id === null || app.id === id))
            .map(app => app.id);
        this.applet._forgetIds(ids);
        this.refresh();
    }

    _page(edit) {
        if (this.menu.isOpen) this.menu.actor.grab_key_focus();
        this.home.visible = !edit;
        this.editor.visible = edit;
        if (this.menu.isOpen) this._sizePage();
        if (edit) {
            this._fill();
            this.scroll.get_vscroll_bar().get_adjustment().value = 0;
        }
    }

    _sizePage() {
        // Measure after opening, when Cinnamon has applied the menu theme.
        let monitor = Main.layoutManager.findMonitorForActor(this.applet.actor);
        let scroll = this.editor.visible ? this.scroll : this.gridScroll;
        if (!scroll.visible) return;
        scroll.hide();
        let [, header] = this.menu.actor.get_preferred_height(-1);
        let available = Math.floor((monitor.height * 0.75 - header) / global.ui_scale);
        // An automatic scrollbar reserves space even when a short grid fits.
        if (scroll === this.gridScroll) {
            let [, height] = this.grid.get_preferred_height(-1);
            scroll.set_policy(St.PolicyType.NEVER, height > available * global.ui_scale ?
                St.PolicyType.AUTOMATIC : St.PolicyType.NEVER);
        }
        scroll.style = "max-height: " + Math.max(1, available) + "px;";
        scroll.show();
    }

    refresh() {
        if (this.applet._applet_context_menu.isOpen)
            this._forgetAction.setSensitive(this.apps().some(app => app.group === INACTIVE));
        if (this.pending || !this.editor.visible) return;
        this.pending = Mainloop.idle_add(() => {
            this.pending = 0;
            if (this.editor.visible) this._fill();
            return GLib.SOURCE_REMOVE;
        });
    }

    _fill() {
        let apps = this.apps();
        // Artwork and visibility can change often. Update them in place
        // without disturbing keyboard focus or the current scroll position.
        let key = JSON.stringify(apps.map(app => [app.id, app.name, app.group]));
        if (key === this._key) {
            this._rows.forEach((item, i) => item.update(apps[i]));
            return;
        }
        this._key = key;
        let focus = global.stage.key_focus;
        let index = focus && this._rows ? this._rows.findIndex(item => item.row.contains(focus)) : -1;
        let previous = this._rows?.[index];
        if (previous) this.menu.actor.grab_key_focus();
        this.list.destroy_all_children();
        this._rows = [];
        if (!apps.length) this.list.add_actor(label(_("No tray icons yet")));
        let group = ACTIVE;
        for (let app of apps) {
            if (app.group !== group) {
                group = app.group;
                let section = label(group === INACTIVE ? _("Not running") : _("Not managed by Smart Tray"));
                section.style_class = "smart-tray-note";
                this.list.add_actor(section);
            }
            let item = this._row(app);
            this._rows.push(item);
            this.list.add_actor(item.row);
        }
        if (previous && this._rows.length) {
            // After forgetting an app, focus a nearby switch so another
            // Enter cannot delete the next preference by accident.
            let match = this._rows.find(item => item.id === previous.id);
            let next = match || this._rows[Math.min(index, this._rows.length - 1)];
            let control = match?.forget && focus === previous.forget ? match.forget : next.toggle;
            control.grab_key_focus();
        }
    }

    _row(app) {
        let a = this.applet;
        let row = new St.BoxLayout();
        let content = new St.BoxLayout({style_class: "smart-tray-bar"});
        let iconName = app.entry?.proxy?.icon_name;
        let icon = preview(app);
        if (!app.entry) icon.opacity = 140;
        content.add_actor(icon);
        content.add_actor(label(app.name));
        let track = new St.Bin({style_class: "smart-tray-track", y_align: CENTER,
            child: new St.Widget({style_class: "smart-tray-knob"})});
        content.add_actor(track);

        let {id, name} = app;
        let toggle = button(name, content, "smart-tray-row", () => {
            a._setHidden(id, !a._isHidden(id));
            updateSwitch();
        });
        toggle.x_expand = true;
        let updateSwitch = () => {
            let shown = !a._isHidden(id);
            track.set_alignment(shown ? St.Align.END : St.Align.START, St.Align.MIDDLE);
            track.change_style_pseudo_class("checked", shown);
            toggle.accessible_name = (shown ? _("%s, shown on panel") : _("%s, hidden")).format(name);
        };
        updateSwitch();
        let update = current => {
            updateSwitch();
            let nextName = current.entry?.proxy?.icon_name;
            if (nextName === iconName) return;
            iconName = nextName;
            let replacement = preview(current);
            content.replace_child(icon, replacement);
            icon.destroy();
            icon = replacement;
        };

        // A focus style change can invalidate row.y. Use the allocated bounds
        // and scroll only as far as necessary to expose the entire row.
        let reveal = () => {
            let adjustment = this.scroll.get_vscroll_bar().get_adjustment();
            let box = row.get_allocation_box();
            if (box.y1 < adjustment.value) adjustment.value = box.y1;
            else if (box.y2 > adjustment.value + adjustment.page_size)
                adjustment.value = box.y2 - adjustment.page_size;
        };
        toggle.connect("key-focus-in", reveal);
        row.add_actor(toggle);
        let forget = null;
        if (app.group === INACTIVE) {
            forget = button(_("Forget %s").format(name), glyph("window-close", 14), "smart-tray-forget",
                () => this._forgetInactive(id));
            forget.connect("key-focus-in", reveal);
            // TooltipBase already disposes itself when its actor is destroyed.
            new Tooltips.Tooltip(forget, _("Forget %s").format(name));
            row.add_actor(forget);
        }
        return {id, row, toggle, forget, update};
    }

    destroy() {
        if (this.pending) Mainloop.source_remove(this.pending);
        this.pending = 0;
        this.manager.removeMenu(this.menu);
        this.menu.destroy();
    }
};
