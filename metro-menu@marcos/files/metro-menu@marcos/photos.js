// Fotos em rotação: tile que mostra as fotos de uma pasta, uma de cada vez.
// Nada pesado na interface: a lista da pasta e a decodificação das fotos rodam de forma assíncrona e cada foto vira uma
// miniatura quadrada pequena em ~/.cache/metro-menu/photos (o tile só carrega essa miniatura). Só usa arquivos locais.
// Parte do Metro Menu (Cinnamon). Módulo carregado por applet.js via imports.ui.appletManager.applets.
const Mainloop = imports.mainloop;
const { St, Gio, GLib, GdkPixbuf } = imports.gi;
const AppletDir = imports.ui.appletManager.applets["metro-menu@marcos"];
const { _, fmt } = AppletDir.i18n;
const { statAsync } = AppletDir.util;

var PHOTO_RE = /\.(jpe?g|png|webp)$/i;
var PHOTO_MAX = 400;      // fotos listadas
var THUMB_KEEP = 80;      // miniaturas guardadas no cache

// ---------- funções puras ----------
var hashText = (s) => {   // djb2: nome de arquivo do cache
    let h = 5381;
    for (let i = 0; i < s.length; i++) h = ((h * 33) ^ s.charCodeAt(i)) >>> 0;
    return h.toString(16);
};

// tamanho para a imagem cobrir uma área w x h (sem distorcer; o que passar é cortado no centro)
var coverScale = (pw, ph, w, h) => {
    if (!(pw > 0 && ph > 0 && w > 0 && h > 0)) return null;
    const sc = Math.max(w / pw, h / ph);
    return { tw: Math.max(w, Math.round(pw * sc)), th: Math.max(h, Math.round(ph * sc)) };
};

// miniatura quadrada: o lado menor da foto vira `t` pixels
var photoScale = (pw, ph, t) => coverScale(pw, ph, t, t);

// recorte centralizado de w x h dentro de uma imagem iw x ih
var cropRect = (iw, ih, w, h) => {
    const cw = Math.min(w, iw), ch = Math.min(h, ih);
    return { x: Math.floor((iw - cw) / 2), y: Math.floor((ih - ch) / 2), w: cw, h: ch };
};

var cropBox = (iw, ih, t) => cropRect(iw, ih, t, t);

// próxima foto: sequencial, ou aleatória sem repetir a atual
var nextIndex = (n, cur, shuffle, rnd) => {
    if (n <= 0) return -1;
    if (n === 1) return 0;
    if (!shuffle) return (cur + 1) % n;
    let i = Math.floor(rnd() * n);
    if (i === cur) i = (i + 1) % n;
    return i;
};

// pasta escolhida nas configurações (vem como "file:///..." ou caminho) -> caminho; vazio usa a pasta de imagens
var folderPath = (v, fallback) => {
    let s = String(v || "").trim();
    if (s.indexOf("file://") === 0) { try { s = decodeURIComponent(s.slice(7)); } catch (e) { s = s.slice(7); } }
    return s || fallback || "";
};

var PhotosMixin = {

    _photosDir() { return folderPath(this.photosFolder, GLib.get_user_special_dir(GLib.UserDirectory.DIRECTORY_PICTURES)); },


    // ---------- tile ----------
    _photosWidget(app, width, size, color) {
        const holder = new St.Bin({});
        const slot = { holder: holder, width: width, size: size, color: color };
        holder._onTile = () => this._photosFill(slot);
        this._photosSlots.push(slot);
        return holder;
    },


    _photosFill(slot) {
        const old = slot.holder.get_child();
        if (old) { slot.holder.set_child(null); old.destroy(); }
        const w = slot.width - 8, h = slot.size - 8, cur = this._phCur;
        const stage = new St.Widget({ width: w, height: h, clip_to_allocation: true });
        if (cur && cur.thumb) {
            const side = Math.max(w, h), icon = new St.Icon({ gicon: new Gio.FileIcon({ file: Gio.File.new_for_path(cur.thumb) }), icon_size: side });
            stage.add_actor(icon);
            icon.set_position(-Math.round((side - w) / 2), -Math.round((side - h) / 2));   // miniatura quadrada, recortada no centro
        } else {
            const box = new St.BoxLayout({ vertical: true, style_class: "metro-tile-box" });
            box.add_actor(new St.Label({ text: _("Photos"), style: "font-weight: bold;" }));
            box.add_actor(new St.Label({ text: (cur && cur.msg) || _("Loading…"), style: "font-style: italic;" }));
            box.set_size(w, h);
            stage.add_actor(box);
        }
        slot.holder.set_child(stage);
    },


    _photosRefreshTiles() {
        this._photosSlots = (this._photosSlots || []).filter(s => { try { this._photosFill(s); return true; } catch (e) { return false; } });
    },


    // ---------- lista da pasta (assíncrona) ----------
    _photosScan(cb) {
        if (this._dead) return;
        const dir = this._photosDir();
        if (!dir) { cb([], dir); return; }
        try {
            Gio.File.new_for_path(dir).enumerate_children_async("standard::name,standard::is-hidden", Gio.FileQueryInfoFlags.NONE, GLib.PRIORITY_DEFAULT, null, (src, res) => {
                try {
                    const en = src.enumerate_children_finish(res);
                    en.next_files_async(PHOTO_MAX, GLib.PRIORITY_DEFAULT, null, (e, r2) => {
                        try {
                            const files = e.next_files_finish(r2).filter(i => !i.get_is_hidden() && PHOTO_RE.test(i.get_name())).map(i => dir + "/" + i.get_name()).sort();
                            try { e.close_async(GLib.PRIORITY_DEFAULT, null, null); } catch (x) { /* ignora */ }
                            cb(files, dir);
                        } catch (x) { cb([], dir); }
                    });
                } catch (x) { cb([], dir); }
            });
        } catch (e) { cb([], dir); }
    },


    // ---------- miniatura em cache (decodifica fora da interface) ----------
    _photosThumb(path, side, cb) { this._coverThumb(path, side, side, cb); },   // quadrada, para o tile de fotos


    // imagem w x h que cobre a área (recorte central), guardada em ~/.cache/metro-menu/photos; cb(caminho ou null).
    // Nada trava a interface: a data da foto, a procura no cache, a leitura e a limpeza são assíncronas.
    _coverThumb(path, w, h, cb) {
        if (this._dead) return;
        const dir = GLib.build_filenamev([GLib.get_user_cache_dir(), "metro-menu", "photos"]);
        GLib.mkdir_with_parents(dir, 0o755);
        statAsync(Gio.File.new_for_path(path), "time::modified", (info) => {
            if (this._dead) return;
            const mt = info ? info.get_attribute_uint64("time::modified") : 0;
            const base = dir + "/" + hashText(path + "|" + mt + "|" + w + "x" + h);
            const tryExt = (i) => {
                const exts = [".jpg", ".png"];
                if (i >= exts.length) { this._decodeThumb(path, w, h, base, dir, cb); return; }
                statAsync(Gio.File.new_for_path(base + exts[i]), "standard::name", (found) => {
                    if (this._dead) return;
                    if (found) cb(base + exts[i]); else tryExt(i + 1);
                });
            };
            tryExt(0);
        });
    },


    _decodeThumb(path, w, h, base, dir, cb) {
        try {
            const info = GdkPixbuf.Pixbuf.get_file_info(path), sc = info && coverScale(info[1], info[2], w, h);
            if (!sc) { cb(null); return; }
            const stream = Gio.File.new_for_path(path).read(null);
            GdkPixbuf.Pixbuf.new_from_stream_at_scale_async(stream, sc.tw, sc.th, false, null, (o, res) => {
                if (this._dead) return;
                try {
                    let pb = GdkPixbuf.Pixbuf.new_from_stream_finish(res);
                    try { stream.close(null); } catch (e) { /* ignora */ }
                    const rot = pb.apply_embedded_orientation();   // fotos de celular vêm "deitadas": gira conforme o EXIF
                    if (rot) pb = rot;
                    const b = cropRect(pb.get_width(), pb.get_height(), w, h), sub = pb.new_subpixbuf(b.x, b.y, b.w, b.h);
                    let out = base + ".png";
                    if (w * h > 160000 && !sub.get_has_alpha()) { out = base + ".jpg"; sub.savev(out, "jpeg", ["quality"], ["85"]); }   // imagem grande: JPEG é bem menor
                    else sub.savev(out, "png", [], []);
                    this._photosPrune(dir);
                    cb(out);
                } catch (e) { cb(null); }
            });
        } catch (e) { cb(null); }
    },


    _photosPrune(dir) {   // o cache não cresce sem limite: guarda as miniaturas mais recentes
        try {
            Gio.File.new_for_path(dir).enumerate_children_async("standard::name,time::modified", Gio.FileQueryInfoFlags.NONE, GLib.PRIORITY_DEFAULT, null, (d, res) => {
                try {
                    d.enumerate_children_finish(res).next_files_async(1000, GLib.PRIORITY_DEFAULT, null, (en, r2) => {
                        try {
                            const all = en.next_files_finish(r2).map(i => [i.get_name(), i.get_attribute_uint64("time::modified")]);
                            all.sort((x, y) => y[1] - x[1]).slice(THUMB_KEEP).forEach(x => Gio.File.new_for_path(dir + "/" + x[0]).delete_async(GLib.PRIORITY_DEFAULT, null, () => {}));
                        } catch (e) { /* sem poda desta vez */ }
                    });
                } catch (e) { /* sem poda desta vez */ }
            });
        } catch (e) { /* sem poda desta vez */ }
    },


    // ---------- troca de foto ----------
    _photosAdvance() {
        if (this._photosBusy) return;
        const ph = this._ph, dir = this._photosDir();
        this._photosBusy = true;
        const end = () => { this._photosBusy = false; this._photosRefreshTiles(); };
        const pick = () => {
            if (!ph.files.length) { this._phCur = { thumb: null, file: null, msg: dir ? fmt(_("No photos in %s"), dir.split("/").pop()) : _("Choose a photo folder") }; end(); return; }
            ph.idx = nextIndex(ph.files.length, ph.idx, this.photosShuffle !== false, Math.random);
            const file = ph.files[ph.idx], side = Math.min(640, Math.ceil(Math.max(this._photosSide || 220, 100) * 1.5));
            this._photosThumb(file, side, (th) => { this._phCur = th ? { thumb: th, file: file, msg: "" } : { thumb: null, file: null, msg: fmt(_("Could not open %s"), file.split("/").pop()) }; end(); });
        };
        if (ph.dir !== dir || !ph.files.length || Date.now() - ph.t > 600000) this._photosScan((files, d) => { ph.files = files; ph.dir = d; ph.t = Date.now(); ph.idx = -1; pick(); });
        else pick();
    },


    _photosOpen() {   // clicar no tile abre a foto no visualizador padrão
        const cur = this._phCur;
        if (!cur || !cur.file) return;
        this.menu.close();
        try { Gio.AppInfo.launch_default_for_uri(Gio.File.new_for_path(cur.file).get_uri(), null); } catch (e) { global.logError(e); }
    },


    _startPhotos() {
        if (this._photosTimer) return;
        const iv = [10, 30, 60, 300].indexOf(Number(this.photosInterval)) >= 0 ? Number(this.photosInterval) : 30;
        if (!this._phCur || !this._phCur.thumb) this._photosAdvance();   // já tem foto na tela: só troca no tempo certo
        this._photosTimer = Mainloop.timeout_add(iv * 1000, () => { this._photosAdvance(); return true; });
    },


    _stopPhotos() {
        if (this._photosTimer) { try { Mainloop.source_remove(this._photosTimer); } catch (e) { /* ignora */ } }
        this._photosTimer = 0;
    },
};
