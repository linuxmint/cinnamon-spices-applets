// Widgets: tiles "vivos" (relógio e calendário, notas, tarefas). Cada widget é um tile especial com id "widget:<tipo>",
// guardado na mesma lista de fixados: assim ele reordena, muda de cor, entra em grupos e fica largo como qualquer tile.
// Parte do Metro Menu (Cinnamon). Módulo carregado por applet.js via imports.ui.appletManager.applets.
const Mainloop = imports.mainloop;
const { St, Pango } = imports.gi;
const AppletDir = imports.ui.appletManager.applets["metro-menu@marcos"];
const { _, fmt } = AppletDir.i18n;
const { WIDGETS } = AppletDir.constants;
const { isLight, themed, timeText, dateLong, dateShort, WEEKDAYS_NARROW } = AppletDir.util;

// semanas do mês (domingo primeiro); 0 = dia vazio
var monthWeeks = (d) => {
    const first = new Date(d.getFullYear(), d.getMonth(), 1).getDay(), n = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate(), weeks = [];
    let w = new Array(first).fill(0);
    for (let day = 1; day <= n; day++) { w.push(day); if (w.length === 7) { weeks.push(w); w = []; } }
    if (w.length) { while (w.length < 7) w.push(0); weeks.push(w); }
    return weeks;
};

function _cut(s, n) { return s.length > n ? s.slice(0, n - 1).trimEnd() + "…" : s; }

var WidgetsMixin = {

    _widgetApp(type) {   // "app" de mentira: assim o widget passa por tile, ordem, cor e menu como qualquer app
        const W = WIDGETS[type];
        if (!W) return null;
        const self = this;
        return {
            _isWidget: true, _widgetType: type,
            get_id: () => "widget:" + type, get_name: () => W.name, get_icon: () => themed(W.icon),
            get_description: () => W.name, get_generic_name: () => "", list_actions: () => [],
            launch: () => { self._widgetActivate({ _widgetType: type }, null); },
        };
    },


    // ligar/desligar pelas configurações: o widget entra no começo dos tiles (largo) ou sai deles
    _setWidget(type, on) {
        const id = "widget:" + type;
        const p = (this.pinned || []).slice(), i = p.indexOf(id);
        if (on === (i >= 0)) return;
        const w = (this.wideTiles || []).filter(x => x !== id);
        if ((this.largeTiles || []).indexOf(id) >= 0) this.largeTiles = this.largeTiles.filter(x => x !== id);
        if (on) { p.unshift(id); w.push(id); } else { this._passGroupTitle(id, p); p.splice(i, 1); }
        this.pinned = p;
        this.wideTiles = w;
        this._renderIfOpen();
    },


    // o que está nos tiles manda: se o widget foi removido pelo menu do tile, o interruptor desliga
    _syncWidgetFlags() {
        Object.keys(WIDGETS).forEach(type => {
            const on = (this.pinned || []).indexOf("widget:" + type) >= 0, f = WIDGETS[type].flag;
            if (!!this[f] !== on) this[f] = on;
        });
    },


    _widgetActivate(app, src) {
        const t = app._widgetType;
        if (t === "clock") this._openCalendar(src, 0);
        else if (t === "notes") this._openNotes();
        else if (t === "tasks") this._openTasks();
        else if (t === "weather") this._openWeather();
        else if (t === "music") this._musicRaise();
        else if (t === "photos") this._photosOpen();
    },


    // ---------- conteúdo dos tiles ----------
    _widgetsBegin() { this._clockUpdaters = []; this._weatherSlots = []; this._fxScenes = []; this._musicSlots = []; this._photosSlots = []; },


    _widgetsEnd() {   // relógio e animações só andam com o menu aberto e se houver algo para animar nos tiles
        if ((this._clockUpdaters || []).length) this._startClock(); else this._stopClock();
        if ((this._fxScenes || []).length && this.weatherAnimate !== false) this._startFx(); else this._stopFx();
        if ((this._musicSlots || []).length) this._startMusic(); else this._stopMusic();
        if ((this._photosSlots || []).length) this._startPhotos(); else this._stopPhotos();
    },


    _startClock() {
        if (this._clockTimer) return;
        this._clockTimer = Mainloop.timeout_add(15000, () => {
            (this._clockUpdaters || []).forEach(f => { try { f(); } catch (e) { /* tile já destruído */ } });
            return true;
        });
    },


    _stopClock() {
        if (this._clockTimer) { try { Mainloop.source_remove(this._clockTimer); } catch (e) { /* ignora */ } }
        this._clockTimer = 0;
    },


    _widgetBox(app, width, size, color, large) {   // size é a altura; large = tile 2x2
        if (app._widgetType === "photos") { this._photosSide = Math.max(width, size); return this._photosWidget(app, width, size, color); }
        if (app._widgetType === "music") return this._musicWidget(app, width, size, color, large);
        if (app._widgetType === "weather") return this._weatherWidget(app, width, size, color, large);
        const wide = !!large || width > size, fg = isLight(color) ? " color: #111111;" : "";
        const box = new St.BoxLayout({ vertical: true, style_class: "metro-tile-box" });
        const lab = (text, css) => {
            const l = new St.Label({ text: text, style: "max-width:" + (width - 20) + "px;" + (css || "") + fg });
            box.add_actor(l);
            return l;
        };
        const px = (k) => Math.round(size * k) + "px";
        const t = app._widgetType;
        if (t === "clock") {
            const time = lab("", "font-size:" + px(large ? 0.13 : 0.3) + "; font-weight: bold;");
            const date = lab("", "font-size:" + px(large ? 0.065 : 0.11) + ";");
            let strip = null, grid = null;
            const cw = Math.floor((width - 28) / 7), cellCss = "width:" + cw + "px; text-align: center; font-size:" + px(0.055) + ";" + fg;
            if (large) {   // tile grande: o mês inteiro (iniciais dos dias + até 6 semanas)
                grid = new St.BoxLayout({ vertical: true, style: "padding-top: 6px;" });
                grid._rows = [];
                for (let k = 0; k < 7; k++) {
                    const r = new St.BoxLayout(), cells = [];
                    for (let i = 0; i < 7; i++) { const c = new St.Label({ text: "", style: cellCss }); r.add_actor(c); cells.push(c); }
                    grid.add_actor(r);
                    grid._rows.push(cells);
                }
                box.add_actor(grid);
            } else if (wide) {
                strip = new St.BoxLayout({ style: "spacing: 2px; padding-top: 6px;" });
                for (let i = 0; i < 7; i++) strip.add_actor(new St.Label({ text: "", style: "width:" + Math.floor((width - 28) / 7) + "px; text-align: center; font-size:" + px(0.1) + ";" + fg }));
                box.add_actor(strip);
            }
            const upd = () => {
                const now = new Date();
                time.set_text(timeText(now));
                date.set_text(_cut(wide ? dateLong(now) : dateShort(now), wide ? 40 : 16));
                if (grid) {
                    const weeks = monthWeeks(now), hi = " font-weight: bold; background-color: " + (isLight(color) ? "rgba(0,0,0,0.2)" : "rgba(255,255,255,0.3)") + ";";
                    grid._rows[0].forEach((c, i) => c.set_text(WEEKDAYS_NARROW[i]));
                    for (let r = 1; r < 7; r++) grid._rows[r].forEach((c, i) => {
                        const day = weeks[r - 1] ? weeks[r - 1][i] : 0;
                        c.set_text(day ? String(day) : "");
                        c.set_style(cellCss + (day === now.getDate() ? hi : ""));
                    });
                    return;
                }
                if (!strip) return;
                const kids = strip.get_children();
                for (let i = 0; i < 7; i++) {   // a semana atual, começando no domingo; hoje fica em destaque
                    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - now.getDay() + i);
                    kids[i].set_text(String(d.getDate()));
                    kids[i].set_style("width:" + Math.floor((width - 28) / 7) + "px; text-align: center; font-size:" + px(0.1) + ";" + fg +
                        (i === now.getDay() ? " font-weight: bold; background-color: " + (isLight(color) ? "rgba(0,0,0,0.2)" : "rgba(255,255,255,0.3)") + ";" : ""));
                }
            };
            upd();
            this._clockUpdaters.push(upd);
        } else if (t === "notes") {
            lab(_("Notes"), "font-size:" + px(0.1) + "; font-weight: bold;");
            const text = (this.widgetNotesText || "").trim();
            const lines = text.split("\n").map(s => s.trim()).filter(s => s).slice(0, large ? 10 : wide ? 5 : 4);
            const body = lab(text ? _cut(lines.join("\n"), large ? 360 : wide ? 120 : 60) : _("Tap to write"), "font-size:" + px(0.1) + ";" + (text ? "" : " font-style: italic;"));
            body.clutter_text.line_wrap = true;
            body.clutter_text.line_wrap_mode = Pango.WrapMode.WORD_CHAR;
        } else if (t === "tasks") {
            const all = this.widgetTasksList || [], open = all.filter(k => !k.d);
            lab(open.length ? fmt(_("Tasks · %d"), open.length) : _("Tasks"), "font-size:" + px(0.1) + "; font-weight: bold;");
            if (!open.length) lab(all.length ? _("All done!") : _("Tap to add"), "font-size:" + px(0.1) + "; font-style: italic;");
            open.slice(0, large ? 9 : wide ? 4 : 3).forEach(k => lab("☐ " + _cut(k.t, large ? 40 : wide ? 34 : 15), "font-size:" + px(0.1) + ";"));
        }
        return box;
    },
};
