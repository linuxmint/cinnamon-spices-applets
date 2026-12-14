// Botão do painel: ícone, atalho de teclado e menu de contexto do applet.
// Parte do Metro Menu (Cinnamon). Módulo carregado por applet.js via imports.ui.appletManager.applets.
const Settings = imports.ui.settings;
const Main = imports.ui.main;
const Util = imports.misc.util;
const Mainloop = imports.mainloop;
const ByteArray = imports.byteArray;
const PopupMenu = imports.ui.popupMenu;
const { St, Gio, GLib } = imports.gi;
const AppletDir = imports.ui.appletManager.applets["metro-menu@marcos"];
const { _, fmt } = AppletDir.i18n;
const { ICON_STYLES } = AppletDir.constants;
const { themed, statAsync } = AppletDir.util;

var PanelMixin = {

    // ---------- integração com o painel ----------
    // ---------- fixar no painel: usa a interface do próprio Cinnamon (não mexe nas configurações de outros applets) ----------
    _panelLauncher() {   // o applet de lançadores/lista de janelas do painel registra este "papel" no Cinnamon
        try {
            const AppletManager = imports.ui.appletManager;
            const prov = AppletManager.get_role_provider(AppletManager.Roles.PANEL_LAUNCHER);
            return (prov && typeof prov.acceptNewLauncher === "function") ? prov : null;
        } catch (e) { return null; }
    },

    _pinToPanel(app) {
        const prov = this._panelLauncher();
        if (!prov) { Main.notify("Metro Menu", _("No launcher applet available in the panel.")); return; }
        try {
            prov.acceptNewLauncher(app.get_id());
            Main.notify("Metro Menu", fmt(_("%s: pinned to the panel. To unpin, right-click its icon in the panel."), app.get_name()));
        } catch (e) { global.logError(e); }
    },

    // clique direito no botão do painel: escolher o ícone vendo as imagens
    _buildIconMenu() {
        try {
            const sub = new PopupMenu.PopupSubMenuMenuItem(_("Button icon"));
            ICON_STYLES.forEach(([value, label]) => {
                const item = new PopupMenu.PopupIconMenuItem(label, "view-app-grid-symbolic", St.IconType.SYMBOLIC);
                const gicon = value === "default" ? themed("view-app-grid-symbolic")
                    : new Gio.FileIcon({ file: Gio.File.new_for_path(this._appletDir + "/icons/" + value + "-symbolic.svg") });
                try { item._icon.set_gicon(gicon); } catch (e) { /* mantém o ícone padrão */ }
                item.connect("activate", () => { this.useCustomIcon = false; this.iconStyle = value; this._updatePanelIcon(); });
                sub.menu.addMenuItem(item);
            });
            this._applet_context_menu.addMenuItem(sub);
        } catch (e) { global.logError(e); }
    },


    _shirtIcon() {   // ícone de camiseta (a "skin" do menu)
        return new Gio.FileIcon({ file: Gio.File.new_for_path(this._appletDir + "/icons/ui-camisa-symbolic.svg") });   // vai junto com o applet
    },


    _openPicker() {   // fecha o menu e abre a janela de layouts depois que ele soltar o foco
        this.menu.close();
        Mainloop.timeout_add(180, () => { this.openStylePicker(); return false; });
    },


    _buildExtraMenu() {   // atalhos de manutenção no clique direito do botão do painel
        try {
            const m = this._applet_context_menu;
            m.addAction(_("Menu appearance…"), () => this.openStylePicker());
            m.addAction(_("Export settings (backup)…"), () => this.exportConfig());
            m.addAction(_("Import settings (backup)…"), () => this.importConfig());
            m.addAction(_("About Metro Menu…"), () => this._showAbout());
            m.addAction(_("Reset to the default settings…"), () => this._confirmReset());
            m.addAction(_("Clear the most-used apps history"), () => { this.usage = {}; this._renderIfOpen(); });
            m.addAction(_("Reset the menu size"), () => { this.viewWidth = 0; this.viewHeight = 0; this._renderIfOpen(); });
            m.addAction(_("Clear custom tile colors"), () => { this.tileColors = {}; this._renderIfOpen(); });
        } catch (e) { global.logError(e); }
    },


    // ícone do botão no painel: personalizado (tema/arquivo), um dos ícones do applet ou o padrão
    _updatePanelIcon() {
        const fallback = () => this.set_applet_icon_symbolic_name("view-app-grid-symbolic");
        const style = this.iconStyle || "default";
        try {
            if (this.useCustomIcon || style === "custom") {
                const ic = this.menuIcon;
                if (!ic) { fallback(); return; }
                const sym = ic.indexOf("-symbolic") >= 0;
                const byName = () => { if (sym) this.set_applet_icon_symbolic_name(ic); else this.set_applet_icon_name(ic); };
                if (!GLib.path_is_absolute(ic)) { byName(); return; }
                statAsync(Gio.File.new_for_path(ic), "standard::name", (info) => {   // caminho escolhido pelo usuário: confere sem travar
                    if (this._dead) return;
                    if (!info) { byName(); return; }
                    if (sym) this.set_applet_icon_symbolic_path(ic); else this.set_applet_icon_path(ic);
                });
                return;
            }
            if (style === "default") { fallback(); return; }
            if (ICON_STYLES.some(x => x[0] === style)) this.set_applet_icon_symbolic_path(this._appletDir + "/icons/" + style + "-symbolic.svg");   // os ícones vão junto com o applet
            else fallback();
        } catch (e) { global.logError(e); fallback(); }
    },


    _bindHotkey() {
        const id = "metro-menu-" + this.instanceId;
        try { Main.keybindingManager.removeHotKey(id); } catch (e) { /* ainda não existia */ }
        if (this.hotkey) Main.keybindingManager.addHotKey(id, this.hotkey, () => this.menu.toggle());
    },
};
