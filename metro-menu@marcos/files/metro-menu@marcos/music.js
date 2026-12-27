// Player de música: tile que mostra o que está tocando e controla qualquer player que fale MPRIS
// (Spotify, Rhythmbox, VLC, navegadores...). Só conversa com o barramento de sessão local; não usa a internet.
// Parte do Metro Menu (Cinnamon). Módulo carregado por applet.js via imports.ui.appletManager.applets.
const Mainloop = imports.mainloop;
const { St, Gio, GLib } = imports.gi;
const AppletDir = imports.ui.appletManager.applets["metro-menu@marcos"];
const { _ } = AppletDir.i18n;
const { themed, isLight } = AppletDir.util;

var MPRIS_PREFIX = "org.mpris.MediaPlayer2.";
var MPRIS_PATH = "/org/mpris/MediaPlayer2";
var MPRIS_ROOT = "org.mpris.MediaPlayer2";
var MPRIS_PLAYER = "org.mpris.MediaPlayer2.Player";

// ---------- funções puras ----------
var _txt = (v, n) => (typeof v === "string" ? v.slice(0, n) : "");

// propriedades do player (já desempacotadas) -> o que o tile precisa; null se não parecer um player
var parseMpris = (name, p) => {
    if (typeof name !== "string" || !p || typeof p !== "object") return null;
    const md = p.Metadata && typeof p.Metadata === "object" ? p.Metadata : {};
    const art = Array.isArray(md["xesam:artist"]) ? md["xesam:artist"].filter(x => typeof x === "string").join(", ") : _txt(md["xesam:artist"], 120);
    const st = ["Playing", "Paused", "Stopped"].indexOf(p.PlaybackStatus) >= 0 ? p.PlaybackStatus : "Stopped";
    return {
        name: name, app: name.slice(MPRIS_PREFIX.length).replace(/\.instance\d+$/, "").slice(0, 30), status: st,
        title: _txt(md["xesam:title"], 120), artist: _txt(art, 120), album: _txt(md["xesam:album"], 120),
        next: p.CanGoNext !== false, prev: p.CanGoPrevious !== false,
    };
};

// quem aparece: o que está tocando; senão o pausado; senão o primeiro
var pickPlayer = (list) => {
    if (!list || !list.length) return null;
    return list.filter(x => x.status === "Playing")[0] || list.filter(x => x.status === "Paused")[0] || list[0];
};

// linhas que cabem no tile (os botões de anterior/próxima saem se faltar largura; o artista, se faltar altura)
var musicFit = (size, wide) => {
    const avail = size - 24, line = (px) => Math.ceil(px * 1.4) + 2, small = Math.max(8, Math.round(size * 0.1)), btn = Math.max(18, Math.round(size * 0.22));
    const f = { small: small, btn: btn, artist: true, buttons: (size - 24) >= 3 * btn + 12 || wide ? 3 : 1 };
    const need = () => line(small + 1) + (f.artist ? line(small) : 0) + btn + 6;
    if (need() > avail) f.artist = false;
    return f;
};

var MusicMixin = {

    // ---------- tile ----------
    _musicWidget(app, width, size, color, large) {
        const holder = new St.Bin({});
        const slot = { holder: holder, width: width, size: size, wide: width > size || !!large, color: color };
        holder._onTile = () => this._musicFill(slot);
        this._musicSlots.push(slot);
        return holder;
    },


    _musicFill(slot) {
        const old = slot.holder.get_child();
        if (old) { slot.holder.set_child(null); old.destroy(); }
        const f = musicFit(slot.size, slot.wide), s = this._music, fg = isLight(slot.color) ? " color: #111111;" : "";
        const n = Math.max(6, Math.floor((slot.width - 28) / ((f.small + 1) * 0.56)));
        const cut = (t) => (t.length > n ? t.slice(0, n - 1).trimEnd() + "…" : t);
        const box = new St.BoxLayout({ vertical: true, style_class: "metro-tile-box", style: "spacing: 2px;" });
        const L = (text, css) => box.add_actor(new St.Label({ text: text, style: (css || "") + fg }));
        if (!s) {
            L(_("Music"), "font-size:" + (f.small + 1) + "px; font-weight: bold;");
            L(_("No player open"), "font-size:" + f.small + "px; font-style: italic;");
        } else {
            L(cut(s.title || s.app || _("Playing")), "font-size:" + (f.small + 1) + "px; font-weight: bold;");
            if (f.artist) L(cut(s.artist || s.app), "font-size:" + f.small + "px;");
            const row = new St.BoxLayout({ style: "spacing: 6px; padding-top: 4px;" });
            const mk = (icon, name, cb) => {
                const b = new St.Button({ reactive: true, can_focus: true, track_hover: true, accessible_name: name,
                    style: "width:" + f.btn + "px; height:" + f.btn + "px; border-radius:" + Math.round(f.btn / 2) + "px; background-color: " + (fg ? "rgba(0,0,0,0.15)" : "rgba(255,255,255,0.22)") + ";" });
                b.set_child(new St.Icon({ gicon: themed(icon), icon_type: St.IconType.SYMBOLIC, icon_size: Math.round(f.btn * 0.6), style: fg ? "color: #111111;" : "color: white;" }));
                b.connect("clicked", cb);
                row.add_actor(b);
            };
            if (f.buttons === 3) mk("media-skip-backward-symbolic", _("Previous"), () => this._musicCmd("Previous"));
            mk(s.status === "Playing" ? "media-playback-pause-symbolic" : "media-playback-start-symbolic", s.status === "Playing" ? _("Pause") : _("Play"), () => this._musicCmd("PlayPause"));
            if (f.buttons === 3) mk("media-skip-forward-symbolic", _("Next"), () => this._musicCmd("Next"));
            box.add_actor(row);
        }
        slot.holder.set_child(box);
    },


    _musicRefreshTiles() {
        this._musicSlots = (this._musicSlots || []).filter(s => { try { this._musicFill(s); return true; } catch (e) { return false; } });
    },


    // ---------- conversa com os players (D-Bus, assíncrona: nunca trava o menu) ----------
    _musicCall(bus, iface, method, params, cb, path) {
        if (this._dead) return;
        try {
            Gio.DBus.session.call(bus, path || MPRIS_PATH, iface, method, params, null, Gio.DBusCallFlags.NONE, 1500, null, (conn, res) => {
                if (this._dead) return;
                try { const r = conn.call_finish(res); cb(r ? r.recursiveUnpack() : null); } catch (e) { cb(null); }
            });
        } catch (e) { cb(null); }
    },


    _musicPoll() {
        if (this._musicBusy) return;
        this._musicBusy = true;
        const finish = (state) => {
            this._musicBusy = false;
            const key = JSON.stringify(state);
            if (key === this._musicKey) return;
            this._musicKey = key;
            this._music = state;
            this._musicRefreshTiles();
        };
        this._musicCall("org.freedesktop.DBus", "org.freedesktop.DBus", "ListNames", null, (r) => {
            const names = ((r && r[0]) || []).filter(x => typeof x === "string" && x.indexOf(MPRIS_PREFIX) === 0).slice(0, 5);
            if (!names.length) { finish(null); return; }
            const found = [];
            let left = names.length;
            names.forEach(nm => this._musicCall(nm, "org.freedesktop.DBus.Properties", "GetAll", new GLib.Variant("(s)", [MPRIS_PLAYER]), (pr) => {
                const p = parseMpris(nm, pr && pr[0]);
                if (p) found.push(p);
                if (--left === 0) finish(pickPlayer(found));
            }));
        }, "/org/freedesktop/DBus");
    },


    _musicCmd(method) {
        const s = this._music;
        if (!s || ["PlayPause", "Next", "Previous"].indexOf(method) < 0) return;
        this._musicCall(s.name, MPRIS_PLAYER, method, null, () => { Mainloop.timeout_add(250, () => { this._musicPoll(); return false; }); });
    },


    _musicRaise() {   // clicar no tile traz o player para a frente
        const s = this._music;
        if (!s) return;
        this.menu.close();
        this._musicCall(s.name, MPRIS_ROOT, "Raise", null, () => {});
    },


    // consulta a cada 2 s, só com o menu aberto e só se houver um player nos tiles
    _startMusic() {
        if (this._musicTimer) return;
        this._musicPoll();
        this._musicTimer = Mainloop.timeout_add(2000, () => { this._musicPoll(); return true; });
    },


    _stopMusic() {
        if (this._musicTimer) { try { Mainloop.source_remove(this._musicTimer); } catch (e) { /* ignora */ } }
        this._musicTimer = 0;
    },
};
