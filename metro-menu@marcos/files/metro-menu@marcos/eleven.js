// Modo "Windows 11": painel centralizado com a pesquisa no alto, os apps fixados em grade, os recomendados (mais usados)
// e a barra do usuário embaixo. Parte do Metro Menu (Cinnamon). Módulo carregado por applet.js via appletManager.applets.
const { St, Clutter, Pango } = imports.gi;
const AppletDir = imports.ui.appletManager.applets["metro-menu@marcos"];
const { _ } = AppletDir.i18n;
const { themed } = AppletDir.util;

var W11_COLS = 6;     // apps fixados por linha
var W11_SEARCH = 64;  // altura da área da pesquisa
var W11_BAR = 64;     // altura da barra de baixo

// ---------- funções puras ----------
// parte uma lista em linhas de `n` itens
var chunkRows = (list, n) => {
    const out = [];
    for (let i = 0; i < list.length; i += n) out.push(list.slice(i, i + n));
    return out;
};

// colunas da grade conforme a largura do painel (cada célula tem ~96 px)
var gridCols = (w) => Math.max(3, Math.min(W11_COLS, Math.floor((w - 48) / 96)));

var ElevenMixin = {

    _buildEleven() {
        this.w11Layer = new St.Widget();
        this.w11Root = new St.BoxLayout({ vertical: true, style_class: "metro-w11" });
        this.w11SearchHolder = new St.BoxLayout({ style_class: "metro-w11-search" });
        this.w11Scroll = new St.ScrollView({ hscrollbar_policy: St.PolicyType.NEVER, vscrollbar_policy: St.PolicyType.AUTOMATIC });
        this.w11Scroll.set_mouse_scrolling(true);
        this.w11Body = new St.BoxLayout({ vertical: true, style_class: "metro-w11-body" });
        this.w11Scroll.add_actor(this.w11Body);
        const bar = new St.BoxLayout({ style_class: "metro-w11-bar" });
        this.w11User = new St.Button({ style_class: "metro-w11-user", reactive: true, can_focus: true, track_hover: true, accessible_name: _("User account") });
        const ub = new St.BoxLayout({ style: "spacing: 10px;" });
        this.w11AvatarIcon = new St.Icon({ gicon: themed("avatar-default"), icon_size: 30 });
        this.w11UserName = new St.Label({ text: "", y_align: Clutter.ActorAlign.CENTER });
        ub.add_actor(this.w11AvatarIcon);
        ub.add_actor(this.w11UserName);
        this.w11User.set_child(ub);
        this.w11User.connect("clicked", () => this._run("cinnamon-settings user"));
        bar.add_actor(this.w11User);
        bar.add_actor(new St.Widget({ x_expand: true }));
        const btn = (icon, name, cb) => {
            const b = new St.Button({ style_class: "metro-w11-btn", reactive: true, can_focus: true, track_hover: true, accessible_name: name });
            b.set_child(new St.Icon({ icon_name: icon, icon_type: St.IconType.SYMBOLIC, icon_size: 18 }));
            b.connect("clicked", cb);
            return b;
        };
        bar.add_actor(btn("preferences-desktop-theme-symbolic", _("Menu layouts"), () => this._openPicker()));
        bar.add_actor(btn("preferences-system-symbolic", _("Settings"), () => this._run("cinnamon-settings")));
        bar.add_actor(btn("system-shutdown-symbolic", _("Power"), (b) => this._openPowerMenu(b)));
        this.w11Root.add_actor(this.w11SearchHolder);
        this.w11Root.add_actor(this.w11Scroll);
        this.w11Root.add_actor(bar);
        this.w11Layer.add_actor(this.w11Root);
        this.w11Layer.hide();
        this.outer.add_actor(this.w11Layer);
    },


    _sizeEleven() {
        const m = this._ownMetrics();
        this.w11Layer.set_size(m.w, m.h);
        this.w11Root.set_size(m.w, m.h);
        this.w11Scroll.set_style("height:" + (m.h - W11_SEARCH - W11_BAR) + "px; width:" + m.w + "px;");
        this.w11UserName.set_text(this._displayName());
        return m;
    },


    _renderEleven(mode) {
        const m = this._sizeEleven(), q = this.search.get_text().trim().toLowerCase();
        this.w11Body.destroy_all_children();
        this._firstResult = null;
        this._target = this.w11Body;
        const head = (text, label, cb) => {   // título da seção + botão à direita
            const r = new St.BoxLayout({ style_class: "metro-w11-head" });
            r.add_actor(new St.Label({ text: text, style_class: "metro-w11-title", x_expand: true, y_align: Clutter.ActorAlign.CENTER }));
            if (label) {
                const b = new St.Button({ style_class: "metro-w11-link", reactive: true, can_focus: true, track_hover: true });
                b.set_child(new St.Label({ text: label }));
                b.connect("clicked", cb);
                r.add_actor(b);
            }
            this.w11Body.add_actor(r);
        };
        if (mode === "search" || mode === "recent" || mode === "places") {
            head({ search: _("Results"), recent: _("Recent"), places: _("Places") }[mode], mode === "search" ? "" : _("‹ Start"), () => this._setMode(mode));
            this._renderListBody(mode, q, false);
            this._widgetsEnd();
            return;
        }
        if (mode === "all") {
            head(_("All apps"), _("‹ Pinned"), () => this._setMode("all"));
            this._apps().slice(0, 400).forEach(a => this._appRow(a));
            this._widgetsEnd();
            return;
        }
        this._widgetsBegin();
        head(_("Pinned"), _("All apps ›"), () => this._setMode("all"));
        const pinned = this._pinnedApps(false), cols = gridCols(m.w);
        if (!pinned.length) this.w11Body.add_actor(new St.Label({ text: _("Pin apps with the middle button (or the right button) in any list."), style_class: "metro-hint" }));
        chunkRows(pinned, cols).forEach(line => {
            const row = new St.BoxLayout();
            line.forEach(app => row.add_actor(this._w11Cell(app)));
            this.w11Body.add_actor(row);
        });
        head(_("Recommended"), _("Recent ›"), () => this._setMode("recent"));
        const rec = this._frequentApps(6, false);
        if (!rec.length) this.w11Body.add_actor(new St.Label({ text: _("The apps you open the most show up here."), style_class: "metro-hint" }));
        chunkRows(rec, 2).forEach(line => {
            const row = new St.BoxLayout();
            line.forEach(app => {
                const b = new St.Button({ style_class: "metro-w11-rec", reactive: true, can_focus: true, track_hover: true, x_expand: true, x_align: St.Align.START,
                    button_mask: St.ButtonMask.ONE | St.ButtonMask.TWO | St.ButtonMask.THREE });
                const c = new St.BoxLayout({ style: "spacing: 10px;" });
                c.add_actor(new St.Icon({ gicon: app.get_icon() || themed("application-x-executable"), icon_size: 28 }));
                const l = new St.Label({ text: app.get_name(), y_align: Clutter.ActorAlign.CENTER });
                l.clutter_text.ellipsize = Pango.EllipsizeMode.END;
                c.add_actor(l);
                b.set_child(c);
                b.connect("clicked", (x, button) => this._clickAction(app)(button, b));
                row.add_actor(b);
            });
            this.w11Body.add_actor(row);
        });
        this._widgetsEnd();
    },


    _w11Cell(app) {   // ícone grande com o nome embaixo (uma linha)
        const b = new St.Button({ style_class: "metro-w11-cell", reactive: true, can_focus: true, track_hover: true,
            button_mask: St.ButtonMask.ONE | St.ButtonMask.TWO | St.ButtonMask.THREE });
        const c = new St.BoxLayout({ vertical: true, style: "spacing: 6px;" });
        c.add_actor(new St.Icon({ gicon: app.get_icon() || themed("application-x-executable"), icon_size: 34, x_align: Clutter.ActorAlign.CENTER }));
        const l = new St.Label({ text: app.get_name(), style: "max-width: 84px; text-align: center; font-size: 9pt;" });
        l.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        c.add_actor(l);
        b.set_child(c);
        b.connect("clicked", (x, button) => this._clickAction(app)(button, b));
        b._baseStyle = "";
        this._makeDraggable(b, app);   // arrastar um fixado para a vaga de outro reordena
        return b;
    },
};
