/* exported main */
const {Atk, Clutter, GLib} = imports.gi;
const Applet = imports.ui.applet;
const Main = imports.ui.main;
const PopupMenu = imports.ui.popupMenu;
const Settings = imports.ui.settings;
const {DesktopVisibility} = require('./visibility');

const SHORTCUT_NAME = 'desktop-privacy@ajxtech::toggle-desktop-icons';

function releaseResource(description, release) {
    try {
        release();
    } catch (error) {
        global.logError(`Desktop Privacy could not release ${description}`, error);
    }
}

class DesktopPrivacyApplet extends Applet.TextIconApplet {
    _init(metadata, orientation, panelHeight, instanceId) {
        super._init(orientation, panelHeight, instanceId);
        this._directory = metadata.path;
        this._settingsUuid = metadata.uuid;
        this._active = false;
        this._restoreLayout = null;
        this._restoreBound = false;
        this._keyboardSignal = 0;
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

        this._statusItem = new PopupMenu.PopupMenuItem('', {reactive: false});
        this._toggleItem = new PopupMenu.PopupMenuItem('');
        this._toggleItem.connect('activate', () => this.on_applet_clicked());
        this._applet_context_menu.addMenuItem(this._statusItem);
        this._applet_context_menu.addMenuItem(this._toggleItem);
    }

    finalizeContextMenu() {
        super.finalizeContextMenu();
        this.context_menu_item_about.label.set_text(this._('About Desktop Privacy'));
    }

    on_applet_added_to_panel() {
        if (this._active)
            return;
        this._active = true;
        this._startupProblem = '';
        this._settingsProblem = '';
        this._actionProblem = '';
        this._keyboardSignal = this.actor.connect('key-release-event', (_actor, event) => this._onKeyRelease(event));
        try {
            this._visibility = new DesktopVisibility();
            this._visibility.watch(() => {
                this._actionProblem = '';
                this._refresh();
            });
        } catch (error) {
            global.logError('Desktop Privacy could not watch Nemo settings', error);
            this._visibility?.destroy();
            this._visibility = null;
            this._startupProblem = this._('Desktop Privacy unavailable — %s').format(error.message);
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
            for (const [key, property, callback] of [
                ['restore-layout', '_restoreLayout'],
                ['show-status-text', '_showStatusText', this._refresh],
                ['notify-on-toggle', '_notifyOnToggle'],
                ['toggle-shortcut', '_shortcut', this._updateShortcut],
            ]) {
                if (settings.bind(key, property, callback)) {
                    if (key === 'restore-layout')
                        this._restoreBound = true;
                } else {
                    this._settingsProblem = this._('Could not load Desktop Privacy preferences.');
                    global.logError(`Desktop Privacy could not bind ${key}`);
                }
            }
        } catch (error) {
            this._settingsProblem = this._('Could not load Desktop Privacy preferences.');
            global.logError('Desktop Privacy could not load preferences', error);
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
            } catch (error) {
                global.logError('Desktop Privacy could not register the shortcut', error);
                this._shortcutRegistered = false;
            }
            if (!this._shortcutRegistered)
                this._shortcutProblem = this._('Could not register the shortcut. Try another key combination.');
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
        if (!this._restoreBound)
            throw new Error(this._('Could not save the previous monitor layout.'));

        const previous = this._restoreLayout;
        try {
            this._restoreLayout = layout;
        } catch (error) {
            // Cinnamon changes its in-memory value before saving. Roll it back
            // so retrying the same layout will attempt another disk write.
            try {
                this._restoreLayout = previous;
            } catch (rollbackError) {
                global.logError('Desktop Privacy could not roll back the saved layout', rollbackError);
            }
            global.logError('Desktop Privacy could not save the monitor layout', error);
            throw new Error(this._('Could not save the previous monitor layout.'));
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
            global.logError('Desktop Privacy toggle failed', error);
            this._actionProblem = error.message;
        }
        this._refresh();
        if (result?.changed && this._notifyOnToggle)
            Main.notify(this._('Desktop Privacy'), result.visible ? this._('Desktop icons visible') : this._('Desktop icons hidden'));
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
        } catch (error) {
            global.logError('Desktop Privacy could not read Nemo settings', error);
            return {visible: null, problem: this._('Could not read the Nemo desktop settings.')};
        }
    }

    _presentation(visible) {
        if (visible === null) {
            return {
                icon: 'unavailable', label: this._('Unavailable'),
                status: this._('Desktop icon visibility unavailable'),
                action: this._('Toggle desktop icons'),
            };
        }
        if (visible) {
            return {
                icon: 'visible', label: this._('Visible'), status: this._('Desktop icons visible'),
                action: this._('Hide desktop icons'), tooltip: this._('Desktop icons visible — click to hide'),
            };
        }
        return {
            icon: 'hidden', label: this._('Hidden'), status: this._('Desktop icons hidden'),
            action: this._('Show desktop icons'), tooltip: this._('Desktop icons hidden — click to restore'),
        };
    }

    _refresh() {
        if (!this._active)
            return;

        const {visible, problem} = this._readVisibility();
        const {status, label, action, tooltip, icon} = this._presentation(visible);
        const issue = problem || this._actionProblem;
        const statusDetails = [status, issue, this._settingsProblem, this._shortcutProblem].filter(Boolean).join(' · ');

        if (icon !== this._renderedIcon) {
            this.set_applet_icon_symbolic_path(GLib.build_filenamev([this._directory, 'icons', `${icon}-symbolic.svg`]));
            this._renderedIcon = icon;
        }
        this.set_applet_label(this._showStatusText ? label : '');
        this.set_applet_tooltip(issue || tooltip || status);
        this.actor.set_accessible_name([status, issue || action].join(' · '));
        this._statusItem.setLabel(statusDetails);
        this._toggleItem.setLabel(action);
        this._toggleItem.setSensitive(visible !== null && !problem);
    }

    on_orientation_changed() {
        this._refresh();
    }

    on_applet_removed_from_panel() {
        this._active = false;
        this._restoreBound = false;
        releaseResource('the hotkey', () => this._removeShortcut());
        releaseResource('preferences', () => {
            this._settings?.finalize();
            this._settings = null;
        });
        releaseResource('the keyboard handler', () => {
            if (this._keyboardSignal)
                this.actor.disconnect(this._keyboardSignal);
            this._keyboardSignal = 0;
        });
        releaseResource('Nemo settings', () => {
            this._visibility?.destroy();
            this._visibility = null;
        });
    }
}

function main(metadata, orientation, panelHeight, instanceId) {
    return new DesktopPrivacyApplet(metadata, orientation, panelHeight, instanceId);
}
