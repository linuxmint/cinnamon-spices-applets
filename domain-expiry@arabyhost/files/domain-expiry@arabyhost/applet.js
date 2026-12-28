const Applet = imports.ui.applet;
const Clutter = imports.gi.Clutter;
const Gettext = imports.gettext;
const Gio = imports.gi.Gio;
const GLib = imports.gi.GLib;
const Main = imports.ui.main;
const PopupMenu = imports.ui.popupMenu;
const Settings = imports.ui.settings;
const St = imports.gi.St;
imports.gi.versions.Soup = '3.0';
const Soup = imports.gi.Soup;

const Rdap = require('./rdap');

const UUID = 'domain-expiry@arabyhost';
const LOOK_EVERY = 3600;             // seconds: redraw, and ask only for what is old
const OLD_AFTER = 24 * 3600 * 1000;  // an answer is kept for a day
const RETRY_AFTER = 3600 * 1000;     // a failed question is asked again after an hour
const LIST_KEPT = 7 * Rdap.DAY;

Gettext.bindtextdomain(UUID, GLib.get_home_dir() + '/.local/share/locale');

function _(text) {
    return Gettext.dgettext(UUID, text);
}

function ngettext(one, many, count) {
    return Gettext.dngettext(UUID, one, many, count);
}

class DomainExpiry extends Applet.TextIconApplet {
    constructor(metadata, orientation, panelHeight, instanceId) {
        super(orientation, panelHeight, instanceId);

        this._timer = 0;
        this._busy = false;
        this._cancel = new Gio.Cancellable();
        this._servers = null;
        this._serversRead = 0;
        this._http = new Soup.Session({ timeout: 20, user_agent: 'cinnamon-domain-expiry/' + metadata.version });

        this.settings = new Settings.AppletSettings(this, metadata.uuid, instanceId);
        this.settings.bind('domains', 'domains', () => this._onDomainsChanged());
        this.settings.bind('show-days', 'showDays', () => this._draw());
        this.settings.bind('warn-days', 'warnDays', () => this._draw());
        this.settings.bind('notify', 'notify');
        this.settings.bind('known', 'known');

        this.menuManager = new PopupMenu.PopupMenuManager(this);
        this.menu = new Applet.AppletPopupMenu(this, orientation);
        this.menuManager.addMenu(this.menu);

        this._draw();
    }

    on_applet_added_to_panel() {
        this._refresh(false);
        this._timer = GLib.timeout_add_seconds(GLib.PRIORITY_LOW, LOOK_EVERY, () => {
            this._refresh(false);
            return GLib.SOURCE_CONTINUE;
        });
    }

    on_applet_removed_from_panel() {
        if (this._timer) {
            GLib.source_remove(this._timer);
            this._timer = 0;
        }
        this._cancel.cancel();
        this._http.abort();
        this.settings.finalize();
    }

    on_applet_clicked() {
        this._draw();
        this.menu.toggle();
    }

    on_orientation_changed(orientation) {
        this.menu.destroy();
        this.menu = new Applet.AppletPopupMenu(this, orientation);
        this.menuManager.addMenu(this.menu);
        this._draw();
    }

    _onDomainsChanged() {
        this._draw();
        this._refresh(false);
    }

    // The user's list: cleaned, without doubles, names in other scripts in their ASCII form.
    _rows() {
        const rows = [];
        for (const row of this.domains || []) {
            const typed = Rdap.cleanName(row.name);
            if (!typed)
                continue;
            const name = GLib.hostname_to_ascii(typed) || typed;
            if (rows.some(other => other.name === name))
                continue;
            const record = this.known[name] || {};
            const date = Rdap.readDate(row.date);
            const expires = record.expires || date;
            rows.push({
                name,
                // Left to right even when the name itself is Arabic or Hebrew.
                shown: '\u200E' + (GLib.hostname_to_unicode(name) || name),
                valid: Rdap.isName(name),
                byHand: !record.expires && date !== null,
                days: expires ? Rdap.daysLeft(expires, Date.now()) : null,
                expires,
                record,
            });
        }
        return rows.sort((a, b) => (a.days === null ? Infinity : a.days) - (b.days === null ? Infinity : b.days));
    }

    // ---- What the user sees

    _draw() {
        const rows = this._rows();
        const first = rows.length && rows[0].days !== null ? rows[0] : null;

        let icon = 'x-office-calendar-symbolic';
        if (first && first.days < 0)
            icon = 'dialog-error-symbolic';
        else if (first && first.days <= this.warnDays)
            icon = 'dialog-warning-symbolic';
        this.set_applet_icon_symbolic_name(icon);

        const vertical = this._orientation === St.Side.LEFT || this._orientation === St.Side.RIGHT;
        // Translators: a very short text on the panel, the number of days a domain has left.
        this.set_applet_label(first && this.showDays && !vertical ? _("%sd").format(first.days) : '');
        this.set_applet_tooltip(first ? '%s: %s'.format(first.shown, this._left(first)) : _("Domain Expiry"));

        this.menu.removeAll();
        for (const row of rows)
            this.menu.addMenuItem(this._row(row));
        if (!rows.length)
            this.menu.addMenuItem(new PopupMenu.PopupMenuItem(_("No domains yet"), { reactive: false }));
        this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());

        const check = new PopupMenu.PopupIconMenuItem(
            this._busy ? _("Asking the registries…") : _("Check again now"),
            'view-refresh-symbolic', St.IconType.SYMBOLIC, { reactive: !this._busy && rows.length > 0 });
        check.connect('activate', () => this._refresh(true));
        this.menu.addMenuItem(check);

        const choose = new PopupMenu.PopupIconMenuItem(_("Choose the domains…"), 'list-add-symbolic', St.IconType.SYMBOLIC);
        choose.connect('activate', () => this.configureApplet());
        this.menu.addMenuItem(choose);
    }

    _row(row) {
        const item = new PopupMenu.PopupSubMenuMenuItem(row.shown);
        const soon = row.days !== null && row.days <= this.warnDays;
        const left = new St.Label({ text: this._left(row), y_align: Clutter.ActorAlign.CENTER });
        left.set_style('padding: 0 12px;' + (soon ? ' font-weight: bold;' : ''));
        // The days stand between the name and the arrow of the submenu.
        const end = new St.BoxLayout();
        const arrow = item._triangleBin.child;
        item._triangleBin.child = end;
        end.add_child(left);
        end.add_child(arrow);

        for (const line of this._details(row))
            item.menu.addMenuItem(new PopupMenu.PopupMenuItem(line, { reactive: false }));
        return item;
    }

    _left(row) {
        if (!row.valid)
            return _("not a domain name");
        if (row.days === null)
            return row.record.state ? _("no date") : _("not checked yet");
        if (row.days < 0)
            return _("expired");
        if (row.days === 0)
            return _("expires today");
        return ngettext("%d day", "%d days", row.days).format(row.days);
    }

    _details(row) {
        const lines = [];
        if (row.expires)
            lines.push(_("Expires on %s").format(this._date(row.expires)));
        if (row.byHand)
            lines.push(_("The date comes from your settings."));
        if (row.record.registrar)
            lines.push(_("Registered at %s").format(row.record.registrar));
        if (row.record.state === 'free')
            lines.push(_("The registry does not know this domain."));
        if (row.record.state === 'hidden' && !row.byHand)
            lines.push(_("Its registry does not publish the date. You can write it in the settings."));
        if (row.record.state === 'failed')
            lines.push(_("The registry did not answer. The applet will ask again."));
        if (row.record.checked)
            lines.push(_("Checked on %s").format(this._date(row.record.checked)));
        if (!row.valid)
            lines.push(_("Write it like example.com in the settings."));
        return lines.length ? lines : [_("The registry has not been asked yet.")];
    }

    _date(time) {
        return GLib.DateTime.new_from_unix_local(Math.floor(time / 1000)).format('%x');
    }

    // ---- The questions to the registries, one after the other

    async _refresh(all) {
        if (this._busy)
            return;
        const now = Date.now();
        const waiting = this._rows().filter(row => row.valid && (all
            || !row.record.checked
            || now - row.record.checked > (row.record.state === 'failed' ? RETRY_AFTER : OLD_AFTER)));
        if (waiting.length) {
            this._busy = true;
            this._draw();
            for (const row of waiting) {
                const answer = await this._ask(row.name);
                if (this._cancel.is_cancelled())
                    return;
                this._keep(row, answer);
            }
            this._busy = false;
        }
        this._draw();
        this._warn();
    }

    // A failed question never removes a date that is already known.
    _keep(row, answer) {
        const known = {};
        for (const other of this._rows())
            known[other.name] = other.record;
        const old = known[row.name] || {};
        known[row.name] = answer.state === 'failed'
            ? { ...old, state: 'failed', checked: Date.now() }
            : { ...answer, checked: Date.now(), warned: old.expires === answer.expires ? old.warned : undefined };
        this.known = known;
    }

    async _ask(name) {
        const servers = await this._readServers();
        if (!servers)
            return { state: 'failed' };
        const server = servers[name.split('.').pop()];
        if (!server)
            return { state: 'hidden' };

        let found = { state: 'free' };
        for (const candidate of Rdap.candidates(name)) {
            const { status, answer } = await this._get(server + 'domain/' + candidate);
            if ([400, 404, 422].includes(status))
                continue;
            if (status !== 200)
                return { state: 'failed' };
            const record = Rdap.readDomain(answer);
            if (record) {
                found = { state: record.expires ? 'known' : 'hidden', expires: record.expires, registrar: record.registrar };
                if (record.expires)
                    break;
            }
        }
        return found;
    }

    async _readServers() {
        if (this._servers && Date.now() - this._serversRead < LIST_KEPT)
            return this._servers;
        const { answer } = await this._get(Rdap.LIST_URL);
        const servers = Rdap.readServers(answer);
        if (Object.keys(servers).length) {
            this._servers = servers;
            this._serversRead = Date.now();
        }
        return this._servers;
    }

    _get(address) {
        return new Promise(resolve => {
            const message = Soup.Message.new('GET', address);
            message.get_request_headers().append('Accept', 'application/rdap+json, application/json');
            this._http.send_and_read_async(message, GLib.PRIORITY_LOW, this._cancel, (session, result) => {
                try {
                    const bytes = session.send_and_read_finish(result);
                    const status = message.get_status();
                    resolve({ status, answer: status === 200 ? JSON.parse(new TextDecoder().decode(bytes.get_data())) : null });
                } catch (error) {
                    resolve({ status: 0, answer: null });
                }
            });
        });
    }

    // ---- One notification at each step, not one every hour

    _warn() {
        const rows = this._rows();
        const known = {};
        for (const row of rows)
            known[row.name] = row.record;
        let changed = false;
        for (const row of rows) {
            if (row.days === null)
                continue;
            const step = Rdap.warningStep(row.days, this.warnDays);
            if (step === null || row.record.warned === step)
                continue;
            known[row.name] = { ...row.record, warned: step };
            changed = true;
            if (!this.notify)
                continue;
            const day = this._date(row.expires);
            if (row.days < 0)
                Main.criticalNotify(_("%s has expired").format(row.shown), _("It expired on %s. Ask your registrar if it can still be renewed.").format(day));
            else
                Main.notify(_("%s expires soon").format(row.shown), _("It expires on %s. Renew it before that day.").format(day));
        }
        if (changed)
            this.known = known;
    }
}

function main(metadata, orientation, panelHeight, instanceId) {
    return new DomainExpiry(metadata, orientation, panelHeight, instanceId);
}
