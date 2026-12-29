const Applet = imports.ui.applet;
const AppletManager = imports.ui.appletManager;
const DND = imports.ui.dnd;
const Main = imports.ui.main;
const Settings = imports.ui.settings;
const Mainloop = imports.mainloop;
const St = imports.gi.St;
const GLib = imports.gi.GLib;
const Clutter = imports.gi.Clutter;
const Gettext = imports.gettext;

const UUID = 'w-like-systray@lucasgabmoreno';
Gettext.bindtextdomain(UUID, GLib.get_home_dir() + '/.local/share/locale');

function _(text) {
    return Gettext.dgettext(UUID, text);
}

class WLikeSystray extends Applet.IconApplet {
    constructor(metadata, orientation, panelHeight, instanceId) {
        super(orientation, panelHeight, instanceId);
        this.orientation = orientation;
        this.set_applet_icon_symbolic_name('pan-up-symbolic');
        this.set_applet_tooltip(_('Show hidden icons'));
        this.settings = new Settings.AppletSettings(this, metadata.uuid, instanceId);
        this.managed = new Map();

        this.box = new St.BoxLayout({ style_class: 'menu wlike-box', reactive: true });
        this.box._delegate = this._dropTarget(() => this.box);
        // Capa transparente: detecta clics sobre ventanas y escritorio
        this.overlay = new St.Widget({ reactive: true });
        this.overlay.connect('button-press-event', () => { this.close(); return Clutter.EVENT_STOP; });
        Main.layoutManager.addChrome(this.overlay);
        Main.layoutManager.addChrome(this.box);
        this.overlay.hide();
        this.box.hide();

        // Soltar un applet directamente sobre la flecha también lo oculta
        const arrow = this._dropTarget(() => null);
        this.handleDragOver = arrow.handleDragOver;
        this.acceptDrop = arrow.acceptDrop;

        this.stageId = global.stage.connect('captured-event', (s, event) => this._onStage(event));
        this.timerId = Mainloop.timeout_add(500, () => { this.sync(); return GLib.SOURCE_CONTINUE; });
    }

    get hidden() { return this.settings.getValue('hidden'); }

    setHidden(id, value) {
        const list = this.hidden.filter(x => x !== id);
        if (value) list.push(id);
        this.settings.setValue('hidden', list);
    }

    _dropTarget(getBox) {
        const valid = source => source instanceof Applet.Applet && source !== this;
        return {
            handleDragOver: source => {
                if (!valid(source)) return DND.DragMotionResult.NO_DROP;
                Main.panelManager.resetPanelDND();
                return DND.DragMotionResult.MOVE_DROP;
            },
            acceptDrop: (source, actor, x) => {
                if (!valid(source) || source._panelLocation !== this._panelLocation) return false;
                this.setHidden(source.instance_id, true);
                this._toPopup(source, getBox() ? x : null);
                Main.panelManager.resetPanelDND();
                return Clutter.EVENT_STOP;
            }
        };
    }

    _toPopup(applet, x) {
        const actor = applet.actor;
        const parent = actor.get_parent();
        if (parent) parent.remove_child(actor);
        const others = this.box.get_children();
        const index = x === null ? others.length :
            others.filter(c => c.x + c.width / 2 < x).length;
        this.box.insert_child_at_index(actor, index);
        if (x !== null)
            this.settings.setValue('hidden', this.box.get_children().map(c => c._delegate.instance_id));
        if (this.box.visible) this._position();
    }

    _toPanel(applet) {
        const actor = applet.actor, zone = applet._panelLocation;
        if (actor.get_parent() !== this.box) return;
        this.box.remove_child(actor);
        if (!zone) return;
        const order = a => {
            const def = AppletManager.getAppletDefinition({ applet_id: a.instance_id });
            return def ? Number(def.order) : 0;
        };
        const children = zone.get_children();
        let index = children.findIndex(c => c._delegate instanceof Applet.Applet &&
            order(c._delegate) > order(applet));
        zone.insert_child_at_index(actor, index < 0 ? children.length : index);
    }

    // Habilita el arrastre sin modo de edición y conserva los clics
    _manage(applet) {
        if (!this.managed.has(applet)) {
            const releaseId = applet.actor.connect('button-release-event', (a, event) => {
                const button = event.get_button();
                if (button > 2 || global.settings.get_boolean('panel-edit-mode')) return false;
                if (applet !== this && applet.actor.get_parent() !== this.box) this.close();
                if (button === 1) applet.on_applet_clicked(event);
                else applet.on_applet_middle_clicked(event);
                return false;
            });
            const dragId = applet._draggable.connect('drag-end', () => this._onDragEnd(applet));
            this.managed.set(applet, [releaseId, dragId]);
        }
        applet._draggable.inhibit = false;
    }

    _release(applet) {
        const [releaseId, dragId] = this.managed.get(applet);
        this.managed.delete(applet);
        try {
            applet.actor.disconnect(releaseId);
            applet._draggable.disconnect(dragId);
            applet._setAppletReactivity();
        } catch (e) {
            global.logWarning('[wlike] ' + e);
        }
    }

    _onDragEnd(applet) {
        if (applet.actor.get_parent() !== this.box) return;
        const [x, y] = global.get_pointer();
        if (this._inside(this.box, x, y) || this._inside(this.actor, x, y)) return;
        this.setHidden(applet.instance_id, false);
        this._toPanel(applet);
        this._position();
    }

    sync() {
        const zone = this._panelLocation;
        if (!zone) return;
        // Quitar actores de applets eliminados, movidos o recargados
        for (const child of this.box.get_children())
            if (child._delegate._panelLocation !== zone) this.box.remove_child(child);

        const applets = zone.get_children().concat(this.box.get_children())
            .map(c => c._delegate).filter(a => a instanceof Applet.Applet && a._draggable);
        for (const applet of Array.from(this.managed.keys()))
            if (!applets.includes(applet)) this._release(applet);
        applets.forEach(a => this._manage(a));

        for (const id of this.hidden) {
            const applet = applets.find(a => a.instance_id === id);
            if (applet && applet !== this && applet.actor.get_parent() === zone)
                this._toPopup(applet, null);
        }
    }

    _inside(actor, x, y) {
        const [ax, ay] = actor.get_transformed_position();
        const [w, h] = actor.get_transformed_size();
        return actor.visible && x >= ax && x <= ax + w && y >= ay && y <= ay + h;
    }

    _onStage(event) {
        const type = event.type();

        // Los iconos de XApp consumen el clic: el arrastre se inicia desde acá
        if (type === Clutter.EventType.MOTION && this.press) {
            const { applet, x, y } = this.press;
            const [mx, my] = event.get_coords();
            if (!(event.get_state() & Clutter.ModifierType.BUTTON1_MASK)) {
                this.press = null;
            } else if (Math.hypot(mx - x, my - y) > 8) {
                this.press = null;
                applet._draggable.startDrag(x, y, event);
                return Clutter.EVENT_STOP;
            }
        }
        if (type === Clutter.EventType.BUTTON_RELEASE) this.press = null;
        if (type !== Clutter.EventType.BUTTON_PRESS || Main.modalCount > 0) return false;

        const [x, y] = event.get_coords();
        if (event.get_button() === 1 && !global.settings.get_boolean('panel-edit-mode')) {
            const applet = Array.from(this.managed.keys()).find(a =>
                String(a._uuid).startsWith('xapp-status@') && a.actor.mapped &&
                this._inside(a.actor, x, y));
            if (applet) this.press = { applet, x, y };
        }
        if (this.box.visible && !this._inside(this.box, x, y) &&
            !this._inside(this._panelLocation, x, y))
            this.close();
        return Clutter.EVENT_PROPAGATE;
    }

    _position() {
        const monitor = Main.layoutManager.monitors[this.panel.monitorIndex];
        const [ax] = this.actor.get_transformed_position();
        const height = this.panel.height;
        this.box.set_height(height + 32 * global.ui_scale);
        const gap = 12 * global.ui_scale;
        this.box.set_width(-1);
        const width = Math.max(this.box.get_preferred_width(-1)[1], height * 2);
        this.box.set_width(width);
        const top = this.orientation === St.Side.TOP;
        const x = Math.max(monitor.x, Math.min(ax + this.actor.width / 2 - width / 2,
            monitor.x + monitor.width - width));
        // Altura fija respecto del monitor: no depende de si la barra está oculta
        const y = top ? monitor.y + height + gap :
            monitor.y + monitor.height - height - gap - this.box.height;
        this.box.set_position(Math.round(x), Math.round(y));
        this.overlay.set_position(monitor.x, monitor.y + (top ? height : 0));
        this.overlay.set_size(monitor.width, monitor.height - height);
    }

    open() {
        this.sync();
        this._applet_tooltip.hide();
        this._applet_tooltip.preventShow = true;
        this.overlay.show();
        this.box.show();
        this._position();
        this.set_applet_icon_symbolic_name('pan-down-symbolic');
    }

    close() {
        this.box.hide();
        this.overlay.hide();
        this._applet_tooltip.preventShow = false;
        this.set_applet_icon_symbolic_name('pan-up-symbolic');
    }

    on_applet_clicked() {
        if (this.box.visible) this.close();
        else this.open();
    }

    on_applet_added_to_panel() { this.sync(); }

    on_orientation_changed(orientation) { this.orientation = orientation; }

    on_applet_removed_from_panel() {
        Mainloop.source_remove(this.timerId);
        this.timerId = 0;
        global.stage.disconnect(this.stageId);
        this.close();
        this.box.get_children().forEach(c => this._toPanel(c._delegate));
        Array.from(this.managed.keys()).forEach(a => this._release(a));
        Main.layoutManager.removeChrome(this.box);
        Main.layoutManager.removeChrome(this.overlay);
        this.box.destroy();
        this.overlay.destroy();
    }
}

function main(metadata, orientation, panelHeight, instanceId) {
    return new WLikeSystray(metadata, orientation, panelHeight, instanceId);
}
