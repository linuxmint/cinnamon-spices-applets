// Tiles: fixar, reordenar, arrastar, mais usados.
// Parte do Metro Menu (Cinnamon). Módulo carregado por applet.js via imports.ui.appletManager.applets.
const DND = imports.ui.dnd;
const { St, Gio, GLib, Clutter, Pango } = imports.gi;
const AppletDir = imports.ui.appletManager.applets["metro-menu@marcos"];
const { _ } = AppletDir.i18n;
const { GAP, SPECIAL_URIS, TILE_RADIUS } = AppletDir.constants;
const { isLight, themed, statAsync } = AppletDir.util;

var TilesMixin = {

    // ---------- dados ----------
    _apps() {   // a lista fica em cache e só é refeita quando instalam ou removem um app (AppInfoMonitor)
        if (!this._appsCache) {
            const t0 = this._pt();
            const all = Gio.AppInfo.get_all().filter(a => a.should_show()).map(a => [a.get_name() || "", a]);
            let cmp;
            try { const c = new Intl.Collator(); cmp = (x, y) => c.compare(x[0], y[0]); }   // um só comparador (localeCompare cria um a cada chamada)
            catch (e) { cmp = (x, y) => (x[0] < y[0] ? -1 : x[0] > y[0] ? 1 : 0); }
            this._appsCache = all.sort(cmp).map(x => x[1]);
            if (t0) this._perfNote("app list " + ((GLib.get_monotonic_time() - t0) / 1000).toFixed(1) + " (" + all.length + ")");
        }
        return this._appsCache;
    },


    _pinnedApps(withWidgets) {   // apps (.desktop), pastas/arquivos ("uri:...") e, se pedido, widgets ("widget:...")
        const seen = {};
        return (this.pinned || []).filter(id => !seen[id] && (seen[id] = true))
            .map(id => id.indexOf("uri:") === 0 ? this._pinnedPlace(id.slice(4))
                : id.indexOf("widget:") === 0 ? (withWidgets ? this._widgetApp(id.slice(7)) : null) : Gio.DesktopAppInfo.new(id)).filter(a => a);
    },


    // pasta/arquivo apagado some dos tiles, como um app desinstalado. A pergunta ao disco é assíncrona (um disco de rede lento não trava
    // o menu): o resultado fica em cache por 1 minuto e o menu só é redesenhado se algo mudou.
    _pinnedPlace(uri) {
        const c = this._placeCache[uri];
        if (!c || (!c.pending && Date.now() - c.t > 60000)) this._placeProbe(uri);
        const now = this._placeCache[uri];   // se o disco respondeu na hora, já vale
        if (now && now.gone && uri.indexOf("file://") === 0) return null;
        return this._placeApp(uri);
    },


    _placeProbe(uri) {
        const old = this._placeCache[uri];
        this._placeCache[uri] = { gone: old ? old.gone : false, icon: old ? old.icon : null, key: old ? old.key : "", t: Date.now(), pending: true };
        let inCall = true;
        statAsync(Gio.File.new_for_uri(uri), "standard::icon", (info) => {
            if (this._dead) return;
            const gone = !info, icon = info ? info.get_icon() : null, key = gone ? "gone" : String(icon && icon.to_string ? icon.to_string() : "");
            const changed = !old ? (gone || !!icon) : (old.key !== key);
            this._placeCache[uri] = { gone: gone, icon: icon, key: key, t: Date.now(), pending: false };
            if (changed && !inCall) this._renderIfOpen();   // resposta imediata (dentro do desenho) não precisa de outro desenho
        });
        inCall = false;
    },


    _placeIcon(uri) {
        const c = this._placeCache[uri];
        return (c && c.icon) || themed("folder");
    },


    // "app" de mentira para uma pasta ou arquivo: assim ele funciona como tile, linha e pop-up como qualquer app
    _placeApp(uri, name, gicon) {
        let label = name || SPECIAL_URIS[uri];
        if (!label) {
            let t = uri.replace(/^file:\/\//, "");
            try { t = GLib.uri_unescape_string(t, null) || t; } catch (e) { /* mantém */ }
            label = GLib.path_get_basename(t) || uri;
        }
        const self = this;
        return {
            _isPlace: true,
            get_id: () => "uri:" + uri, get_name: () => label, get_icon: () => gicon || self._placeIcon(uri),
            get_description: () => uri, get_generic_name: () => "",
            launch: () => { self._openUri(uri); }, list_actions: () => [],
        };
    },


    _placeClick(uri, name, gicon) {   // esquerdo abre, meio fixa/desafixa, direito abre as opções
        const pa = this._placeApp(uri, name, gicon);
        return (button, src) => {
            if (button === 3) this._openContext(pa, src);
            else if (button === 2) this._togglePin(pa);
            else this._launch(pa);
        };
    },


    _togglePin(app) {
        const id = app.get_id();
        const p = (this.pinned || []).slice();
        const i = p.indexOf(id);
        if (i >= 0) {
            this._passGroupTitle(id, p);
            p.splice(i, 1);
            this._forgetSize(id);   // fixar de novo volta ao tamanho médio
        } else p.push(id);
        this.pinned = p;
        this._syncWidgetFlags();
        this._render();
    },


    // ---------- reordenar tiles arrastando (usa o arrastar-e-soltar do próprio Cinnamon) ----------
    _makeDraggable(btn, app) {
        const id = app.get_id();
        btn._delegate = {
            appId: id,
            getDragActorSource: () => btn,
            getDragActor: () => {
                const c = new Clutter.Clone({ source: btn });
                c.set_size(btn.get_width(), btn.get_height());
                c.set_opacity(210);
                return c;
            },
            handleDragOver: (source) => {
                if (!source || !source.appId || source.appId === id) {
                    this._setDropHover(null);
                    return DND.DragMotionResult.NO_DROP;
                }
                this._setDropHover(btn);
                return DND.DragMotionResult.MOVE_DROP;
            },
            acceptDrop: (source) => {
                this._setDropHover(null);
                if (!source || !source.appId) return false;
                this._moveTile(source.appId, id);
                return true;
            },
        };
        const d = DND.makeDraggable(btn);
        d.connect("drag-end", () => this._setDropHover(null));
    },


    _makeListDraggable(btn, app) {
        const id = app.get_id();
        btn._delegate = {
            appId: id,
            getDragActorSource: () => btn,
            getDragActor: () => {
                const c = new Clutter.Clone({ source: btn });
                c.set_size(btn.get_width(), btn.get_height());
                c.set_opacity(200);
                return c;
            },
        };
        DND.makeDraggable(btn);
    },


    _makeDropTarget(actor) {   // soltar um app da lista na área de tiles fixa o app
        actor._delegate = {
            handleDragOver: (source) => (source && source.appId && (this.pinned || []).indexOf(source.appId) < 0)
                ? DND.DragMotionResult.MOVE_DROP : DND.DragMotionResult.NO_DROP,
            acceptDrop: (source) => {
                if (!source || !source.appId) return false;
                this._pinApp(source.appId);
                return true;
            },
        };
    },


    _pinApp(id) {
        const p = (this.pinned || []).slice();
        if (p.indexOf(id) < 0) p.push(id);
        this.pinned = p;
        this._render();
    },


    _setDropHover(btn) {
        if (this._hoverTile === btn) return;
        if (this._hoverTile) { try { this._hoverTile.set_style(this._hoverTile._baseStyle); } catch (e) { /* já destruído */ } }
        this._hoverTile = btn;
        if (btn) btn.set_style(btn._baseStyle + " border: 2px solid rgba(255,255,255,0.95);");
    },


    _moveTile(srcId, dstId) {
        const p = (this.pinned || []).slice();
        const a = p.indexOf(srcId), b = p.indexOf(dstId);
        if (b < 0 || a === b) return;
        if (a >= 0) { this._passGroupTitle(srcId, p); if (a > b) this._takeGroupTitle(srcId, dstId); p.splice(a, 1); }
        p.splice(b, 0, srcId);   // o tile arrastado assume a posição do tile onde foi solto
        this.pinned = p;
        this._render();
    },


    // tamanho do tile: "m" médio, "w" largo, "l" grande (2x2, só aparece na tela cheia; nos outros estilos vale como largo)
    _tileSizeOf(id) { return (this.largeTiles || []).indexOf(id) >= 0 ? "l" : (this.wideTiles || []).indexOf(id) >= 0 ? "w" : "m"; },


    _forgetSize(id) {
        if ((this.wideTiles || []).indexOf(id) >= 0) this.wideTiles = this.wideTiles.filter(x => x !== id);
        if ((this.largeTiles || []).indexOf(id) >= 0) this.largeTiles = this.largeTiles.filter(x => x !== id);
    },


    _setTileSize(app, size) {
        const id = app.get_id();
        this._forgetSize(id);
        if (size === "w") this.wideTiles = (this.wideTiles || []).concat([id]);
        if (size === "l") this.largeTiles = (this.largeTiles || []).concat([id]);
        this._render();
    },


    _toggleWide(app) { this._setTileSize(app, this._tileSizeOf(app.get_id()) === "m" ? "w" : "m"); },


    _clickAction(app) {
        // 1 = abre, 2 = botão do meio / três dedos = fixa/desafixa, 3 = direito / dois dedos = pop-up
        return (button, src) => {
            if (button === 3) this._openContext(app, src);
            else if (button === 2) this._togglePin(app);
            else if (app._isWidget) this._widgetActivate(app, src);
            else this._launch(app);
        };
    },


    _renderTiles(m) {
        const hsl = this._hsl || this._themeHsl();
        const apps = this._pinnedApps(true);
        this._widgetsBegin();
        let row = null, used = 0;
        const place = (tile, units) => {
            if (!row || used + units > m.cols) { row = new St.BoxLayout(); this.view.add_actor(row); used = 0; }
            row.add_actor(tile);
            used += units;
        };
        const wide = (this.wideTiles || []).concat(this.largeTiles || []);   // o grande vale como largo fora da tela cheia
        apps.forEach((app, i) => {
            const gt = this._groupTitle(app.get_id());
            if (gt) { this._groupHeader(gt, app.get_id()); row = null; used = 0; }
            const w = wide.indexOf(app.get_id()) >= 0 && m.cols >= 2;
            place(this._tile(app.get_name(), app.get_icon(), this._tileColor(hsl, i, app.get_id()), m.tile, this._clickAction(app), w, app), w ? 2 : 1);
        });
        this._widgetsEnd();
        if (this.layoutMode !== "win10")
            place(this._tile(_("All apps"), themed("view-list-symbolic"),
                this._tileColor(hsl, apps.length), m.tile, () => this._setMode("all")), 1);

        if (apps.length < m.cols * 2) {
            const hint = new St.Label({
                text: this.layoutMode === "win10"
                    ? _("Tips: drag an app from the list over here to pin it; right-click (or two fingers) opens the options; drag the menu edge to resize.")
                    : _("Tips: middle-click (or three fingers) pins/unpins; right-click (or two fingers) opens the options; drag the menu edge to resize and drag the tiles to reorder."),
                style_class: "metro-hint",
            });
            hint.set_style("max-width:" + (m.cols * (m.tile + GAP)) + "px;");
            hint.clutter_text.line_wrap = true;
            this.view.add_actor(hint);
        }
    },


    _tile(label, gicon, color, size, onClick, wide, app) {
        const large = wide === "large", width = wide ? size * 2 + GAP : size, height = large ? width : size;   // grande: quadrado de 2x2
        const btn = new St.Button({
            style_class: "metro-tile", reactive: true, can_focus: true, track_hover: true,
            button_mask: St.ButtonMask.ONE | St.ButtonMask.TWO | St.ButtonMask.THREE,
        });
        btn._baseStyle = "width:" + width + "px; height:" + height + "px; background-color:" + color + ";" +
            (this.tileShape === "rounded" ? " border-radius:" + TILE_RADIUS + "px;" : "");
        btn.set_style(btn._baseStyle);
        if (app && app._isWidget) {   // widget: o conteúdo é próprio (relógio, notas, tarefas)
            const child = this._widgetBox(app, width, height, color, large);
            btn.set_child(child);
            if (child._onTile) child._onTile(btn);   // o clima troca o fundo do botão por um céu
            btn.connect("clicked", (b, button) => onClick(button, b));
            this._makeDraggable(btn, app);
            return btn;
        }
        const box = new St.BoxLayout({ vertical: true, style_class: "metro-tile-box" });
        box.add_actor(this._decor(new St.Icon({
            gicon: gicon || themed("application-x-executable"),
            icon_size: Math.round(height * 0.42), x_expand: true, y_expand: true,
            x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER,
        })));
        const lbl = new St.Label({ text: label, style_class: "metro-tile-label" });
        lbl.set_style("max-width:" + (width - 20) + "px;" + (isLight(color) ? " color: #111111;" : ""));
        lbl.clutter_text.line_wrap = true;
        lbl.clutter_text.line_wrap_mode = Pango.WrapMode.WORD_CHAR;
        box.add_actor(lbl);
        btn.set_child(box);
        btn.connect("clicked", (b, button) => onClick(button, b));
        if (app) this._makeDraggable(btn, app);
        return btn;
    },


    // ---------- apps mais usados (a contagem fica só no seu computador, nas configurações do applet) ----------
    _bump(id) {
        try {
            const u = Object.assign({}, this.usage || {});
            const e = u[id] || [0, 0];
            u[id] = [e[0] + 1, Math.floor(Date.now() / 1000)];
            const keys = Object.keys(u);
            if (keys.length > 150) keys.sort((a, b) => u[b][0] - u[a][0]).slice(120).forEach(k => { delete u[k]; });
            this.usage = u;
        } catch (e) { global.logError(e); }
    },


    _frequentApps(n, excludePinned) {   // só entram apps abertos pelo menos 2 vezes
        const u = this.usage || {}, pinned = excludePinned ? (this.pinned || []) : [];
        return Object.keys(u).filter(id => u[id][0] >= 2 && pinned.indexOf(id) < 0)
            .sort((a, b) => (u[b][0] - u[a][0]) || (u[b][1] - u[a][1]))
            .map(id => Gio.DesktopAppInfo.new(id)).filter(a => a).slice(0, n);
    },


    _renderFrequent(excludePinned, sepBefore) {   // devolve quantos apps mostrou
        if (this.showFrequent === false) return 0;
        const apps = this._frequentApps(5, excludePinned);
        if (!apps.length) return 0;
        if (sepBefore) this._csep(this._target);
        this._target.add_actor(new St.Label({ text: _("Most used"), style_class: "metro-section" }));
        apps.forEach(a => this._appRow(a, true));
        return apps.length;
    },
};
