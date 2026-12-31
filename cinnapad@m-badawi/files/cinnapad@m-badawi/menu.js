// The right-click menu. The actions are adapted from Cinnamenu (fredcw).
const Gio = imports.gi.Gio;
const GLib = imports.gi.GLib;
const Clutter = imports.gi.Clutter;
const St = imports.gi.St;
const Main = imports.ui.main;
const Util = imports.misc.util;
const AppFavorites = imports.ui.appFavorites;
const {changeModeGFile} = imports.misc.fileUtils;

const {getCurrentExtension} = imports.ui.extension; // Cinnamon 6.8 and newer; before that, require()
const load = name => getCurrentExtension ? getCurrentExtension().imports[name] : require('./' + name);
const {_} = load('i18n');
const {paths} = load('store');
const {ownSource, showInFolder} = load('sources');
const {hasDock, isPinned, setPinned} = load('dock');

const SEPARATOR = null;
const SUBMENU_DELAY = 130; // ms; lets the pointer cross other entries on its way into a submenu

// One column of entries: the menu itself, or a submenu.
class MenuPanel {
    constructor(menu, entries, parent) {
        this.menu = menu;
        this.parent = parent;
        this.leftward = parent ? parent.leftward : false; // once there's no room, go on to the left
        this.child = null;
        this.rows = [];
        this.current = null;

        this.frame = new St.ScrollView({style_class: 'cinnapad-menu', reactive: true});
        this.frame.set_policy(St.PolicyType.NEVER, St.PolicyType.NEVER);
        this.box = new St.BoxLayout({vertical: true});
        this.frame.add_actor(this.box);
        this.frame.connect('button-press-event', () => Clutter.EVENT_STOP);
        this.frame.connect('button-release-event', () => Clutter.EVENT_STOP);
        // keep room for the check mark if any of the entries can have one
        const checks = entries.some(entry => entry && entry[2] !== undefined);
        entries.forEach(entry => this._add(entry, checks));
        menu.actor.add_actor(this.frame);
    }

    _add(entry, checks) {
        if (entry === SEPARATOR) {
            this.box.add_actor(new St.Widget({style_class: 'cinnapad-menu-separator', x_expand: true}));
            return;
        }
        const [label, callback, checked, {icon, subtitle, shortcut, submenu} = {}] = entry;
        if (!callback && !submenu) {
            this.box.add_actor(new St.Label({text: label, style_class: 'cinnapad-menu-heading'}));
            return;
        }
        const symbol = (name, style) => new St.Icon({icon_name: name, icon_type: St.IconType.SYMBOLIC,
                                                     icon_size: 14, style_class: style});
        const actor = new St.BoxLayout({style_class: 'cinnapad-menu-item', reactive: true, x_expand: true});
        if (checks) {
            const mark = symbol('object-select-symbolic', 'cinnapad-menu-icon');
            mark.opacity = checked ? 255 : 0;
            actor.add_actor(mark);
        }
        if (icon)
            actor.add_actor(symbol(icon, 'cinnapad-menu-icon'));
        const texts = new St.BoxLayout({vertical: true, x_expand: true, y_align: Clutter.ActorAlign.CENTER});
        texts.add_actor(new St.Label({text: label}));
        if (subtitle)
            texts.add_actor(new St.Label({text: subtitle, style_class: 'cinnapad-menu-subtitle'}));
        actor.add_actor(texts);
        if (shortcut) {
            actor.add_actor(new St.Label({text: shortcut, style_class: 'cinnapad-menu-shortcut',
                                          y_align: Clutter.ActorAlign.CENTER}));
        }
        if (submenu)
            actor.add_actor(new St.Icon({
                gicon: new Gio.FileIcon({file: Gio.File.new_for_path(paths.applet + '/icons/chevron-symbolic.svg')}),
                icon_size: 11, style_class: 'cinnapad-menu-arrow', y_align: Clutter.ActorAlign.CENTER,
            }));

        const row = {actor, callback, submenu};
        actor.connect('enter-event', () => this._onEnter(row));
        actor.connect('button-release-event', () => { this.activate(row); return Clutter.EVENT_STOP; });
        this.rows.push(row);
        this.box.add_actor(actor);
    }

    // x and y: relative to the covered area. otherX: where its right side goes if it doesn't fit.
    place(x, y, otherX) {
        const {width, height} = this.menu.actor;
        const [, w] = this.frame.get_preferred_width(-1);
        let [, h] = this.frame.get_preferred_height(w);
        if (h > height - 16) { // only then, because a scrollbar takes up room even while it's hidden
            h = height - 16;
            this.frame.set_policy(St.PolicyType.NEVER, St.PolicyType.AUTOMATIC);
        }
        this.frame.set_size(w, h);
        if (x + w > width - 8)
            this.leftward = true;
        if (this.leftward)
            x = otherX - w >= 8 ? otherX - w : Math.min(x, width - 8 - w);
        y = Math.max(8, Math.min(y, height - 8 - h));
        this.frame.set_position(Math.round(x), Math.round(y));
        this.frame.opacity = 0;
        this.frame.ease({opacity: 255, duration: 100, mode: Clutter.AnimationMode.EASE_OUT_QUAD});
    }

    _onEnter(row) {
        this.menu.later(0);
        this.select(row);
        if (this.child && this.child.row !== row || row.submenu && !this.child) {
            this.menu.later(this.child ? SUBMENU_DELAY * 2 : SUBMENU_DELAY, () => {
                if (this.current === row)
                    this.openChild(row);
            });
        }
        return Clutter.EVENT_PROPAGATE;
    }

    select(row) {
        if (this.current)
            this.current.actor.remove_style_pseudo_class('active');
        this.current = row;
        if (row)
            row.actor.add_style_pseudo_class('active');
        // back in this column: what was selected further on no longer counts
        if (this.child && this.child.row !== row)
            this.child.select(null);
        if (this.parent && row)
            this.parent.select(this.row);
    }

    // Opens the submenu of a row, or closes the one that is open if the row has none.
    openChild(row) {
        if (this.child && this.child.row === row)
            return;
        this.closeChild();
        if (!row.submenu)
            return;
        this.child = new MenuPanel(this.menu, row.submenu, this);
        this.child.row = row;
        const [x, y] = row.actor.get_transformed_position();
        const [ox, oy] = this.menu.actor.get_transformed_position();
        const inset = 4 * global.ui_scale;
        this.child.place(this.frame.x + this.frame.width - inset, y - oy - 7 * global.ui_scale, this.frame.x + inset);
    }

    closeChild() {
        if (!this.child)
            return;
        this.child.closeChild();
        this.child.frame.destroy();
        this.child = null;
    }

    activate(row) {
        this.menu.later(0);
        if (row.submenu) {
            this.select(row);
            this.openChild(row);
        } else {
            this.menu.close();
            row.callback();
        }
    }

    move(step) {
        const from = this.current ? this.rows.indexOf(this.current) : step > 0 ? -1 : this.rows.length;
        this.select(this.rows[(from + step + this.rows.length) % this.rows.length]);
    }
}

var ContextMenu = class ContextMenu {
    // entries: [label, callback, checked, options], or SEPARATOR. Options can have an icon, a subtitle,
    // a shortcut to show, and a submenu, which is another list of entries. An entry with neither a
    // callback nor a submenu is a heading.
    constructor(parent, entries, stageX, stageY) {
        // covers the whole screen, so that a click anywhere else closes the menu
        this.actor = new St.Widget({reactive: true, width: parent.width, height: parent.height});
        this.actor.connect('button-press-event', () => { this.close(); return Clutter.EVENT_STOP; });
        this.actor.connect('button-release-event', () => Clutter.EVENT_STOP);
        this.actor.connect('scroll-event', () => Clutter.EVENT_STOP);
        this._timer = 0;
        parent.add_actor(this.actor);
        this.panel = new MenuPanel(this, entries, null);
        const [px, py] = parent.get_position();
        this.panel.place(stageX - px, stageY - py, stageX - px);
    }

    // Runs something after a while, instead of what was still waiting. Without a callback: nothing.
    later(ms, callback) {
        if (this._timer)
            GLib.source_remove(this._timer);
        this._timer = !callback ? 0 : GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
            this._timer = 0;
            callback();
            return GLib.SOURCE_REMOVE;
        });
    }

    // Any key that isn't used here closes the menu.
    onKey(symbol) {
        this.later(0);
        // the last column in which something is selected
        let panel = this.panel;
        while (panel.child && panel.child.current)
            panel = panel.child;
        const row = panel.current;
        switch (symbol) {
        case Clutter.KEY_Up:
            panel.move(-1);
            break;
        case Clutter.KEY_Down:
            panel.move(1);
            break;
        case Clutter.KEY_Right:
            if (row && row.submenu) {
                panel.openChild(row);
                panel.child.move(1);
            }
            break;
        case Clutter.KEY_Left:
            if (panel.parent)
                panel.parent.closeChild();
            break;
        case Clutter.KEY_Return:
        case Clutter.KEY_KP_Enter:
            if (row && row.submenu) {
                panel.openChild(row);
                panel.child.move(1);
            } else if (row) {
                panel.activate(row);
            }
            break;
        default:
            this.close();
        }
    }

    close() {
        if (!this.actor)
            return;
        this.later(0);
        const actor = this.actor;
        this.actor = null;
        actor.reactive = false;
        for (let panel = this.panel; panel; panel = panel.child) {
            panel.frame.reactive = false;
            panel.rows.forEach(row => { row.actor.reactive = false; });
        }
        actor.ease({opacity: 0, duration: 100, mode: Clutter.AnimationMode.EASE_OUT_QUAD,
                    onStopped: () => actor.destroy()});
        if (this.onClosed)
            this.onClosed();
    }
};

// Menu entries for an app. `close` closes the whole launcher.
// actions: see Overlay.
function appEntries(item, close, actions) {
    const app = item.app, info = app.get_app_info(), file = info.get_filename();
    const entries = [];

    if (Main.gpu_offload_supported) {
        entries.push([_('Run with NVIDIA GPU'), () => {
            close();
            try {
                app.launch_offloaded(0, [], -1);
            } catch (e) {
                global.logError('CinnaPad: cannot launch with the dedicated GPU', e);
            }
        }]);
    }
    info.list_actions().forEach(action => {
        entries.push([info.get_action_name(action), () => {
            close();
            info.launch_action(action, global.create_app_launch_context());
        }]);
    });
    if (entries.length)
        entries.push(SEPARATOR);

    const favorites = AppFavorites.getAppFavorites();
    entries.push(favorites.isFavorite(item.id)
        ? [_('Remove from favorites'), () => favorites.removeFavorite(item.id)]
        : [_('Add to favorites'), () => favorites.addFavorite(item.id)]);

    if (hasDock()) {
        entries.push(isPinned(item.id)
            ? [_('Remove from dock'), () => setPinned(item.id, false)]
            : [_('Add to dock'), () => setPinned(item.id, true)]);
    }
    const launcher = Main.AppletManager.get_role_provider(Main.AppletManager.Roles.PANEL_LAUNCHER);
    if (launcher && !launcher.pinnedFavorites) // otherwise it is the dock from above
        entries.push([_('Add to panel'), () => launcher.acceptNewLauncher(item.id)]);

    const desktop = GLib.get_user_special_dir(GLib.UserDirectory.DIRECTORY_DESKTOP);
    if (desktop && file) {
        entries.push([_('Add to desktop'), () => {
            const source = Gio.file_new_for_path(file);
            const target = Gio.file_new_for_path(desktop + '/' + source.get_basename());
            try {
                source.copy(target, Gio.FileCopyFlags.NONE, null, null);
                changeModeGFile(target, '755');
            } catch (e) {
                Main.notify('CinnaPad', e.message);
            }
        }]);
    }
    if (file) {
        entries.push(SEPARATOR);
        entries.push([_('Properties'), () => {
            close();
            Util.spawn(['cinnamon-desktop-editor', '-mlauncher', '-o', file]);
        }]);
        const own = ownSource(info);
        if (own) {
            entries.push([_('Show in folder'), () => { close(); showInFolder(own.path); }]);
            // An app in a watched folder would come back as long as the file is there.
            entries.push(own.inFolder ? [_('Move to trash…'), () => {
                close();
                actions.removeApp(item.name, _('Move %s to the trash?').format(item.name),
                    () => Gio.File.new_for_path(own.path).trash(null));
            }] : [_('Remove from CinnaPad…'), () => {
                close();
                actions.removeApp(item.name,
                    _('Remove %s from CinnaPad? The app itself is not deleted.').format(item.name),
                    () => actions.forgetApp(item.id));
            }]);
        } else if (GLib.find_program_in_path('cinnamon-remove-application')) {
            entries.push([_('Uninstall…'), () => {
                close();
                Util.spawn(['cinnamon-remove-application', file]);
            }]);
        }
    }
    return entries;
}
