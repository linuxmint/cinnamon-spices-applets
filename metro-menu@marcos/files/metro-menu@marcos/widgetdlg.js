// Janelas dos widgets: calendário do mês, notas e tarefas.
// Parte do Metro Menu (Cinnamon). Módulo carregado por applet.js via imports.ui.appletManager.applets.
const ModalDialog = imports.ui.modalDialog;
const { St, Clutter } = imports.gi;

const AppletDir = imports.ui.appletManager.applets["metro-menu@marcos"];
const { _ } = AppletDir.i18n;
const { monthYear, WEEKDAYS_NARROW } = AppletDir.util;

var WidgetDialogsMixin = {

    // ---------- calendário do mês (pop-up sobre o menu; as setas mudam o mês) ----------
    _openCalendar(src, offset) {
        const now = new Date();
        const first = new Date(now.getFullYear(), now.getMonth() + offset, 1);
        const days = new Date(first.getFullYear(), first.getMonth() + 1, 0).getDate();
        const acc = this._acc || this._accentColor(), txt = this._accTxt || "#ffffff";
        this._popup(src, (add, pop) => {
            const head = new St.BoxLayout({ style: "spacing: 6px; padding: 6px 6px 2px 6px;" });
            const nav = (label, delta) => {
                const b = new St.Button({ style_class: "metro-ctx-item", reactive: true, can_focus: true, track_hover: true, accessible_name: delta < 0 ? _("Previous month") : _("Next month") });
                b.set_child(new St.Label({ text: label }));
                b.connect("clicked", () => this._openCalendar(src, offset + delta));
                return b;
            };
            head.add_actor(nav("‹", -1));
            head.add_actor(new St.Label({ text: monthYear(first), x_expand: true, style: "text-align: center; font-weight: bold;" }));
            head.add_actor(nav("›", 1));
            pop.add_actor(head);
            const row = () => { const r = new St.BoxLayout({ style: "padding: 0 6px;" }); pop.add_actor(r); return r; };
            const cell = (r, text, css) => r.add_actor(new St.Label({ text: text, style: "width: 32px; height: 28px; text-align: center; " + (css || "") }));
            let r = row();
            for (let i = 0; i < 7; i++) cell(r, WEEKDAYS_NARROW[i], "color: rgba(128,128,128,1); font-size: 9pt;");
            r = row();
            for (let i = 0; i < first.getDay(); i++) cell(r, "");
            for (let d = 1; d <= days; d++) {
                if ((first.getDay() + d - 1) % 7 === 0) r = row();
                const today = offset === 0 && d === now.getDate();
                cell(r, String(d), today ? "background-color:" + acc + "; color:" + txt + "; font-weight: bold;" : "");
            }
            pop.add_actor(new St.Widget({ style: "height: 6px;" }));
        });
    },


    // ---------- notas ----------
    _openNotes() {
        this.menu.close();
        const dialog = new ModalDialog.ModalDialog({ styleClass: "metro-picker" });
        dialog.contentLayout.add_actor(new St.Label({ text: _("Notes"), style_class: "metro-picker-title" }));
        const entry = new St.Entry({ style_class: "metro-search", text: this.widgetNotesText || "", can_focus: true, x_expand: true });
        entry.clutter_text.single_line_mode = false;
        entry.clutter_text.activatable = false;
        entry.clutter_text.line_wrap = true;
        entry.set_style("min-height: 180px; min-width: 380px;");
        dialog.contentLayout.add_actor(entry);
        dialog.setButtons([
            { label: _("Cancel"), action: () => dialog.close(), key: Clutter.KEY_Escape },
            { label: _("Save"), default: true, action: () => { this.widgetNotesText = entry.get_text().slice(0, 2000); dialog.close(); } },
        ]);
        dialog.open();
        try { entry.clutter_text.grab_key_focus(); } catch (e) { /* sem foco automático */ }
    },


    // ---------- tarefas ----------
    _saveTasks(list) { this.widgetTasksList = list.slice(0, 100); },


    _openTasks() {
        this.menu.close();
        const dialog = new ModalDialog.ModalDialog({ styleClass: "metro-picker" });
        dialog.contentLayout.add_actor(new St.Label({ text: _("Tasks"), style_class: "metro-picker-title" }));
        const list = new St.BoxLayout({ vertical: true, style: "min-width: 380px;" });
        const fill = () => {
            list.destroy_all_children();
            const tasks = (this.widgetTasksList || []).slice();
            if (!tasks.length) list.add_actor(new St.Label({ text: _("No tasks yet."), style_class: "metro-hint" }));
            tasks.forEach((k, i) => {
                const r = new St.BoxLayout({ style: "spacing: 6px;" });
                const done = new St.Button({ style_class: "metro-skin-btn", reactive: true, can_focus: true, track_hover: true, x_expand: true, x_align: St.Align.START, accessible_name: k.d ? _("Reopen") : _("Complete") });
                done.set_child(new St.Label({ text: (k.d ? "☑  " : "☐  ") + k.t, style: k.d ? "color: rgba(128,128,128,1);" : "" }));
                done.connect("clicked", () => { tasks[i] = { t: k.t, d: !k.d }; this._saveTasks(tasks); fill(); });
                const del = new St.Button({ style_class: "metro-skin-btn", reactive: true, can_focus: true, track_hover: true, accessible_name: _("Delete") });
                del.set_child(new St.Label({ text: "✕" }));
                del.connect("clicked", () => { tasks.splice(i, 1); this._saveTasks(tasks); fill(); });
                r.add_actor(done); r.add_actor(del);
                list.add_actor(r);
            });
        };
        dialog.contentLayout.add_actor(list);
        const entry = new St.Entry({ style_class: "metro-search", hint_text: _("New task (Enter to add)"), can_focus: true, x_expand: true });
        const add = () => {
            const t = entry.get_text().trim().slice(0, 200);
            if (!t) return;
            this._saveTasks((this.widgetTasksList || []).concat([{ t: t, d: false }]));
            entry.set_text("");
            fill();
        };
        entry.clutter_text.connect("activate", add);
        dialog.contentLayout.add_actor(entry);
        dialog.setButtons([
            { label: _("Clear completed"), action: () => { this._saveTasks((this.widgetTasksList || []).filter(k => !k.d)); fill(); } },
            { label: _("Close"), default: true, action: () => dialog.close(), key: Clutter.KEY_Escape },
        ]);
        fill();
        dialog.open();
        try { entry.clutter_text.grab_key_focus(); } catch (e) { /* sem foco automático */ }
    },
};
