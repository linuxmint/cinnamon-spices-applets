// Abertura do menu: só o que precisa ser refeito a cada vez, o resto guardado em cache; e o diagnóstico de tempos.
// Parte do Metro Menu (Cinnamon). Módulo carregado por applet.js via imports.ui.appletManager.applets.
const Mainloop = imports.mainloop;
const ByteArray = imports.byteArray;
const { Gio, GLib, St } = imports.gi;
const AppletDir = imports.ui.appletManager.applets["metro-menu@marcos"];
const { timeText } = AppletDir.util;

var PerfMixin = {

    // ---------- o que muda o cache ----------
    _watchSystem() {
        try {
            this._appMon = Gio.AppInfoMonitor.get();   // apps instalados/removidos: a lista é refeita só nesse caso
            this._appMonId = this._appMon.connect("changed", () => { this._appsCache = null; });
        } catch (e) { global.logError(e); }
        try {
            this._themeCtx = St.ThemeContext.get_for_stage(global.stage);   // tema trocado: cores e transparência são lidas de novo
            this._themeCtxId = this._themeCtx.connect("changed", () => { this._themeDirty = true; this._hsl = null; });
        } catch (e) { global.logError(e); }
    },


    _unwatchSystem() {
        try { if (this._appMonId) this._appMon.disconnect(this._appMonId); } catch (e) { /* ignora */ }
        try { if (this._themeCtxId) this._themeCtx.disconnect(this._themeCtxId); } catch (e) { /* ignora */ }
    },


    // ---------- abrir e fechar ----------
    _onOpen() {
        const t0 = this._pt();
        const dirty = this._themeDirty;
        this._themeDirty = false;
        if (dirty) this._accKey = null;
        this._perfRec = t0 ? { when: new Date(), t0: t0, last: t0, parts: [], renders0: this._renderCount | 0 } : null;
        this.baseMode = "tiles";
        if (dirty || this._trKey !== (Number(this.menuOpacity) || 100) + "|" + this.layoutMode) this._applyTransparency();
        this._pl("transparency");
        if (!this._hsl) this._hsl = this._themeHsl();
        this._pl("theme");
        this._refreshFace();
        this._pl("photo");
        this._styleAccents();
        this._pl("accents");
        this._setSearchText("");
        this._searchFiles("");
        this._render();
        this._pl("draw");
        if (this._isOwn()) this._placeOwnSoon();
        this._applyAvatarMode();
        global.stage.set_key_focus(this.search);
        this._pl("finish");
        // o que não precisa atrasar o menu fica para depois de ele aparecer
        if (this._afterOpen) Mainloop.source_remove(this._afterOpen);
        this._afterOpen = Mainloop.timeout_add(600, () => { this._afterOpen = 0; this._weatherMaybeRefresh(); this._loadFace(); return false; });
        if (t0) {
            const rec = this._perfRec;
            Mainloop.idle_add(() => { this._perfFlush(rec, "first frame"); return false; });   // roda depois que o menu foi pintado
        }
    },


    _onClose() {
        this.avatar.hide(); this._showEdges(null); this._closeContext(); this._stopClock(); this._stopFx(); this._stopMusic(); this._stopPhotos();
        if (this._afterOpen) { Mainloop.source_remove(this._afterOpen); this._afterOpen = 0; }
    },


    // ---------- diagnóstico (opcional): grava quanto cada etapa da abertura levou ----------
    _pt() { return this.perfLog ? GLib.get_monotonic_time() : 0; },


    _pl(label) {
        const r = this._perfRec;
        if (!r) return;
        const n = GLib.get_monotonic_time();
        r.parts.push(label + " " + ((n - r.last) / 1000).toFixed(1));
        r.last = n;
    },


    _perfNote(text) { if (this._perfRec) this._perfRec.parts.push(text); },


    _perfFlush(rec, label) {
        if (this._dead) return;
        try {
            const ms = (GLib.get_monotonic_time() - rec.t0) / 1000;
            this._perfLines = (this._perfLines || []).concat([
                timeText(rec.when) + "  until the " + label + ": " + ms.toFixed(0) + " ms  |  " + rec.parts.join(", ") + "  |  draws: " + ((this._renderCount | 0) - rec.renders0),
            ]).slice(-30);
            const dir = GLib.build_filenamev([GLib.get_user_cache_dir(), "metro-menu"]);
            GLib.mkdir_with_parents(dir, 0o755);
            const text = "Metro Menu: opening times (in milliseconds; the steps are the ones inside the applet)\n" + this._perfLines.join("\n") + "\n";
            Gio.File.new_for_path(dir + "/tempos.txt").replace_contents_bytes_async(new GLib.Bytes(ByteArray.fromString(text)), null, false, Gio.FileCreateFlags.NONE, null, (f, res) => {
                try { f.replace_contents_finish(res); } catch (e) { global.logError(e); }
            });
        } catch (e) { global.logError(e); }
    },
};
