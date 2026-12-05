// Foto do perfil e saudação.
// Parte do Metro Menu (Cinnamon). Módulo carregado por applet.js via imports.ui.appletManager.applets.
const Main = imports.ui.main;
const Mainloop = imports.mainloop;
const { Gio, GLib } = imports.gi;
const AppletDir = imports.ui.appletManager.applets["metro-menu@marcos"];
const { _, fmt } = AppletDir.i18n;
const { AVATAR_SIZE, AVATAR_DX, AVATAR_DY } = AppletDir.constants;
const { themed, statAsync } = AppletDir.util;

var AvatarMixin = {

    // ---------- foto do perfil ----------
    _faceGicon() { return (this._faceCache && this._faceCache.icon) || themed("avatar-default"); },   // sem disco: _loadFace prepara a foto


    // procura a foto do usuário e a copia, com nome único por data, para o cache (assim o ícone antigo não fica no cache de ícones).
    // Tudo assíncrono: nada trava o menu.
    _loadFace() {
        if (this._faceBusy || this._dead) return;
        this._faceBusy = true;
        const home = GLib.get_home_dir(), user = GLib.get_user_name();
        const cands = [home + "/.face", home + "/.face.icon", "/var/lib/AccountsService/icons/" + user];
        const finish = (icon, key) => {
            this._faceBusy = false;
            if (this._dead) return;
            if (!this._faceCache || this._faceCache.key !== key) { this._faceCache = { key: key, icon: icon }; this._refreshFace(); }
        };
        const next = (i) => {
            if (i >= cands.length) { finish(themed("avatar-default"), "tema"); return; }
            const file = Gio.File.new_for_path(cands[i]);
            statAsync(file, "standard::size,time::modified", (info) => {
                if (this._dead) return;
                if (!info || info.get_size() <= 0) { next(i + 1); return; }
                const dir = GLib.build_filenamev([GLib.get_user_cache_dir(), "metro-menu"]);
                GLib.mkdir_with_parents(dir, 0o755);
                const name = "avatar-" + info.get_attribute_uint64("time::modified") + ".png", key = cands[i] + name;
                if (this._faceCache && this._faceCache.key === key) { finish(this._faceCache.icon, key); return; }   // mesma foto
                const dst = Gio.File.new_for_path(dir + "/" + name);
                file.copy_async(dst, Gio.FileCopyFlags.OVERWRITE, GLib.PRIORITY_DEFAULT, null, null, (f, res) => {
                    if (this._dead) return;
                    try { f.copy_finish(res); } catch (e) { next(i + 1); return; }
                    this._pruneFaces(dir, name);
                    finish(new Gio.FileIcon({ file: dst }), key);
                });
            });
        };
        next(0);
    },


    _pruneFaces(dir, keep) {   // apaga as fotos antigas do cache
        try {
            Gio.File.new_for_path(dir).enumerate_children_async("standard::name", Gio.FileQueryInfoFlags.NONE, GLib.PRIORITY_DEFAULT, null, (d, res) => {
                try {
                    d.enumerate_children_finish(res).next_files_async(200, GLib.PRIORITY_DEFAULT, null, (en, r2) => {
                        try {
                            en.next_files_finish(r2).map(i => i.get_name()).filter(n => n.indexOf("avatar-") === 0 && n !== keep)
                                .forEach(n => Gio.File.new_for_path(dir + "/" + n).delete_async(GLib.PRIORITY_DEFAULT, null, () => {}));
                        } catch (e) { /* sem limpeza desta vez */ }
                    });
                } catch (e) { /* sem limpeza desta vez */ }
            });
        } catch (e) { /* sem limpeza desta vez */ }
    },


    _refreshFace() {
        const g = this._faceGicon();
        if (g === this._faceApplied) return;   // a foto não mudou: não recarrega os três ícones
        this._faceApplied = g;
        this.avatarIcon.set_gicon(g);
        this.railAvatarIcon.set_gicon(g);
        this.cAvatarIcon.set_gicon(g);
        if (this.fsAvatarIcon) this.fsAvatarIcon.set_gicon(g);
        if (this.w11AvatarIcon) this.w11AvatarIcon.set_gicon(g);
    },


    _styleAccents() {
        const c = this._tileColor(this._hsl, 0);
        if (this._accKey === c) return;
        this._accKey = c;
        this.avatar.set_style("border: 3px solid " + c + ";");
        this.railAvatar.set_style("border: 2px solid " + c + ";");
        this.edgeR.set_style("background-color:" + c + ";");
        this.edgeT.set_style("background-color:" + c + ";");
    },


    _applyAvatarMode() {
        const mode = this.avatarMode;
        const top = mode === "top";
        this.rail.set_style("padding-top:" + (top ? 36 : 4) + "px;");
        this.header.set_style("padding-left:" + (top ? 46 : 14) + "px;");
        if (mode === "bottom") this.railAvatar.show(); else this.railAvatar.hide();
        if (this._avatarFloating() && this.menu.isOpen) this._placeAvatarSoon([0, 80, 250], true);
        else this.avatar.hide();
    },


    _placeAvatar() {
        if (!this.menu.isOpen || !this._avatarFloating()) return;
        const [ax, ay] = this.menu.actor.get_transformed_position();
        let x = ax + AVATAR_DX;
        if (this.layoutMode === "win7") x = ax + this.menu.actor.get_transformed_size()[0] - AVATAR_SIZE - 46;
        this.avatar.set_position(Math.round(x), Math.round(ay - (AVATAR_SIZE + 6) / 2 + AVATAR_DY));
        try { Main.uiGroup.set_child_above_sibling(this.avatar, null); } catch (e) { /* ignora */ }
    },


    _placeAvatarSoon(delays, show) {
        delays.forEach(ms => Mainloop.timeout_add(ms, () => {
            if (this.menu.isOpen && this._avatarFloating()) { this._placeAvatar(); if (show) this.avatar.show(); }
            return false;
        }));
    },


    // ---------- tamanho / modos ----------
    _greeting() {
        const nick = (this.userNickname || "").trim();
        const rn = GLib.get_real_name();
        return fmt(_("Hello, %s!"), nick || ((rn && rn !== "Unknown") ? rn : GLib.get_user_name()));
    },


    _avatarFloating() {   // foto com metade para fora do menu
        if (this._isOwn()) return false;
        if (this.layoutMode === "win7") return true;
        if (this._isClassic()) return false;
        return this.avatarMode === "top";
    },


    _displayName() {
        const nick = (this.userNickname || "").trim();
        const rn = GLib.get_real_name();
        return nick || ((rn && rn !== "Unknown") ? rn : GLib.get_user_name());
    },
};
