// Montagem e redimensionamento do menu (Metro e Windows 10), teclado e borda.
// Parte do Metro Menu (Cinnamon). Módulo carregado por applet.js via imports.ui.appletManager.applets.
const Main = imports.ui.main;
const { St, Clutter } = imports.gi;
const AppletDir = imports.ui.appletManager.applets["metro-menu@marcos"];
const { _ } = AppletDir.i18n;
const { LIST_HEIGHT, MIN_W, MIN_H, GAP, SB, EDGE, AVATAR_SIZE, LIST_W } = AppletDir.constants;
const { clamp, themed } = AppletDir.util;

var LayoutMixin = {

    // ---------- eventos globais: clique no avatar e redimensionar pelas bordas ----------
    _edgeAt(x, y) {
        if (this._isOwn()) return null;   // tela cheia e Windows 11 têm tamanho fixo
        const [mx, my] = this.menu.actor.get_transformed_position();
        const [mw, mh] = this.menu.actor.get_transformed_size();
        if (x < mx || x > mx + mw || y < my || y > my + mh) return null;
        const r = x >= mx + mw - EDGE;
        const t = this._growUp ? y <= my + EDGE : y >= my + mh - EDGE;
        return (r || t) ? { r: r, t: t } : null;
    },


    _showEdges(e) {
        const [mx, my] = this.menu.actor.get_transformed_position();
        const [mw, mh] = this.menu.actor.get_transformed_size();
        if (e && e.r) {
            this.edgeR.set_position(Math.round(mx + mw - 4), Math.round(my + 10)); this.edgeR.set_size(4, Math.round(mh - 20));
            this.edgeR.show(); try { Main.uiGroup.set_child_above_sibling(this.edgeR, null); } catch (x) { /* ignora */ }
        } else this.edgeR.hide();
        if (e && e.t) {
            this.edgeT.set_position(Math.round(mx + 10), Math.round(this._growUp ? my : my + mh - 4)); this.edgeT.set_size(Math.round(mw - 20), 4);
            this.edgeT.show(); try { Main.uiGroup.set_child_above_sibling(this.edgeT, null); } catch (x) { /* ignora */ }
        } else this.edgeT.hide();
    },


    _onCaptured(ev) {
        if (!this.menu.isOpen) return Clutter.EVENT_PROPAGATE;
        const t = ev.type();
        const mon = Main.layoutManager.primaryMonitor;

        if (this._drag) {
            const d = this._drag;
            if (t === Clutter.EventType.MOTION) {
                const [x, y] = ev.get_coords();
                if (d.r) this._dragW = clamp(d.w0 + (x - d.x0), MIN_W, mon.width - 80);
                if (d.t) this._dragH = clamp(Math.round((d.h0 + (this._growUp ? d.y0 - y : y - d.y0)) / 10) * 10, MIN_H, this._maxH());
                this._applySize();
                this._placeAvatarSoon([30], false);
                return Clutter.EVENT_STOP;
            }
            if (t === Clutter.EventType.BUTTON_RELEASE) {
                this._drag = null;
                const w = this._dragW, h = this._dragH;
                this._dragW = 0; this._dragH = 0;
                if (w) this.viewWidth = w;
                if (h) this.viewHeight = h;
                this._placeAvatarSoon([30, 150], false);
                return Clutter.EVENT_STOP;
            }
            return Clutter.EVENT_STOP;
        }

        if (t === Clutter.EventType.BUTTON_PRESS && ev.get_button() === 1) {
            const src = ev.get_source();
            if (this.avatar.visible && src && (src === this.avatar || this.avatar.contains(src))) {
                this._run("cinnamon-settings user");
                return Clutter.EVENT_STOP;
            }
            const [x, y] = ev.get_coords();
            const e = this._edgeAt(x, y);
            if (e) {
                this._showEdges(null);
                const ref = this._sizeRef();
                this._drag = { r: e.r, t: e.t, x0: x, y0: y, w0: ref.w, h0: ref.h };
                return Clutter.EVENT_STOP;
            }
        } else if (t === Clutter.EventType.MOTION) {
            const [x, y] = ev.get_coords();
            this._showEdges(this._edgeAt(x, y));
        }
        return Clutter.EVENT_PROPAGATE;
    },


    _mode() { return this.search.get_text().trim() ? "search" : this.baseMode; },


    _renderIfOpen() { if (this.menu.isOpen) this._render(); },


    _setSearchText(t) {   // troca o texto sem disparar uma busca/render extra
        this._suppressSearch = true;
        try { this.search.set_text(t); } finally { this._suppressSearch = false; }
    },


    _setMode(m) {
        this._resetScroll();
        this.baseMode = (this.baseMode === m && !this.search.get_text().trim()) ? "tiles" : m;
        this._setSearchText("");
        this._searchFiles("");
        this._render();
    },


    _metrics() {
        const mon = Main.layoutManager.primaryMonitor;
        const win10 = this.layoutMode === "win10";
        const maxW = mon.width - 80 - (win10 ? LIST_W : 0);
        const baseTile = this.tileSize || 110;
        let cols = this.columns || 4, tile = baseTile;
        let w = this._dragW || this.viewWidth || 0;
        let width;
        if (w) {   // largura definida: a grade ajusta colunas e estica os tiles
            width = clamp(w, MIN_W, maxW);
            cols = clamp(Math.round((width - SB) / (baseTile + GAP)), 2, 10);
            tile = Math.max(60, Math.floor((width - SB) / cols) - GAP);
        } else {
            while (cols > 2 && cols * (tile + GAP) + SB > maxW) cols--;   // nunca passa da tela
            width = cols * (tile + GAP) + SB;
        }
        let h = this._dragH || this.viewHeight || 0;
        if (h) h = clamp(h, MIN_H, this._maxH());
        else {
            h = LIST_HEIGHT;
            if (this._mode() === "tiles" && !win10)
                h = Math.min(LIST_HEIGHT, Math.max(Math.ceil((this._pinnedApps(true).length + 1 + (this.wideTiles || []).length) / cols), 3) * (tile + GAP) + 40);
        }
        return { cols: cols, tile: tile, width: width, h: h };
    },


    _applySize() {
        if (this._isClassic()) { this._sizeClassic(); return; }
        if (this._isOwn()) { if (this._isFull()) this._sizeFull(); else this._sizeEleven(); return; }
        const m = this._metrics();
        this._sizeScrolls(m);
        if ((this._mode() === "tiles" || this.layoutMode === "win10") && (m.cols + ":" + m.tile) !== this._lastKey) this._render();
    },


    // ---------- renderização ----------
    _sizeScrolls(m) {
        this.scroll.set_style("height:" + m.h + "px; width:" + m.width + "px;");
        this.listScroll.set_style("height:" + m.h + "px; width:" + LIST_W + "px;");
    },


    _render() {
        if (this._dead) return;
        this._renderCount = (this._renderCount | 0) + 1;
        try { this._renderInner(); } catch (e) {
            global.logError(e);
            try {
                const box = this._isClassic() ? this.cList : this._isFull() ? this.fsTiles : this._isEleven() ? this.w11Body : this.view;
                box.destroy_all_children();
                box.add_actor(new St.Label({ text: _("Could not build the menu. Check Looking Glass (Alt+F2, lg)."), style_class: "metro-hint" }));
            } catch (x) { /* ignora */ }
        }
    },


    _renderListBody(listMode, q, win10) {   // o que vai dentro da lista de cada modo (usado pelos layouts com lista e pelos de tela cheia)
        if (listMode === "search") {
            const res = this._searchApps(q);
            this._firstResult = res[0] || null;
            this._renderCalc(q);
            res.slice(0, 60).forEach(a => this._appRow(a));
            this._renderFound();
        } else if (listMode === "all") {
            if (win10) this._renderFrequent(false, false);
            this._appList(this._apps().slice(0, 400), win10);
        } else if (listMode === "recent") {
            this._renderRecent();
        } else if (listMode === "places") {
            this._placesList().forEach(p => this._target.add_actor(
                this._row(typeof p.icon === "string" ? themed(p.icon) : p.icon, p.name, "", this._placeClick(p.uri, p.name, typeof p.icon === "string" ? themed(p.icon) : p.icon), false)));
        }
    },


    _renderInner() {
        this._closeContext();
        this._hoverTile = null;
        this._widgetsBegin();   // zera relógio, animações e player; quem desenha tiles liga de novo
        const q = this.search.get_text().trim().toLowerCase();
        const mode = this._mode();
        this._syncLayout();
        if (this._isClassic()) { this._renderClassic(mode); this._widgetsEnd(); return; }
        if (this._isFull()) { this._renderFull(mode); return; }
        if (this._isEleven()) { this._renderEleven(mode); return; }
        const win10 = this.layoutMode === "win10";
        const m = this._metrics();
        this._lastKey = m.cols + ":" + m.tile;
        this._sizeScrolls(m);
        this.view.destroy_all_children();
        this.listView.destroy_all_children();
        this._firstResult = null;
        if (win10) { this.listScroll.show(); this.railAll.hide(); } else { this.listScroll.hide(); this.railAll.show(); }
        this._target = win10 ? this.listView : this.view;
        const listMode = (mode === "tiles" && win10) ? "all" : mode;
        const titles = { search: _("Results"), all: _("Applications"), recent: _("Recent"), places: _("Places") };
        this.title.set_text((win10 || mode === "tiles") ? this._greeting() : titles[mode]);

        this._renderListBody(listMode, q, win10);
        if (win10 || listMode === "tiles") this._renderTiles(m); else this._widgetsEnd();   // sem tiles na tela, para o que ficaria rodando à toa
    },


    _appList(apps, letters) {   // no layout Windows 10 a lista ganha letras de seção (A, B, C...)
        let last = "";
        apps.forEach(a => {
            if (letters) {
                const ch = (a.get_name().normalize("NFD")[0] || "#").toUpperCase();
                const l = /[A-Z]/.test(ch) ? ch : "#";
                if (l !== last) { last = l; this._target.add_actor(new St.Label({ text: l, style_class: "metro-section" })); }
            }
            this._appRow(a);
        });
    },


    _row(gicon, text, sub, cb, starred) {
        const btn = new St.Button({
            style_class: "metro-list-item", reactive: true, can_focus: true, track_hover: true,
            x_align: St.Align.START,
            button_mask: St.ButtonMask.ONE | St.ButtonMask.TWO | St.ButtonMask.THREE,
        });
        const row = new St.BoxLayout();
        row.add_actor(this._decor(new St.Icon({ gicon: gicon || themed("application-x-executable"), icon_size: 28 })));
        const col = new St.BoxLayout({ vertical: true, y_align: Clutter.ActorAlign.CENTER, style_class: "metro-list-label" });
        col.add_actor(new St.Label({ text: text }));
        if (sub) col.add_actor(new St.Label({ text: sub, style_class: "metro-list-sub" }));
        row.add_actor(col);
        if (starred) row.add_actor(new St.Label({ text: "★", style_class: "metro-list-pin", y_align: Clutter.ActorAlign.CENTER }));
        btn.set_child(row);
        btn.connect("clicked", (b, button) => cb(button, b));
        if (this._isClassic()) this._hoverAccent(btn);
        return btn;
    },


    _appRow(app, noStar) {
        const btn = this._row(app.get_icon(), app.get_name(), "",
            this._clickAction(app), !noStar && (this.pinned || []).indexOf(app.get_id()) >= 0);
        if (this.layoutMode === "win10") this._makeListDraggable(btn, app);
        this._target.add_actor(btn);
    },


    // ---------- estilos clássicos (1 coluna, 2 colunas e Windows 7) ----------
    _maxH() {   // altura máxima do menu: tela − painel − margem (− metade da foto, quando ela sai pelo topo)
        const mon = Main.layoutManager.primaryMonitor;
        return Math.max(MIN_H, mon.height - (this._panelH || 40) - 60 - (this._avatarFloating() ? AVATAR_SIZE / 2 : 0));
    },


    _resetScroll() {   // volta a lista ao topo quando o conteúdo muda (evita o primeiro item "sumir" sob a borda)
        [this.scroll, this.listScroll, this.cLeftScroll, this.cFlyScroll, this.cRightScroll, this.fsScrollV, this.w11Scroll].forEach(sv => {
            try { sv.get_vscroll_bar().get_adjustment().set_value(0); } catch (e) { /* sem rolagem */ }
        });
        try { this.fsScrollH.get_hscroll_bar().get_adjustment().set_value(0); } catch (e) { /* sem rolagem */ }
    },


    // ---------- teclado: setas movem o foco entre tiles (grade) e itens (lista) ----------
    _onMenuKey(ev) {
        try {
            const sym = ev.get_key_symbol();
            let dx = 0, dy = 0;
            if (sym === Clutter.KEY_Up) dy = -1; else if (sym === Clutter.KEY_Down) dy = 1;
            else if (sym === Clutter.KEY_Left) dx = -1; else if (sym === Clutter.KEY_Right) dx = 1;
            else return Clutter.EVENT_PROPAGATE;
            const focus = global.stage.get_key_focus();
            const btns = (a) => a.get_children().filter(c => c instanceof St.Button);
            if (this._isOwn()) return this._navSpatial(dx, dy, focus);   // tela cheia e Windows 11
            // grade de tiles
            if (!this._isClassic() && this._mode() === "tiles" && this.view) {
                const rows = this.view.get_children().map(r => (r.get_children ? btns(r) : [])).filter(r => r.length);
                for (let r = 0; r < rows.length; r++) {
                    const c = rows[r].indexOf(focus);
                    if (c < 0) continue;
                    let nr = r + dy, nc = c + dx;
                    if (nr < 0) { global.stage.set_key_focus(this.search); return Clutter.EVENT_STOP; }
                    if (nr >= rows.length) return Clutter.EVENT_STOP;
                    nc = Math.max(0, Math.min(rows[nr].length - 1, nc));
                    rows[nr][nc].grab_key_focus();
                    return Clutter.EVENT_STOP;
                }
                return Clutter.EVENT_PROPAGATE;
            }
            // lista
            if (dy && this._target) {
                const flat = btns(this._target);
                const i = flat.indexOf(focus);
                if (i < 0) return Clutter.EVENT_PROPAGATE;
                if (i + dy < 0) { global.stage.set_key_focus(this.search); return Clutter.EVENT_STOP; }
                if (i + dy < flat.length) flat[i + dy].grab_key_focus();
                return Clutter.EVENT_STOP;
            }
        } catch (e) { global.logError(e); }
        return Clutter.EVENT_PROPAGATE;
    },
};
