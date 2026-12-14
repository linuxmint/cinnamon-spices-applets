// Modo "Windows 8.1 – tela cheia": o menu ocupa a área útil da tela, com os tiles em grupos que correm na horizontal
// (colunas de 2 tiles de largura), a tela de "Aplicativos" em colunas e a pesquisa no alto. Parte do Metro Menu (Cinnamon).
// Módulo carregado por applet.js via imports.ui.appletManager.applets.
const Main = imports.ui.main;
const Mainloop = imports.mainloop;
const { St, Gio, GLib, Clutter } = imports.gi;
const AppletDir = imports.ui.appletManager.applets["metro-menu@marcos"];
const { _ } = AppletDir.i18n;
const { GAP } = AppletDir.constants;
const { clamp, themed, hsl2rgb } = AppletDir.util;

var FS_TOP = 84;      // altura da barra de cima
var FS_BOTTOM = 56;   // altura do rodapé
var FS_PAD = 56;      // margem lateral

// ---------- funções puras (testadas sem desktop) ----------
// quantas linhas de tiles cabem na altura disponível (como as 6 linhas da tela Iniciar de um monitor Full HD)
var fsRows = (h, tile) => clamp(Math.floor((h - FS_TOP - FS_BOTTOM - 70) / (tile + GAP)), 2, 8);

// junta os tiles em grupos; cada grupo vira blocos de `rows` linhas e 2 unidades de largura (tile largo = uma linha inteira)
var layout81 = (items, rows) => {
    const groups = [];
    let g = null, block = null, row = null, used = 0, filled = 0;   // filled = linhas já usadas no bloco (o tile grande usa 2)
    const newBlock = () => { block = []; g.blocks.push(block); filled = 0; };
    items.forEach(it => {
        if (!g || it.title) { g = { title: it.title || "", blocks: [] }; groups.push(g); block = null; row = null; used = 0; filled = 0; }
        if (it.large) {   // tile grande (2x2): uma linha só dele, com altura de 2 linhas
            if (!block || filled + 2 > rows) newBlock();
            row = [it];
            row.rows = 2;
            block.push(row);
            filled += 2;
            row = null;
            used = 0;
            return;
        }
        const u = it.wide ? 2 : 1;
        if (!row || used + u > 2) {
            if (!block || filled + 1 > rows) newBlock();
            row = [];
            block.push(row);
            filled += 1;
            used = 0;
        }
        row.push(it);
        used += u;
    });
    return groups;
};

// próximo botão na direção da seta: o mais perto no eixo da seta, com peso maior para quem está desalinhado
var pickNeighbor = (cur, cands, dx, dy) => {
    const cx = cur.x + cur.w / 2, cy = cur.y + cur.h / 2;
    let best = null, bs = Infinity;
    cands.forEach(c => {
        if (c === cur) return;
        const ddx = c.x + c.w / 2 - cx, ddy = c.y + c.h / 2 - cy;
        const along = dx ? ddx * dx : ddy * dy, across = dx ? Math.abs(ddy) : Math.abs(ddx);
        if (along <= 1) return;   // não está nessa direção
        const s = along + across * 2;
        if (s < bs) { bs = s; best = c; }
    });
    return best;
};

// quantos itens por coluna na tela de aplicativos
var appRows = (h) => Math.max(4, Math.floor((h - FS_TOP - FS_BOTTOM - 40) / 46));

// cores do fundo: degradê escuro com o tom do tema
var fsGradient = (hsl) => {
    const h = hsl ? hsl[0] : 0.6, s = Math.min(hsl ? hsl[1] : 0.5, 0.7);
    return [hsl2rgb(h, s, 0.22), hsl2rgb(h, s, 0.09)].map(c => "rgb(" + c.join(",") + ")");
};

var FullscreenMixin = {

    _isFull() { return this.layoutMode === "win81"; },


    _isEleven() { return this.layoutMode === "win11"; },


    _isOwn() { return this._isFull() || this._isEleven(); },


    // área útil do monitor principal (sem o painel)
    _workArea() {
        const mon = Main.layoutManager.primaryMonitor;
        try {
            const wa = Main.layoutManager.getWorkAreaForMonitor(mon.index);
            if (wa && wa.width > 0 && wa.height > 0) return { x: wa.x, y: wa.y, w: wa.width, h: wa.height };
        } catch (e) { /* usa o monitor inteiro */ }
        return { x: mon.x || 0, y: mon.y || 0, w: mon.width, h: Math.max(400, mon.height - 40) };
    },


    _ownMetrics() {
        const wa = this._workArea();
        if (this._isFull()) return { x: wa.x, y: wa.y, w: wa.w, h: wa.h };
        const w = Math.min(640, wa.w - 24), h = Math.min(720, wa.h - 24);
        return { x: wa.x + Math.round((wa.w - w) / 2), y: this._growUp !== false ? wa.y + wa.h - h - 8 : wa.y + 8, w: w, h: h };
    },


    // ---------- estrutura ----------
    _buildFull() {
        this.fsLayer = new St.Widget();
        this.fsBg = new St.Widget();
        this.fsRoot = new St.BoxLayout({ vertical: true });
        const top = new St.BoxLayout({ style_class: "metro-full-top" });
        this.fsTitle = new St.Label({ text: _("Start"), style_class: "metro-full-title", x_expand: true, y_align: Clutter.ActorAlign.CENTER });
        this.fsSearchHolder = new St.BoxLayout({ style: "width: 380px;", y_align: Clutter.ActorAlign.CENTER });
        top.add_actor(this.fsTitle);
        top.add_actor(this.fsSearchHolder);
        const btn = (icon, name, cb) => {
            const b = new St.Button({ style_class: "metro-full-btn", reactive: true, can_focus: true, track_hover: true, accessible_name: name });
            b.set_child(new St.Icon({ icon_name: icon, icon_type: St.IconType.SYMBOLIC, icon_size: 20 }));
            b.connect("clicked", cb);
            return b;
        };
        this.fsUser = new St.Button({ style_class: "metro-full-user", reactive: true, can_focus: true, track_hover: true, accessible_name: _("User account") });
        const ub = new St.BoxLayout({ style: "spacing: 10px;" });
        this.fsUserName = new St.Label({ text: "", y_align: Clutter.ActorAlign.CENTER });
        this.fsAvatarIcon = new St.Icon({ gicon: themed("avatar-default"), icon_size: 36 });
        ub.add_actor(this.fsUserName);
        ub.add_actor(this.fsAvatarIcon);
        this.fsUser.set_child(ub);
        this.fsUser.connect("clicked", () => this._run("cinnamon-settings user"));
        top.add_actor(this.fsUser);
        top.add_actor(btn("preferences-desktop-theme-symbolic", _("Menu layouts"), () => this._openPicker()));
        top.add_actor(btn("preferences-system-symbolic", _("Settings"), () => this._run("cinnamon-settings")));
        top.add_actor(btn("system-shutdown-symbolic", _("Power"), (b) => this._openPowerMenu(b)));

        // tiles e aplicativos: rolam na horizontal; pesquisa, recentes e locais: lista vertical
        this.fsScrollH = new St.ScrollView({ hscrollbar_policy: St.PolicyType.AUTOMATIC, vscrollbar_policy: St.PolicyType.NEVER, style_class: "metro-full-scroll" });
        this.fsScrollH.set_mouse_scrolling(false);
        this.fsTiles = new St.BoxLayout({ style_class: "metro-full-tiles" });
        this.fsScrollH.add_actor(this.fsTiles);
        this.fsScrollH.connect("scroll-event", (a, ev) => {   // a roda do mouse anda para os lados
            const d = ev.get_scroll_direction(), U = Clutter.ScrollDirection;
            const step = (d === U.UP || d === U.LEFT) ? -240 : (d === U.DOWN || d === U.RIGHT) ? 240 : 0;
            if (!step) return Clutter.EVENT_PROPAGATE;
            const adj = a.get_hscroll_bar().get_adjustment();
            adj.set_value(clamp(adj.get_value() + step, adj.lower, Math.max(adj.lower, adj.upper - adj.page_size)));
            return Clutter.EVENT_STOP;
        });
        this.fsScrollV = new St.ScrollView({ hscrollbar_policy: St.PolicyType.NEVER, vscrollbar_policy: St.PolicyType.AUTOMATIC });
        this.fsScrollV.set_mouse_scrolling(true);
        this.fsList = new St.BoxLayout({ vertical: true, style: "width: 720px;" });
        this.fsScrollV.add_actor(this.fsList);
        this.fsScrollV.hide();
        this._makeDropTarget(this.fsScrollH);
        this._makeDropTarget(this.fsTiles);

        const bottom = new St.BoxLayout({ style_class: "metro-full-bottom" });
        this.fsAllBtn = btn("go-down-symbolic", _("All applications"), () => this._setMode("all"));
        bottom.add_actor(this.fsAllBtn);
        this.fsRoot.add_actor(top);
        this.fsRoot.add_actor(this.fsScrollH);
        this.fsRoot.add_actor(this.fsScrollV);
        this.fsRoot.add_actor(bottom);
        this.fsLayer.add_actor(this.fsBg);
        this.fsLayer.add_actor(this.fsRoot);
        this.fsLayer.hide();
        this.outer.add_actor(this.fsLayer);
    },


    _sizeFull() {
        const m = this._ownMetrics();
        this.fsLayer.set_size(m.w, m.h);
        this.fsBg.set_size(m.w, m.h);
        this.fsRoot.set_size(m.w, m.h);
        const mid = m.h - FS_TOP - FS_BOTTOM;
        this.fsScrollH.set_style("height:" + mid + "px; width:" + m.w + "px;");
        this.fsScrollV.set_style("height:" + mid + "px; width:" + m.w + "px;");
        this.fsUserName.set_text(this._displayName());
        return m;
    },


    // ---------- fundo ----------
    _applyFullBackground() {
        const m = this._ownMetrics(), g = fsGradient(this._hsl);
        const op = clamp(Number(this.menuOpacity) || 100, 30, 100) * 2.55;
        this.fsBg.set_opacity(Math.round(op));
        const txt = "color: white;";
        if (this.fsBackground === "wallpaper") {
            this.fsBg.set_style("background-color:" + g[1] + ";");   // até a imagem ficar pronta
            this.fsRoot.set_style(txt);
            this._wallpaperImage(m.w, m.h, (thumb) => {
                if (this._dead || !thumb || !this._isFull()) return;
                this.fsBg.set_style("background-image: url('" + Gio.File.new_for_path(thumb).get_uri() + "');");
                this.fsRoot.set_style(txt + " background-color: rgba(0,0,0,0.38);");   // escurece para os textos ficarem legíveis
            });
            return;
        }
        this.fsBg.set_style("background-gradient-direction: vertical; background-gradient-start:" + g[0] + "; background-gradient-end:" + g[1] + ";");
        this.fsRoot.set_style(txt);
    },


    _wallpaperImage(w, h, cb) {
        try {
            const uri = new Gio.Settings({ schema_id: "org.cinnamon.desktop.background" }).get_string("picture-uri");
            const path = uri && uri.indexOf("file://") === 0 ? decodeURIComponent(uri.slice(7)) : "";
            if (!path) { cb(null); return; }
            this._coverThumb(path, w, h, cb);
        } catch (e) { cb(null); }
    },


    // ---------- desenho ----------
    _renderFull(mode) {
        const m = this._sizeFull(), q = this.search.get_text().trim().toLowerCase();
        this.fsTiles.destroy_all_children();
        this.fsList.destroy_all_children();
        this._firstResult = null;
        const listy = mode === "search" || mode === "recent" || mode === "places";
        if (listy) { this.fsScrollH.hide(); this.fsScrollV.show(); } else { this.fsScrollV.hide(); this.fsScrollH.show(); }
        this._target = listy ? this.fsList : this.fsTiles;
        this.fsTitle.set_text(mode === "all" ? _("Applications") : ({ search: _("Results"), recent: _("Recent"), places: _("Places") }[mode] || _("Start")));
        if (listy) { this._renderListBody(mode, q, false); this._widgetsEnd(); return; }
        if (mode === "all") { this._appsColumns(m); this._widgetsEnd(); return; }
        this._tilesColumns(m);
    },


    _tilesColumns(m) {
        const hsl = this._hsl || this._themeHsl(), tile = this.tileSize || 110, rows = fsRows(m.h, tile);
        const apps = this._pinnedApps(true), wide = this.wideTiles || [], large = this.largeTiles || [];
        this._widgetsBegin();
        const items = apps.map((app, i) => ({ app: app, i: i, wide: wide.indexOf(app.get_id()) >= 0, large: large.indexOf(app.get_id()) >= 0, title: this._groupTitle(app.get_id()) }));
        items.push({ all: true, wide: false, title: "" });
        const build = (it) => it.all
            ? this._tile(_("All apps"), themed("view-list-symbolic"), this._tileColor(hsl, apps.length), tile, () => this._setMode("all"))
            : this._tile(it.app.get_name(), it.app.get_icon(), this._tileColor(hsl, it.i, it.app.get_id()), tile, this._clickAction(it.app), it.large ? "large" : it.wide, it.app);
        layout81(items, rows).forEach(g => {
            const gb = new St.BoxLayout({ vertical: true, style: "spacing: 6px; padding-right: 34px;" });
            if (g.title) {
                const first = g.blocks[0][0][0];
                gb.add_actor(this._groupHeader(g.title, first.all ? "" : first.app.get_id(), gb));
            } else gb.add_actor(new St.Label({ text: " ", style_class: "metro-group" }));
            const cols = new St.BoxLayout();
            g.blocks.forEach(block => {
                const col = new St.BoxLayout({ vertical: true });
                block.forEach(row => { const r = new St.BoxLayout(); row.forEach(it => r.add_actor(build(it))); col.add_actor(r); });
                cols.add_actor(col);
            });
            gb.add_actor(cols);
            this.fsTiles.add_actor(gb);
        });
        this._widgetsEnd();
    },


    _appsColumns(m) {
        const rows = appRows(m.h), apps = this._apps().slice(0, 600);
        for (let i = 0; i < apps.length; i += rows) {
            const col = new St.BoxLayout({ vertical: true, style: "width: 300px; padding-right: 24px;" });
            this.fsTiles.add_actor(col);
            this._target = col;
            apps.slice(i, i + rows).forEach(a => this._appRow(a));
        }
    },


    // setas nos modos de tela cheia e Windows 11: vai para o botão mais próximo na direção
    _allButtons(actor, out) {
        actor.get_children().forEach(c => { if (c instanceof St.Button) out.push(c); else if (c.get_children) this._allButtons(c, out); });
        return out;
    },


    _navSpatial(dx, dy, focus) {
        if (!this._target) return Clutter.EVENT_PROPAGATE;
        const btns = this._allButtons(this._target, []), i = btns.indexOf(focus);
        if (i < 0) return Clutter.EVENT_PROPAGATE;
        const rect = (b) => { const [x, y] = b.get_transformed_position(), [w, h] = b.get_transformed_size(); return { x: x, y: y, w: w, h: h, btn: b }; };
        const rects = btns.map(rect), next = pickNeighbor(rects[i], rects, dx, dy);
        if (next) {
            next.btn.grab_key_focus();
            this._ensureVisibleH(next.btn);
        } else if (dy < 0) global.stage.set_key_focus(this.search);
        return Clutter.EVENT_STOP;
    },


    _ensureVisibleH(btn) {   // na tela cheia a rolagem é para os lados: traz o botão focado para a vista
        try {
            if (!this._isFull() || !this.fsScrollH.visible) return;
            const adj = this.fsScrollH.get_hscroll_bar().get_adjustment(), left = btn.get_transformed_position()[0] - this.fsScrollH.get_transformed_position()[0];
            const right = left + btn.get_transformed_size()[0];
            if (left < 0) adj.set_value(adj.get_value() + left - 24); else if (right > adj.page_size) adj.set_value(adj.get_value() + right - adj.page_size + 24);
        } catch (e) { /* sem rolagem */ }
    },


    // o menu ocupa a área útil: depois de abrir, o Cinnamon pode tê-lo posicionado perto do botão
    _placeOwn() {
        if (!this._isOwn() || !this.menu.isOpen) return;
        const m = this._ownMetrics();
        try { this.menu.actor.set_position(m.x, m.y); } catch (e) { global.logError(e); }
    },


    _placeOwnSoon() {
        [0, 30, 150].forEach(ms => Mainloop.timeout_add(ms, () => { this._placeOwn(); return false; }));
    },
};
