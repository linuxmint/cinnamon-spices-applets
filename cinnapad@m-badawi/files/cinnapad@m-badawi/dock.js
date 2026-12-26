// The dock item: a normal app launcher that opens the grid, pinned to the window list.
// Other docks, such as Plank, can use the same launcher.
const Gio = imports.gi.Gio;
const GLib = imports.gi.GLib;
const Main = imports.ui.main;
const Cinnamon = imports.gi.Cinnamon;
const ByteArray = imports.byteArray;

const {getCurrentExtension} = imports.ui.extension; // Cinnamon 6.8 and newer; before that, require()
const load = name => getCurrentExtension ? getCurrentExtension().imports[name] : require('./' + name);
const {_} = load('i18n');
const {inDataDir} = load('store');

var DOCK_ID = 'cinnapad.desktop';
const OBJECT_PATH = '/org/Cinnamon/CinnaPad';
const IFACE = `<node><interface name="org.Cinnamon.CinnaPad">
    <method name="Toggle"/>
</interface></node>`;
const WINDOW_LIST = 'grouped-window-list@cinnamon.org';
const FILE_MANAGERS = ['nemo.desktop', 'org.gnome.Nautilus.desktop', 'thunar.desktop'];

const windowLists = () => Main.AppletManager.getRunningInstancesForUuid(WINDOW_LIST)
    .filter(list => list && list.pinnedFavorites);

const pinnedIn = (list, id) => list.pinnedFavorites._favorites.some(f => f.id === id);

var hasDock = () => windowLists().length > 0;

var isPinned = id => windowLists().some(list => pinnedIn(list, id));

function setPinned(id, pinned) {
    windowLists().forEach(list => {
        if (pinnedIn(list, id) === pinned)
            return;
        if (pinned)
            list.pinnedFavorites.addFavorite({appId: id, app: Cinnamon.AppSystem.get_default().lookup_app(id), pos: -1});
        else
            list.pinnedFavorites.removeFavorite(id);
    });
}

var Dock = class Dock {
    constructor(uuid, toggle) {
        this.uuid = uuid;
        this.path = GLib.build_filenamev([GLib.get_user_data_dir(), 'applications', DOCK_ID]);
        this._toPin = inDataDir('dock-item-to-pin'); // exists until the launcher has been pinned
        this._timer = 0;
        // what the launcher calls
        this._dbus = Gio.DBusExportedObject.wrapJSObject(IFACE, {Toggle: toggle});
        this._dbus.export(Gio.DBus.session, OBJECT_PATH);
    }

    _launcher(icon) {
        return [
            '[Desktop Entry]',
            'Type=Application',
            'Name=CinnaPad',
            `Comment=${_('Show all apps')}`,
            `Exec=gdbus call --session --dest org.Cinnamon --object-path ${OBJECT_PATH} --method org.Cinnamon.CinnaPad.Toggle`,
            `Icon=${icon}`,
            'Terminal=false',
            'StartupNotify=false',
            'Categories=Utility;',
            'Actions=settings;',
            '',
            '[Desktop Action settings]',
            `Name=${_('CinnaPad settings')}`,
            `Exec=xlet-settings applet ${this.uuid}`,
            '',
        ].join('\n');
    }

    show(icon) {
        const exists = path => GLib.file_test(path, GLib.FileTest.EXISTS);
        const text = this._launcher(icon), isNew = !exists(this.path);
        const changed = isNew || ByteArray.toString(GLib.file_get_contents(this.path)[1]) !== text;
        if (changed) {
            GLib.mkdir_with_parents(GLib.path_get_dirname(this.path), 0o755);
            GLib.file_set_contents(this.path, text);
        }
        if (isNew) {
            GLib.mkdir_with_parents(GLib.path_get_dirname(this._toPin), 0o755);
            GLib.file_set_contents(this._toPin, '');
        }
        // it's pinned only once, so that it doesn't come back after the user unpins it
        if (exists(this._toPin))
            this._whenKnown(() => this._pin());
        else if (changed)
            this._whenKnown(() => this._refresh(), 2000);
    }

    hide() {
        this._stopWaiting();
        setPinned(DOCK_ID, false);
        GLib.unlink(this.path);
        GLib.unlink(this._toPin);
    }

    // Cinnamon needs a moment to notice a new launcher.
    _whenKnown(callback, delay = 300) {
        this._stopWaiting();
        let tries = 30;
        this._timer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, delay, () => {
            if (!Cinnamon.AppSystem.get_default().lookup_app(DOCK_ID) && tries--)
                return GLib.SOURCE_CONTINUE;
            this._timer = 0;
            callback();
            return GLib.SOURCE_REMOVE;
        });
    }

    _stopWaiting() {
        if (this._timer)
            GLib.source_remove(this._timer);
        this._timer = 0;
    }

    _pin() {
        const app = Cinnamon.AppSystem.get_default().lookup_app(DOCK_ID);
        // On an account that had no folder for launchers yet, Cinnamon only finds them from the next
        // login on. The file stays, so that it's pinned then.
        if (!app)
            return;
        GLib.unlink(this._toPin);
        windowLists().forEach(list => {
            if (pinnedIn(list, DOCK_ID))
                return;
            // after the file manager, where macOS has it
            const first = list.pinnedFavorites._favorites[0];
            const pos = first && FILE_MANAGERS.includes(first.id) ? 1 : 0;
            list.pinnedFavorites.addFavorite({appId: DOCK_ID, app, pos});
            list.pinnedFavorites.onFavoritesChange();
        });
    }

    // Shows a changed icon.
    _refresh() {
        windowLists().forEach(list => {
            if (pinnedIn(list, DOCK_ID))
                list.pinnedFavorites.onFavoritesChange();
        });
    }

    destroy() {
        this._stopWaiting();
        this._dbus.unexport();
    }
};
