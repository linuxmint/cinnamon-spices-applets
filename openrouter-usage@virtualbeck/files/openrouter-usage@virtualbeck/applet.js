const Applet = imports.ui.applet;
const Extension = imports.ui.extension;
const Settings = imports.ui.settings;
const Mainloop = imports.mainloop;
const PopupMenu = imports.ui.popupMenu;
const St = imports.gi.St;
const GLib = imports.gi.GLib;
const Gio = imports.gi.Gio;
const Soup = imports.gi.Soup;

// getCurrentExtension only exists from Cinnamon 6.8, where require is deprecated.
const Core = Extension.getCurrentExtension
    ? Extension.getCurrentExtension().imports.core
    : require("./core");

const API_BASE = "https://openrouter.ai/api/v1";
const REQUEST_TIMEOUT_SECONDS = 20;
const KEY_PATH_DEFAULT = "~/.config/openrouter/key";

function expandHome(path) {
    const chosen = path || KEY_PATH_DEFAULT;
    return chosen.startsWith("~/") ? GLib.get_home_dir() + chosen.slice(1) : chosen;
}

function queryKeyFileInfo(file, cancellable) {
    return new Promise((resolve, reject) => {
        file.query_info_async("unix::mode,standard::type", Gio.FileQueryInfoFlags.NONE, GLib.PRIORITY_DEFAULT, cancellable, (source, result) => {
            try {
                resolve(source.query_info_finish(result));
            } catch (e) {
                reject(new Error("Cannot read key file " + file.get_path() + " (" + e.message + ")"));
            }
        });
    });
}

function loadKeyFileText(file, cancellable) {
    return new Promise((resolve, reject) => {
        file.load_contents_async(cancellable, (source, result) => {
            try {
                const [, contents] = source.load_contents_finish(result);
                resolve(new TextDecoder().decode(contents));
            } catch (e) {
                reject(new Error("Cannot read key file " + file.get_path() + " (" + e.message + ")"));
            }
        });
    });
}

async function readKeyFile(path, cancellable) {
    const file = Gio.File.new_for_path(path);
    const info = await queryKeyFileInfo(file, cancellable);
    if (info.get_file_type() !== Gio.FileType.REGULAR) {
        throw new Error("Key path is not a regular file: " + path);
    }
    const key = Core.parseKeyText(await loadKeyFileText(file, cancellable));
    return { key, permissive: Core.isKeyFilePermissive(info.get_attribute_uint32("unix::mode")) };
}

class OpenRouterUsageApplet extends Applet.TextIconApplet {
    constructor(metadata, orientation, panel_height, instance_id) {
        super(orientation, panel_height, instance_id);

        this.setAllowedLayout(Applet.AllowedLayout.BOTH);

        this._summary = null;
        this._lastError = "";
        this._lastWarning = "";
        this._refreshTimer = 0;
        this._cancellable = new Gio.Cancellable();
        this._session = new Soup.Session();
        this._session.timeout = REQUEST_TIMEOUT_SECONDS;
        this._session.idle_timeout = REQUEST_TIMEOUT_SECONDS;

        this.settings = new Settings.AppletSettings(this, metadata.uuid, instance_id);
        this.settings.bind("refresh-interval", "refreshInterval", () => this._scheduleRefresh());
        this.settings.bind("decimals", "decimals", () => this._render());
        this.settings.bind("label-format", "labelFormat", () => this._render());
        this.settings.bind("show-icon", "showIcon", () => this._applyAppearance());
        this.settings.bind("key-path", "keyPath", () => this.refresh());

        this.menuManager = new PopupMenu.PopupMenuManager(this);
        this.menu = new Applet.AppletPopupMenu(this, orientation);
        this.menuManager.addMenu(this.menu);

        this._todayItem = new PopupMenu.PopupMenuItem("Today (UTC day): …", { reactive: false });
        this._leftItem = new PopupMenu.PopupMenuItem("Remaining: …", { reactive: false });
        this._detailsItem = new PopupMenu.PopupMenuItem("Loading…", { reactive: false });
        this._errorItem = new PopupMenu.PopupMenuItem("", { reactive: false });
        this._errorItem.actor.hide();
        this._refreshItem = new PopupMenu.PopupIconMenuItem("Refresh now", "view-refresh", St.IconType.SYMBOLIC);
        this._refreshItem.connect("activate", () => this.refresh());

        this.menu.addMenuItem(this._todayItem);
        this.menu.addMenuItem(this._leftItem);
        this.menu.addMenuItem(this._detailsItem);
        this.menu.addMenuItem(this._errorItem);
        this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
        this.menu.addMenuItem(this._refreshItem);

        this._applyAppearance();
        this._render();
        this.refresh();
        this._scheduleRefresh();
    }

    _applyAppearance() {
        const wantIcon = this.showIcon !== false;
        if (wantIcon) {
            this.set_applet_icon_symbolic_name("openrouter-usage-symbolic");
        }
        if (this._applet_icon_box) {
            this._applet_icon_box.visible = wantIcon;
        }
    }

    _formatTime(timestamp) {
        const date = new Date(timestamp);
        const hh = String(date.getHours()).padStart(2, "0");
        const mm = String(date.getMinutes()).padStart(2, "0");
        return hh + ":" + mm;
    }

    _render() {
        const options = {
            decimals: this.decimals === undefined ? 2 : this.decimals,
            labelFormat: this.labelFormat || "today, remaining",
            formatTime: (ts) => this._formatTime(ts),
            error: this._lastError,
            warning: this._lastWarning,
        };

        const label = Core.formatLabel(this._summary, options);
        this.set_applet_label(label);

        const tooltip = Core.buildTooltip(this._summary, options);
        this.set_applet_tooltip(tooltip);

        if (this._summary) {
            this._todayItem.label.set_text("Today (UTC day): " + Core.formatUsd(this._summary.today, options.decimals));
            this._leftItem.label.set_text("Remaining: " + Core.formatUsd(this._summary.remaining, options.decimals));
            const parts = [];
            if (this._summary.usageMonthly !== null) {
                parts.push("This month: " + Core.formatUsd(this._summary.usageMonthly, options.decimals));
            }
            if (this._summary.limitRemaining !== null) {
                parts.push("Key limit left: " + Core.formatUsd(this._summary.limitRemaining, options.decimals));
            }
            if (this._summary.updatedAt) {
                parts.push("Updated " + this._formatTime(this._summary.updatedAt));
            }
            this._detailsItem.label.set_text(parts.join(" · "));
        } else {
            this._todayItem.label.set_text("Today (UTC day): " + Core.UNKNOWN);
            this._leftItem.label.set_text("Remaining: " + Core.UNKNOWN);
            this._detailsItem.label.set_text("Loading…");
        }

        if (this._lastError) {
            this._errorItem.actor.show();
            this._errorItem.label.set_text(this._lastError);
        } else {
            this._errorItem.actor.hide();
        }
    }

    _scheduleRefresh() {
        this._clearTimer();
        const seconds = Core.clamp(this.refreshInterval, 1, 1440) * 60;
        this._refreshTimer = Mainloop.timeout_add_seconds(seconds, () => {
            this.refresh();
            return GLib.SOURCE_CONTINUE;
        });
    }

    _clearTimer() {
        if (this._refreshTimer > 0) {
            Mainloop.source_remove(this._refreshTimer);
            this._refreshTimer = 0;
        }
    }

    _apiGet(path, key, cancellable) {
        return new Promise((resolve, reject) => {
            const message = Soup.Message.new("GET", API_BASE + path);
            // A followed redirect could carry the key to another host.
            message.add_flags(Soup.MessageFlags.NO_REDIRECT);
            message.request_headers.append("Authorization", "Bearer " + key);
            message.request_headers.append("Accept", "application/json");
            message.request_headers.append("User-Agent", "cinnamon-openrouter-usage-applet/1.0");

            this._session.send_and_read_async(message, GLib.PRIORITY_DEFAULT, cancellable, (session, result) => {
                try {
                    const bytes = session.send_and_read_finish(result);
                    const status = message.get_status();
                    const text = bytes ? new TextDecoder().decode(bytes.get_data()) : "";
                    let json = null;
                    try {
                        json = JSON.parse(text);
                    } catch (e) {
                        json = null;
                    }
                    if (status < 200 || status >= 300) {
                        reject(new Error(Core.apiErrorMessage(json, status)));
                        return;
                    }
                    if (json === null) {
                        reject(new Error("Invalid response from OpenRouter"));
                        return;
                    }
                    resolve(json);
                } catch (e) {
                    reject(new Error("Network error: " + e.message));
                }
            });
        });
    }

    async refresh() {
        this._cancellable.cancel();
        const cancellable = new Gio.Cancellable();
        this._cancellable = cancellable;

        const path = expandHome(this.keyPath);
        let key = "";
        let summary = null;
        let warning = "";
        let error = "";
        try {
            const loaded = await readKeyFile(path, cancellable);
            key = loaded.key;
            if (loaded.permissive) {
                warning = "The key file is readable by other users; run: chmod 600 " + path;
            }
            const [keyJson, creditsJson] = await Promise.all([
                this._apiGet("/key", key, cancellable),
                this._apiGet("/credits", key, cancellable),
            ]);
            summary = Core.buildSummary(Core.parseKeyResponse(keyJson), Core.parseCreditsResponse(creditsJson));
        } catch (e) {
            error = Core.redact(e.message, key);
        }
        if (cancellable.is_cancelled()) return;

        if (summary) this._summary = summary;
        this._lastWarning = warning;
        this._lastError = error;
        this._render();
    }

    on_applet_clicked(event) {
        this.menu.toggle();
    }

    on_applet_removed_from_panel() {
        this._cancellable.cancel();
        this._clearTimer();
        this._session.abort();
        this.settings.finalize();
    }
}

function main(metadata, orientation, panel_height, instance_id) {
    return new OpenRouterUsageApplet(metadata, orientation, panel_height, instance_id);
}
