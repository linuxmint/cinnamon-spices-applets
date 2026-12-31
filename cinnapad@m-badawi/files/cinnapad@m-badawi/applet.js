const Applet = imports.ui.applet;
const Cinnamon = imports.gi.Cinnamon;
const GLib = imports.gi.GLib;
const Main = imports.ui.main;
const Settings = imports.ui.settings;
const FileDialog = imports.misc.fileDialog;
const ModalDialog = imports.ui.modalDialog;
const Extension = imports.ui.extension;
const Util = imports.misc.util;
const {SignalManager} = imports.misc.signalManager;

const {getCurrentExtension} = imports.ui.extension; // Cinnamon 6.8 and newer; before that, require()
const load = name => getCurrentExtension ? getCurrentExtension().imports[name] : require('./' + name);
const {_} = load('i18n');
const {Model} = load('model');
const {Overlay} = load('overlay');
const {Dock} = load('dock');
const {resolveIcon, setAppletIcon} = load('appletIcon');
const {HotCorner, Pinch} = load('triggers');
const {AppSources} = load('sources');
const {ScreenLock} = load('lock');
const {inDataDir, paths} = load('store');
const Transfer = load('transfer');

// changing any of these builds the grid again
const GRID_SETTINGS = ['display-mode', 'show-panels', 'show-dock', 'dock-panel', 'screen', 'columns', 'rows', 'window-size', 'window-columns',
    'window-rows', 'scroll-direction', 'icon-scale', 'hide-names', 'dim', 'blur'];
const SORT_SETTINGS = ['sort', 'sort-reversed', 'folders-first', 'hidden-apps', 'search-hidden'];
// these are only looked at when they're needed
const PLAIN_SETTINGS = ['animation-time', 'folder-scroll', 'search-windows', 'return-home', 'close-on-empty', 'organize-by',
    'organize-reversed', 'organize-folders', 'organize-inside', 'organize-ungroup'];
const FINGERS = {'off': [], '3': [3], '4-5': [4, 5], '5': [5]};
const LOGIN_QUIET = 15; // seconds in which apps that start don't count as opened by the user

class CinnaPadApplet extends Applet.IconApplet {
    constructor(metadata, orientation, panelHeight, instanceId) {
        super(orientation, panelHeight, instanceId);
        this.setAllowedLayout(Applet.AllowedLayout.BOTH);
        this.uuid = metadata.uuid;
        this._toggleName = this.uuid + '-toggle';
        this.dir = paths.applet = metadata.path;
        this.set_applet_tooltip('CinnaPad');

        this.config = {};
        this.settings = new Settings.AppletSettings(this.config, metadata.uuid, instanceId);
        this._applied = {};
        // up to version 1.2, one setting was for both
        if (!this.settings.getValue('dock-separate')) {
            this.settings.setValue('show-dock', this.settings.getValue('show-panels'));
            this.settings.setValue('dock-separate', true);
        }
        const bind = (keys, apply) => keys.forEach(key => this._bindSetting(key, apply));
        bind(GRID_SETTINGS, () => this._rebuild());
        bind(SORT_SETTINGS, () => this._applySorting());
        bind(PLAIN_SETTINGS, () => {});
        bind(['hot-corner', 'hot-corner-key', 'hot-corner-close', 'pinch'], () => this._applyTriggers());
        bind(['panel-item', 'panel-icon'], () => this._applyPanelIcon());
        bind(['dock-item', 'dock-icon'], () => this._applyDock());
        bind(['toggle-key'], () => this._bindKey());
        bind(['app-folders'], () => this.sources.watch(this.config.appFolders));
        this._applyPanelIcon();

        this.model = new Model(this.dir);
        this._updateModel();
        // A pinch or the hot corner must not open it behind the lock screen, and an open grid holds the
        // keyboard, which the lock screen needs.
        this.lock = new ScreenLock(() => this.overlay.close(true));
        this.model.onStatsChanged = () => this.overlay.statsChanged();
        this.overlay = new Overlay(this.model, this.config, {
            set: (key, value) => this._setFromGrid(key, value),
            setHidden: (ids, hidden) => this._setHidden(ids, hidden),
            setSort: (sort, reversed) => this._setSortFromGrid(sort, reversed),
            toggleName: this._toggleName,
            openSettings: (page = 0) => Util.spawn(['xlet-settings', 'applet', this.uuid, '-t', String(page)]),
            restart: () => this._restart(),
            quit: () => this._quit(),
            opened: () => this.corner.opened(),
            addApp: () => this.addApp(),
            removeApp: (name, question, remove) => this._removeApp(name, question, remove),
            forgetApp: id => this.sources.remove(id),
            isLocked: () => this.lock.active,
        });
        this.dock = new Dock(metadata.uuid, () => this.overlay.toggle());
        this._bindKey();
        this.corner = new HotCorner(this.overlay);
        this.pinch = new Pinch(() => this.overlay.open(), () => this.overlay.close());
        this._applyTriggers();

        this.signals = new SignalManager(null);
        this.signals.connect(this.model.appSystem, 'installed-changed', () => this._queueReload());
        this.signals.connect(this.model.appSystem, 'app-state-changed', (system, app) => this._onAppState(app));
        this._started = GLib.get_monotonic_time();
        this._queuePrepare(1500);
        this.sources = new AppSources(this.dir);
        this.sources.watch(this.config.appFolders);
    }

    // Keeps a setting in this.config, under its name in camel case, and calls apply when it changes.
    _bindSetting(key, apply) {
        this._applied[key] = JSON.stringify(this.settings.getValue(key));
        this.settings.bind(key, key.replace(/-(.)/g, (m, c) => c.toUpperCase()), () => {
            // Cinnamon before 6.6 also reports the changes that are made here.
            const value = JSON.stringify(this.settings.getValue(key));
            if (value !== this._applied[key]) {
                this._applied[key] = value;
                apply();
            }
        });
    }

    // Changes a setting without calling its apply function.
    _set(key, value) {
        this._applied[key] = JSON.stringify(value);
        this.settings.setValue(key, value);
    }

    on_applet_added_to_panel() {
        this._applyDock();
    }

    _bindKey() {
        const name = this._toggleName;
        Main.keybindingManager.removeHotKey(name); // adding does nothing if the new shortcut is empty
        Main.keybindingManager.addHotKey(name, this.config.toggleKey, () => this.overlay.toggle(true));
    }

    _applyPanelIcon() {
        setAppletIcon(this, this.config.panelIcon, this.dir);
        this.actor.visible = this.config.panelItem;
    }

    _applyDock() {
        if (this.config.dockItem)
            this.dock.show(resolveIcon(this.config.dockIcon, this.dir));
        else
            this.dock.hide();
    }

    _applyTriggers() {
        this.corner.configure(this.config.hotCorner, this.config.hotCornerKey, this.config.hotCornerClose);
        this.pinch.configure(FINGERS[this.config.pinch] || []);
    }

    _updateModel() {
        const {model, config} = this;
        model.hidden = new Set(config.hiddenApps);
        model.searchHidden = config.searchHidden;
        model.setSort(config.sort); // first, because the custom order starts out as what was shown
        model.reversed = config.sortReversed;
        model.foldersFirst = config.foldersFirst;
    }

    _applySorting() {
        this._updateModel();
        this._rebuild();
    }

    // A setting that was changed in the menu of the grid, which stays open.
    _setFromGrid(key, value) {
        this._set(key, value);
        this.overlay.rebuild();
        this.overlay.open();
    }

    _setSortFromGrid(sort, reversed) {
        this._set('sort-reversed', reversed);
        this._set('sort', sort);
        this._updateModel();
        this.overlay.appsChanged();
    }

    // Both of these end this applet, so they wait until whatever called them is done.
    _restart() {
        GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
            Extension.reloadExtension(this.uuid, Extension.Type.APPLET);
            return GLib.SOURCE_REMOVE;
        });
    }

    _quit() {
        const question = _('Turn off CinnaPad?') + '\n\n' +
            _('Your folders, names and settings are kept. To use it again, add it in System Settings under Applets.');
        new ModalDialog.ConfirmDialog(question, () => {
            GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
                const enabled = global.settings.get_strv('enabled-applets');
                global.settings.set_strv('enabled-applets', enabled.filter(entry => !entry.includes(`:${this.uuid}:`)));
                return GLib.SOURCE_REMOVE;
            });
        }).open();
    }

    _setHidden(ids, hidden) {
        const all = new Set(this.config.hiddenApps);
        ids.forEach(id => hidden ? all.add(id) : all.delete(id));
        this._set('hidden-apps', [...all]);
        this._updateModel();
    }

    _rebuild() {
        this.overlay.rebuild();
        this._queuePrepare(500);
    }

    // Build the grid ahead of time, so that the first opening is as quick as the others.
    _queuePrepare(delay) {
        this._cancelPrepare();
        this._prepareId = GLib.timeout_add(GLib.PRIORITY_LOW, delay, () => {
            this._prepareId = 0;
            this.overlay.warmUp();
            return GLib.SOURCE_REMOVE;
        });
    }

    _cancelPrepare() {
        if (this._prepareId)
            GLib.source_remove(this._prepareId);
        this._prepareId = 0;
    }

    // An upgrade can signal many changes in a row; wait for it to calm down.
    _queueReload() {
        if (this._reloadId)
            GLib.source_remove(this._reloadId);
        this._reloadId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 700, () => {
            this._reloadId = 0;
            this.model.reloadApps();
            this.overlay.appsChanged();
            if (!this.overlay.isOpen)
                this._queuePrepare(1000);
            return GLib.SOURCE_REMOVE;
        });
    }

    // Counts every start of an app, also from the dock or another menu. When Cinnamon itself
    // starts, apps that were already open seem to start too, so those are skipped.
    _onAppState(app) {
        if (app.state !== Cinnamon.AppState.RUNNING ||
                GLib.get_monotonic_time() - this._started < LOGIN_QUIET * 1e6)
            return;
        this.model.recordOpened(app.get_id());
        if (['last-opened', 'usage'].includes(this.config.sort))
            this.overlay.statsChanged();
    }

    // ---- apps without a launcher ----

    // Called by the button on the settings page, and from the menu.
    addApp() {
        const apps = new FileDialog.Filter(_('Apps'));
        ['*.AppImage', '*.appimage', '*.sh', '*.py', '*.run', '*.desktop'].forEach(p => apps.addPattern(p));
        const all = new FileDialog.Filter(_('All files'));
        all.addPattern('*');
        FileDialog.open(output => {
            const path = output.trim();
            if (path)
                this.sources.add(path, result => this._onAdded(path, result));
        }, {directory: '~', filters: [apps, all]});
    }

    _onAdded(path, {error, detail, id, name, edit}) {
        if (error) {
            const reasons = {
                'exists': _('This app already has a launcher.'),
                'not-found': _('The file could not be found.'),
                'not-runnable': _('This file is not an app that can be run.'),
            };
            Main.notifyError('CinnaPad', reasons[error] || _('The app could not be added: %s').format(detail));
            return;
        }
        Main.notify('CinnaPad', _('%s was added.').format(name));
        // a script has no name or icon of its own, and may need a terminal, so let the user fill those in
        if (edit) {
            const launcher = GLib.build_filenamev([GLib.get_user_data_dir(), 'applications', id]);
            Util.spawn(['cinnamon-desktop-editor', '-mlauncher', '-o', launcher]);
        }
    }

    _removeApp(name, question, remove) {
        new ModalDialog.ConfirmDialog(question, () => {
            try {
                remove();
            } catch (e) {
                Main.notifyError('CinnaPad', _('%s could not be removed: %s').format(name, e.message));
            }
        }).open();
    }

    // ---- changing the whole layout ----

    _backup(name) {
        const path = inDataDir(name);
        Transfer.exportTo(path, this.settings, this.model.layout);
        return path;
    }

    // Asks first, and keeps a copy that can be imported again.
    _replaceLayout(question, backupName, change) {
        new ModalDialog.ConfirmDialog(`${question}\n\n${_('A copy of what you have now is saved first.')}`, () => {
            try {
                const backup = this._backup(backupName);
                change();
                this._applySorting();
                Main.notify('CinnaPad', _('Done. To undo it, import %s').format(backup));
            } catch (e) {
                Main.notifyError('CinnaPad', _('The layout was not changed: %s').format(e.message));
            }
        }).open();
    }

    // Called by the button on the settings page.
    reorganize() {
        const {organizeBy, organizeReversed, organizeFolders, organizeInside, organizeUngroup} = this.config;
        this._replaceLayout(_('Reorganize all apps? This replaces your custom order.'), 'before-reorganize.json', () => {
            this.model.reorganize({by: organizeBy, reversed: organizeReversed, folders: organizeFolders,
                                   inside: organizeInside, ungroup: organizeUngroup});
            this._set('sort', 'manual');
        });
    }

    // Called by the button on the settings page.
    resetLayout() {
        this._replaceLayout(_('Remove all folders, app names, your custom order and the list of hidden apps?'),
            'before-reset.json', () => {
                this.model.setLayout({});
                this._set('hidden-apps', []);
                this._set('sort', 'alphabetical');
            });
    }

    // ---- import and export ----

    _fileFilter() {
        const filter = new FileDialog.Filter(_('CinnaPad settings'));
        filter.addPattern('*.json');
        return [filter];
    }

    // Called by the button on the settings page.
    exportSettings() {
        FileDialog.save(output => {
            let path = output.trim();
            if (!path)
                return;
            if (!path.endsWith('.json'))
                path += '.json';
            try {
                Transfer.exportTo(path, this.settings, this.model.layout);
                Main.notify('CinnaPad', _('Settings exported to %s').format(path));
            } catch (e) {
                Main.notifyError('CinnaPad', _('The settings could not be exported: %s').format(e.message));
            }
        }, {directory: '~', name: 'cinnapad-settings.json', filters: this._fileFilter()});
    }

    // Called by the button on the settings page.
    importSettings() {
        FileDialog.open(output => {
            const path = output.trim();
            if (path)
                this._importFrom(path);
        }, {directory: '~', filters: this._fileFilter()});
    }

    _importFrom(path) {
        try {
            const {values, layout} = Transfer.parse(path, this.settings);
            if (!('show-dock' in values) && 'show-panels' in values)
                values['show-dock'] = values['show-panels']; // a file from version 1.2 or older
            const backup = this._backup('before-import.json');
            if (layout)
                this.model.setLayout(layout);
            Object.entries(values).forEach(([key, value]) => this._set(key, value));
            // setting values from here doesn't run the callbacks above
            this._applySorting();
            this._applyPanelIcon();
            this._applyDock();
            this._applyTriggers();
            this._bindKey();
            this.sources.watch(this.config.appFolders);
            Main.notify('CinnaPad', _('Settings imported. Your previous ones are in %s').format(backup));
        } catch (e) {
            Main.notifyError('CinnaPad', _('The settings could not be imported: %s').format(e.message));
        }
    }

    on_applet_clicked() {
        this.overlay.toggle();
    }

    on_applet_removed_from_panel() {
        // The dock item can't do anything without the applet. This also runs when Cinnamon reloads or
        // moves the applet, but then it is still in the list.
        const enabled = global.settings.get_strv('enabled-applets');
        if (!enabled.some(entry => entry.includes(`:${this.uuid}:`)))
            this.dock.hide();
        Main.keybindingManager.removeHotKey(this._toggleName);
        this.signals.disconnectAllSignals();
        this._cancelPrepare();
        if (this._reloadId)
            GLib.source_remove(this._reloadId);
        this.lock.destroy();
        this.corner.destroy();
        this.pinch.destroy();
        this.sources.destroy();
        this.overlay.destroy();
        this.dock.destroy();
        this.settings.finalize();
    }
}

function main(metadata, orientation, panelHeight, instanceId) {
    return new CinnaPadApplet(metadata, orientation, panelHeight, instanceId);
}
