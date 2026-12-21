// Janelas: aparência, sobre, restaurar padrões e backup.
// Parte do Metro Menu (Cinnamon). Módulo carregado por applet.js via imports.ui.appletManager.applets.
const Main = imports.ui.main;
const ByteArray = imports.byteArray;
const ModalDialog = imports.ui.modalDialog;
const { St, Gio, GLib, Clutter } = imports.gi;
const AppletDir = imports.ui.appletManager.applets["metro-menu@marcos"];
const { _, fmt } = AppletDir.i18n;
const { CREDITS, CLASSIC_STYLES, STYLES, PRESET_SKINS, BACKUP_KEYS, COLOR_MODES, PHOTO_MODES, DEFAULT_PINNED } = AppletDir.constants;

var DialogsMixin = {

    openStylePicker() {
        if (this._picker) return;
        const hsl = this._hsl || this._themeHsl();
        const st = {
            style: this.layoutMode || "metro", color: this.colorMode || "vivid",
            useTheme: this.monoUseTheme !== false, mono: this.monoCustomColor || "#1f6feb", photo: this.avatarMode || "top",
        };
        const accent = this._tileColor(hsl, 0, null, "accent");
        const dialog = new ModalDialog.ModalDialog({ styleClass: "metro-picker" });
        this._picker = dialog;
        try { dialog.connect("closed", () => { this._picker = null; }); } catch (e) { /* ignora */ }
        const mon = Main.layoutManager.primaryMonitor;
        const body = new St.BoxLayout({ vertical: true });
        const L = body;
        const sv = new St.ScrollView({ hscrollbar_policy: St.PolicyType.NEVER, vscrollbar_policy: St.PolicyType.AUTOMATIC });
        sv.set_mouse_scrolling(true);
        sv.set_style("height:" + Math.max(300, Math.min(560, mon.height - 280)) + "px;");
        sv.add_actor(body);
        dialog.contentLayout.add_actor(new St.Label({ text: _("Menu appearance"), style_class: "metro-picker-title" }));
        dialog.contentLayout.add_actor(sv);
        const heading = (t) => { const l = new St.Label({ text: t, style_class: "metro-picker-title2" }); L.add_actor(l); return l; };
        const refresh = [];
        let paint = () => {};
        const sel = (b, on) => b.set_style("border: 3px solid " + (on ? accent : "transparent") + ";");


        heading("Skins");
        const skinBox = new St.BoxLayout({ vertical: true });
        const applySkin = (sk) => {
            st.style = sk.style; st.color = sk.color; st.useTheme = sk.useTheme !== false; st.photo = sk.photo || "top";
            if (sk.mono) st.mono = sk.mono;
            fillMono(); paint();
        };
        const fillSkins = () => {
            skinBox.destroy_all_children();
            const all = PRESET_SKINS.map(k => ({ sk: k, own: false })).concat((this.skins || []).map(k => ({ sk: k, own: true })));
            let row = null;
            all.forEach((it, i) => {
                if (i % 4 === 0) { row = new St.BoxLayout({ style_class: "metro-picker-row" }); skinBox.add_actor(row); }
                const box = new St.BoxLayout();
                const b = new St.Button({ style_class: "metro-picker-chip", reactive: true, can_focus: true, track_hover: true, accessible_name: it.sk.name });
                b.set_child(new St.Label({ text: it.sk.name, style_class: "metro-picker-name" }));
                b.connect("clicked", () => applySkin(it.sk));
                box.add_actor(b);
                if (it.own) {
                    const x = new St.Button({ style_class: "metro-picker-chip", reactive: true, can_focus: true, track_hover: true, accessible_name: fmt(_("Delete skin %s"), it.sk.name) });
                    x.set_child(new St.Label({ text: "×", style_class: "metro-picker-name" }));
                    x.connect("clicked", () => { this.skins = (this.skins || []).filter(k => k.name !== it.sk.name); fillSkins(); });
                    box.add_actor(x);
                }
                row.add_actor(box);
            });
        };
        L.add_actor(skinBox);
        const saveRow = new St.BoxLayout({ style_class: "metro-picker-row" });
        const nameEntry = new St.Entry({ style_class: "metro-search", hint_text: _("Save the current combination as a skin (type a name)"), can_focus: true, x_expand: true });
        const saveBtn = new St.Button({ style_class: "metro-picker-chip", reactive: true, can_focus: true, track_hover: true, accessible_name: _("Save skin") });
        saveBtn.set_child(new St.Label({ text: _("Save skin"), style_class: "metro-picker-name" }));
        saveBtn.connect("clicked", () => {
            const name = nameEntry.get_text().trim();
            if (!name) return;
            const list = (this.skins || []).filter(k => k.name !== name);
            list.push({ name: name, style: st.style, color: st.color, useTheme: st.useTheme, mono: st.mono, photo: st.photo });
            this.skins = list;
            nameEntry.set_text("");
            fillSkins();
        });
        saveRow.add_actor(nameEntry);
        saveRow.add_actor(saveBtn);
        L.add_actor(saveRow);

        heading(_("Style"));
        const cardsRow = new St.BoxLayout({ style_class: "metro-picker-row" });
        STYLES.forEach(([id, name, sub]) => {
            const card = new St.Button({ style_class: "metro-picker-card", reactive: true, can_focus: true, track_hover: true, accessible_name: name });
            const col = new St.BoxLayout({ vertical: true });
            col.add_actor(new St.Label({ text: name, style_class: "metro-picker-name" }));
            col.add_actor(new St.Label({ text: sub, style_class: "metro-picker-sub" }));
            const file = Gio.File.new_for_path(this._appletDir + "/previews/" + id + ".png");   // as miniaturas vão junto com o applet
            col.add_actor(new St.Icon({ gicon: new Gio.FileIcon({ file: file }), icon_size: 150, icon_type: St.IconType.FULLCOLOR }));
            card.set_child(col);
            card.connect("clicked", () => { st.style = id; paint(); });
            refresh.push(() => sel(card, st.style === id));
            cardsRow.add_actor(card);
        });
        L.add_actor(cardsRow);

        heading(_("Colors"));
        const chipRow = new St.BoxLayout({ style_class: "metro-picker-row" });
        COLOR_MODES.forEach(([mode, name]) => {
            const chip = new St.Button({ style_class: "metro-picker-chip", reactive: true, can_focus: true, track_hover: true, accessible_name: name });
            const col = new St.BoxLayout({ vertical: true });
            const samples = new St.BoxLayout({ style_class: "metro-picker-samples" });
            for (let i = 0; i < 4; i++)
                samples.add_actor(new St.Widget({ style: "width: 22px; height: 22px; margin-right: 3px; background-color:" + this._sampleColor(hsl, i, mode, st) + ";" }));
            col.add_actor(samples);
            col.add_actor(new St.Label({ text: name, style_class: "metro-picker-sub" }));
            chip.set_child(col);
            chip.connect("clicked", () => { st.color = mode; paint(); });
            refresh.push(() => sel(chip, st.color === mode));
            chipRow.add_actor(chip);
        });
        L.add_actor(chipRow);

        const monoBox = new St.BoxLayout({ vertical: true });
        const fillMono = () => {
            monoBox.destroy_all_children();
            monoBox.add_actor(this._swatchRow(st.useTheme ? "theme" : st.mono, "theme", this._themeColor(), (v) => {
                if (v === "theme") st.useTheme = true; else { st.useTheme = false; st.mono = v; }
                fillMono(); paint();
            }, 11));
        };
        fillMono();
        L.add_actor(monoBox);

        const photoHead = heading(_("Profile photo"));
        const photoRow = new St.BoxLayout({ style_class: "metro-picker-row" });
        PHOTO_MODES.forEach(([mode, name]) => {
            const chip = new St.Button({ style_class: "metro-picker-chip", reactive: true, can_focus: true, track_hover: true, accessible_name: name });
            chip.set_child(new St.Label({ text: name, style_class: "metro-picker-name" }));
            chip.connect("clicked", () => { st.photo = mode; paint(); });
            refresh.push(() => sel(chip, st.photo === mode));
            photoRow.add_actor(chip);
        });
        L.add_actor(photoRow);

        paint = () => {
            refresh.forEach(f => f());
            if (st.color === "mono") monoBox.show(); else monoBox.hide();
            // nos estilos clássicos a foto já faz parte do desenho do menu: a opção só vale para Metro e Windows 10
            if (CLASSIC_STYLES.indexOf(st.style) >= 0) { photoHead.hide(); photoRow.hide(); } else { photoHead.show(); photoRow.show(); }
        };
        dialog.setButtons([
            { label: _("Cancel"), action: () => dialog.close(), key: Clutter.KEY_Escape },
            { label: _("Apply"), default: true, action: () => {
                this.layoutMode = st.style;
                this.colorMode = st.color;
                this.monoUseTheme = st.useTheme;
                this.monoCustomColor = st.mono;
                if (CLASSIC_STYLES.indexOf(st.style) < 0) this.avatarMode = st.photo;
                dialog.close();
                this._applyAvatarMode();
                this._renderIfOpen();
            } },
        ]);
        fillSkins();
        paint();
        dialog.open();
    },


    _showAbout() {
        const dialog = new ModalDialog.ModalDialog();
        dialog.contentLayout.add_actor(new St.Label({ text: CREDITS[0], style_class: "metro-picker-title" }));
        CREDITS.slice(1).forEach(l => dialog.contentLayout.add_actor(new St.Label({ text: l, style_class: "metro-hint" })));
        dialog.setButtons([{ label: _("Close"), default: true, key: Clutter.KEY_Escape, action: () => dialog.close() }]);
        dialog.open();
    },


    _confirmReset() {
        const dialog = new ModalDialog.ModalDialog();
        dialog.contentLayout.add_actor(new St.Label({ text: _("Reset Metro Menu to the defaults?"), style_class: "metro-picker-title" }));
        dialog.contentLayout.add_actor(new St.Label({ text: _("Style, colors, size, pinned tiles and nickname go back to the factory settings."), style_class: "metro-hint" }));
        dialog.setButtons([
            { label: _("Cancel"), action: () => dialog.close(), key: Clutter.KEY_Escape },
            { label: _("Reset"), default: true, action: () => { this._resetDefaults(); dialog.close(); } },
        ]);
        dialog.open();
    },


    _resetDefaults() {
        this.pinned = DEFAULT_PINNED.slice();
        this._syncWidgetFlags();
        this.weatherData = {};
        this.wideTiles = [];
        this.largeTiles = [];
        this.tileColors = {};
        this.tileGroups = {};
        this.columns = 4; this.tileSize = 110; this.viewWidth = 0; this.viewHeight = 0;
        this.colorMode = "vivid"; this.monoUseTheme = true; this.showFrequent = true;
        this.layoutMode = "metro"; this.avatarMode = "top";
        this.userNickname = "";
        this.tileShape = "flat"; this.menuOpacity = 100;
        this._applyTransparency();
        this._applyAvatarMode();
        this._renderIfOpen();
    },


    // ---------- backup das configurações (arquivo na pasta Documentos) ----------
    _cfgPath() {
        const d = GLib.get_user_special_dir(GLib.UserDirectory.DIRECTORY_DOCUMENTS) || GLib.get_home_dir();
        return d + "/metro-menu-backup.json";
    },


    exportConfig() {   // chamado pelo botão das configurações e pelo clique direito no botão do painel
        const path = this._cfgPath();
        try {
            const data = {};
            Object.keys(BACKUP_KEYS).forEach(k => { if (this[k] !== undefined) data[k] = this[k]; });
            const bytes = new GLib.Bytes(ByteArray.fromString(JSON.stringify({ app: "metro-menu", version: 1, data: data }, null, 2)));
            Gio.File.new_for_path(path).replace_contents_bytes_async(bytes, null, false, Gio.FileCreateFlags.REPLACE_DESTINATION, null, (f, res) => {
                if (this._dead) return;
                try { f.replace_contents_finish(res); Main.notify("Metro Menu", fmt(_("Settings saved to %s"), path)); }
                catch (e) { global.logError(e); Main.notify("Metro Menu", fmt(_("Could not save the backup (%s)."), e.message)); }
            });
        } catch (e) { global.logError(e); Main.notify("Metro Menu", fmt(_("Could not save the backup (%s)."), e.message)); }
    },


    importConfig() {
        const path = this._cfgPath();
        Gio.File.new_for_path(path).load_contents_async(null, (f, res) => {
            if (this._dead) return;
            let text;
            try { text = ByteArray.toString(f.load_contents_finish(res)[1]); }
            catch (e) {
                if (e.matches && e.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND)) Main.notify("Metro Menu", fmt(_("Backup not found: %s"), path));
                else { global.logError(e); Main.notify("Metro Menu", fmt(_("Could not import the backup (%s)."), e.message)); }
                return;
            }
            this._applyConfig(text);
        });
    },


    _applyConfig(text) {
        try {
            const obj = JSON.parse(text);
            if (!obj || obj.app !== "metro-menu" || !obj.data || typeof obj.data !== "object") { Main.notify("Metro Menu", _("That file is not a Metro Menu backup.")); return; }
            let applied = 0, skipped = 0;
            Object.keys(obj.data).forEach(k => {
                // só chaves do próprio backup: "constructor", "__proto__" e métodos herdados nunca entram
                if (Object.prototype.hasOwnProperty.call(BACKUP_KEYS, k) && BACKUP_KEYS[k](obj.data[k])) { this[k] = obj.data[k]; applied++; } else skipped++;
            });
            this._syncWidgetFlags();
            this._applyAvatarMode();
            this._updatePanelIcon();
            this._renderIfOpen();
            Main.notify("Metro Menu", (skipped ? fmt(_("Settings imported: %d items (%d ignored)."), applied, skipped) : fmt(_("Settings imported: %d items."), applied)));
        } catch (e) { global.logError(e); Main.notify("Metro Menu", fmt(_("Could not import the backup (%s)."), e.message)); }
    },
};
