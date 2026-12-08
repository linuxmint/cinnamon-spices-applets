const {Atk, Clutter, GLib} = imports.gi;
const Applet = imports.ui.applet;
const Main = imports.ui.main;
const PopupMenu = imports.ui.popupMenu;
const Settings = imports.ui.settings;
const {DesktopVisibility} = require('./visibility');

const SHORTCUT_NAME = 'desktop-privacy@ajxtech::toggle-desktop-icons';

class DesktopPrivacyApplet extends Applet.TextIconApplet {
    _init(metadata, orientation, panelHeight, instanceId) {
        super._init(orientation, panelHeight, instanceId);
        this._directory = metadata.path;
        this._settingsUuid = metadata.uuid;
        this._active = false;
        this._restoreLayout = null;
        this._showStatusText = false;
        this._notifyOnToggle = false;
        this._shortcut = '';
        this._shortcutRegistered = false;
        this._settings = null;
        this._visibility = null;
        this._startupProblem = '';
        this._actionProblem = '';
        this._settingsProblem = '';
        this._shortcutProblem = '';
        this._renderedIcon = '';

        this.setAllowedLayout(Applet.AllowedLayout.BOTH);
        this.set_show_label_in_vertical_panels(false);
        this.actor.set_can_focus(true);
        this.actor.set_accessible_role(Atk.Role.PUSH_BUTTON);
        this._keyboardSignal = this.actor.connect('key-release-event', (_actor, event) => this._onKeyRelease(event));

        this._statusItem = new PopupMenu.PopupMenuItem('', {reactive: false});
        this._toggleItem = new PopupMenu.PopupMenuItem('Toggle desktop icons');
        this._toggleItem.connect('activate', () => this.on_applet_clicked());
        this._applet_context_menu.addMenuItem(this._statusItem);
        this._applet_context_menu.addMenuItem(this._toggleItem);
    }

    finalizeContextMenu() {
        super.finalizeContextMenu();
        this.context_menu_item_about.label.set_text('About Desktop Privacy');
    }

    on_applet_added_to_panel() {
        this._active = true;
        try {
            this._visibility = new DesktopVisibility();
            this._visibility.watch(() => {
                this._actionProblem = '';
                this._refresh();
            });
        } catch (error) {
            this._visibility?.destroy();
            this._visibility = null;
            this._startupProblem = `Desktop Privacy unavailable — ${error.message}`;
        }
        this._loadPreferences();
        this._updateShortcut();
    }

    _loadPreferences() {
        try {
            const settings = new Settings.AppletSettings(this, this._settingsUuid, this.instance_id);
            if (!settings.isReady)
                throw new Error('Settings did not initialize');

            this._settings = settings;
            settings.bind('restore-layout', '_restoreLayout');
            settings.bind('show-status-text', '_showStatusText', this._refresh);
            settings.bind('notify-on-toggle', '_notifyOnToggle');
            settings.bind('toggle-shortcut', '_shortcut', this._updateShortcut);
        } catch (_error) {
            this._settingsProblem = 'Could not load Desktop Privacy preferences.';
        }
    }

    _updateShortcut() {
        this._removeShortcut();
        this._shortcutProblem = '';
        const shortcut = typeof this._shortcut === 'string' ?
            this._shortcut.split('::').map(key => key.trim()).filter(Boolean).join('::') : '';

        if (shortcut) {
            try {
                this._shortcutRegistered = Main.keybindingManager.addHotKey(SHORTCUT_NAME, shortcut,
                    () => {
                        // Muffin's callback exposes an opaque event pointer in Cinnamon 6.6.
                        const event = Clutter.get_current_event();
                        if (!(event?.get_flags() & Clutter.EventFlags.FLAG_REPEATED))
                            this.on_applet_clicked();
                    });
            } catch (_error) {
                this._shortcutRegistered = false;
            }
            if (!this._shortcutRegistered)
                this._shortcutProblem = 'Could not register the shortcut. Try another key combination.';
        }
        this._refresh();
    }

    _removeShortcut() {
        if (this._shortcutRegistered) {
            Main.keybindingManager.removeHotKey(SHORTCUT_NAME);
            this._shortcutRegistered = false;
        }
    }

    _rememberLayout(layout) {
        try {
            this._restoreLayout = layout;
        } catch (_error) {
            this._settingsProblem = 'Could not save the previous monitor layout.';
        }
    }

    on_applet_clicked() {
        if (!this._active || !this._visibility)
            return;

        this._actionProblem = '';
        let result;
        try {
            result = this._visibility.toggle(this._restoreLayout, layout => this._rememberLayout(layout));
        } catch (error) {
            this._actionProblem = error.message;
        }
        this._refresh();
        if (result?.changed && this._notifyOnToggle)
            Main.notify('Desktop Privacy', result.visible ? 'Desktop icons visible' : 'Desktop icons hidden');
    }

    _onKeyRelease(event) {
        const key = event.get_key_symbol();
        if (key === Clutter.KEY_Menu ||
            (key === Clutter.KEY_F10 && (event.get_state() & Clutter.ModifierType.SHIFT_MASK))) {
            this._applet_context_menu.toggle();
        } else if ([Clutter.KEY_Return, Clutter.KEY_KP_Enter, Clutter.KEY_space].includes(key)) {
            this.on_applet_clicked();
        } else {
            return Clutter.EVENT_PROPAGATE;
        }
        return Clutter.EVENT_STOP;
    }

    _readVisibility() {
        try {
            return this._visibility?.read() ?? {visible: null, problem: this._startupProblem};
        } catch (_error) {
            return {visible: null, problem: 'Could not read the Nemo desktop settings.'};
        }
    }

    _refresh() {
        if (!this._active)
            return;

        const {visible, problem} = this._readVisibility();
        const status = visible === null ? 'Desktop icon visibility unavailable' :
            visible ? 'Desktop icons visible' : 'Desktop icons hidden';
        const action = visible === null ? 'Toggle desktop icons' :
            visible ? 'Hide desktop icons' : 'Show desktop icons';
        const label = visible === null ? 'Unavailable' : visible ? 'Visible' : 'Hidden';
        const icon = visible === null ? 'unavailable' : visible ? 'visible' : 'hidden';
        const issue = problem || this._actionProblem;
        const tooltip = issue || `${status} — click to ${visible ? 'hide' : 'restore'}`;
        const statusDetails = [status, issue, this._settingsProblem, this._shortcutProblem].filter(Boolean).join(' · ');

        if (icon !== this._renderedIcon) {
            this.set_applet_icon_symbolic_path(GLib.build_filenamev([this._directory, 'icons', `${icon}-symbolic.svg`]));
            this._renderedIcon = icon;
        }
        this.set_applet_label(this._showStatusText ? label : '');
        this.set_applet_tooltip(tooltip);
        this.actor.set_accessible_name(tooltip);
        this._statusItem.setLabel(statusDetails);
        this._toggleItem.setLabel(action);
        this._toggleItem.setSensitive(visible !== null && !problem);
    }

    on_orientation_changed() {
        this._refresh();
    }

    on_applet_removed_from_panel() {
        this._active = false;
        this._removeShortcut();
        this._settings?.finalize();
        this._settings = null;
        this.actor.disconnect(this._keyboardSignal);
        this._visibility?.destroy();
        this._visibility = null;
    }
}

function main(metadata, orientation, panelHeight, instanceId) {
    return new DesktopPrivacyApplet(metadata, orientation, panelHeight, instanceId);
}
