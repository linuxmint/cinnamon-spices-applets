// Estilos clássicos (1 coluna, 2 colunas e Windows 7).
// Parte do Metro Menu (Cinnamon). Módulo carregado por applet.js via imports.ui.appletManager.applets.
const Main = imports.ui.main;
const Mainloop = imports.mainloop;
const Cairo = imports.cairo;
const { St, Gio, GLib, Clutter, Pango } = imports.gi;
const AppletDir = imports.ui.appletManager.applets["metro-menu@marcos"];
const { _, fmt } = AppletDir.i18n;
const { MIN_W, MIN_H, CLASSIC_H, CLASSIC1_H, FLY_W, CLASSIC_LEFT_W, CLASSIC_RIGHT_W, BANNER_W, CLASSIC_STYLES } = AppletDir.constants;
const { isLight, clamp, themed } = AppletDir.util;

var ClassicMixin = {

    _isClassic() { return CLASSIC_STYLES.indexOf(this.layoutMode) >= 0; },


    _buildClassic() {
        this.classicLayer = new St.Widget();
        this.classicBox = new St.BoxLayout({ style_class: "metro-classic" });
        this.cBanner = new St.DrawingArea({ style_class: "metro-banner", reactive: false });
        this.cBanner.connect("repaint", (area) => this._paintBanner(area));

        this.cLeft = new St.BoxLayout({ vertical: true });
        this.cLeftScroll = new St.ScrollView({
            hscrollbar_policy: St.PolicyType.NEVER, vscrollbar_policy: St.PolicyType.AUTOMATIC,
        });
        this.cLeftScroll.set_mouse_scrolling(true);
        this.cList = new St.BoxLayout({ vertical: true });
        this.cLeftScroll.add_actor(this.cList);
        this.cSearchHolder = new St.BoxLayout({ style_class: "metro-bottom" });
        this.cLeft.add_actor(this.cLeftScroll);
        this.cLeft.add_actor(this.cSearchHolder);

        this.cRight = new St.BoxLayout({ vertical: true });
        this.cRightHead = new St.BoxLayout({ style_class: "metro-chead" });
        this.cAvatarIcon = new St.Icon({ gicon: themed("avatar-default"), icon_size: 64 });
        this.cAvatar = new St.Bin({ style_class: "metro-cavatar" });
        this.cAvatar.set_child(this.cAvatarIcon);
        this.cName = new St.Label({ style_class: "metro-cname", text: "", y_align: Clutter.ActorAlign.CENTER });
        this.cName.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        this.cRightHead.add_actor(this.cAvatar);
        this.cRightHead.add_actor(this.cName);
        this.cRightScroll = new St.ScrollView({
            hscrollbar_policy: St.PolicyType.NEVER, vscrollbar_policy: St.PolicyType.AUTOMATIC,
        });
        this.cRightScroll.set_mouse_scrolling(true);
        this.cRightList = new St.BoxLayout({ vertical: true });
        this.cRightScroll.add_actor(this.cRightList);
        this.cPower = new St.BoxLayout({ style_class: "metro-cpower" });
        this.cRight.add_actor(this.cRightHead);
        this.cRight.add_actor(this.cRightScroll);
        this.cRight.add_actor(this.cPower);

        this.cFly = new St.BoxLayout({ vertical: true, style_class: "metro-cfly" });
        this.cFlyScroll = new St.ScrollView({ hscrollbar_policy: St.PolicyType.NEVER, vscrollbar_policy: St.PolicyType.AUTOMATIC });
        this.cFlyScroll.set_mouse_scrolling(true);
        this.cFlyList = new St.BoxLayout({ vertical: true });
        this.cFlyScroll.add_actor(this.cFlyList);
        this.cFly.add_actor(this.cFlyScroll);
        this.cFly.hide();

        this.classicBox.add_actor(this.cBanner);
        this.classicBox.add_actor(this.cLeft);
        this.classicBox.add_actor(this.cFly);
        this.classicBox.add_actor(this.cRight);
        this.classicLayer.add_actor(this.classicBox);
        this.classicLayer.hide();
        this.outer.add_actor(this.classicLayer);
    },


    _paintBanner(area) {   // texto vertical da faixa lateral (clássico de 1 coluna)
        try {
            const cr = area.get_context();
            const [w, h] = area.get_surface_size();
            const light = (this._accTxt || "#ffffff") !== "#ffffff";
            cr.setSourceRGBA(light ? 0.07 : 1, light ? 0.07 : 1, light ? 0.07 : 1, 1);
            cr.selectFontFace("Sans", Cairo.FontSlant.NORMAL, Cairo.FontWeight.BOLD);
            cr.setFontSize(15);
            cr.translate(w / 2 + 5, h - 16);
            cr.rotate(-Math.PI / 2);
            cr.moveTo(0, 0);
            cr.showText(fmt(_("Start menu  ·  %s"), GLib.get_host_name()));
            cr.$dispose();
        } catch (e) { global.logError(e); }
    },


    _syncLayout() {   // mostra a estrutura certa e leva a pesquisa para o lugar dela
        const fam = this._isFull() ? "full" : this._isEleven() ? "eleven" : this._isClassic() ? "classic" : "metro";
        [[this.box, "metro"], [this.classicLayer, "classic"], [this.fsLayer, "full"], [this.w11Layer, "eleven"]].forEach(([a, f]) => { if (a) { if (f === fam) a.show(); else a.hide(); } });
        const holder = ({ classic: this.cSearchHolder, full: this.fsSearchHolder, eleven: this.w11SearchHolder })[fam] || this.bottom;
        try {   // o quadro do menu perde borda e margens nos modos de tela cheia e Windows 11
            ["metro-full-menu", "metro-w11-menu"].forEach(c => this.menu.actor.remove_style_class_name(c));
            if (fam === "full") this.menu.actor.add_style_class_name("metro-full-menu");
            if (fam === "eleven") this.menu.actor.add_style_class_name("metro-w11-menu");
        } catch (e) { /* tema sem essa classe */ }
        const p = this.search.get_parent();
        if (p !== holder) { if (p) p.remove_actor(this.search); holder.add_actor(this.search); }

    },


    _flyEnabled() {   // lista ao lado (como submenu) só se houver espaço: tela larga e menu não estreito
        const mon = Main.layoutManager.primaryMonitor;
        return this.layoutMode === "classic1" && mon.width >= 1000 && !((this.viewWidth || 0) > 0 && this.viewWidth < 360);
    },


    _classicMetrics() {
        const mon = Main.layoutManager.primaryMonitor;
        const kind = this.layoutMode;
        const rightW = kind === "classic1" ? 0 : CLASSIC_RIGHT_W;
        const bannerW = kind === "classic1" ? BANNER_W : 0;
        let leftW = kind === "classic1" ? 330 : CLASSIC_LEFT_W;
        const w = this._dragW || this.viewWidth || 0;
        if (w) leftW = Math.max(240, clamp(w, MIN_W, mon.width - 80) - rightW - bannerW);
        const h = clamp(this._dragH || this.viewHeight || (kind === "classic1" ? CLASSIC1_H : CLASSIC_H), MIN_H, this._maxH());
        const flyW = (this._flyEnabled() && this._mode() !== "tiles") ? FLY_W : 0;
        return { leftW: leftW, rightW: rightW, bannerW: bannerW, flyW: flyW, h: h };
    },


    _sizeRef() {   // tamanho atual, para o redimensionar pelas bordas
        if (this._isClassic()) { const m = this._classicMetrics(); return { w: m.leftW + m.rightW + m.bannerW, h: m.h }; }
        return { w: this.scroll.get_width(), h: this.scroll.get_height() };
    },


    _sizeClassic() {
        const m = this._classicMetrics();
        this._leftW = m.leftW;
        this._rightW = m.rightW;
        const acc = this._accentColor();
        this._acc = acc;
        this._accTxt = isLight(acc) ? "#111111" : "#ffffff";
        this.cBanner.set_style("width:" + m.bannerW + "px; background-color:" + acc + ";");
        if (m.bannerW) this.cBanner.show(); else this.cBanner.hide();
        this.cLeft.set_style("width:" + m.leftW + "px;");
        this.cLeftScroll.set_style("width:" + m.leftW + "px; height:" + (m.h - 66) + "px;");
        if (m.rightW) {
            this.cRight.show();
            this.cRight.set_style("width:" + m.rightW + "px; height:" + m.h + "px; background-color:" + acc + ";");
            this.cRightScroll.set_style("height:" + Math.max(80, m.h - 200) + "px;");
        } else this.cRight.hide();
        if (m.flyW) {
            this.cFly.show();
            this.cFly.set_style("width:" + m.flyW + "px; height:" + m.h + "px;");
            this.cFlyScroll.set_style("height:" + Math.max(80, m.h - 8) + "px;");
        } else this.cFly.hide();
        return m;
    },


    _crow(gicon, label, opts, cb) {   // linha do estilo clássico: ícone (ou quadrado colorido) + nome + seta
        const btn = new St.Button({
            style_class: "metro-crow", reactive: true, can_focus: true, track_hover: true, x_align: St.Align.START,
            button_mask: St.ButtonMask.ONE | St.ButtonMask.TWO | St.ButtonMask.THREE,
        });
        const row = new St.BoxLayout();
        let icon;
        if (opts.sq) {
            icon = new St.Bin({ style: "width:32px; height:32px; background-color:" + opts.sq + ";" });
            icon.set_child(new St.Icon(Object.assign({ icon_type: St.IconType.SYMBOLIC, icon_size: 18, style: "color: #ffffff;" },
                opts.iconGicon ? { gicon: opts.iconGicon } : { icon_name: opts.iconName })));
        } else icon = this._decor(new St.Icon({ gicon: gicon || themed("application-x-executable"), icon_size: opts.size || 32 }));
        row.add_actor(icon);
        const lbl = new St.Label({ text: label, style_class: "metro-crow-label", y_align: Clutter.ActorAlign.CENTER, x_expand: true });
        lbl.set_style("min-width:" + Math.max(80, (this._leftW || 330) - 24 - 20 - 32 - 14 - (opts.arrow ? 26 : 0)) + "px;");
        row.add_actor(lbl);
        if (opts.arrow) row.add_actor(new St.Icon({ icon_name: "go-next-symbolic", icon_type: St.IconType.SYMBOLIC, icon_size: 18, y_align: Clutter.ActorAlign.CENTER, style_class: "metro-crow-arrow" }));
        btn.set_child(row);
        const acc = this._acc, txt = this._accTxt;
        const hot = "background-color:" + acc + "; color:" + txt + ";";
        const base = opts.active ? hot : (opts.soft ? "background-color: rgba(128,128,128,0.18);" : "");
        btn.set_style(base);
        btn.connect("notify::hover", () => {
            try { btn.set_style(btn.hover ? hot : base); } catch (e) { /* já destruído */ }
        });
        btn.connect("clicked", (b, button) => cb(button, b));
        return btn;
    },


    _csep(into, style) {
        into.add_actor(new St.Widget({ style: style || "height: 1px; margin: 8px 14px; background-color: rgba(128,128,128,0.35);" }));
    },


    _classicBack() {   // _("Back") sempre no topo da lista (a lista pode ser longa)
        this.cList.add_actor(this._crow(null, _("Back"), { sq: this._acc, iconName: "go-previous-symbolic" }, () => this._setMode(this.baseMode)));
        this._csep(this.cList);
    },


    _renderClassic(mode) {
        const m = this._sizeClassic();
        const kind = this.layoutMode;
        const hsl = this._hsl || this._themeHsl();
        const fly = kind === "classic1" && this._flyEnabled();
        this._target = fly ? this.cFlyList : this.cList;   // listas vão para a coluna ao lado, se ela existir
        this.cList.destroy_all_children();
        this.cFlyList.destroy_all_children();
        this.cRightList.destroy_all_children();
        this.cPower.destroy_all_children();
        this._firstResult = null;
        const q = this.search.get_text().trim().toLowerCase();
        const back = () => { if (!fly) this._classicBack(); };
        let listed = true;

        if (mode === "search") {
            const res = this._searchApps(q);
            this._firstResult = res[0] || null;
            this._renderCalc(q);
            res.slice(0, 60).forEach(a => this._appRow(a, true));
            this._renderFound();
        } else if (mode === "all") {
            back();
            this._apps().slice(0, 400).forEach(a => this._appRow(a, true));
        } else if (mode === "recent") {
            back();
            this._renderRecent();
        } else if (mode === "places") {
            back();
            this._placesList().forEach(p => this._target.add_actor(
                this._row(typeof p.icon === "string" ? themed(p.icon) : p.icon, p.name, "", this._placeClick(p.uri, p.name, typeof p.icon === "string" ? themed(p.icon) : p.icon), false)));
        } else if (mode === "frequent") {
            back();
            const fr = this._frequentApps(10, false);
            fr.forEach(a => this._appRow(a, true));
            if (!fr.length) this._target.add_actor(new St.Label({ text: _("No frequent apps yet: they show up after being opened twice."), style_class: "metro-hint" }));
        } else if (mode === "pinned") {
            back();
            this._pinnedApps().forEach(a => this._appRow(a, true));
        } else listed = false;

        if (kind === "classic1") { if (!listed || fly) this._classicMain1(hsl, mode); }
        else if (!listed) this._classicHome(kind);
        if (m.rightW) this._classicRight(kind);
    },


    _classicMain1(hsl, activeMode) {   // clássico de 1 coluna: itens do sistema; as listas abrem ao lado (ou no lugar, com _("Back"))
        const user = GLib.get_user_name();
        const C = (i) => this._tileColor(hsl, i);
        const fly = this._flyEnabled();
        const items = [
            [_("Programs"), "view-list-symbolic", true, () => this._setMode("all"), null, "all"],
            ...(this.showFrequent !== false ? [[_("Most used"), "view-sort-descending-symbolic", true, () => this._setMode("frequent"), null, "frequent"]] : []),
            [_("Pinned"), "starred-symbolic", true, () => this._setMode("pinned"), null, "pinned"],
            [_("Recent"), "document-open-recent-symbolic", true, () => this._setMode("recent"), null, "recent"],
            [_("Places"), "folder-symbolic", true, () => this._setMode("places"), null, "places"],
            [_("Settings"), "preferences-system-symbolic", false, () => this._run("cinnamon-settings")],
            [_("Menu layouts"), null, false, () => this._openPicker(), this._shirtIcon()],
            [_("Run…"), "system-run-symbolic", false, () => this._runDialog()],
            null,
            [fmt(_("Log out (%s)"), user), "system-log-out-symbolic", false, () => this._run("cinnamon-session-quit --logout")],
            [_("Shut down…"), "system-shutdown-symbolic", true, (button, b) => this._openPowerMenu(b)],
        ];
        let i = 0;
        items.forEach(it => {
            if (!it) { this._csep(this.cList); return; }
            this.cList.add_actor(this._crow(null, it[0], { sq: C(i++), iconName: it[1], iconGicon: it[4], arrow: it[2], active: !!(fly && it[5] && it[5] === activeMode) }, it[3]));
        });
    },


    _classicHome() {   // 2 colunas e Windows 7 são o mesmo menu: apps fixados + _("All programs")
        const apps = this._pinnedApps();
        apps.forEach(a => this._appRow(a, true));
        this._renderFrequent(true, true);
        if (!apps.length)
            this.cList.add_actor(new St.Label({ text: _("No pinned apps yet. Open \"All programs\" and use the middle button (or three fingers) to pin."), style_class: "metro-hint" }));
        this._csep(this.cList);
        this.cList.add_actor(this._crow(null, _("All programs"), { sq: this._acc, iconName: "view-list-symbolic", arrow: true, soft: true }, () => this._setMode("all")));
    },


    _classicRight(kind) {   // coluna da direita na cor de destaque: locais e configurações do sistema
        const acc = this._acc, txt = this._accTxt;
        const D = GLib.UserDirectory, home = GLib.get_home_dir();
        const dir = (d) => { const p = GLib.get_user_special_dir(d); return Gio.File.new_for_path((p && p !== home) ? p : home).get_uri(); };
        const sepStyle = "height: 1px; margin: 6px 22px; background-color: " + (txt === "#ffffff" ? "rgba(255,255,255,0.35)" : "rgba(0,0,0,0.3)") + ";";
        // a única diferença entre os dois estilos: onde fica a foto do perfil
        if (kind === "classic2") this.cAvatar.show(); else this.cAvatar.hide();
        this.cName.set_text(this._displayName());
        this.cName.set_style("color:" + txt + ";");
        this.cRightHead.set_style(kind === "win7" ? "padding-top: 44px;" : "");

        const rrow = (label, arrow, cb) => {
            const b = new St.Button({
                style_class: "metro-crow-right", reactive: true, can_focus: true, track_hover: true, x_align: St.Align.START,
                button_mask: St.ButtonMask.ONE | St.ButtonMask.TWO | St.ButtonMask.THREE,
            });
            const r = new St.BoxLayout();
            const rl = new St.Label({ text: label, x_expand: true, y_align: Clutter.ActorAlign.CENTER, style: "color:" + txt + "; min-width:" + Math.max(80, (this._rightW || 250) - 44 - 20 - (arrow ? 22 : 0)) + "px;" });
            r.add_actor(rl);
            if (arrow) r.add_actor(new St.Icon({ icon_name: "go-next-symbolic", icon_type: St.IconType.SYMBOLIC, icon_size: 18, y_align: Clutter.ActorAlign.CENTER, style: "color:" + txt + ";" }));
            b.set_child(r);
            b.connect("notify::hover", () => { try { b.set_style(b.hover ? "background-color: rgba(0,0,0,0.18);" : ""); } catch (e) { /* já destruído */ } });
            b.connect("clicked", (x, button) => { if (!button || button === 1) cb(x); });
            this.cRightList.add_actor(b);
        };
        const sep = () => this._csep(this.cRightList, sepStyle);
        const open = (u) => () => this._openUri(u);
        rrow(_("Documents"), false, open(dir(D.DIRECTORY_DOCUMENTS)));
        rrow(_("Pictures"), false, open(dir(D.DIRECTORY_PICTURES)));
        rrow(_("Music"), false, open(dir(D.DIRECTORY_MUSIC)));
        rrow("Downloads", false, open(dir(D.DIRECTORY_DOWNLOAD)));
        sep();
        rrow(_("This computer"), false, open("computer:///"));
        rrow(_("Recent items"), true, () => this._setMode("recent"));
        sep();
        rrow(_("Settings"), false, () => this._run("cinnamon-settings"));
        rrow(_("Default applications"), false, () => this._openSettings("default", "preferred"));
        rrow(_("Menu layouts"), false, () => this._openPicker());
        if (this._hasPrinters) rrow(_("Printers"), false, () => this._run("system-config-printer"));
        sep();
        rrow(_("Run…"), false, () => this._runDialog());

        const dark = this._darken(acc);
        const pbtn = (label, arrowOnly, cb) => {
            const b = new St.Button({ style_class: "metro-crow-right", reactive: true, can_focus: true, track_hover: true, x_align: St.Align.START });
            b.set_style("background-color:" + dark + ";" + (arrowOnly ? " width: 44px;" : ""));
            if (arrowOnly) b.set_child(new St.Icon({ icon_name: "go-next-symbolic", icon_type: St.IconType.SYMBOLIC, icon_size: 18, style: "color:" + txt + ";" }));
            else b.set_child(new St.Label({ text: label, x_expand: true, style: "color:" + txt + "; font-weight: bold;" }));
            b.connect("clicked", (x) => cb(x));
            this.cPower.add_actor(b);
        };
        pbtn(_("Shut down"), false, () => this._run("cinnamon-session-quit --power-off"));
        pbtn("▸", true, (b) => this._openPowerMenu(b));
    },


    _runDialog() {   // caixa _("Run") do Cinnamon (a mesma do Alt+F2: comandos, "r" reinicia, "lg" abre o Looking Glass)
        this.menu.close();
        let tries = 0;
        const open = () => {
            tries++;
            let ok = false;
            try {
                let dlg = (typeof Main.getRunDialog === "function") ? Main.getRunDialog() : Main.runDialog;
                if (!dlg) dlg = new imports.ui.runDialog.RunDialog();
                ok = dlg.open() !== false;
            } catch (e) { global.logError(e); }
            if (!ok && tries < 3) Mainloop.timeout_add(250, () => { open(); return false; });
            return false;
        };
        Mainloop.timeout_add(250, open);
    },
};
