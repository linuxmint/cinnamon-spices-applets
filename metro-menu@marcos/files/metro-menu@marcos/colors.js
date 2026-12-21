// Cores dos tiles, paleta e realce.
// Parte do Metro Menu (Cinnamon). Módulo carregado por applet.js via imports.ui.appletManager.applets.
const { St, Clutter } = imports.gi;
const AppletDir = imports.ui.appletManager.applets["metro-menu@marcos"];
const { _ } = AppletDir.i18n;
const { FALLBACK_RGB, HUE_OFFSETS, PALETTE } = AppletDir.constants;
const { rgb2hsl, hsl2rgb, clamp } = AppletDir.util;

var ColorsMixin = {

    // ---------- cores: paleta de quadradinhos ----------
    _swatchRow(selected, autoValue, autoColor, onPick, perRow) {
        const col = new St.BoxLayout({ vertical: true, style_class: "metro-swatches" });
        const items = [[autoValue, autoColor, _("Automatic")]].concat(PALETTE.map(([n, c]) => [c, c, n]));
        let row = null;
        items.forEach(([value, color, name], i) => {
            if (i % perRow === 0) { row = new St.BoxLayout({ style_class: "metro-swatch-row" }); col.add_actor(row); }
            const b = new St.Button({ style_class: "metro-swatch", reactive: true, can_focus: true, track_hover: true, accessible_name: name });
            let st = "background-color:" + (color || "transparent") + ";";
            if (value === selected) st += " border: 2px solid rgba(255,255,255,0.95); box-shadow: 0 0 0 1px rgba(0,0,0,0.7);";
            else if (!color) st += " border: 2px solid rgba(128,128,128,0.8);";
            b.set_style(st);
            if (!color) b.set_child(new St.Label({ text: "A", style: "font-size: 8pt;" }));
            b.connect("clicked", () => onPick(value));
            row.add_actor(b);
        });
        return col;
    },


    _setTileColor(id, value) {
        const c = Object.assign({}, this.tileColors || {});
        if (value) c[id] = value; else delete c[id];
        this.tileColors = c;
        this._render();
    },


    // ---------- cores a partir do tema ----------
    _themeHsl() {
        try {
            const d = new St.Button({ style_class: "popup-menu-item" });
            d.add_style_pseudo_class("active");
            this.box.add_actor(d);
            const c = d.get_theme_node().get_background_color();
            this.box.remove_actor(d);
            d.destroy();
            if (c.alpha > 40) {
                const hsl = rgb2hsl(c.red, c.green, c.blue);
                if (hsl[1] > 0.15) return hsl;
            }
        } catch (e) { global.logError(e); }
        return rgb2hsl(...FALLBACK_RGB);
    },


    _themeColor() {
        const [h, s, l] = this._hsl || this._themeHsl();
        const [r, g, b] = hsl2rgb(h, Math.max(s, 0.6), clamp(l, 0.36, 0.5));
        return "rgb(" + r + "," + g + "," + b + ")";
    },


    _tileColor(hsl, i, id, modeOverride) {
        const over = !modeOverride && id && this.tileColors && this.tileColors[id];
        if (over) return over;   // cor escolhida para este tile
        const mode = modeOverride || this.colorMode;
        if (mode === "mono" && this.monoUseTheme === false && this.monoCustomColor) return this.monoCustomColor;
        if (mode === "gray" || mode === "grayscale") return "rgb(72,72,72)";   // monocromático cinza
        let [h, s, l] = hsl;
        s = Math.max(s, 0.6);
        l = Math.min(Math.max(l, 0.36), 0.5);
        if (mode === "vivid") h += HUE_OFFSETS[i % HUE_OFFSETS.length];
        else if (mode === "accent") l += ((i % 3) - 1) * 0.06;
        // "mono": todos os tiles exatamente na cor do tema
        const [r, g, b] = hsl2rgb(h, s, l);
        return "rgb(" + r + "," + g + "," + b + ")";
    },


    // no modo "tudo em escala de cinza", os ícones também perdem a cor
    _decor(icon) {
        if (this.colorMode === "grayscale") {
            try { icon.add_effect(new Clutter.DesaturateEffect({ factor: 1.0 })); } catch (e) { /* ignora */ }
        }
        return icon;
    },


    _accentColor() { return this._tileColor(this._hsl || this._themeHsl(), 0); },


    _darken(c) {
        let m, r, g, b;
        if ((m = /rgb\((\d+),\s*(\d+),\s*(\d+)\)/.exec(c || ""))) { r = +m[1]; g = +m[2]; b = +m[3]; }
        else if ((m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(c || ""))) { r = parseInt(m[1], 16); g = parseInt(m[2], 16); b = parseInt(m[3], 16); }
        else return c;
        return "rgb(" + Math.round(r * 0.78) + "," + Math.round(g * 0.78) + "," + Math.round(b * 0.78) + ")";
    },


    _hoverAccent(btn) {   // realce com a cor de destaque ao passar o mouse
        const acc = this._acc || this._accentColor(), txt = this._accTxt || "#ffffff";
        btn.connect("notify::hover", () => {
            try { btn.set_style(btn.hover ? "background-color:" + acc + "; color:" + txt + ";" : ""); } catch (e) { /* já destruído */ }
        });
    },


    // ---------- transparência do fundo do menu ----------
    // pega a cor de fundo do tema e refaz com a opacidade escolhida (100 = como o tema define)
    _rgbaWithOpacity(c, op) {
        return "background-color: rgba(" + c.red + "," + c.green + "," + c.blue + "," + ((c.alpha / 255) * op).toFixed(3) + ");";
    },


    _applyTransparency() {
        try {
            this._trKey = (Number(this.menuOpacity) || 100) + "|" + this.layoutMode;
            const op = clamp(Number(this.menuOpacity) || 100, 30, 100) / 100;
            const els = [this.menu.actor, this.menu.box].filter(a => a);
            els.forEach(a => a.set_style(""));   // volta ao tema antes de ler a cor
            if (this._isFull()) {   // tela cheia: o fundo é da própria tela (degradê ou papel de parede); a opacidade vale para ele
                els.forEach(a => a.set_style("background-color: transparent; border-width: 0; padding: 0;"));
                this._applyFullBackground();
                return;
            }
            if (op >= 1) return;
            const cols = els.map(a => a.get_theme_node().get_background_color());
            const vis = cols.map(c => c.alpha > 0);
            els.forEach((a, i) => {
                if (!vis[i]) return;
                // se o fundo aparece nos dois níveis, só o de fora fica com cor (senão a transparência se soma)
                a.set_style(i > 0 && vis[0] ? "background-color: transparent;" : this._rgbaWithOpacity(cols[i], op));
            });
        } catch (e) { global.logError(e); }
    },


    // ---------- janela "Aparência do menu": estilo, cores e foto num lugar só ----------
    _sampleColor(hsl, i, mode, st) {
        if (mode === "mono") return st.useTheme ? this._tileColor(hsl, 0, null, "accent") : st.mono;
        return this._tileColor(hsl, i, null, mode);
    },
};
