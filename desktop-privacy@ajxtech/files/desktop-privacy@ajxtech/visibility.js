/* exported DesktopVisibility */
const {Gio} = imports.gi;

const SCHEMA = 'org.nemo.desktop';
const LAYOUT_KEY = 'desktop-layout';
const AUTOSTART_KEY = 'show-desktop-icons';
const HIDDEN_LAYOUT = 'false::false';
const PRIMARY_LAYOUT = 'true::false';
const VISIBLE_LAYOUTS = [PRIMARY_LAYOUT, 'true::true', 'false::true'];

function _(message) {
    return imports.gettext.dgettext('desktop-privacy@ajxtech', message);
}

var DesktopVisibility = class DesktopVisibility {
    constructor(source = Gio.SettingsSchemaSource.get_default()) {
        const schema = source?.lookup(SCHEMA, true);
        if (!schema || !schema.get_path())
            throw new Error(_('Nemo desktop settings are unavailable.'));

        for (const [key, type] of [[LAYOUT_KEY, 's'], [AUTOSTART_KEY, 'b']]) {
            if (!schema.has_key(key) || schema.get_key(key).get_value_type().dup_string() !== type)
                throw new Error(_('This version of Nemo does not provide compatible desktop settings.'));
        }

        this._settings = new Gio.Settings({settings_schema: schema});
        this._signals = [];
    }

    watch(callback) {
        for (const signal of [`changed::${LAYOUT_KEY}`, `changed::${AUTOSTART_KEY}`, `writable-changed::${LAYOUT_KEY}`])
            this._signals.push(this._settings.connect(signal, callback));
    }

    read() {
        const layout = this._settings.get_string(LAYOUT_KEY);
        if (!this._settings.get_boolean(AUTOSTART_KEY))
            return {layout, visible: null, problem: _('Nemo desktop autostart is disabled.')};
        if (layout !== HIDDEN_LAYOUT && !VISIBLE_LAYOUTS.includes(layout))
            return {layout, visible: null, problem: _('The Nemo desktop layout is unrecognized.')};

        return {
            layout,
            visible: layout !== HIDDEN_LAYOUT,
            problem: this._settings.is_writable(LAYOUT_KEY) ? '' : _('The Nemo desktop layout is read-only.'),
        };
    }

    toggle(restoreLayout, rememberLayout) {
        const current = this.read();
        if (current.problem)
            return {...current, changed: false};

        let target = HIDDEN_LAYOUT;
        if (current.visible)
            rememberLayout(current.layout);
        else
            target = VISIBLE_LAYOUTS.includes(restoreLayout) ? restoreLayout : PRIMARY_LAYOUT;

        if (!this._settings.set_string(LAYOUT_KEY, target))
            throw new Error(_('Could not change desktop icon visibility.'));

        const result = this.read();
        if (result.layout !== target || result.visible === null)
            throw new Error(_('Nemo did not confirm the requested desktop layout.'));

        return {...result, changed: true};
    }

    destroy() {
        for (const id of this._signals)
            this._settings.disconnect(id);
        this._signals = [];
        this._settings = null;
    }
};
