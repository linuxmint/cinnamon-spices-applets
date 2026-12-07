// Grupos de tiles: títulos que dividem os tiles fixados (como no Windows 8).
// Parte do Metro Menu (Cinnamon). Módulo carregado por applet.js via imports.ui.appletManager.applets.
// O grupo começa no tile que tem título em `tileGroups` ({ id do tile: título }) e vai até o próximo título.
const ModalDialog = imports.ui.modalDialog;
const { St, Clutter } = imports.gi;
const AppletDir = imports.ui.appletManager.applets["metro-menu@marcos"];
const { _, fmt } = AppletDir.i18n;

var GroupsMixin = {

    _groupTitle(id) {
        const g = this.tileGroups || {};
        return (typeof g[id] === "string" && g[id]) ? g[id] : null;
    },


    // o tile `id` deixa de abrir o grupo (foi desafixado ou movido): o título passa ao tile seguinte da ordem antiga
    _passGroupTitle(id, order) {
        const t = this._groupTitle(id);
        if (!t) return;
        const g = Object.assign({}, this.tileGroups);
        delete g[id];
        const next = order[order.indexOf(id) + 1];
        if (next && !g[next]) g[next] = t;   // se o seguinte já tem título, este grupo se junta a ele
        this.tileGroups = g;
    },


    // arrastar um tile para a vaga do primeiro tile de um grupo faz ele entrar no começo desse grupo
    _takeGroupTitle(srcId, dstId) {
        const t = this._groupTitle(dstId);
        if (!t) return;
        const g = Object.assign({}, this.tileGroups);
        delete g[dstId];
        g[srcId] = t;
        this.tileGroups = g;
    },


    _setGroupTitle(id, title) {
        const t = String(title || "").trim().slice(0, 40);
        const g = Object.assign({}, this.tileGroups || {});
        if (t) g[id] = t; else delete g[id];
        this.tileGroups = g;
        this._renderIfOpen();
    },


    _groupHeader(title, id, parent) {
        const b = new St.Button({ style_class: "metro-group", reactive: true, can_focus: true, track_hover: true, x_align: St.Align.START, accessible_name: fmt(_("Group %s"), title) });
        b.set_child(new St.Label({ text: title }));
        b.connect("clicked", () => this._popup(b, (add) => {
            add(_("Rename group…"), () => this._askGroupTitle(id));
            add(_("Remove the title (merges into the group above)"), () => this._setGroupTitle(id, ""));
        }));
        (parent || this.view).add_actor(b);
        return b;
    },


    _askGroupTitle(id) {
        const cur = this._groupTitle(id);
        this.menu.close();
        const dialog = new ModalDialog.ModalDialog();
        dialog.contentLayout.add_actor(new St.Label({ text: cur ? _("Rename group") : _("New group starting at this tile"), style_class: "metro-picker-title" }));
        const entry = new St.Entry({ style_class: "metro-search", hint_text: _("Group name"), text: cur || "", can_focus: true, x_expand: true });
        dialog.contentLayout.add_actor(entry);
        const save = () => { this._setGroupTitle(id, entry.get_text()); dialog.close(); };
        entry.clutter_text.connect("activate", save);
        dialog.setButtons([
            { label: _("Cancel"), action: () => dialog.close(), key: Clutter.KEY_Escape },
            { label: _("Save"), default: true, action: save },
        ]);
        dialog.open();
        try { entry.clutter_text.grab_key_focus(); } catch (e) { /* sem foco automático */ }
    },
};
