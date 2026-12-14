// Pesquisa: apps, arquivos, pastas, configurações, calculadora e web.
// Parte do Metro Menu (Cinnamon). Módulo carregado por applet.js via imports.ui.appletManager.applets.
const Mainloop = imports.mainloop;
const Gtk = imports.gi.Gtk;
const { St, Gio, GLib, Clutter } = imports.gi;
const AppletDir = imports.ui.appletManager.applets["metro-menu@marcos"];
const { _, fmt } = AppletDir.i18n;
const { CCC_MODULES, SETTINGS_PAGES, STANDALONE_PAGES, SYS_ACTIONS } = AppletDir.constants;
const { calc, norm, themed, statAsync, findProgram } = AppletDir.util;

var SearchMixin = {

    // ---------- busca de arquivos e pastas (índice do Tracker, que o Nemo usa; locate; find) ----------
    _exec(argv, cb) {
        if (this._dead) return;
        try {
            const p = Gio.Subprocess.new(argv, Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_SILENCE);
            p.communicate_utf8_async(null, null, (proc, res) => {
                if (this._dead) return;
                try { cb(proc.communicate_utf8_finish(res)[1] || ""); } catch (e) { cb(""); }
            });
        } catch (e) { cb(""); }
    },


    _searchFiles(q) {
        if (this._folderTimer) { Mainloop.source_remove(this._folderTimer); this._folderTimer = 0; }
        const token = ++this._folderToken;
        this._foundFolders = [];
        this._foundFiles = [];
        this._searchPending = false;
        if (!this.searchFolders || q.length < 2) return;
        this._searchPending = true;
        this._folderTimer = Mainloop.timeout_add(250, () => {
            this._folderTimer = 0;
            const safe = q.replace(/["\\]/g, "");
            const globSafe = safe.replace(/[*?\[\]]/g, "");
            if (!globSafe) { this._searchPending = false; return false; }
            const home = GLib.get_home_dir();
            const nq = norm(globSafe);
            const buckets = [[], [], []];   // tracker, locate, find (as respostas chegam aos poucos)
            let pending = 0, timer = 0;
            const rank = (p) => { const b = norm(GLib.path_get_basename(p)); const i = b.indexOf(nq); return (i === 0 ? 0 : (i > 0 ? 1 : 2)) * 1000 + p.length; };
            const refresh = () => {
                timer = 0;
                if (token !== this._folderToken) return false;
                const seen = {}, all = [];
                buckets.forEach(b => b.forEach(p => {
                    if (!p || seen[p] || /\/\./.test(p.replace(home, ""))) return;
                    seen[p] = true;
                    all.push(p);
                }));
                all.sort((x, y) => rank(x) - rank(y));
                const top = all.slice(0, 80);
                this._searchPending = pending > 0;
                // tipo (pasta ou arquivo) e ícone vêm do disco sem travar o menu; a lista só é montada quando eles chegam
                this._statPaths(top, (st) => {
                    if (token !== this._folderToken || this._dead) return;
                    const dirs = [], files = [];
                    top.forEach(p => { const s = st[p]; if (s && s.ok) (s.dir ? dirs : files).push(p); });
                    this._foundFolders = dirs.slice(0, 10);
                    this._foundFiles = files.slice(0, 12);
                    if (this._mode() === "search" && this.menu.isOpen) this._render();
                });
                return false;
            };
            const run = (argv, cb) => {
                pending++;
                this._exec(argv, (o) => {
                    pending--;
                    if (token === this._folderToken) { cb(o); if (!timer) timer = Mainloop.timeout_add(90, refresh); }
                });
            };
            const uris = (out) => (out.match(/file:\/\/[^\s,|]+/g) || []).map(u => {
                try { return Gio.File.new_for_uri(u).get_path(); } catch (e) { return null; }
            });
            const sparql = (kind, n) => 'SELECT ?u WHERE { ?f a nfo:' + kind + ' ; nie:url ?u ; nfo:fileName ?n . ' +
                'FILTER(CONTAINS(LCASE(?n), "' + safe + '")) } LIMIT ' + n;
            run(["tracker3", "sparql", "-q", sparql("Folder", 15)], (o) => { buckets[0] = buckets[0].concat(uris(o)); });
            run(["tracker3", "sparql", "-q", sparql("FileDataObject", 30)], (o) => { buckets[0] = buckets[0].concat(uris(o)); });
            const fromLocate = (o) => o.split("\n").filter(p => p.indexOf(home + "/") === 0);
            pending++;   // plocate -> locate em sequência conta como uma busca só
            this._exec(["plocate", "-i", "-l", "80", "-b", "--", globSafe], (o) => {
                const done = (txt) => {
                    pending--;
                    if (token === this._folderToken) { buckets[1] = fromLocate(txt); if (!timer) timer = Mainloop.timeout_add(90, refresh); }
                };
                if (o) { done(o); return; }
                this._exec(["locate", "-i", "-l", "80", "-b", "--", globSafe], done);
            });
            run(["timeout", "3", "find", home, "-maxdepth", "6", "-name", ".*", "-prune", "-o", "-iname", "*" + globSafe + "*", "-print"],
                (o) => { buckets[2] = o.split("\n"); });
            return false;
        });
    },


    _onSearchKey(ev) {
        const sym = ev.get_key_symbol();
        if (sym === Clutter.KEY_Down) return this._focusFirst() ? Clutter.EVENT_STOP : Clutter.EVENT_PROPAGATE;
        if (sym === Clutter.KEY_Escape && this.search.get_text()) {   // Esc limpa a pesquisa antes de fechar o menu
            this._setSearchText(""); this._searchFiles(""); this._render();
            return Clutter.EVENT_STOP;
        }
        return Clutter.EVENT_PROPAGATE;
    },


    _focusFirst() {   // seta para baixo na pesquisa leva o foco ao primeiro item
        const find = (a) => {
            for (const c of a.get_children()) {
                if (c instanceof St.Button) return c;
                const r = find(c);
                if (r) return r;
            }
            return null;
        };
        const b = this._target ? find(this._target) : null;
        if (b) b.grab_key_focus();
        return !!b;
    },


    _searchApps(q) {
        const nq = norm(q), out = [];
        this._apps().forEach(a => {
            const name = norm(a.get_name());
            let score = -1;
            if (name === nq) score = 0;
            else if (name.indexOf(nq) === 0) score = 1;
            else if (name.indexOf(" " + nq) >= 0) score = 2;
            else if (name.indexOf(nq) >= 0) score = 3;
            else {
                const kw = (typeof a.get_keywords === "function" ? (a.get_keywords() || []).join(" ") : "");
                const extra = norm((a.get_description() || "") + " " + (a.get_generic_name ? a.get_generic_name() || "" : "") + " " + kw);
                if (extra.indexOf(nq) >= 0) score = 4;
            }
            if (score >= 0) out.push([score, a]);
        });
        out.sort((x, y) => x[0] - y[0]);
        return out.map(x => x[1]);
    },


    // tipo (pasta ou arquivo) e ícone de cada caminho, perguntados ao disco de forma assíncrona e guardados em cache
    _statPaths(paths, cb) {
        const cache = this._statCache, out = {}, todo = paths.filter(p => { if (cache[p]) { out[p] = cache[p]; return false; } return true; });
        if (!todo.length) { cb(out); return; }
        let left = todo.length;
        todo.forEach(p => statAsync(Gio.File.new_for_path(p), "standard::type,standard::icon", (info) => {
            if (this._dead) return;
            const e = { ok: !!info, dir: !!info && info.get_file_type() === Gio.FileType.DIRECTORY, icon: info ? info.get_icon() : null };
            if (info) { if (Object.keys(cache).length > 400) this._statCache = {}; this._statCache[p] = e; }
            out[p] = e;
            if (--left === 0) cb(out);
        }));
    },


    _renderFound() {
        const extra = this._renderSettingsMatches(this.search.get_text().trim().toLowerCase());
        const add = (paths, title) => {
            if (!paths.length) return;
            this._target.add_actor(new St.Label({ text: title, style_class: "metro-section" }));
            paths.forEach(p => {
                const f = Gio.File.new_for_path(p);
                const st = this._statCache[p] || {}, isDir = !!st.dir;
                const icon = isDir ? themed("folder") : (st.icon || themed("text-x-generic"));
                this._target.add_actor(this._row(icon, GLib.path_get_basename(p),
                    GLib.path_get_dirname(p).replace(GLib.get_home_dir(), "~"), this._placeClick(f.get_uri(), GLib.path_get_basename(p), icon), false));
            });
        };
        add(this._foundFolders, _("Folders"));
        add(this._foundFiles, _("Files"));
        if (this._searchPending)
            this._target.add_actor(new St.Label({ text: _("Searching folders and files…"), style_class: "metro-hint" }));
        else if (!extra && !this._firstResult && !this._foundFolders.length && !this._foundFiles.length)
            this._target.add_actor(new St.Label({ text: _("No results found."), style_class: "metro-hint" }));
        const raw = this.search.get_text().trim();
        if (this.searchWeb !== false && raw.length >= 2)
            this._target.add_actor(this._row(themed("web-browser"), fmt(_("Search the web for \"%s\""), raw), "duckduckgo.com",
                this._onLeft(() => this._openUri("https://duckduckgo.com/?q=" + encodeURIComponent(raw))), false));
    },


    _renderCalc(q) {   // "2+2*5" mostra o resultado; clicar (ou Enter) copia
        this._calcResult = null;
        const v = calc(q);
        if (v === null) return;
        const txt = String(Math.round(v * 1e10) / 1e10).replace(".", ",");
        this._calcResult = txt;
        this._target.add_actor(this._row(themed("accessories-calculator"), "= " + txt, fmt(_("%s  ·  click to copy"), q),
            this._onLeft(() => this._copyText(txt)), false));
    },


    _copyText(t) {
        try { St.Clipboard.get_default().set_text(St.ClipboardType.CLIPBOARD, t); } catch (e) { global.logError(e); }
        this.menu.close();
    },


    _renderRecent() {
        let items = [];
        try {
            items = Gtk.RecentManager.get_default().get_items().map(i => {
                const t = i.get_modified();
                return { info: i, t: typeof t === "number" ? t : (t && t.to_unix ? t.to_unix() : 0) };
            }).sort((a, b) => b.t - a.t).slice(0, 40).filter(o => { try { return o.info.exists(); } catch (e) { return true; } });
        } catch (e) { global.logError(e); }
        if (!items.length) {
            this._target.add_actor(new St.Label({ text: _("No recent items."), style_class: "metro-hint" }));
            return;
        }
        items.slice(0, 25).forEach(o => {
            const uri = o.info.get_uri();
            this._target.add_actor(this._row(o.info.get_gicon ? o.info.get_gicon() : null, o.info.get_display_name(),
                this._prettyUri(uri), this._placeClick(uri, o.info.get_display_name(), o.info.get_gicon ? o.info.get_gicon() : null), false));
        });
    },


    _placesList() {
        const D = GLib.UserDirectory, home = GLib.get_home_dir(), out = [];
        out.push({ name: _("Home"), icon: "user-home", uri: Gio.File.new_for_path(home).get_uri() });
        [[_("Desktop"), D.DIRECTORY_DESKTOP, "user-desktop"], [_("Documents"), D.DIRECTORY_DOCUMENTS, "folder-documents"],
         ["Downloads", D.DIRECTORY_DOWNLOAD, "folder-download"], [_("Music"), D.DIRECTORY_MUSIC, "folder-music"],
         [_("Pictures"), D.DIRECTORY_PICTURES, "folder-pictures"], [_("Videos"), D.DIRECTORY_VIDEOS, "folder-videos"]
        ].forEach(([name, d, icon]) => {
            const p = GLib.get_user_special_dir(d);
            if (p && p !== home) out.push({ name: name, icon: icon, uri: Gio.File.new_for_path(p).get_uri() });
        });
        out.push({ name: _("Trash"), icon: "user-trash", uri: "trash:///" });
        out.push({ name: _("Computer"), icon: "computer", uri: "file:///" });
        try {
            Gio.VolumeMonitor.get().get_mounts().forEach(mt =>
                out.push({ name: mt.get_name(), icon: mt.get_icon(), uri: mt.get_default_location().get_uri() }));
        } catch (e) { /* sem volumes */ }
        return out;
    },


    // ---------- ações ----------
    _openOnLeft(uri) {   // pastas e arquivos abrem só com o botão esquerdo (ou Enter)
        return (button) => { if (!button || button === 1) this._openUri(uri); };
    },


    _prettyUri(uri) {
        let t = uri.replace("file://", "");
        try { t = GLib.uri_unescape_string(t, null) || t; } catch (e) { /* mantém */ }
        const home = GLib.get_home_dir();
        return t === home || t.indexOf(home + "/") === 0 ? "~" + t.slice(home.length) : t;
    },


    // ---------- integração com as configurações do Cinnamon ----------
    _settingsModules() {   // módulos do cinnamon-settings que existem de verdade nesta instalação
        if (this._csMods !== undefined) return this._csMods;
        let found = null;
        for (const d of ["/usr/share/cinnamon/cinnamon-settings/modules", "/usr/lib/cinnamon-settings/modules", "/usr/lib64/cinnamon-settings/modules"]) {
            try {
                const dir = GLib.Dir.open(d, 0);
                const names = {};
                let n, any = false;
                while ((n = dir.read_name()) !== null) {
                    const m = /^cs_(.+)\.py$/.exec(n);
                    if (m) { names[m[1]] = true; any = true; }
                }
                if (any) { found = names; break; }
            } catch (e) { /* tenta o próximo */ }
        }
        this._csMods = found;
        return found;
    },


    _probePrograms() {   // quais programas de configuração existem (Bluetooth, Firewall, impressoras...)
        STANDALONE_PAGES.forEach(([exe]) => findProgram(exe, (p) => {
            if (this._dead) return;
            if (!!this._exeCache[exe] !== !!p) this._csEntries = null;
            this._exeCache[exe] = !!p;
        }));
        findProgram("system-config-printer", (p) => { if (!this._dead) this._hasPrinters = !!p; });
    },


    _settingsEntries() {
        if (this._csEntries) return this._csEntries;
        const mods = this._settingsModules();
        const list = [];
        SETTINGS_PAGES.forEach(([id, name, kw, tab]) => {
            if (!(CCC_MODULES.indexOf(id) >= 0 || id === "user" || !mods || mods[id])) return;
            list.push({ label: name, key: norm(name + " " + kw), icon: new Gio.ThemedIcon({ names: ["cs-" + id, "preferences-system"] }), run: () => this._openSettings(id, tab) });
        });
        STANDALONE_PAGES.forEach(([exe, name, kw, icon]) => {
            if (!this._exeCache[exe]) return;   // o applet pergunta uma vez, sem travar (_probePrograms)
            if (list.some(e => e.label === name)) return;   // evita repetir (Bluetooth, Firewall…)
            list.push({ label: name, key: norm(name + " " + kw), icon: new Gio.ThemedIcon({ names: [icon, "preferences-system"] }), run: () => this._run(exe) });
        });
        this._csEntries = list;
        return list;
    },


    _openSettings(id, tab) {   // abre a página certa (e a aba) do cinnamon-settings
        this._run("cinnamon-settings " + id + (tab ? " --tab " + tab : ""));
    },


    _onLeft(fn) { return (button) => { if (!button || button === 1) fn(); }; },


    _renderSettingsMatches(q) {   // páginas de configurações e ações do sistema que combinam com a pesquisa
        if (q.length < 2) return 0;
        const nq = norm(q);
        const hits = [];
        this._settingsEntries().forEach(e => {
            if (e.key.indexOf(nq) < 0) return;
            const i = norm(e.label).indexOf(nq);
            hits.push([i === 0 ? 0 : (i > 0 ? 1 : 2), e]);
        });
        hits.sort((a, b) => a[0] - b[0]);
        const acts = SYS_ACTIONS.filter(a => norm(a[1]).indexOf(nq) >= 0);
        let n = 0;
        if (hits.length) {
            this._target.add_actor(new St.Label({ text: _("Settings"), style_class: "metro-section" }));
            hits.slice(0, 5).forEach(h => {
                this._target.add_actor(this._row(h[1].icon, h[1].label, _("System settings"), this._onLeft(h[1].run), false));
                n++;
            });
        }
        if (acts.length) {
            this._target.add_actor(new St.Label({ text: _("System"), style_class: "metro-section" }));
            acts.slice(0, 5).forEach(a => {
                this._target.add_actor(this._row(new Gio.ThemedIcon({ names: [a[2], "system-run"] }), a[0], "", this._onLeft(() => this._run(a[3])), false));
                n++;
            });
        }
        return n;
    },
};
