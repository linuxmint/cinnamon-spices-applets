// Pop-ups (botão direito e energia) e abertura de itens.
// Parte do Metro Menu (Cinnamon). Módulo carregado por applet.js via imports.ui.appletManager.applets.
const Util = imports.misc.util;
const { St, Gio, Clutter } = imports.gi;
const AppletDir = imports.ui.appletManager.applets["metro-menu@marcos"];
const { _ } = AppletDir.i18n;

var PopupMixin = {

    // ---------- pop-up do botão direito ----------
    _closeContext() {
        this._ctx.forEach(a => { try { a.destroy(); } catch (e) { /* ignora */ } });
        this._ctx = [];
    },


    // pop-up flutuante sobre a lista, ao lado de `src`; fill(add, pop) monta os itens
    _popup(src, fill) {
        this._closeContext();
        const layer = this._isFull() ? this.fsLayer : this._isEleven() ? this.w11Layer : this._isClassic() ? this.classicLayer : this.layer;
        const pop = new St.BoxLayout({ vertical: true, style_class: "metro-ctx", reactive: true });
        const add = (text, cb) => {
            const b = new St.Button({ style_class: "popup-menu-item metro-ctx-item", reactive: !!cb, can_focus: !!cb, track_hover: !!cb, x_align: St.Align.START });
            b.set_child(new St.Label({ text: text }));
            if (cb) b.connect("clicked", () => { this._closeContext(); cb(); }); else b.set_opacity(120);
            pop.add_actor(b);
        };
        let darkTheme = false;
        try {
            const c = this.title.get_theme_node().get_foreground_color();
            darkTheme = (0.299 * c.red + 0.587 * c.green + 0.114 * c.blue) > 128;
        } catch (e) { /* usa o fundo claro */ }
        pop.set_style("background-color:" + (darkTheme ? "rgb(43,43,43)" : "rgb(248,248,248)") +
            "; border: 1px solid rgba(128,128,128,0.6); box-shadow: 0 4px 14px rgba(0,0,0,0.45);");
        fill(add, pop);

        const catcher = new St.Widget({ reactive: true });   // clique fora fecha o pop-up
        catcher.connect("button-press-event", () => { this._closeContext(); return Clutter.EVENT_STOP; });
        layer.add_actor(catcher);
        layer.add_actor(pop);
        this._ctx = [catcher, pop];

        const lw = layer.get_width(), lh = layer.get_height();
        const [lx, ly] = layer.get_transformed_position();
        let x, y;
        if (src) {   // ao lado do item clicado
            const [bx, by] = src.get_transformed_position();
            x = bx - lx + Math.round(src.get_width() * 0.5);
            y = by - ly + Math.round(src.get_height() * 0.5);
        } else {
            const [px, py] = global.get_pointer();
            x = px - lx; y = py - ly;
        }
        const pw = pop.get_preferred_width(-1)[1], ph = pop.get_preferred_height(pw)[1];
        const fx = Math.round(Math.max(0, Math.min(x, lw - pw))), fy = Math.round(Math.max(0, Math.min(y, lh - ph)));
        catcher.set_position(0, 0);
        catcher.set_size(lw, lh);
        pop.set_position(fx, fy);
    },


    _openContext(app, src) {
        const id = app.get_id();
        const startPinned = (this.pinned || []).indexOf(id) >= 0;
        const canPanel = !app._isPlace && !app._isWidget && !!this._panelLauncher();
        this._popup(src, (add, pop) => {
            add(_("Open"), () => this._launch(app));
            let acts = [];
            try { if (typeof app.list_actions === "function") acts = app.list_actions() || []; } catch (e) { /* sem ações */ }
            acts.slice(0, 6).forEach(a => {
                let name = "";
                try { name = app.get_action_name(a); } catch (e) { /* ignora */ }
                if (name) add(name, () => { this.menu.close(); try { this._bump(app.get_id()); app.launch_action(a, null); } catch (e) { global.logError(e); } });
            });
            add(startPinned ? (app._isWidget ? _("Remove widget") : _("Unpin from the Start menu")) : _("Pin to the Start menu"), () => this._togglePin(app));
            if (startPinned) {
                const cur = this._tileSizeOf(id);
                if (cur !== "m") add(_("Medium tile"), () => this._setTileSize(app, "m"));
                if (cur !== "w") add(_("Wide tile"), () => this._setTileSize(app, "w"));
                if (cur !== "l" && this._isFull()) add(_("Large tile"), () => this._setTileSize(app, "l"));
            }
            if (startPinned) add(this._groupTitle(id) ? _("Rename this tile's group…") : _("Start a group from here…"), () => this._askGroupTitle(id));
            if (canPanel) add(_("Pin to the panel"), () => this._pinToPanel(app));
            else if (!app._isPlace && !app._isWidget) add(_("Panel: no launcher applet available"), null);
            if (startPinned) {
                pop.add_actor(new St.Label({ text: _("Tile color"), style_class: "metro-ctx-title" }));
                pop.add_actor(this._swatchRow((this.tileColors || {})[id] || null, null, null,
                    (v) => { this._closeContext(); this._setTileColor(id, v); }, 6));
            }
        });
    },


    _openPowerMenu(src) {
        this._popup(src, (add) => {
            add(_("Suspend"), () => this._run("systemctl suspend"));
            add(_("Restart"), () => this._run("cinnamon-session-quit --reboot"));
            add(_("Shut down"), () => this._run("cinnamon-session-quit --power-off"));
            add(_("Log out"), () => this._run("cinnamon-session-quit --logout"));
        });
    },


    _launch(app) {
        if (app._isWidget) { this._widgetActivate(app, null); return; }
        if (!app._isPlace) this._bump(app.get_id());
        this.menu.close();
        try { app.launch([], null); } catch (e) { global.logError(e); }
    },


    _openUri(uri) {
        this.menu.close();
        try { Gio.AppInfo.launch_default_for_uri(uri, null); } catch (e) { global.logError(e); }
    },


    _run(cmd) {   // todos os comandos são fixos (sem aspas nem espaços dentro de argumentos), então viram argv e não passam por um shell
        this.menu.close();
        Util.spawn(Array.isArray(cmd) ? cmd : String(cmd).trim().split(/\s+/));
    },
};
