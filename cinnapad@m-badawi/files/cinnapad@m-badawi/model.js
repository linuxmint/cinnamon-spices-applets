// Apps, names, folders, sorting and search. Nothing in here touches the screen.
// App loading is adapted from Cinnamenu (fredcw).
const GLib = imports.gi.GLib;
const Gio = imports.gi.Gio;
const CMenu = imports.gi.CMenu;
const Cinnamon = imports.gi.Cinnamon;

const {getCurrentExtension} = imports.ui.extension; // Cinnamon 6.8 and newer; before that, require()
const load = name => getCurrentExtension ? getCurrentExtension().imports[name] : require('./' + name);
const {inDataDir, readJson, writeJson} = load('store');
const {DOCK_ID} = load('dock');
const {_} = load('i18n');

const LAYOUT_FILE = inDataDir('layout.json'); // folders, names and the custom order
const STATS_FILE = inDataDir('stats.json');   // when apps were added and opened
const REINSTALL_GAP = 3600; // an app that was gone for this long (seconds) counts as new

const now = () => Math.floor(Date.now() / 1000);

const byName = (a, b) =>
    a.name.localeCompare(b.name, undefined, {sensitivity: 'base', numeric: true}) ||
    a.id.localeCompare(b.id);

const total = (item, key, combine) => item.kind === 'folder'
    ? item.apps.reduce((sum, app) => combine(sum, app[key]), 0) : item[key];

const COMPARE = {
    'alphabetical': byName,
    'date-added': (a, b) => total(b, 'added', Math.max) - total(a, 'added', Math.max) || byName(a, b),
    'last-opened': (a, b) => total(b, 'opened', Math.max) - total(a, 'opened', Math.max) || byName(a, b),
    'usage': (a, b) => total(b, 'count', (x, y) => x + y) - total(a, 'count', (x, y) => x + y) || byName(a, b),
};

var fold = s => (s || '').normalize('NFKD').replace(/[̀-ͯ]/g, '').toLocaleLowerCase();

const isText = x => typeof x === 'string';
const isTextList = x => Array.isArray(x) && x.every(isText);

// Returns a complete, well-formed layout, whatever it is given.
function cleanLayout(data) {
    data = data && typeof data === 'object' ? data : {};
    const seen = new Set();
    const folders = (Array.isArray(data.folders) ? data.folders : [])
        .filter(f => f && isText(f.id) && f.id.startsWith('folder:') && isText(f.name) && isTextList(f.apps))
        .map(f => ({id: f.id, name: f.name, apps: f.apps.filter(id => !seen.has(id) && seen.add(id))}));
    const names = {};
    Object.entries(data.names && typeof data.names === 'object' ? data.names : {})
        .forEach(([id, name]) => { if (isText(name) && name.trim()) names[id] = name.trim(); });
    return {folders, names, order: isTextList(data.order) ? [...new Set(data.order)] : []};
}

var Model = class Model {
    constructor(dir) {
        this.dir = dir;
        this.appSystem = Cinnamon.AppSystem.get_default();
        this.apps = new Map(); // desktop id -> {kind: 'app', id, name, realName, category, app, added, opened, count}
        this.sort = 'alphabetical'; // a key of COMPARE, or 'manual'
        this.foldersFirst = false;
        this.reversed = false;
        this.hidden = new Set();    // ids of apps that aren't shown
        this.searchHidden = false;  // whether a search finds them
        this.layout = cleanLayout(this._read(LAYOUT_FILE));
        this.stats = {seeded: false, apps: {}, ...this._read(STATS_FILE)};
        this.reloadApps();
    }

    _read(file) {
        try {
            return readJson(file);
        } catch (e) {
            // Keep the unreadable file, so that the next save can't wipe out what's in it.
            global.logError('CinnaPad: cannot read ' + file, e);
            GLib.rename(file, file + '.broken');
            return null;
        }
    }

    _write(file, data) {
        try {
            writeJson(file, data);
        } catch (e) {
            global.logError('CinnaPad: cannot save ' + file, e);
        }
    }

    _save() {
        this._write(LAYOUT_FILE, this.layout);
    }

    // ---- apps ----

    reloadApps() {
        this.apps.clear();
        this._walk(this.appSystem.get_tree().get_root_directory(), null);
        this._updateAdded();
    }

    _walk(dir, category) {
        const iter = dir.iter();
        let type;
        while ((type = iter.next()) !== CMenu.TreeItemType.INVALID) {
            if (type === CMenu.TreeItemType.DIRECTORY) {
                const sub = iter.get_directory();
                if (!sub.get_is_nodisplay())
                    this._walk(sub, category || sub.get_name());
            } else if (type === CMenu.TreeItemType.ENTRY) {
                const id = iter.get_entry().get_desktop_file_id();
                if (this.apps.has(id) || id === DOCK_ID)
                    continue;
                const app = this.appSystem.lookup_app(id);
                if (app && !app.get_nodisplay()) {
                    const realName = app.get_name() || id;
                    this.apps.set(id, {
                        kind: 'app', id, realName, category, app,
                        name: this.layout.names[id] || realName,
                        added: 0, opened: 0, count: 0,
                    });
                }
            }
        }
    }

    renameApp(id, name) {
        const app = this.apps.get(id);
        name = name.trim();
        if (!app || name === app.name)
            return false;
        if (name && name !== app.realName)
            this.layout.names[id] = name;
        else
            delete this.layout.names[id];
        app.name = this.layout.names[id] || app.realName;
        this._save();
        return true;
    }

    isRenamed(id) {
        return id in this.layout.names;
    }

    // ---- when apps were added and opened ----

    _applyStats() {
        this.apps.forEach((app, id) => {
            const s = this.stats.apps[id] || {};
            app.added = s.added || 0;
            app.opened = s.opened || 0;
            app.count = s.count || 0;
        });
    }

    _updateAdded() {
        if (!this.stats.seeded) {
            this._seedAdded();
        } else {
            const stats = this.stats.apps, time = now();
            let changed = false;
            this.apps.forEach((app, id) => {
                const s = stats[id];
                if (!s || !s.added || (s.gone && time - s.gone > REINSTALL_GAP)) {
                    stats[id] = {...s, added: time};
                    changed = true;
                }
                if (stats[id].gone) { // only away for a moment, during an upgrade
                    delete stats[id].gone;
                    changed = true;
                }
            });
            Object.entries(stats).forEach(([id, s]) => {
                if (!this.apps.has(id) && !s.gone) {
                    s.gone = time;
                    changed = true;
                }
            });
            if (changed)
                this._write(STATS_FILE, this.stats);
        }
        this._applyStats();
    }

    // The first time, find out when the apps that are already there were installed.
    _seedAdded() {
        if (this._seeding)
            return;
        this._seeding = true;
        const byPath = {};
        this.apps.forEach((app, id) => {
            const info = app.app.get_app_info();
            if (info && info.get_filename())
                byPath[info.get_filename()] = id;
        });
        const done = dates => {
            this._seeding = false;
            const fallback = now();
            this.apps.forEach((app, id) => {
                this.stats.apps[id] = {added: fallback, ...this.stats.apps[id]};
            });
            Object.entries(dates).forEach(([path, date]) => {
                if (byPath[path])
                    this.stats.apps[byPath[path]].added = date;
            });
            this.stats.seeded = true;
            this._write(STATS_FILE, this.stats);
            this._applyStats();
            if (this.onStatsChanged)
                this.onStatsChanged();
        };
        try {
            const proc = Gio.Subprocess.new(['python3', this.dir + '/install-dates.py', ...Object.keys(byPath)],
                Gio.SubprocessFlags.STDOUT_PIPE);
            proc.communicate_utf8_async(null, null, (p, res) => {
                let dates = {};
                try {
                    dates = JSON.parse(p.communicate_utf8_finish(res)[1]);
                } catch (e) {
                    global.logError('CinnaPad: cannot find out when apps were installed', e);
                }
                done(dates);
            });
        } catch (e) {
            global.logError('CinnaPad: cannot find out when apps were installed', e);
            done({});
        }
    }

    recordOpened(id) {
        const app = this.apps.get(id);
        if (!app)
            return;
        const s = this.stats.apps[id] = this.stats.apps[id] || {};
        app.opened = s.opened = now();
        app.count = s.count = (s.count || 0) + 1;
        this._write(STATS_FILE, this.stats);
    }

    // ---- folders ----

    folder(id) {
        return this.layout.folders.find(f => f.id === id);
    }

    folderOf(appId) {
        return this.layout.folders.find(f => f.apps.includes(appId));
    }

    // Apps that aren't installed stay in the saved folder (they can vanish briefly during an
    // upgrade) but aren't shown.
    folderItems(folder) {
        const apps = folder.apps.filter(id => this.isShown(id)).map(id => this.apps.get(id));
        return this.sort === 'manual' ? apps : apps.sort(this._compare());
    }

    isShown(id) {
        return this.apps.has(id) && !this.hidden.has(id);
    }

    // How items compare in the current order, except for the custom order.
    _compare(sort = this.sort, reversed = this.reversed) {
        const compare = COMPARE[sort];
        return reversed ? (a, b) => compare(b, a) : compare;
    }

    _take(appId) {
        this.layout.folders.forEach(f => { f.apps = f.apps.filter(id => id !== appId); });
    }

    _dropEmpty() {
        this.layout.folders = this.layout.folders.filter(f => f.apps.some(id => this.apps.has(id)));
    }

    // Puts the apps in a new folder, which takes the place of the first one.
    createFolder(appIds) {
        const {folders, order} = this.layout;
        const base = appIds.map(id => this.apps.get(id)).filter(a => a && a.category)
            .map(a => a.category)[0] || _('New folder');
        let name = base;
        for (let n = 2; folders.some(f => f.name === name); n++)
            name = `${base} ${n}`;
        appIds.forEach(id => this._take(id));
        const folder = {id: 'folder:' + GLib.uuid_string_random(), name, apps: appIds.slice()};
        folders.push(folder);
        this.layout.order = order.filter(id => !appIds.slice(1).includes(id))
            .map(id => id === appIds[0] ? folder.id : id);
        this._dropEmpty();
        this._save();
        return folder;
    }

    addToFolder(folderId, appId) {
        const folder = this.folder(folderId);
        if (!folder || folder.apps.includes(appId))
            return;
        this._take(appId);
        folder.apps.push(appId);
        this.layout.order = this.layout.order.filter(id => id !== appId);
        this._dropEmpty();
        this._save();
    }

    removeFromFolder(appId) {
        const folder = this.folderOf(appId);
        if (!folder)
            return;
        // in the custom order it comes right after the folder it was in
        const at = this.layout.order.indexOf(folder.id);
        if (at >= 0)
            this.layout.order.splice(at + 1, 0, appId);
        this._take(appId);
        this._dropEmpty();
        this._save();
    }

    renameFolder(folderId, name) {
        const folder = this.folder(folderId);
        name = name.trim();
        if (!folder || !name || name === folder.name)
            return false;
        folder.name = name;
        this._save();
        return true;
    }

    deleteFolder(folderId) {
        const folder = this.folder(folderId);
        this.layout.order = this.layout.order.flatMap(id => id === folderId ? folder.apps : [id]);
        this.layout.folders = this.layout.folders.filter(f => f.id !== folderId);
        this._save();
    }

    // ---- what the grid shows ----

    items() {
        const inFolder = new Set();
        const folders = [];
        this.layout.folders.forEach(f => {
            const apps = this.folderItems(f);
            f.apps.forEach(id => inFolder.add(id));
            if (apps.length)
                folders.push({kind: 'folder', id: f.id, name: f.name, apps});
        });
        const apps = [...this.apps.values()].filter(a => !inFolder.has(a.id) && !this.hidden.has(a.id));
        if (this.sort === 'manual') {
            const rank = new Map(this.layout.order.map((id, i) => [id, i]));
            const place = item => rank.has(item.id) ? rank.get(item.id) : Infinity; // new apps go last
            return folders.concat(apps).sort((a, b) => {
                const x = place(a), y = place(b);
                return x === y ? byName(a, b) : x - y;
            });
        }
        const compare = this._compare();
        return this.foldersFirst
            ? folders.sort(compare).concat(apps.sort(compare))
            : folders.concat(apps).sort(compare);
    }

    setSort(sort) {
        if (sort !== 'manual' && !COMPARE[sort])
            sort = 'alphabetical';
        // The custom order starts out as whatever was on the screen before.
        if (sort === 'manual' && !this.layout.order.length) {
            this.layout.order = this.items().map(item => item.id);
            this._save();
        }
        this.sort = sort;
    }

    // Saves the order of the main grid, or of the apps in a folder.
    setOrder(ids, folderId) {
        const folder = folderId && this.folder(folderId);
        const old = folder ? folder.apps : this.layout.order;
        const order = ids.slice(), shown = new Set(ids);
        // things that aren't shown now, such as a hidden app or one being upgraded, keep their place
        old.forEach((id, i) => {
            if (!shown.has(id) && (folder || !this.folderOf(id)))
                order.splice(i ? order.indexOf(old[i - 1]) + 1 : 0, 0, id);
        });
        if (folder)
            folder.apps = order;
        else
            this.layout.order = order;
        this._save();
    }

    // Sorts everything once, and keeps the result as the custom order.
    // how: {by: 'current' or a key of COMPARE, reversed, folders: 'before', 'mixed' or 'after',
    //       inside: sort inside folders too, ungroup: do away with the folders}
    reorganize(how) {
        if (how.ungroup) {
            const all = this.layout.folders.map(f => f.id);
            this.layout.order = this.layout.order.length ? this.layout.order : this.items().map(i => i.id);
            all.forEach(id => this.deleteFolder(id));
        }
        let items = this.items();
        if (how.by !== 'current') {
            const compare = this._compare(how.by, how.reversed);
            items.sort(compare);
            if (how.inside) {
                this.layout.folders.forEach(f => {
                    const apps = f.apps.map(id => this.apps.get(id)).filter(a => a).sort(compare).map(a => a.id);
                    f.apps = apps.concat(f.apps.filter(id => !this.apps.has(id)));
                });
            }
        }
        if (how.folders !== 'mixed') {
            const folders = items.filter(i => i.kind === 'folder'), apps = items.filter(i => i.kind === 'app');
            items = how.folders === 'before' ? folders.concat(apps) : apps.concat(folders);
        }
        this.layout.order = [];
        this.setOrder(items.map(i => i.id));
    }

    // Replaces folders, names and order with imported ones.
    setLayout(data) {
        this.layout = cleanLayout(data);
        this.apps.forEach((app, id) => { app.name = this.layout.names[id] || app.realName; });
        this._save();
    }

    // ---- search ----

    // guess: look for similar names when nothing matches
    search(text, guess) {
        const query = fold(text).trim();
        const words = query.split(/\s+/);
        const scored = (score) => [...this.apps.values()]
            .filter(a => this.searchHidden || !this.hidden.has(a.id))
            .map(a => ({a, s: score(a)}))
            .filter(r => r.s > 0)
            .sort((x, y) => y.s - x.s || byName(x.a, y.a))
            .map(r => r.a);

        const exact = scored(a => {
            const name = fold(a.name);
            if (name.startsWith(query))
                return 5;
            const starts = (str, w) => fold(str).split(/[^\p{L}\p{N}+#]+/u).some(p => p.startsWith(w));
            if (words.every(w => starts(name, w)))
                return 4;
            if (words.every(w => name.includes(w)))
                return 3;
            // a renamed app can still be found under its real name
            const extra = [a.realName, a.app.get_keywords(), a.app.get_description(), a.id.replace(/\.desktop$/, '')]
                .filter(x => x).join(' ');
            return words.every(w => starts(name, w) || starts(extra, w)) ? 2 : 0;
        });
        return exact.length || !guess || query.length < 3 ? exact : scored(a => {
            const s = fuzzy(query, fold(a.name));
            return s > 0.6 ? s : 0;
        });
    }
};

// Share of the query's letter pairs that also occur in str, so small typos still match.
function fuzzy(query, str) {
    let found = 0;
    for (let i = 0; i < query.length - 1; i++)
        if (str.includes(query.substr(i, 2)))
            found++;
    return found / (query.length - 1);
}
