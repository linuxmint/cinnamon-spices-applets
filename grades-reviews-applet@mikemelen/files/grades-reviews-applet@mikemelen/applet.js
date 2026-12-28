// Grades.com Reviews applet: your star rating and how many reviews need a
// reply, on the panel. Click to open the Grades.com dashboard.
// Read-only. The API key stays in this applet's settings and is never logged.

const Applet = imports.ui.applet;
const Settings = imports.ui.settings;
const Extension = imports.ui.extension;
const PopupMenu = imports.ui.popupMenu;
const St = imports.gi.St;
const GLib = imports.gi.GLib;
const Gio = imports.gi.Gio;
const Gettext = imports.gettext;

const UUID = "grades-reviews-applet@mikemelen";

Gettext.bindtextdomain(UUID, GLib.get_user_data_dir() + "/locale");

function _(text) {
    return Gettext.dgettext(UUID, text);
}

function loadGrades() {
    if (Extension.getCurrentExtension) {
        return Extension.getCurrentExtension().imports.grades;
    }
    // Cinnamon before 6.8 has no getCurrentExtension().
    return require("./grades");
}

function openUri(uri) {
    Gio.AppInfo.launch_default_for_uri(uri, global.create_app_launch_context());
}

class GradesApplet extends Applet.TextIconApplet {
    constructor(metadata, orientation, panelHeight, instanceId) {
        super(orientation, panelHeight, instanceId);
        this.metadata = metadata;
        this.grades = loadGrades();
        this.timerId = 0;
        this.queuedId = 0;
        this.transport = null;
        this.generation = 0;

        this.set_applet_icon_symbolic_name("starred");
        this.set_applet_label("Grades.com");
        this.set_applet_tooltip(_("Loading reviews..."));

        this.settings = new Settings.AppletSettings(this, UUID, instanceId);
        this.settings.bind("api-key", "apiKey", () => this.queueRefresh());
        this.settings.bind("business", "business", () => this.queueRefresh());
        this.settings.bind("refresh-minutes", "refreshMinutes", () => this.startTimer());

        let refreshItem = new PopupMenu.PopupIconMenuItem(_("Refresh now"), "view-refresh", St.IconType.SYMBOLIC);
        refreshItem.connect("activate", () => this.refresh());
        this._applet_context_menu.addMenuItem(refreshItem);

        this.refresh();
        this.startTimer();
    }

    on_applet_clicked() {
        openUri(this.grades.DASHBOARD_URL);
    }

    openKeyPage() {
        openUri(this.grades.KEY_URL);
    }

    startTimer() {
        if (this.timerId) {
            GLib.source_remove(this.timerId);
        }
        let minutes = Math.max(5, Math.min(240, this.refreshMinutes || 15));
        this.timerId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, minutes * 60, () => {
            this.refresh();
            return GLib.SOURCE_CONTINUE;
        });
    }

    // Settings change on every keystroke in an entry: wait a moment first.
    queueRefresh() {
        if (this.queuedId) {
            GLib.source_remove(this.queuedId);
        }
        this.queuedId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 1500, () => {
            this.queuedId = 0;
            this.refresh();
            return GLib.SOURCE_REMOVE;
        });
    }

    refresh() {
        if (this.transport) {
            this.transport.close();
        }
        let generation = ++this.generation;
        this.transport = this.grades.soupTransport("cinnamon-grades-reviews-applet/" + (this.metadata.version || "1.0.0"));
        this.grades.fetchSummary(this.transport, {
            apiKey: this.apiKey,
            business: this.business,
            reviewCount: 0,
        }, summary => {
            if (generation === this.generation) {
                this.render(summary);
            }
        });
    }

    render(summary) {
        let g = this.grades;
        this.set_applet_label(g.panelLabel(summary));
        if (summary.state !== "ok") {
            this.set_applet_tooltip(summary.message + "\n" + _("Click to open Grades.com."));
            return;
        }
        let lines = [
            summary.name,
            _("%s from %s reviews").format(g.formatRating(summary.rating), g.formatCount(summary.total)),
            this.replyText(summary.unanswered),
        ];
        summary.errors.forEach(error => lines.push(error));
        lines.push(_("Click to open Grades.com."));
        this.set_applet_tooltip(lines.join("\n"));
    }

    replyText(count) {
        if (count === 0) {
            return _("No reviews need a reply");
        }
        if (count === 1) {
            return _("1 review needs a reply");
        }
        return _("%s reviews need a reply").format(this.grades.formatCount(count));
    }

    on_applet_removed_from_panel() {
        if (this.queuedId) {
            GLib.source_remove(this.queuedId);
            this.queuedId = 0;
        }
        if (this.timerId) {
            GLib.source_remove(this.timerId);
            this.timerId = 0;
        }
        this.generation++;
        if (this.transport) {
            this.transport.close();
            this.transport = null;
        }
        this.settings.finalize();
    }
}

function main(metadata, orientation, panelHeight, instanceId) {
    return new GradesApplet(metadata, orientation, panelHeight, instanceId);
}
