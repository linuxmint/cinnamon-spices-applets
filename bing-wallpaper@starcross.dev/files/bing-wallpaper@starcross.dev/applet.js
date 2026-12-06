const Applet = imports.ui.applet;
const ByteArray = imports.byteArray;
const Clutter = imports.gi.Clutter;
const Cogl = imports.gi.Cogl;
const GdkPixbuf = imports.gi.GdkPixbuf;
const Gettext = imports.gettext;
const Gio = imports.gi.Gio;
const GLib = imports.gi.GLib;
const Main = imports.ui.main;
const Meta = imports.gi.Meta;
const PopupMenu = imports.ui.popupMenu;
const Settings = imports.ui.settings;
const Soup = imports.gi.Soup;
const St = imports.gi.St;
const Tooltips = imports.ui.tooltips;

const UUID = 'bing-wallpaper@starcross.dev';
Gettext.bindtextdomain(UUID, GLib.get_home_dir() + '/.local/share/locale');
function _(text) {
    return Gettext.dgettext(UUID, text);
}

const logging = false;
function log(message) {
    if (logging) global.log(`[${UUID}]: ${message}`);
}

const BING = 'https://www.bing.com';
const THUMB_W = 160, THUMB_H = 90;           // shown in the menu; Bing's own 320x180 picture is used
const COLUMNS = 3;
const RESTORE_DELAY_MS = 90;                 // after leaving a picture, unless the pointer is on the next one
const FADE_MS = 160;                         // cross-fade between previewed pictures
const COMMIT_HOLD_MS = 3000;                 // a chosen picture stays drawn until the real wallpaper has loaded
const CACHE_FULL = 4;                        // full-size previews kept in memory
const CHECK_SECONDS = 3600;                  // look for a new picture at least this often
const RETRY_SECONDS = [60, 300, 900];        // after a failed download

// Bing's name of a picture, the same in every region: /th?id=OHR.BlueDanube_EN-US7561156212 -> BlueDanube
function pictureName(urlbase) {
    const m = /OHR\.([^_]+)/.exec(urlbase || '');
    return m ? m[1] : (urlbase || '');
}

function dateLabel(key) {
    // key: YYYYMMDD
    const d = GLib.DateTime.new_local(+key.slice(0, 4), +key.slice(4, 6), +key.slice(6, 8), 12, 0, 0);
    return d ? d.format('%a %e %b %Y').replace(/\s+/g, ' ') : key;
}

class BingWallpaperApplet extends Applet.IconApplet {
    constructor(metadata, orientation, panelHeight, instanceId) {
        super(orientation, panelHeight, instanceId);
        this.set_applet_icon_symbolic_name('bing-wallpaper');
        this.set_applet_tooltip(_('Bing Desktop Wallpaper'));

        this._timers = new Set();
        this._cancellable = new Gio.Cancellable();
        this._session = Soup.MAJOR_VERSION === 2 ? new Soup.SessionAsync() : new Soup.Session();
        if (Soup.MAJOR_VERSION === 2)
            Soup.Session.prototype.add_feature.call(this._session, new Soup.ProxyResolverDefault());
        this._background = new Gio.Settings({schema_id: 'org.cinnamon.desktop.background'});

        // One folder, as before: every day's picture is kept as YYYYMMDD.jpg, small copies in thumbs/
        this.dir = `${GLib.get_user_config_dir()}/bingwallpaper`;
        this.thumbDir = `${this.dir}/thumbs`;
        GLib.mkdir_with_parents(this.thumbDir, 0o755);
        this.index = {};                     // date -> {title, copyright, link, urlbase, file?}
        this.retry = 0;

        this.settings = new Settings.AppletSettings(this, UUID, instanceId);
        this.settings.bind('market', 'market', () => this._onMarketChanged());
        this.settings.bind('resolution', 'resolution');
        this.settings.bind('keepDays', 'keepDays', () => this._prune());
        this.settings.bind('mode', 'mode', () => this._onModeChanged());
        this.settings.bind('slideshowMinutes', 'slideshowMinutes', () => { this._syncSlideshowRow(); this._onModeChanged(); });
        this.settings.bind('slideshowOrder', 'slideshowOrder', () => this._syncSlideshowRow());
        this.settings.bind('pictureOptions', 'pictureOptions', () => this._applyCurrent());
        this.settings.bind('hoverPreview', 'hoverPreview');
        this.settings.bind('chosenDate', 'chosenDate');

        this._preview = new DesktopPreview(this);

        this.menuManager = new PopupMenu.PopupMenuManager(this);
        this.menu = new Applet.AppletPopupMenu(this, orientation);
        this.menuManager.addMenu(this.menu);
        this._buildMenu();
        this.menu.connect('open-state-changed', (_menu, open) => this._onMenuToggled(open));
        this.actor.connect('scroll-event', (actor, event) => this._onScrollEvent(actor, event));

        const refresh = new PopupMenu.PopupIconMenuItem(_('Refresh Now'), 'view-refresh', St.IconType.SYMBOLIC);
        refresh.connect('activate', () => this._update(true));
        this._applet_context_menu.addMenuItem(refresh);

        this._load(() => {
            this._dedupe();
            this._showCurrent();
            this._update(false);
            this._onModeChanged();
        });
    }

    // ---------- timers ----------
    _after(seconds, fn) {
        const id = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, seconds, () => {
            this._timers.delete(id);
            fn();
            return GLib.SOURCE_REMOVE;
        });
        this._timers.add(id);
        return id;
    }
    _afterMs(ms, fn) {
        const id = GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
            this._timers.delete(id);
            fn();
            return GLib.SOURCE_REMOVE;
        });
        this._timers.add(id);
        return id;
    }
    _cancel(id) {
        if (id && this._timers.has(id)) {
            GLib.source_remove(id);
            this._timers.delete(id);
        }
        return 0;
    }

    on_applet_removed_from_panel() {
        this._preview.destroy();
        this._cancellable.cancel();
        for (const id of this._timers) GLib.source_remove(id);
        this._timers.clear();
        this.settings.finalize();
        this.menu.destroy();
    }

    on_applet_clicked() {
        this.menu.toggle();
    }

    // scrolling on the icon steps through the saved pictures
    _onScrollEvent(actor, event) {
        const dir = event.get_scroll_direction();
        if (dir === Clutter.ScrollDirection.UP) this._step(1);
        else if (dir === Clutter.ScrollDirection.DOWN) this._step(-1);
        return Clutter.EVENT_STOP;
    }

    // ---------- the saved pictures ----------
    _file(name) {
        return Gio.File.new_for_path(`${this.dir}/${name}`);
    }

    _load(done) {
        const indexFile = this._file('index.json');
        indexFile.load_contents_async(this._cancellable, (f, res) => {
            try {
                const [, data] = f.load_contents_finish(res);
                this.index = JSON.parse(ByteArray.toString(data)) || {};
            } catch (e) {
                this.index = {};
            }
            // the single picture of earlier versions becomes the first saved day
            this._file('BingWallpaper.jpg').query_info_async('standard::size', Gio.FileQueryInfoFlags.NONE,
                GLib.PRIORITY_DEFAULT, this._cancellable, (old, r) => {
                    let size = 0;
                    try { size = old.query_info_finish(r).get_size(); } catch (e) { /* not there */ }
                    this._file('meta.json').load_contents_async(this._cancellable, (m, r2) => {
                        try {
                            const img = JSON.parse(ByteArray.toString(m.load_contents_finish(r2)[1])).images[0];
                            const key = img.startdate;
                            if (size > 0 && key && !(key in this.index)) {
                                this.index[key] = this._entry(img);
                                old.copy_async(this._file(`${key}.jpg`), Gio.FileCopyFlags.OVERWRITE, GLib.PRIORITY_LOW,
                                    this._cancellable, null, (o, r3) => {
                                        try {
                                            o.copy_finish(r3);
                                            this.index[key].file = true;
                                            this._saveIndex();
                                            this._makeThumb(key);
                                            this._refreshGallery();
                                        } catch (e) { log(`migration: ${e}`); }
                                    });
                            }
                        } catch (e) { /* nothing to bring over */ }
                        done();
                    });
                });
        });
    }

    // one entry per picture (lists of earlier versions could hold the same picture under two days)
    _dedupe() {
        const seen = new Map();
        for (const key of this._dates()) {
            const name = pictureName(this.index[key].urlbase);
            if (!name) continue;
            const other = seen.get(name);
            if (!other) { seen.set(name, key); continue; }
            // keep the saved one; between equals the newer (already seen)
            const drop = !this.index[key].file || this.index[other].file ? key : other;
            if (drop === this.chosenDate) continue;
            if (drop === other) seen.set(name, key);
            if (this.index[drop].file) this._file(`${drop}.jpg`).delete_async(GLib.PRIORITY_LOW, null, (f, r) => { try { f.delete_finish(r); } catch (e) { /* gone */ } });
            this._file(`thumbs/${drop}.jpg`).delete_async(GLib.PRIORITY_LOW, null, (f, r) => { try { f.delete_finish(r); } catch (e) { /* gone */ } });
            delete this.index[drop];
        }
    }

    _saveIndex() {
        const keep = (k, v) => (k === 'loading' || k === 'thumbLoading' ? undefined : v);
        const bytes = new GLib.Bytes(ByteArray.fromString(JSON.stringify(this.index, keep, 1)));
        this._file('index.json').replace_contents_bytes_async(bytes, null, false, Gio.FileCreateFlags.REPLACE_DESTINATION,
            this._cancellable, (f, res) => {
                try { f.replace_contents_finish(res); } catch (e) { log(`index: ${e}`); }
            });
    }

    _entry(img) {
        // without a region Bing answers in a general edition whose title is only "Info"
        const title = img.title && img.title !== 'Info' ? img.title : '';
        return {title, copyright: img.copyright || '', link: img.copyrightlink || '',
            urlbase: img.urlbase || '', file: false};
    }

    _dates() {
        return Object.keys(this.index).sort().reverse();       // newest first
    }

    _localDates() {
        return this._dates().filter(k => this.index[k].file);
    }

    // which picture the desktop should show now
    _currentKey() {
        if (this.mode === 'today') return this._localDates()[0] || null;
        if (this.chosenDate && this.index[this.chosenDate] && this.index[this.chosenDate].file) return this.chosenDate;
        return this._localDates()[0] || null;
    }

    // ---------- network ----------
    _get(url, done) {
        const msg = Soup.Message.new('GET', url);
        if (!msg) { done(null); return; }
        if (Soup.MAJOR_VERSION === 2) {
            this._session.queue_message(msg, (s, m) => {
                if (m.status_code !== 200) { done(null); return; }
                const bytes = m.response_body.flatten().get_as_bytes();
                done(this._complete(m.response_headers, bytes, url) ? bytes : null);
            });
        } else {
            this._session.send_and_read_async(msg, GLib.PRIORITY_DEFAULT, this._cancellable, (s, res) => {
                let bytes = null;
                try { bytes = s.send_and_read_finish(res); } catch (e) { log(`${url}: ${e}`); }
                if (!bytes || msg.get_status() !== 200 || bytes.get_size() === 0) { done(null); return; }
                done(this._complete(msg.get_response_headers(), bytes, url) ? bytes : null);
            });
        }
    }

    // an incomplete picture is not kept (a compressed answer is longer once unpacked, so it is not compared)
    _complete(headers, bytes, url) {
        const want = headers.get_content_length();
        if (want <= 0 || headers.get_one('Content-Encoding') || bytes.get_size() === want) return true;
        log(`incomplete: ${bytes.get_size()} of ${want} bytes from ${url}`);
        return false;
    }

    _write(name, bytes, done) {
        // replace() writes a temporary file and renames it, so a picture is never half there
        this._file(name).replace_contents_bytes_async(bytes, null, false, Gio.FileCreateFlags.REPLACE_DESTINATION,
            this._cancellable, (f, res) => {
                let ok = false;
                try { ok = f.replace_contents_finish(res)[0]; } catch (e) { log(`write ${name}: ${e}`); }
                done(ok);
            });
    }

    _archiveUrl(idx) {
        const mkt = this.market ? `&mkt=${encodeURIComponent(this.market)}` : '';
        return `${BING}/HPImageArchive.aspx?format=js&idx=${idx}&n=8&mbl=1${mkt}`;
    }

    // Bing lists about the last two weeks; everything older is what has been saved here
    _update(force) {
        this._cancel(this._checkId);
        let pending = 2, fresh = false, failed = false;
        const finish = () => {
            if (--pending) return;
            if (failed && !fresh) {
                this._checkId = this._after(RETRY_SECONDS[Math.min(this.retry++, RETRY_SECONDS.length - 1)], () => this._update(false));
                return;
            }
            this.retry = 0;
            this._saveIndex();
            this._refreshGallery();
            const today = this._dates()[0];
            if (today && !this.index[today].file) this._download(today, () => this._onNewDay(today));
            else this._showCurrent();
            this._checkId = this._after(CHECK_SECONDS, () => this._update(false));
        };
        for (const idx of [0, 7]) {
            this._get(this._archiveUrl(idx), bytes => {
                if (!bytes) { failed = true; finish(); return; }
                try {
                    for (const img of JSON.parse(ByteArray.toString(bytes.get_data())).images || []) {
                        const key = img.startdate;
                        if (!/^\d{8}$/.test(key) || key < this._cutoff()) continue;
                        const old = this.index[key];
                        const name = pictureName(img.urlbase);
                        // regions publish the same picture on different days: list it once
                        const twin = this._dates().find(k => k !== key && pictureName(this.index[k].urlbase) === name);
                        if (twin) continue;
                        // a saved file is never relabelled with another region's picture of that day
                        if (old && old.file && old.urlbase && pictureName(old.urlbase) !== name) continue;
                        if (!old || force || !old.urlbase) {
                            this.index[key] = Object.assign(this._entry(img), {file: old ? old.file : false,
                                thumb: old && pictureName(old.urlbase) === name ? old.thumb : false});
                            fresh = true;
                        }
                        this._makeThumb(key);
                    }
                } catch (e) {
                    failed = true;
                    log(`listing: ${e}`);
                }
                finish();
            });
        }
    }

    // each region has its own list (and its own dates): what is not saved yet is listed again
    _onMarketChanged() {
        for (const key of this._dates()) {
            if (this.index[key].file || key === this._currentKey()) continue;
            this._file(`thumbs/${key}.jpg`).delete_async(GLib.PRIORITY_LOW, null, (f, r) => { try { f.delete_finish(r); } catch (e) { /* gone */ } });
            delete this.index[key];
        }
        this._galleryKeys = null;
        this._update(true);
    }

    _imageUrl(key) {
        const res = this.resolution === '1920x1080' ? '1920x1080' : 'UHD';
        return `${BING}${this.index[key].urlbase}_${res}.jpg`;
    }

    _download(key, done) {
        const e = this.index[key];
        if (!e || !e.urlbase) { done && done(false); return; }
        if (e.file) { done && done(true); return; }
        if (e.loading) return;
        e.loading = true;
        this._get(this._imageUrl(key), bytes => {
            if (!bytes) { e.loading = false; done && done(false); return; }
            this._write(`${key}.jpg`, bytes, ok => {
                e.loading = false;
                e.file = ok;
                this._saveIndex();
                this._prune();
                done && done(ok);
            });
        });
    }

    _onNewDay(key) {
        if (this.mode === 'today') this._showCurrent();
        this._refreshGallery();
        log(`new picture ${key}`);
    }

    _thumbPath(key) {
        return `${this.thumbDir}/${key}.jpg`;
    }

    _makeThumb(key) {
        const e = this.index[key];
        if (!e || e.thumb || e.thumbLoading) return;
        const out = Gio.File.new_for_path(this._thumbPath(key));
        const done = ok => {
            e.thumbLoading = false;
            if (!ok) return;
            e.thumb = true;
            this._saveIndex();
            this._refreshGallery();
        };
        e.thumbLoading = true;
        if (e.urlbase) {                      // Bing has small sizes of every picture
            this._get(`${BING}${e.urlbase}_320x180.jpg`, bytes => {
                if (bytes) this._write(`thumbs/${key}.jpg`, bytes, done);
                else done(false);
            });
            return;
        }
        // a picture without Bing's address (brought over from an earlier version): scale it here
        this._file(`${key}.jpg`).read_async(GLib.PRIORITY_LOW, this._cancellable, (f, res) => {
            try {
                const stream = f.read_finish(res);
                GdkPixbuf.Pixbuf.new_from_stream_at_scale_async(stream, 320, 180, true, this._cancellable, (s, r) => {
                    try {
                        const pix = GdkPixbuf.Pixbuf.new_from_stream_finish(r);
                        out.replace_async(null, false, Gio.FileCreateFlags.REPLACE_DESTINATION, GLib.PRIORITY_LOW,
                            this._cancellable, (o, r2) => {
                                const os = o.replace_finish(r2);
                                pix.save_to_streamv_async(os, 'jpeg', ['quality'], ['85'], this._cancellable, (p, r3) => {
                                    let ok = false;
                                    try { ok = GdkPixbuf.Pixbuf.save_to_stream_finish(r3); } catch (err) { log(`thumb: ${err}`); }
                                    os.close_async(GLib.PRIORITY_LOW, null, () => done(ok));
                                });
                            });
                    } catch (err) { log(`thumb: ${err}`); done(false); }
                });
            } catch (err) { log(`thumb: ${err}`); done(false); }
        });
    }

    _cutoff() {
        if (!this.keepDays) return '';
        return GLib.DateTime.new_now_local().add_days(1 - this.keepDays).format('%Y%m%d');
    }

    // keep the last keepDays days (0: all), and always the picture in use
    _prune() {
        const cutoff = this._cutoff();
        if (!cutoff) return;
        const inUse = this._currentKey();
        for (const key of this._dates()) {
            if (key >= cutoff || key === inUse) continue;
            for (const name of [`${key}.jpg`, `thumbs/${key}.jpg`])
                this._file(name).delete_async(GLib.PRIORITY_LOW, null, (f, r) => { try { f.delete_finish(r); } catch (e) { /* gone */ } });
            delete this.index[key];
        }
        this._saveIndex();
        this._refreshGallery();
    }

    // ---------- the desktop ----------
    _setUri(uri) {
        if (this._background.get_string('picture-uri') !== uri) this._background.set_string('picture-uri', uri);
        if (this._background.get_string('picture-options') !== this.pictureOptions)
            this._background.set_string('picture-options', this.pictureOptions);
    }

    _uriOf(key) {
        return GLib.filename_to_uri(`${this.dir}/${key}.jpg`, null);
    }

    _applyCurrent() {
        const key = this._currentKey();
        if (key) this._setUri(this._uriOf(key));
    }

    _showCurrent() {
        const key = this._currentKey();
        this._applyCurrent();
        const e = key && this.index[key];
        if (e) this.set_applet_tooltip(`${e.title ? e.title + '\n' : ''}${e.copyright}\n${dateLabel(key)}`);
        this._refreshHeader();
        this._markSelected();
    }

    _choose(key) {
        if (!this.index[key]) return;
        const apply = () => {
            this._preview.commit(key);
            this.chosenDate = key;
            // a slideshow goes on from here; otherwise the choice stays until "today" is chosen again
            if (this.mode === 'today' && key !== this._localDates()[0]) this.mode = 'fixed';
            this._showCurrent();
        };
        if (this.index[key].file) apply();
        else {
            this._setBusy(key, true);
            this._download(key, ok => { this._setBusy(key, false); if (ok) apply(); });
        }
    }

    // newer (+1) or older (-1) than the picture in use
    _step(delta) {
        const list = this._localDates();
        if (!list.length) return;
        const at = Math.max(0, list.indexOf(this._currentKey()));
        const next = list[Math.min(list.length - 1, Math.max(0, at - delta))];
        if (next && next !== this._currentKey()) this._choose(next);
    }

    _today() {
        this.mode = 'today';
        this._onModeChanged();
    }

    _onModeChanged() {
        this._slideId = this._cancel(this._slideId);
        if (this.mode === 'slideshow')
            this._slideId = this._after(Math.max(1, this.slideshowMinutes) * 60, () => this._nextSlide());
        if (this.mode === 'today') this.chosenDate = '';
        else if (!this.chosenDate) this.chosenDate = this._currentKey() || '';
        if (this._modeSwitch) this._modeSwitch.setToggleState(this.mode === 'slideshow');
        this._showCurrent();
    }

    _nextSlide() {
        const list = this._localDates();
        if (list.length > 1) {
            let key;
            if (this.slideshowOrder === 'random') {
                do key = list[Math.floor(Math.random() * list.length)]; while (key === this._currentKey());
            } else {
                const at = list.indexOf(this._currentKey());
                key = list[(at + 1) % list.length];          // older each time, then from the newest again
            }
            this.chosenDate = key;
            this._showCurrent();
        }
        this._onModeChanged();
    }

    // ---------- the menu ----------
    _buildMenu() {
        const head = new PopupMenu.PopupBaseMenuItem({reactive: false});
        const box = new St.BoxLayout({vertical: true, style: 'spacing: 2px; max-width: 520px;'});
        this._title = new St.Label({style: 'font-weight: bold; font-size: 1.05em;'});
        this._copyright = new St.Label({style: 'font-size: 0.9em; opacity: 0.75;'});
        for (const l of [this._title, this._copyright]) l.clutter_text.line_wrap = true;
        box.add_child(this._title);
        box.add_child(this._copyright);
        head.addActor(box, {expand: true});
        this.menu.addMenuItem(head);

        // ◀ date ▶   today   more about it
        const bar = new PopupMenu.PopupBaseMenuItem({reactive: false});
        const row = new St.BoxLayout({style: 'spacing: 6px;', x_expand: true});
        const button = (icon, tip, fn) => {
            const b = new St.Button({style_class: 'menu-favorites-button', can_focus: true, reactive: true,
                child: new St.Icon({icon_name: icon, icon_type: St.IconType.SYMBOLIC, icon_size: 16})});
            b.connect('clicked', fn);
            new Tooltips.Tooltip(b, tip);
            b.accessible_name = tip;
            return b;
        };
        row.add_child(button('go-previous-symbolic', _('Older picture'), () => this._step(-1)));
        this._dateLabel = new St.Label({y_align: Clutter.ActorAlign.CENTER, style: 'min-width: 140px; text-align: center;'});
        row.add_child(this._dateLabel);
        row.add_child(button('go-next-symbolic', _('Newer picture'), () => this._step(1)));
        row.add_child(new St.Widget({x_expand: true}));
        row.add_child(button('go-home-symbolic', _("Today's picture"), () => this._today()));
        row.add_child(button('dialog-information-symbolic', _('About this picture'), () => {
            const e = this.index[this._currentKey()];
            if (e && e.link) Gio.app_info_launch_default_for_uri(e.link, null);
        }));
        row.add_child(button('folder-pictures-symbolic', _('Open the folder of saved pictures'), () => {
            Gio.app_info_launch_default_for_uri(GLib.filename_to_uri(this.dir, null), null);
        }));
        bar.addActor(row, {expand: true});
        this.menu.addMenuItem(bar);

        // the gallery: newest first, three in a row, scrolls
        const galleryItem = new PopupMenu.PopupBaseMenuItem({reactive: false});
        this._scroll = new St.ScrollView({style: `max-height: ${3 * (THUMB_H + 34)}px;`, x_fill: true, y_fill: false,
            hscrollbar_policy: St.PolicyType.NEVER, vscrollbar_policy: St.PolicyType.AUTOMATIC});
        this._grid = new St.BoxLayout({vertical: true, style: 'spacing: 8px;'});
        this._scroll.add_actor(this._grid);
        galleryItem.addActor(this._scroll, {expand: true});
        this.menu.addMenuItem(galleryItem);
        this._thumbs = new Map();

        this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
        this._modeSwitch = new PopupMenu.PopupSwitchMenuItem(_('Change the picture by itself'), this.mode === 'slideshow');
        this._modeSwitch.connect('toggled', (item, on) => {
            this.mode = on ? 'slideshow' : (this.chosenDate ? 'fixed' : 'today');
            this._onModeChanged();
        });
        this.menu.addMenuItem(this._modeSwitch);
        this.menu.addMenuItem(this._slideshowRow());
    }

    // every [ − 30 + ] minutes      [ In order | Random ]
    _slideshowRow() {
        const item = new PopupMenu.PopupBaseMenuItem({reactive: false});
        const row = new St.BoxLayout({style: 'spacing: 6px;', x_expand: true});
        const text = t => new St.Label({text: t, y_align: Clutter.ActorAlign.CENTER});
        const small = (icon, tip, fn) => {
            const b = new St.Button({can_focus: true, reactive: true, style_class: 'menu-favorites-button',
                child: new St.Icon({icon_name: icon, icon_type: St.IconType.SYMBOLIC, icon_size: 14})});
            b.connect('clicked', fn);
            b.accessible_name = tip;
            return b;
        };
        this._minutesEntry = new St.Entry({can_focus: true,
            style: 'width: 52px; text-align: center; padding: 3px 4px; border: 1px solid rgba(128,128,128,0.55); border-radius: 6px;'});
        this._minutesEntry.accessible_name = _('Minutes between pictures');
        const setMinutes = n => {
            n = Math.max(1, Math.min(1440, Math.round(n) || this.slideshowMinutes));
            this._minutesEntry.text = String(n);
            if (n === this.slideshowMinutes) return;
            this.slideshowMinutes = n;
            if (this.mode === 'slideshow') this._onModeChanged();   // the new interval counts from now
        };
        const ct = this._minutesEntry.clutter_text;
        ct.connect('text-changed', () => {
            const digits = ct.text.replace(/\D/g, '').slice(0, 4);
            if (digits !== ct.text) ct.text = digits;
        });
        ct.connect('activate', () => setMinutes(parseInt(ct.text)));
        ct.connect('key-focus-out', () => setMinutes(parseInt(ct.text)));
        row.add_child(text(_('Every')));
        row.add_child(small('list-remove-symbolic', _('Fewer minutes'), () => setMinutes(this.slideshowMinutes - (this.slideshowMinutes > 10 ? 5 : 1))));
        row.add_child(this._minutesEntry);
        row.add_child(small('list-add-symbolic', _('More minutes'), () => setMinutes(this.slideshowMinutes + (this.slideshowMinutes >= 10 ? 5 : 1))));
        row.add_child(text(_('minutes')));
        row.add_child(new St.Widget({x_expand: true}));
        this._orderButtons = {};
        const seg = new St.BoxLayout({style: 'spacing: 0;'});
        for (const [value, label] of [['newest', _('In order')], ['random', _('Random')]]) {
            const b = new St.Button({label, can_focus: true, reactive: true, track_hover: true});
            b.connect('notify::hover', () => this._syncSlideshowRow());
            b.connect('clicked', () => { this.slideshowOrder = value; this._syncSlideshowRow(); });
            this._orderButtons[value] = b;
            seg.add_child(b);
        }
        row.add_child(seg);
        item.addActor(row, {expand: true});
        this._syncSlideshowRow();
        return item;
    }

    _syncSlideshowRow() {
        if (!this._minutesEntry) return;
        if (!this._minutesEntry.clutter_text.has_key_focus()) this._minutesEntry.text = String(this.slideshowMinutes);
        for (const [value, b] of Object.entries(this._orderButtons)) {
            const on = this.slideshowOrder === value;
            b.accessible_role = imports.gi.Atk.Role.RADIO_BUTTON;
            b.style = `padding: 3px 12px; border: 1px solid rgba(128,128,128,0.55); ` +
                (value === 'newest' ? 'border-radius: 6px 0 0 6px;' : 'border-radius: 0 6px 6px 0; border-left-width: 0;') +
                (on ? ' background-color: rgba(128,128,128,0.45); font-weight: bold;'
                    : ` background-color: rgba(128,128,128,${b.hover ? 0.2 : 0});`);
            b.opacity = on || b.hover ? 255 : 190;
        }
    }

    _refreshHeader() {
        if (!this._title) return;
        const key = this._currentKey();
        const e = key ? this.index[key] : null;
        // without a title the description takes its place, and only the credit stays below it
        const credit = e ? (e.copyright.match(/\(©[^)]*\)\s*$/) || [''])[0] : '';
        this._title.text = e ? (e.title || e.copyright.replace(credit, '').trim()) : _('Waiting for the first picture…');
        this._copyright.text = e ? (e.title ? e.copyright : credit) : '';
        let label = key ? dateLabel(key) : '';
        if (this.mode === 'today') label = `${label}  ·  ${_('today')}`;
        else if (this.mode === 'slideshow') label = `${label}  ·  ${_('changing')}`;
        this._dateLabel.text = label;
    }

    _refreshGallery() {
        if (!this._grid || !this.menu.isOpen) { this._galleryStale = true; return; }
        this._galleryStale = false;
        // the same days: update them where they are (rebuilding under the pointer would lose the hover)
        const keys = this._dates().join(',');
        if (keys === this._galleryKeys) {
            for (const [key, t] of this._thumbs) this._fillThumb(key, t);
            this._markSelected();
            return;
        }
        this._galleryKeys = keys;
        this._grid.destroy_all_children();
        this._thumbs.clear();
        let row = null;
        this._dates().forEach((key, i) => {
            if (i % COLUMNS === 0) {
                row = new St.BoxLayout({style: 'spacing: 8px;'});
                this._grid.add_child(row);
            }
            row.add_child(this._thumb(key));
        });
        this._markSelected();
    }

    _thumb(key) {
        const e = this.index[key];
        const box = new St.BoxLayout({vertical: true, style: 'spacing: 3px;'});
        const pic = new St.Bin({width: THUMB_W, height: THUMB_H});
        const btn = new St.Button({child: pic, reactive: true, can_focus: true, track_hover: true,
            style: 'border-radius: 10px; padding: 2px; border: 2px solid transparent;'});
        btn.accessible_name = `${dateLabel(key)}: ${e.title || e.copyright}`;
        btn.connect('clicked', () => this._choose(key));
        btn.connect('notify::hover', () => {
            if (btn.hover) this._hoverIn(key);
            else this._hoverOut(key);
        });
        const label = new St.Label({style: 'font-size: 0.82em; opacity: 0.8;'});
        box.add_child(btn);
        box.add_child(label);
        const t = {btn, pic, label};
        this._thumbs.set(key, t);
        this._fillThumb(key, t);
        return box;
    }

    _fillThumb(key, t) {
        const e = this.index[key];
        if (!e) return;
        const style = 'border-radius: 8px; background-size: cover; background-color: rgba(127,127,127,0.25);' +
            (e.thumb ? ` background-image: url("${GLib.filename_to_uri(this._thumbPath(key), null)}");` : '');
        if (t.pic.style !== style) t.pic.style = style;
        // ↓: not saved yet, it is fetched when chosen or previewed
        t.label.text = dateLabel(key).replace(/ \d{4}$/, '') + (e.file ? '' : '  ↓');
    }

    _markSelected() {
        if (!this._thumbs) return;
        const cur = this._currentKey();
        for (const [key, t] of this._thumbs)
            t.btn.style = 'border-radius: 10px; padding: 2px; border: 2px solid ' +
                (key === cur ? 'rgba(255,255,255,0.9); box-shadow: 0 0 0 1px rgba(0,0,0,0.45);' : 'transparent;');
    }

    _setBusy(key, on) {
        const t = this._thumbs && this._thumbs.get(key);
        if (t) t.btn.opacity = on ? 120 : 255;
    }

    // ---------- live preview on the desktop while a picture is hovered ----------
    // The picture is drawn over the real wallpaper by Cinnamon itself: nothing is written to the
    // settings until a picture is clicked, so it appears at once and leaving it costs nothing.
    _hoverIn(key) {
        if (!this.hoverPreview || !this.menu.isOpen) return;
        this._restoreId = this._cancel(this._restoreId);
        this._hovered = key;
        this._preview.show(key);
        if (!this.index[key].file) {
            this._setBusy(key, true);
            this._download(key, ok => {
                this._setBusy(key, false);
                if (ok && this._hovered === key) this._preview.show(key);
            });
        }
    }

    _hoverOut(key) {
        if (this._hovered === key) this._hovered = null;
        this._restoreId = this._cancel(this._restoreId);
        this._restoreId = this._afterMs(RESTORE_DELAY_MS, () => {
            this._restoreId = 0;
            if (!this._hovered) this._preview.hide();
        });
    }

    _endPreview() {
        this._restoreId = this._cancel(this._restoreId);
        this._hovered = null;
        this._preview.hide();
    }

    _onMenuToggled(open) {
        if (open) {
            this._syncSlideshowRow();
            this._refreshHeader();
            if (this._galleryStale || !this._thumbs.size) this._refreshGallery();
            this._markSelected();
            this._preview.warm(this._dates());
        } else {
            this._endPreview();
        }
    }
}

// Draws a picture over the wallpaper of every monitor, inside Cinnamon's own background actor, so it
// stays below the desktop icons and all windows. Thumbnails are shown at once, the full picture
// replaces them as soon as it is decoded (in a thread), and pictures cross-fade.
class DesktopPreview {
    constructor(applet) {
        this.applet = applet;
        this.thumbs = new Map();             // key -> {image, width, height}
        this.full = new Map();               // key -> {image, width, height}, most recent last
        this.queue = [];
        this.loading = null;
        this.showing = null;
        this.root = null;
        this._holdId = 0;
        this._monitorsId = Main.layoutManager.connect('monitors-changed', () => this._destroyActors());
    }

    _parent() {
        return Meta.is_wayland_compositor() ? global.bottom_window_group : global.background_actor;
    }

    _build() {
        if (this.root) return true;
        const parent = this._parent();
        if (!parent) return false;
        this.root = new Clutter.Actor({opacity: 0, reactive: false});
        this.screens = Main.layoutManager.monitors.map(m => {
            const box = new Clutter.Actor({x: m.x, y: m.y, width: m.width, height: m.height, clip_to_allocation: true,
                background_color: new Clutter.Color({red: 0, green: 0, blue: 0, alpha: 255})});
            const layers = [0, 1].map(() => new Clutter.Actor());
            layers.forEach(l => box.add_child(l));
            this.root.add_child(box);
            return {m, box, layers, top: 0};
        });
        parent.add_child(this.root);
        return true;
    }

    _destroyActors() {
        if (this.root) this.root.destroy();
        this.root = null;
        this.showing = null;
    }

    _place(layer, pic, m) {
        const option = this.applet.pictureOptions;
        let w = m.width, h = m.height;
        if (option === 'scaled' || option === 'centered') {
            const k = Math.min(m.width / pic.width, m.height / pic.height);
            w = pic.width * k; h = pic.height * k;
        } else if (option !== 'stretched') {   // zoom, spanned: fill the monitor, crop the rest
            const k = Math.max(m.width / pic.width, m.height / pic.height);
            w = pic.width * k; h = pic.height * k;
        }
        layer.set_size(Math.ceil(w), Math.ceil(h));
        layer.set_position(Math.floor((m.width - w) / 2), Math.floor((m.height - h) / 2));
        layer.set_content(pic.image);
    }

    _draw(key, pic, fade) {
        for (const s of this.screens) {
            let layer = s.layers[s.top];
            if (fade) {
                s.top = 1 - s.top;
                layer = s.layers[s.top];
                layer.remove_all_transitions();
                layer.opacity = 0;
                s.box.set_child_above_sibling(layer, null);
            }
            this._place(layer, pic, s.m);
            if (fade) layer.ease({opacity: 255, duration: FADE_MS, mode: Clutter.AnimationMode.EASE_OUT_QUAD});
        }
    }

    show(key) {
        this.wanted = key;
        this._holdId = this.applet._cancel(this._holdId);
        if (!this._build()) return;
        const pic = this.full.get(key) || this.thumbs.get(key);
        const wasVisible = this.root.opacity > 0 && this.root.visible;
        if (pic && key !== this.showing) this._draw(key, pic, wasVisible);
        if (pic) this.showing = key;
        this.root.remove_all_transitions();
        this.root.show();
        if (pic) this.root.ease({opacity: 255, duration: FADE_MS, mode: Clutter.AnimationMode.EASE_OUT_QUAD});
        if (!this.thumbs.has(key)) this._loadThumb(key, () => { if (this.wanted === key && this.showing !== key) this.show(key); });
        this._wantFull(key, true);
        // the neighbours in the gallery are likely next
        const list = this.applet._dates(), i = list.indexOf(key);
        for (const d of [1, -1, COLUMNS, -COLUMNS]) if (list[i + d]) this._wantFull(list[i + d], false);
    }

    hide() {
        this.wanted = null;
        if (this._holdId || !this.root) return;
        this.root.remove_all_transitions();
        this.root.ease({opacity: 0, duration: 200, mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            onComplete: () => { if (!this.wanted && this.root && !this._holdId) { this.root.hide(); this.showing = null; } }});
    }

    // the picture was chosen: keep drawing it while the real wallpaper loads beneath, then let go
    commit(key) {
        if (!this.root || this.showing !== key || this.root.opacity === 0) return;
        this.wanted = null;
        this.applet._cancel(this._holdId);
        this._holdId = this.applet._afterMs(COMMIT_HOLD_MS, () => {
            this._holdId = 0;
            if (!this.wanted) this.hide();
        });
    }

    // thumbnails are small: all of them are ready when the menu opens
    warm(keys) {
        for (const key of keys) this._loadThumb(key, null);
    }

    _decode(path, width, height, done) {
        const cancellable = this.applet._cancellable;
        Gio.File.new_for_path(path).read_async(GLib.PRIORITY_DEFAULT, cancellable, (f, res) => {
            let stream;
            try { stream = f.read_finish(res); } catch (e) { done(null); return; }
            GdkPixbuf.Pixbuf.new_from_stream_at_scale_async(stream, width, height, true, cancellable, (o, r) => {
                let pix = null;
                try { pix = GdkPixbuf.Pixbuf.new_from_stream_finish(r); } catch (e) { log(`preview ${path}: ${e}`); }
                stream.close_async(GLib.PRIORITY_LOW, null, null);
                if (!pix) { done(null); return; }
                const image = new Clutter.Image();
                try {
                    image.set_data(pix.get_pixels(), pix.get_has_alpha() ? Cogl.PixelFormat.RGBA_8888 : Cogl.PixelFormat.RGB_888,
                        pix.get_width(), pix.get_height(), pix.get_rowstride());
                } catch (e) { log(`preview ${path}: ${e}`); done(null); return; }
                done({image, width: pix.get_width(), height: pix.get_height()});
            });
        });
    }

    _loadThumb(key, done) {
        const e = this.applet.index[key];
        if (this.thumbs.has(key) || !e || !e.thumb) return;
        this._decode(this.applet._thumbPath(key), 320, 180, pic => {
            if (pic) this.thumbs.set(key, pic);
            if (pic && done) done();
        });
    }

    // big enough to fill the largest monitor in either direction (Bing pictures are 16:9)
    _fullSize() {
        let h = 0;
        for (const m of Main.layoutManager.monitors) h = Math.max(h, m.height, Math.ceil(m.width * 9 / 16));
        return [Math.ceil(h * 16 / 9), h];
    }

    _wantFull(key, first) {
        if (this.full.has(key) || this.loading === key) {
            if (this.full.has(key)) {              // most recently used last
                const pic = this.full.get(key);
                this.full.delete(key);
                this.full.set(key, pic);
            }
            return;
        }
        const e = this.applet.index[key];
        if (!e || !e.file) return;
        this.queue = this.queue.filter(k => k !== key);
        if (first) this.queue.unshift(key); else this.queue.push(key);
        this.queue.length = Math.min(this.queue.length, CACHE_FULL);
        this._next();
    }

    _next() {
        if (this.loading || !this.queue.length) return;
        const key = this.loading = this.queue.shift();
        const [w, h] = this._fullSize();
        this._decode(`${this.applet.dir}/${key}.jpg`, w, h, pic => {
            this.loading = null;
            if (this.destroyed) return;
            if (pic) {
                this.full.set(key, pic);
                while (this.full.size > CACHE_FULL) {
                    const old = this.full.keys().next().value, kept = this.full.get(old);
                    this.full.delete(old);
                    if (old === this.showing) this.full.set(old, kept);   // the one on screen stays
                }
                if (this.showing === key && this.root) this._draw(key, pic, false);   // sharper, same framing
            }
            this._next();
        });
    }

    destroy() {
        this.destroyed = true;
        this.applet._cancel(this._holdId);
        Main.layoutManager.disconnect(this._monitorsId);
        this._destroyActors();
        this.thumbs.clear();
        this.full.clear();
    }
}

function main(metadata, orientation, panelHeight, instanceId) {
    return new BingWallpaperApplet(metadata, orientation, panelHeight, instanceId);
}
