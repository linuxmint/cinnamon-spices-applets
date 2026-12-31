// Whether the screen is locked, or the screensaver is on.
const Gio = imports.gi.Gio;

// Cinnamon's own helper for this is gone in 6.8, where the screensaver became part of Cinnamon.
const Proxy = Gio.DBusProxy.makeProxyWrapper(`<node><interface name="org.cinnamon.ScreenSaver">
    <method name="GetActive"><arg type="b" direction="out"/></method>
    <signal name="ActiveChanged"><arg type="b"/></signal>
</interface></node>`);

var ScreenLock = class ScreenLock {
    // onLock: called when the screen gets locked
    constructor(onLock) {
        this.active = false;
        this._proxy = new Proxy(Gio.DBus.session, 'org.cinnamon.ScreenSaver', '/org/cinnamon/ScreenSaver',
            (proxy, error) => {
                if (!error && proxy === this._proxy && proxy.g_name_owner)
                    proxy.GetActiveRemote(result => { this.active = !!(result && result[0]); });
            }, null, Gio.DBusProxyFlags.DO_NOT_AUTO_START);
        this._signal = this._proxy.connectSignal('ActiveChanged', (proxy, sender, [active]) => {
            this.active = active;
            if (active)
                onLock();
        });
        this._owner = this._proxy.connect('notify::g-name-owner', () => {
            if (!this._proxy.g_name_owner)
                this.active = false; // it has stopped
        });
    }

    destroy() {
        this._proxy.disconnectSignal(this._signal);
        this._proxy.disconnect(this._owner);
        this._proxy = null;
    }
};
