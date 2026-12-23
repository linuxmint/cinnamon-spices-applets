const { Clutter, GLib, St } = imports.gi;
const Applet = imports.ui.applet;
const Main = imports.ui.main;
const Mainloop = imports.mainloop;
const PopupMenu = imports.ui.popupMenu;
const Settings = imports.ui.settings;
const Util = imports.misc.util;

// `timeout` so a hung agent cannot stop the polling.
const CLI = ["timeout", "10", "/usr/bin/p81-helper-daemon", "ctl"];
const POLL_SECONDS = 10;
const CHANGE_TIMEOUT_MS = 30000; // stop the loading animation if a change takes longer

class Perimeter81Applet extends Applet.IconApplet {
    constructor(metadata, orientation, panelHeight, instanceId) {
        super(orientation, panelHeight, instanceId);
        this._pending = null; // the change in progress: { network (null to disconnect), until }
        this._loading = false;
        this._opening = false;
        this._timer = 0;
        this._removed = false;

        this.settings = new Settings.AppletSettings(this, metadata.uuid, instanceId);
        this.settings.bind("colors", "colors", () => this._refresh()); // edited by network_colors.py

        this.menuManager = new PopupMenu.PopupMenuManager(this);
        this.menu = new Applet.AppletPopupMenu(this, orientation);
        this.menuManager.addMenu(this.menu);

        this._refresh();
    }

    // Calls back with the parsed reply, or null if the agent did not answer.
    _run(args, callback) {
        Util.spawnCommandLineAsyncIO(null, (stdout, stderr, exitCode) => {
            if (this._removed) return;
            let reply = null;
            try {
                if (exitCode === 0) reply = JSON.parse(stdout);
            } catch (e) {
                global.logError(`${this._uuid}: bad reply to ${args[0]}: ${e.message}`);
            }
            callback(reply);
        }, { argv: [...CLI, ...args] });
    }

    _colorOf(network) {
        return this.colors[network] || this.settings.getValue("default-color");
    }

    _refresh(callback) {
        this._run(["vpn-status"], status => {
            this._show(status);
            this._schedule();
            if (callback) callback(status);
        });
    }

    _schedule() {
        if (this._timer) Mainloop.source_remove(this._timer);
        const seconds = this._loading ? 1 : POLL_SECONDS;
        this._timer = Mainloop.timeout_add_seconds(seconds, () => {
            this._timer = 0;
            this._refresh();
            return GLib.SOURCE_REMOVE;
        });
    }

    _show(status) {
        const state = status ? status.Status : "agent not responding";
        const connected = state === "connected";
        const network = connected ? status.Network || "connected" : null;

        // Between two networks the agent briefly reports the old one or "disconnected", so wait for the target.
        const target = this._pending && this._pending.network;
        const reached = target ? network === target : state === "disconnected";
        if (this._pending && (reached || Date.now() > this._pending.until)) this._pending = null;

        if (this._pending || (status && !["connected", "disconnected"].includes(state))) {
            this._startLoading(!this._pending ? state : target ? `connecting to ${target}` : "disconnecting");
            return;
        }
        this._stopLoading();
        this.set_applet_icon_symbolic_name(connected ? "perimeter81-connected" : "perimeter81-disconnected");
        this.set_applet_tooltip(`Perimeter81: ${network || state}`);
        this.actor.set_style(connected ? `background-color: ${this._colorOf(network)}; color: white;` : null);
    }

    _startLoading(text) {
        this.set_applet_tooltip(`Perimeter81: ${text}…`);
        if (this._loading) return;
        this._loading = true;
        this.actor.set_style(null);
        this.set_applet_icon_symbolic_name("process-working");
        this._applet_icon.set_pivot_point(0.5, 0.5);
        this._applet_icon.ease({
            rotation_angle_z: 360,
            duration: 1000,
            mode: Clutter.AnimationMode.LINEAR,
        });
        // ease() ignores repeatCount for names with two underscores. No transition if animations are off.
        const spin = this._applet_icon.get_transition("rotation-angle-z");
        if (spin) spin.set_repeat_count(-1);
    }

    _stopLoading() {
        if (!this._loading) return;
        this._loading = false;
        this._applet_icon.remove_all_transitions();
        this._applet_icon.rotation_angle_z = 0;
    }

    on_applet_clicked() {
        if (this.menu.isOpen) {
            this.menu.close();
            return;
        }
        if (this._opening) return;
        this._opening = true;
        this._refresh(status => this._run(["get-networks"], networks => {
            this._opening = false;
            this._buildMenu(status, networks);
            this.menu.open(true);
        }));
    }

    _buildMenu(status, networks) {
        this.menu.removeAll();
        if (!status || !networks) {
            this.menu.addMenuItem(new PopupMenu.PopupMenuItem("Agent not responding", { reactive: false }));
            return;
        }
        const { privateNetworks, publicNetworks } = networks;
        if (!privateNetworks.length && !publicNetworks.length)
            this.menu.addMenuItem(new PopupMenu.PopupMenuItem("No networks. Sign in to the Perimeter81 app.", { reactive: false }));
        for (const network of privateNetworks) this._addNetwork(this.menu, network, status);
        if (publicNetworks.length) {
            // A submenu scrolls, and this list can be long.
            const submenu = new PopupMenu.PopupSubMenuMenuItem("Public networks");
            this.menu.addMenuItem(submenu);
            for (const network of publicNetworks) this._addNetwork(submenu.menu, network, status);
        }
        if (status.Status !== "disconnected") {
            this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
            this.menu.addAction("Disconnect", () => this._change(["vpn-disconnect"], null));
        }
    }

    _addNetwork(menu, { id, name }, status) {
        // set-network does the whole switch: disconnect, select, connect.
        const item = menu.addAction(name, () => this._change(["set-network", id], name));
        const color = `background-color: ${this._colorOf(name)}; border-radius: 3px; width: 12px; height: 12px;`;
        item.addActor(new St.Bin({ style: color, y_align: Clutter.ActorAlign.CENTER }), { position: 0, span: 0 });
        item.setShowDot(status.Status === "connected" && status.Network === name);
    }

    _change(args, network) {
        const change = this._pending = { network, until: Date.now() + CHANGE_TIMEOUT_MS };
        this._startLoading(network ? `connecting to ${network}` : "disconnecting");
        this._run(args, reply => {
            if (!reply) {
                if (this._pending === change) this._pending = null;
                Main.notifyError("Perimeter81", `${args[0]} failed`);
            }
            this._refresh();
        });
    }

    on_applet_removed_from_panel() {
        this._removed = true;
        this._stopLoading();
        if (this._timer) Mainloop.source_remove(this._timer);
        this._timer = 0;
        this.settings.finalize();
    }
}

function main(metadata, orientation, panelHeight, instanceId) {
    return new Perimeter81Applet(metadata, orientation, panelHeight, instanceId);
}
