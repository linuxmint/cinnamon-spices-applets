const Applet = imports.ui.applet;
const Extension = imports.ui.extension;
const Gettext = imports.gettext;
const Gio = imports.gi.Gio;
const GLib = imports.gi.GLib;
const Main = imports.ui.main;
const Mainloop = imports.mainloop;
const PopupMenu = imports.ui.popupMenu;
const Settings = imports.ui.settings;
const St = imports.gi.St;
const ByteArray = imports.byteArray;
const Cairo = imports.cairo;

// getCurrentExtension() esiste da Cinnamon 6.8; prima si caricano i moduli con require()
const Me = Extension.getCurrentExtension ? Extension.getCurrentExtension() : null;
const Sprites = Me ? Me.imports.sprites : require('./sprites');
const { Pet, NEEDS } = Me ? Me.imports.pet : require('./pet');
const { Stage } = Me ? Me.imports.stage : require('./stage');
const Room = Me ? Me.imports.room : require('./room');

const UUID = 'nekobar@nekobar';
Gettext.bindtextdomain(UUID, GLib.build_filenamev([GLib.get_home_dir(), '.local', 'share', 'locale']));

function _(text) {
    return Gettext.dgettext(UUID, text);
}

function ngettext(one, many, n) {
    return Gettext.dngettext(UUID, one, many, n);
}

const SAVE_DIR = GLib.build_filenamev([GLib.get_user_data_dir(), 'nekobar']);
const SAVE_FILE = GLib.build_filenamev([SAVE_DIR, 'state.json']);

const PANEL_MS = 110;
const POPUP_MS = 80;
const PET_SECONDS = 10;       // ogni quanto passa il tempo per il tamagotchi
const SAVE_SECONDS = 60;
const NOTIFY_EVERY = 2 * 3600;

const SCENE_CELLS_W = 88;
const SCENE_CELLS_H = 44;
const SCENE_SCALE = 4;
const SCENE_FLOOR = 5;

const BAR_COLORS = { food: '#ffa94d', fun: '#b197fc', love: '#ff6b8a', clean: '#4dc4ff', energy: '#8ce05a' };
const BAR_ICONS = { food: 'fish', fun: 'yarn0', love: 'heart', clean: 'broom', energy: 'zBig' };

function nowSeconds() {
    return GLib.get_real_time() / 1e6;
}

function pixelIcon(name, scale) {
    let art = Sprites.PROPS[name];
    let s = scale * global.ui_scale;
    let area = new St.DrawingArea({ width: 9 * s, height: 7 * s });
    area.connect('repaint', () => {
        let cr = area.get_context();
        cr.setAntialias(Cairo.Antialias.NONE);
        Sprites.drawArt(cr, art, {}, (9 - art[0].length) / 2, (7 - art.length) / 2, s);
        cr.$dispose();
    });
    return area;
}

class NekobarApplet extends Applet.Applet {
    _init(metadata, orientation, panelHeight, instanceId) {
        super._init(orientation, panelHeight, instanceId);
        this.setAllowedLayout(Applet.AllowedLayout.BOTH);

        this.pet = new Pet(null, nowSeconds());
        this.stage = new Stage(Sprites, this.pet);
        this.scene = new Stage(Sprites, this.pet);
        this.scene.floor = SCENE_FLOOR;
        this.scene.resize(SCENE_CELLS_W, SCENE_CELLS_H);
        this.scene.x = 30;

        this._loaded = false;     // finché è false non si salva, per non sovrascrivere i progressi
        this._removed = false;
        this._saving = false;
        this._saveAgain = false;
        this._panelTimer = 0;
        this._popupTimer = 0;
        this._petClock = 0;
        this._saveClock = 0;
        this._notified = {};
        this._rub = 0;
        this._rubFrom = null;
        this._sayUntil = 0;

        this.settings = new Settings.AppletSettings(this, metadata.uuid, instanceId);
        this.settings.bind('name', 'name', () => this._refresh());
        this.settings.bind('coat', 'coat', () => this._refresh());
        this.settings.bind('pace', 'pace', () => { this.pet.pace = this.pace; });
        this.settings.bind('width', 'width', () => this._resize());
        this.settings.bind('follow', 'follow', () => { this.stage.pointer = null; });
        this.settings.bind('notify', 'notify');
        this.pet.pace = this.pace;

        this.area = new St.DrawingArea({ reactive: false });
        this.actor.add(this.area, { x_fill: true, y_fill: true, expand: true });
        this.area.connect('repaint', area => this._paintPanel(area));
        this.actor.connect('motion-event', (actor, event) => this._onPanelMotion(event));
        this.actor.connect('leave-event', () => { this.stage.pointer = null; });
        this.actor.connect('scroll-event', () => this._scrollPet());

        this.menu = new Applet.AppletPopupMenu(this, orientation);
        this._menuManager.addMenu(this.menu);
        this._buildPopup();
        this.menu.connect('open-state-changed', (menu, open) => this._onPopup(open));

        this._accessoryMenu = new PopupMenu.PopupSubMenuMenuItem(_('Accessories'));
        this._applet_context_menu.addMenuItem(this._accessoryMenu);
        this._applet_context_menu.connect('open-state-changed', (menu, open) => {
            if (open) this._fillAccessories();
        });

        this._resize();
        this._load();
    }

    // --- salvataggio ---------------------------------------------------
    _load() {
        Gio.File.new_for_path(SAVE_FILE).load_contents_async(null, (file, result) => {
            let saved = null;
            try {
                let [, bytes] = file.load_contents_finish(result);
                saved = this._parse(bytes);
            } catch (e) {
                if (!e.matches || !e.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND)) {
                    // Il file c'è ma non si legge: si gioca senza salvare, per non perderlo
                    global.logError(`[nekobar] Impossibile leggere ${SAVE_FILE}, non salverò: ${e}`);
                    return;
                }
            }
            if (this._removed) return;
            this.pet.restore(saved, nowSeconds());
            this._loaded = true;
            this._advance();
        });
    }

    _parse(bytes) {
        try {
            return JSON.parse(ByteArray.toString(bytes));
        } catch (e) {
            global.logError(`[nekobar] Salvataggio illeggibile, ne tengo una copia in ${SAVE_FILE}.bak: ${e}`);
            this._write(SAVE_FILE + '.bak', new GLib.Bytes(bytes), () => {});
            return null;
        }
    }

    // Una scrittura alla volta: se ne arriva un'altra nel frattempo, si riscrive alla fine
    _save() {
        if (!this._loaded) return;
        this._saveClock = 0;
        if (this._saving) {
            this._saveAgain = true;
            return;
        }
        this._saving = true;
        let bytes = new GLib.Bytes(ByteArray.fromString(JSON.stringify(this.pet.serialize())));
        Gio.File.new_for_path(SAVE_DIR).make_directory_async(GLib.PRIORITY_DEFAULT, null, (dir, result) => {
            try {
                dir.make_directory_finish(result);
            } catch (e) {
                // Di solito esiste già; se manca davvero, fallirà la scrittura qui sotto
            }
            this._write(SAVE_FILE, bytes, () => {
                this._saving = false;
                if (!this._saveAgain) return;
                this._saveAgain = false;
                this._save();
            });
        });
    }

    _write(path, bytes, done) {
        Gio.File.new_for_path(path).replace_contents_bytes_async(bytes, null, false, Gio.FileCreateFlags.NONE, null, (file, result) => {
            try {
                file.replace_contents_finish(result);
            } catch (e) {
                global.logError(`[nekobar] Impossibile salvare ${path}: ${e}`);
            }
            done();
        });
    }

    // --- ciclo di vita ---------------------------------------------------
    on_applet_added_to_panel() {
        this._resize();
        if (!this._panelTimer) this._panelTimer = Mainloop.timeout_add(PANEL_MS, () => this._tickPanel());
    }

    on_applet_removed_from_panel() {
        this._removed = true;
        if (this._panelTimer) Mainloop.source_remove(this._panelTimer);
        this._panelTimer = 0;
        this._stopPopup();
        this._save();
        this.settings.finalize();
        this.menu.destroy();
    }

    on_orientation_changed() {
        this._resize();
    }

    on_panel_height_changed() {
        this._resize();
    }

    get _vertical() {
        return this._orientation === St.Side.LEFT || this._orientation === St.Side.RIGHT;
    }

    _resize() {
        if (!this.area) return;
        let thick = this.panel ? this._panelHeight : 40 * global.ui_scale;
        if (this._vertical) {
            thick = this.panel ? this.panel.actor.width : thick;
            this.area.set_size(thick, Math.max(20, Math.floor(thick / Sprites.CAT_W) * Sprites.CAT_H));
        } else {
            this.area.set_size(this.width * global.ui_scale, thick);
        }
        this.area.queue_repaint();
    }

    // --- pannello --------------------------------------------------------
    _paintPanel(area) {
        let [w, h] = area.get_surface_size();
        let cr = area.get_context();
        try {
            let scale = Math.floor(this._vertical ? w / Sprites.CAT_W : h / Sprites.CAT_H);
            this._panelScale = scale = Math.max(1, scale);
            this.stage.resize(w / scale, h / scale);
            // Il gatto poggia sul bordo inferiore, anche se avanza qualche pixel
            cr.translate(0, h - this.stage.H * scale);
            cr.setAntialias(Cairo.Antialias.NONE);
            this.stage.draw(cr, this.coat, scale);
        } finally {
            cr.$dispose();
        }
    }

    _tickPanel() {
        this._petClock += PANEL_MS / 1000;
        if (this._petClock >= PET_SECONDS) this._advance();

        // Niente animazioni se c'è una finestra a tutto schermo sopra al pannello
        let hidden = this.panel && global.display.get_monitor_in_fullscreen(this.panel.monitorIndex);
        if (!hidden && this.stage.tick(PANEL_MS / 1000)) this.area.queue_repaint();
        return true;
    }

    _advance() {
        let wasLevel = this.pet.level;
        this._saveClock += this._petClock;
        this._petClock = 0;
        this.pet.advance(nowSeconds(), new Date().getHours());
        this._checkLevel(wasLevel);
        this._maybeNotify();
        if (this._saveClock >= SAVE_SECONDS) this._save();
        this._refresh();
    }

    _maybeNotify() {
        if (!this.notify || this.pet.asleep) return;
        let need = this.pet.urgentNeed(15), now = nowSeconds();
        if (!need || now - (this._notified[need] || 0) < NOTIFY_EVERY) return;
        this._notified[need] = now;
        Main.notify(`🐱 ${this.name}`, _(this.pet.statusText()));
    }

    _onPanelMotion(event) {
        if (!this.follow || !this._panelScale) return false;
        let [x] = event.get_coords();
        let [ax] = this.area.get_transformed_position();
        this.stage.pointer = (x - ax) / this._panelScale;
        return false;
    }

    _scrollPet() {
        let now = nowSeconds();
        if (now - (this._lastScroll || 0) < 0.4) return true;
        this._lastScroll = now;
        this._do('pet');
        return true;
    }

    on_applet_clicked() {
        this.menu.toggle();
    }

    on_applet_middle_clicked() {
        this._do('pet');
    }

    // --- azioni ------------------------------------------------------------
    _do(action, atX) {
        let level = this.pet.level, now = nowSeconds();
        let result = this.pet[action](now);
        for (let stage of [this.stage, this.scene]) {
            if (!result.ok) stage.refuse();
            else if (action === 'feed') stage.eat();
            else if (action === 'play') stage.play(stage === this.scene ? atX : undefined);
            else if (action === 'pet') stage.love();
            else if (action === 'tidy') stage.tidy();
            else if (this.pet.asleep) stage.rest();
            else stage.greet();
        }
        this._say(_(result.text));
        this._checkLevel(level);
        this._save();
        this._refresh();
    }

    _checkLevel(before) {
        let level = this.pet.level;
        if (level <= before) return;
        this.stage.celebrate();
        this.scene.celebrate();
        let unlocked = Object.values(Sprites.ACCESSORIES).filter(a => a.level > before && a.level <= level).map(a => _(a.name));
        this._say(_('Level %d!').format(level));
        Main.notify('🎉 ' + _('%s reached level %d!').format(this.name, level),
            unlocked.length ? _('New accessory: %s (right-click the kitty)').format(unlocked.join(', ')) : _('Keep it up!'));
    }

    _say(text) {
        this._speech = text;
        this._sayUntil = nowSeconds() + 4;
    }

    _fillAccessories() {
        let menu = this._accessoryMenu.menu;
        menu.removeAll();
        for (let id in Sprites.ACCESSORIES) {
            let acc = Sprites.ACCESSORIES[id];
            let locked = acc.level > this.pet.level;
            let mark = this.pet.accessory === id ? '✓ ' : locked ? '🔒 ' : '    ';
            let item = new PopupMenu.PopupMenuItem(mark + (locked ? _('%s (level %d)').format(_(acc.name), acc.level) : _(acc.name)), { reactive: !locked });
            item.connect('activate', () => {
                this.pet.accessory = id;
                this._save();
                this._refresh();
            });
            menu.addMenuItem(item);
        }
    }

    // --- popup -------------------------------------------------------------
    _buildPopup() {
        let ui = global.ui_scale;
        let box = new St.BoxLayout({ vertical: true, style_class: 'nekobar-popup' });
        this.menu.addActor(box);

        let head = new St.BoxLayout();
        this._nameLabel = new St.Label({ style_class: 'nekobar-name' });
        this._subLabel = new St.Label({ style_class: 'nekobar-sub' });
        head.add(this._nameLabel, { expand: true, x_fill: false, x_align: St.Align.START, y_align: St.Align.MIDDLE, y_fill: false });
        head.add(this._subLabel, { y_align: St.Align.MIDDLE, y_fill: false });
        box.add(head);

        this.sceneArea = new St.DrawingArea({
            reactive: true,
            width: SCENE_CELLS_W * SCENE_SCALE * ui,
            height: SCENE_CELLS_H * SCENE_SCALE * ui
        });
        this.sceneArea.connect('repaint', area => this._paintScene(area));
        this.sceneArea.connect('motion-event', (a, event) => this._onRub(event));
        this.sceneArea.connect('leave-event', () => { this._rubFrom = null; });
        this.sceneArea.connect('button-press-event', (a, event) => {
            let [cx, cy] = this._sceneCell(event);
            if (this.scene.hitsCat(cx, cy)) this._do('pet');
            else this._do('play', cx);
            return true;
        });
        box.add(this.sceneArea, { x_fill: false, x_align: St.Align.MIDDLE });

        this._sayLabel = new St.Label({ style_class: 'nekobar-say' });
        box.add(this._sayLabel, { x_fill: false, x_align: St.Align.MIDDLE });

        let stats = new St.BoxLayout({ vertical: true, style_class: 'nekobar-stats' });
        this._bars = {};
        for (let key in NEEDS) {
            let row = new St.BoxLayout({ style_class: 'nekobar-row' });
            row.add(pixelIcon(BAR_ICONS[key], 2), { y_fill: false, y_align: St.Align.MIDDLE });
            row.add(new St.Label({ text: _(NEEDS[key].label), style_class: 'nekobar-label' }), { y_fill: false, y_align: St.Align.MIDDLE });
            let bar = new St.DrawingArea({ height: 10 * ui });
            bar.connect('repaint', area => this._paintBar(area, key));
            row.add(bar, { expand: true, y_fill: false, y_align: St.Align.MIDDLE });
            this._bars[key] = bar;
            stats.add(row);
        }
        box.add(stats);

        let buttons = new St.BoxLayout({ style_class: 'nekobar-buttons' });
        for (let [action, label, icon] of [
            ['feed', _('Feed'), 'bowl'], ['play', _('Play'), 'yarn0'], ['pet', _('Cuddle'), 'heart'],
            ['tidy', _('Clean'), 'broom'], ['toggleSleep', _('Sleep'), 'moon']
        ]) {
            let inner = new St.BoxLayout({ vertical: true, style_class: 'nekobar-button-box' });
            inner.add(pixelIcon(icon, 3), { x_fill: false, x_align: St.Align.MIDDLE });
            let text = new St.Label({ text: label, style_class: 'nekobar-button-label' });
            inner.add(text, { x_fill: false, x_align: St.Align.MIDDLE });
            if (action === 'toggleSleep') this._sleepLabel = text;
            let button = new St.Button({ child: inner, style_class: 'nekobar-button', can_focus: true, x_fill: true });
            button.set_width(65 * ui);
            button.connect('clicked', () => this._do(action));
            buttons.add(button, { expand: true });
        }
        box.add(buttons);
    }

    _onPopup(open) {
        if (!open) return this._stopPopup();
        this._advance();
        if (!this.pet.asleep) this.scene.greet();
        this._refresh();
        if (!this._popupTimer) {
            this._popupTimer = Mainloop.timeout_add(POPUP_MS, () => {
                this.scene.tick(POPUP_MS / 1000);
                this.sceneArea.queue_repaint();
                this._refreshSpeech();
                return true;
            });
        }
    }

    _stopPopup() {
        if (this._popupTimer) Mainloop.source_remove(this._popupTimer);
        this._popupTimer = 0;
        this._rubFrom = null;
    }

    _sceneCell(event) {
        let [x, y] = event.get_coords();
        let [ax, ay] = this.sceneArea.get_transformed_position();
        let s = SCENE_SCALE * global.ui_scale;
        return [(x - ax) / s, (y - ay) / s];
    }

    // Strofinare il mouse sul gatto = coccole
    _onRub(event) {
        let [cx, cy] = this._sceneCell(event);
        if (!this.scene.hitsCat(cx, cy)) {
            this._rubFrom = null;
            return false;
        }
        if (this._rubFrom) this._rub += Math.abs(cx - this._rubFrom[0]) + Math.abs(cy - this._rubFrom[1]);
        this._rubFrom = [cx, cy];
        if (this._rub > 60) {
            this._rub = 0;
            this._do('pet');
        }
        return false;
    }

    _paintScene(area) {
        let s = SCENE_SCALE * global.ui_scale;
        let cr = area.get_context();
        try {
            let date = new Date();
            cr.setAntialias(Cairo.Antialias.NONE);
            Room.drawRoom(cr, Sprites, SCENE_CELLS_W, SCENE_CELLS_H, SCENE_FLOOR, s,
                { hour: date.getHours(), month: date.getMonth(), time: this.scene.time });
            this.scene.draw(cr, this.coat, s);
            if (this.pet.asleep) Room.drawDark(cr, SCENE_CELLS_W, SCENE_CELLS_H, s);
        } finally {
            cr.$dispose();
        }
    }

    _paintBar(area, key) {
        let [w, h] = area.get_surface_size();
        let cr = area.get_context();
        let segments = 20, gap = 2 * global.ui_scale;
        let sw = Math.floor((w - gap * (segments - 1)) / segments);
        let value = this.pet[key];
        let [r, g, b] = Sprites.hex(value < 25 ? '#ff4d4d' : BAR_COLORS[key]);
        let full = Math.ceil(value / 100 * segments);
        for (let i = 0; i < segments; i++) {
            if (i < full) cr.setSourceRGBA(r, g, b, 1);
            else cr.setSourceRGBA(0.5, 0.5, 0.5, 0.25);
            cr.rectangle(i * (sw + gap), 0, sw, h);
            cr.fill();
        }
        cr.$dispose();
    }

    _refreshSpeech() {
        let text = nowSeconds() < this._sayUntil ? this._speech : _(this.pet.statusText());
        text = _('“%s”').format(text);
        if (this._sayLabel.get_text() !== text) this._sayLabel.set_text(text);
    }

    _refresh() {
        if (!this.area) return;
        this.area.queue_repaint();
        this.set_applet_tooltip(`${this.name}: ${_(this.pet.statusText())}`);
        if (!this.menu || !this.menu.isOpen) return;
        let days = this.pet.ageDays(nowSeconds());
        this._nameLabel.set_text(this.name);
        this._subLabel.set_text(_('Level %d (%d%%) · %s').format(
            this.pet.level, Math.floor(this.pet.levelProgress * 100), ngettext('%d day', '%d days', days).format(days)));
        this._sleepLabel.set_text(this.pet.asleep ? _('Wake up') : _('Sleep'));
        for (let key in this._bars) this._bars[key].queue_repaint();
        this._refreshSpeech();
    }
}

function main(metadata, orientation, panelHeight, instanceId) {
    return new NekobarApplet(metadata, orientation, panelHeight, instanceId);
}
