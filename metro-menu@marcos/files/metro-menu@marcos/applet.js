// Metro Menu — menu iniciar para o Cinnamon (estilos Metro e clássicos).
// Núcleo do applet: constrói a interface e junta os módulos (veja os outros .js desta pasta).

const UUID = "metro-menu@marcos";
const Applet = imports.ui.applet;
const Settings = imports.ui.settings;
const Main = imports.ui.main;
const Mainloop = imports.mainloop;
const Tooltips = imports.ui.tooltips;
const { St, Gio, GLib, Pango } = imports.gi;
const AppletDir = imports.ui.appletManager.applets[UUID];
const { _ } = AppletDir.i18n;
const { AVATAR_SIZE, WIDGETS } = AppletDir.constants;
const { themed } = AppletDir.util;
const { AvatarMixin } = AppletDir.avatar;
const { ColorsMixin } = AppletDir.colors;
const { TilesMixin } = AppletDir.tiles;
const { PanelMixin } = AppletDir.panel;
const { SearchMixin } = AppletDir.search;
const { LayoutMixin } = AppletDir.layout;
const { ClassicMixin } = AppletDir.classic;
const { PopupMixin } = AppletDir.popup;
const { DialogsMixin } = AppletDir.dialogs;
const { GroupsMixin } = AppletDir.groups;
const { WidgetsMixin } = AppletDir.widgets;
const { WidgetDialogsMixin } = AppletDir.widgetdlg;
const { WeatherMixin } = AppletDir.weather;
const { WeatherDialogMixin } = AppletDir.weatherdlg;
const { PerfMixin } = AppletDir.perf;
const { MusicMixin } = AppletDir.music;
const { PhotosMixin } = AppletDir.photos;
const { FullscreenMixin } = AppletDir.fullscreen;
const { ElevenMixin } = AppletDir.eleven;

class MetroMenu extends Applet.TextIconApplet {
    constructor(metadata, orientation, panelHeight, instanceId) {
        super(orientation, panelHeight, instanceId);
        this.instanceId = instanceId;
        this._appletDir = metadata.path || (GLib.get_user_data_dir() + "/cinnamon/applets/" + metadata.uuid);
        this._growUp = orientation === St.Side.BOTTOM;
        this._panelH = panelHeight;
        this.set_applet_icon_symbolic_name("view-app-grid-symbolic");
        this.set_applet_tooltip("Menu");

        this.menuManager = new imports.ui.popupMenu.PopupMenuManager(this);
        this.menu = new Applet.AppletPopupMenu(this, orientation);
        this.menuManager.addMenu(this.menu);

        this.settings = new Settings.AppletSettings(this, metadata.uuid, instanceId);
        this.settings.bind("pinned", "pinned");
        this.settings.bind("wideTiles", "wideTiles");
        this.settings.bind("largeTiles", "largeTiles");
        this.settings.bind("monoUseTheme", "monoUseTheme", () => this._renderIfOpen());
        this.settings.bind("monoCustomColor", "monoCustomColor", () => this._renderIfOpen());
        this.settings.bind("tileColors", "tileColors");
        this.settings.bind("tileGroups", "tileGroups");
        this.settings.bind("searchFolders", "searchFolders");
        this.settings.bind("searchWeb", "searchWeb");
        this.settings.bind("showFrequent", "showFrequent");
        this.settings.bind("usage", "usage");
        this.settings.bind("skins", "skins");
        ["columns", "tileSize", "viewWidth", "viewHeight", "colorMode"].forEach(k =>
            this.settings.bind(k, k, () => this._renderIfOpen()));
        this.settings.bind("avatarMode", "avatarMode", () => { this._applyAvatarMode(); this._renderIfOpen(); });
        this.settings.bind("hotkey", "hotkey", () => this._bindHotkey());
        this.settings.bind("userNickname", "userNickname", () => this._renderIfOpen());
        this.settings.bind("iconStyle", "iconStyle", () => this._updatePanelIcon());
        this.settings.bind("useCustomIcon", "useCustomIcon", () => this._updatePanelIcon());
        this.settings.bind("layoutMode", "layoutMode", () => { this._trKey = ""; this._applyAvatarMode(); this._renderIfOpen(); if (this.menu.isOpen) { this._applyTransparency(); this._placeOwnSoon(); } });
        this.settings.bind("fsBackground", "fsBackground", () => { if (this._isFull() && this.menu.isOpen) this._applyFullBackground(); });
        this.settings.bind("menuIcon", "menuIcon", () => this._updatePanelIcon());
        this.settings.bind("widgetNotesText", "widgetNotesText");
        this.settings.bind("widgetTasksList", "widgetTasksList");
        this.settings.bind("weatherData", "weatherData");
        this.settings.bind("weatherAnimate", "weatherAnimate", () => this._renderIfOpen());
        this.settings.bind("perfLog", "perfLog");
        this.settings.bind("photosFolder", "photosFolder", () => { this._ph.files = []; this._phCur = null; this._renderIfOpen(); });
        this.settings.bind("photosInterval", "photosInterval", () => { this._stopPhotos(); this._renderIfOpen(); });
        this.settings.bind("photosShuffle", "photosShuffle");
        this.settings.bind("weatherTileBg", "weatherTileBg", () => this._renderIfOpen());
        ["weatherCity", "weatherUnit"].forEach(k => this.settings.bind(k, k, () => { this._weatherErr = ""; this._weatherFailAt = 0; this._renderIfOpen(); }));
        Object.keys(WIDGETS).forEach(t => this.settings.bind(WIDGETS[t].flag, WIDGETS[t].flag, () => this._setWidget(t, !!this[WIDGETS[t].flag])));
        this.settings.bind("tileShape", "tileShape", () => this._renderIfOpen());
        this.settings.bind("menuOpacity", "menuOpacity", () => this._applyTransparency());

        this.baseMode = "tiles";   // tiles | all | recent | places
        this._appsCache = null;
        this._firstResult = null;
        this._foundFolders = [];
        this._foundFiles = [];
        this._folderToken = 0;
        this._folderTimer = 0;
        this._hsl = null;
        this._drag = null;
        this._dragW = 0;
        this._dragH = 0;
        this._ctx = [];
        this._lastKey = "";
        this._searchPending = false;
        this._suppressSearch = false;
        this._calcResult = null;
        this._csMods = undefined;   // módulos do cinnamon-settings (lidos sob demanda)
        this._csEntries = null;
        // estado novo: começa sempre definido (nada de "undefined" circulando)
        this._dead = false;
        this._placeCache = {}; this._statCache = {}; this._exeCache = {}; this._hasPrinters = false; this._faceBusy = false;
        this._perfLines = []; this._renderCount = 0; this._perfRec = null;
        this._faceCache = null; this._faceApplied = null; this._accKey = null; this._trKey = ""; this._themeDirty = false;
        this._afterOpen = 0; this._fxTimer = 0; this._clockTimer = 0; this._weatherAnim = 0;
        this._weatherBusy = false; this._weatherFailAt = 0; this._weatherErr = "";
        this._weatherSlots = []; this._fxScenes = []; this._clockUpdaters = [];
        this._music = null; this._musicKey = "null"; this._musicSlots = []; this._musicTimer = 0; this._musicBusy = false;
        this._ph = { dir: "", files: [], idx: -1, t: 0 }; this._phCur = null; this._photosSlots = []; this._photosTimer = 0; this._photosBusy = false; this._photosSide = 220;

        this._build();
        this._applyAvatarMode();
        this._bindHotkey();
        this._updatePanelIcon();
        this._buildIconMenu();
        this._buildExtraMenu();

        this._capId = global.stage.connect("captured-event", (a, ev) => this._onCaptured(ev));

        this.menu.connect("open-state-changed", (m, open) => { if (open) this._onOpen(); else this._onClose(); });
        this._watchSystem();
        this._probePrograms();
        this._loadFace();
        this._syncWidgetFlags();
    }


    // ---------- estrutura ----------
    _build() {
        this.outer = new St.BoxLayout({ vertical: true });
        this.box = new St.BoxLayout({ style_class: "metro-box" });

        // coluna esquerda: modos em cima, atalhos do sistema embaixo
        this.rail = new St.BoxLayout({ vertical: true, style_class: "metro-rail" });
        const mk = (icon, name, cb) => {
            const b = new St.Button({ style_class: "metro-rail-btn", reactive: true, can_focus: true, track_hover: true, accessible_name: name });
            b.set_child(new St.Icon({ icon_name: icon, icon_type: St.IconType.SYMBOLIC, icon_size: 20 }));
            b.connect("clicked", cb);
            try { new Tooltips.Tooltip(b, name); } catch (e) { /* sem dica */ }
            return b;
        };
        [["view-list-symbolic", _("All applications"), "all"],
         ["document-open-recent-symbolic", _("Recent"), "recent"],
         ["folder-symbolic", _("Places"), "places"]].forEach(([i, n, m]) => {
            const b = mk(i, n, () => this._setMode(m));
            if (m === "all") this.railAll = b;
            this.rail.add_actor(b);
        });
        this.rail.add_actor(new St.Widget({ y_expand: true }));

        this.railAvatarIcon = new St.Icon({ gicon: themed("avatar-default"), icon_size: 32 });
        this.railAvatar = new St.Button({ style_class: "metro-rail-avatar", reactive: true, can_focus: true, track_hover: true, accessible_name: _("User account") });
        this.railAvatar.set_child(this.railAvatarIcon);
        this.railAvatar.connect("clicked", () => this._run("cinnamon-settings user"));
        this.rail.add_actor(this.railAvatar);
        this.railSkin = new St.Button({ style_class: "metro-rail-btn", reactive: true, can_focus: true, track_hover: true, accessible_name: _("Menu layouts") });
        this.railSkin.set_child(new St.Icon({ gicon: this._shirtIcon(), icon_type: St.IconType.SYMBOLIC, icon_size: 20 }));
        this.railSkin.connect("clicked", () => this._openPicker());
        try { new Tooltips.Tooltip(this.railSkin, _("Menu layouts")); } catch (e) { /* sem dica */ }
        this.rail.add_actor(this.railSkin);
        this.rail.add_actor(mk("preferences-system-symbolic", _("Settings"), () => this._run("cinnamon-settings")));
        this.rail.add_actor(mk("system-lock-screen-symbolic", _("Lock"), () => this._run("cinnamon-screensaver-command --lock")));
        this.rail.add_actor(mk("system-shutdown-symbolic", _("Power"), (b) => this._openPowerMenu(b)));

        this.content = new St.BoxLayout({ vertical: true, x_expand: true });
        this.header = new St.BoxLayout({ vertical: true, style_class: "metro-header" });
        this.title = new St.Label({ style_class: "metro-title", text: _("Hello") });
        this.title.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        this.header.add_actor(this.title);

        // camada com a lista + pop-up de contexto sobreposto
        this.layer = new St.Widget();
        this.scroll = new St.ScrollView({
            hscrollbar_policy: St.PolicyType.NEVER, vscrollbar_policy: St.PolicyType.AUTOMATIC,
        });
        this.scroll.set_mouse_scrolling(true);
        this.view = new St.BoxLayout({ vertical: true });
        this.scroll.add_actor(this.view);
        this.listScroll = new St.ScrollView({
            hscrollbar_policy: St.PolicyType.NEVER, vscrollbar_policy: St.PolicyType.AUTOMATIC,
        });
        this.listScroll.set_mouse_scrolling(true);
        this.listView = new St.BoxLayout({ vertical: true });
        this.listScroll.add_actor(this.listView);
        this.listScroll.hide();
        this.mid = new St.BoxLayout({ style_class: "metro-mid" });
        this.mid.add_actor(this.listScroll);
        this.mid.add_actor(this.scroll);
        this.layer.add_actor(this.mid);
        this._makeDropTarget(this.scroll);
        this._makeDropTarget(this.view);

        const bottom = this.bottom = new St.BoxLayout({ style_class: "metro-bottom" });
        this.search = new St.Entry({ style_class: "metro-search", hint_text: _("Search programs, files and folders"), can_focus: true, x_expand: true });
        this.search.clutter_text.connect("text-changed", () => {
            if (this._suppressSearch) return;
            this._resetScroll();
            this._searchFiles(this.search.get_text().trim().toLowerCase());
            this._render();
        });
        this.search.clutter_text.connect("key-press-event", (a, ev) => this._onSearchKey(ev));
        this.search.clutter_text.connect("activate", () => {
            if (this._firstResult) this._launch(this._firstResult);
            else {
                const f = this._foundFolders[0] || this._foundFiles[0];
                if (f) this._openUri(Gio.File.new_for_path(f).get_uri());
                else if (this._calcResult) this._copyText(this._calcResult);
            }
        });
        bottom.add_actor(this.search);
        this.content.add_actor(this.header);
        this.content.add_actor(this.layer);
        this.content.add_actor(bottom);
        this.box.add_actor(this.rail);
        this.box.add_actor(this.content);
        this.outer.add_actor(this.box);
        this._buildClassic();
        this._buildFull();
        this._buildEleven();
        this.menu.addActor(this.outer);
        this.menu.actor.connect("key-press-event", (a, ev) => this._onMenuKey(ev));

        // avatar (topo, metade para fora) e indicadores de borda ficam no uiGroup
        this.avatarIcon = new St.Icon({ gicon: themed("avatar-default"), icon_size: AVATAR_SIZE });
        this.avatar = new St.Bin({ style_class: "metro-avatar", reactive: true });
        this.avatar.set_child(this.avatarIcon);
        this.avatar.hide();
        Main.uiGroup.add_actor(this.avatar);
        this.edgeR = new St.Widget({ reactive: false }); this.edgeR.hide();
        this.edgeT = new St.Widget({ reactive: false }); this.edgeT.hide();
        Main.uiGroup.add_actor(this.edgeR);
        Main.uiGroup.add_actor(this.edgeT);
    }


    on_applet_clicked() { this.menu.toggle(); }


    on_applet_removed_from_panel() {
        this._dead = true;   // respostas que ainda chegarem (curl, D-Bus, fotos) são ignoradas
        try { Main.keybindingManager.removeHotKey("metro-menu-" + this.instanceId); } catch (e) { /* ignora */ }
        try { global.stage.disconnect(this._capId); } catch (e) { /* ignora */ }
        this._stopClock();
        this._stopWeatherAnim();
        this._stopFx();
        this._stopMusic();
        this._stopPhotos();
        this._unwatchSystem();
        if (this._afterOpen) { try { Mainloop.source_remove(this._afterOpen); } catch (e) { /* ignora */ } }
        if (this._folderTimer) { try { Mainloop.source_remove(this._folderTimer); } catch (e) { /* ignora */ } }
        [this.avatar, this.edgeR, this.edgeT].forEach(a => { try { a.destroy(); } catch (e) { /* ignora */ } });
        this.settings.finalize();
    }
}

// os métodos de cada área ficam em módulos separados
[
    AvatarMixin,
    ColorsMixin,
    TilesMixin,
    PanelMixin,
    SearchMixin,
    LayoutMixin,
    ClassicMixin,
    PopupMixin,
    DialogsMixin,
    GroupsMixin,
    WidgetsMixin,
    WidgetDialogsMixin,
    WeatherMixin,
    WeatherDialogMixin,
    PerfMixin,
    MusicMixin,
    PhotosMixin,
    FullscreenMixin,
    ElevenMixin,
].forEach(mixin => Object.getOwnPropertyNames(mixin).forEach(
    name => Object.defineProperty(MetroMenu.prototype, name, Object.getOwnPropertyDescriptor(mixin, name))));

function main(metadata, orientation, panelHeight, instanceId) {
    return new MetroMenu(metadata, orientation, panelHeight, instanceId);
}
