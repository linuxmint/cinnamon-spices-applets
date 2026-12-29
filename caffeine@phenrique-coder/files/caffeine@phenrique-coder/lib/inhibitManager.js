const Gio = imports.gi.Gio;
const GLib = imports.gi.GLib;
const Meta = imports.gi.Meta;

const SESSION_MANAGER_IFACE = `
<node>
  <interface name="org.gnome.SessionManager">
    <method name="Inhibit">
      <arg type="s" direction="in"/>
      <arg type="u" direction="in"/>
      <arg type="s" direction="in"/>
      <arg type="u" direction="in"/>
      <arg type="u" direction="out"/>
    </method>
    <method name="Uninhibit">
      <arg type="u" direction="in"/>
    </method>
  </interface>
</node>`;

const SessionManagerProxy = Gio.DBusProxy.makeProxyWrapper(SESSION_MANAGER_IFACE);

// org.gnome.SessionManager.InhibitFlags
const INHIBIT_LOGOUT = 1;
const INHIBIT_SWITCH_USER = 2;
const INHIBIT_SUSPEND = 4;
const INHIBIT_IDLE = 8;

var InhibitManager = class InhibitManager {
    constructor() {
        this._sessionProxy = null;
        this._sessionCookie = 0;
        this._pendingInhibit = false;
        this._cancelPendingInhibit = false;
        this._systemdProc = null;
        this._systemdStdin = null;
        this._systemdBinary = GLib.find_program_in_path("systemd-inhibit");

        this._active = false;
        this._scope = "both";
        this._useSystemd = true;
        this._reason = "Caffeine applet is active";

        this._initSessionProxy();
    }

    _initSessionProxy() {
        try {
            this._sessionProxy = new SessionManagerProxy(
                Gio.DBus.session,
                "org.gnome.SessionManager",
                "/org/gnome/SessionManager",
                (proxy, error) => {
                    if (error) {
                        global.logWarning(`[caffeine] SessionManager D-Bus init warning: ${error.message}`);
                        this._sessionProxy = null;
                    }
                }
            );
        } catch (e) {
            global.logWarning(`[caffeine] Failed to create SessionManager proxy: ${e.message}`);
            this._sessionProxy = null;
        }
    }

    getSessionType() {
        try {
            if (typeof Meta.is_wayland_compositor === "function" && Meta.is_wayland_compositor()) {
                return "wayland";
            }
        } catch (e) {
            // Fallback to env var
        }
        const envType = GLib.getenv("XDG_SESSION_TYPE");
        if (envType && envType.toLowerCase() === "wayland") {
            return "wayland";
        }
        return "x11";
    }

    hasSystemdInhibit() {
        return Boolean(this._systemdBinary);
    }

    _getSessionFlags(scope) {
        if (scope === "screen") {
            return INHIBIT_IDLE;
        }
        if (scope === "suspend") {
            return INHIBIT_SUSPEND;
        }
        return INHIBIT_IDLE | INHIBIT_SUSPEND;
    }

    _getSystemdWhat(scope) {
        if (scope === "screen") {
            return "idle";
        }
        if (scope === "suspend") {
            return "sleep";
        }
        return "idle:sleep";
    }

    inhibit(scope = "both", useSystemd = true, reason = "Caffeine applet is active") {
        const scopeChanged = this._scope !== scope || this._useSystemd !== useSystemd;
        this._scope = scope;
        this._useSystemd = useSystemd;
        this._reason = reason;

        if (this._active && !scopeChanged) {
            return;
        }

        if (this._active && scopeChanged) {
            this.uninhibit();
        }

        this._active = true;
        this._cancelPendingInhibit = false;

        this._acquireSessionInhibit(scope, reason);
        if (useSystemd || !this._sessionProxy) {
            this._acquireSystemdInhibit(scope, reason);
        }
    }

    uninhibit() {
        this._active = false;
        this._releaseSessionInhibit();
        this._releaseSystemdInhibit();
    }

    _acquireSessionInhibit(scope, reason) {
        if (!this._sessionProxy) {
            return;
        }

        const flags = this._getSessionFlags(scope);
        this._pendingInhibit = true;

        try {
            this._sessionProxy.InhibitRemote(
                "caffeine@phenrique-coder",
                0,
                reason,
                flags,
                (result, error) => {
                    this._pendingInhibit = false;
                    if (error) {
                        global.logWarning(`[caffeine] SessionManager.Inhibit failed: ${error.message}`);
                        return;
                    }

                    const cookie = Array.isArray(result) ? result[0] : result;
                    if (this._cancelPendingInhibit || !this._active) {
                        this._cancelPendingInhibit = false;
                        if (cookie) {
                            this._uninhibitCookie(cookie);
                        }
                        return;
                    }
                    this._sessionCookie = cookie || 0;
                }
            );
        } catch (e) {
            this._pendingInhibit = false;
            global.logWarning(`[caffeine] SessionManager.Inhibit exception: ${e.message}`);
        }
    }

    _releaseSessionInhibit() {
        if (this._pendingInhibit) {
            this._cancelPendingInhibit = true;
        }
        if (this._sessionCookie) {
            const cookie = this._sessionCookie;
            this._sessionCookie = 0;
            this._uninhibitCookie(cookie);
        }
    }

    _uninhibitCookie(cookie) {
        if (!this._sessionProxy || !cookie) {
            return;
        }
        try {
            this._sessionProxy.UninhibitRemote(cookie, (result, error) => {
                if (error) {
                    global.logWarning(`[caffeine] SessionManager.Uninhibit failed: ${error.message}`);
                }
            });
        } catch (e) {
            global.logWarning(`[caffeine] SessionManager.Uninhibit exception: ${e.message}`);
        }
    }

    _acquireSystemdInhibit(scope, reason) {
        if (!this._systemdBinary || this._systemdProc) {
            return;
        }

        const what = this._getSystemdWhat(scope);
        const argv = [
            this._systemdBinary,
            `--what=${what}`,
            "--who=Caffeine",
            `--why=${reason}`,
            "--mode=block",
            "cat"
        ];

        try {
            const proc = new Gio.Subprocess({
                argv,
                flags:
                    Gio.SubprocessFlags.STDIN_PIPE |
                    Gio.SubprocessFlags.STDOUT_SILENCE |
                    Gio.SubprocessFlags.STDERR_SILENCE
            });
            proc.init(null);
            this._systemdProc = proc;
            this._systemdStdin = proc.get_stdin_pipe();

            proc.wait_async(null, (source, res) => {
                try {
                    source.wait_finish(res);
                } catch (e) {
                    // Ignore wait errors on teardown
                }
                if (this._systemdProc === source) {
                    this._systemdProc = null;
                    this._systemdStdin = null;
                }
            });
        } catch (e) {
            global.logWarning(`[caffeine] systemd-inhibit failed: ${e.message}`);
            this._systemdProc = null;
            this._systemdStdin = null;
        }
    }

    _releaseSystemdInhibit() {
        if (this._systemdStdin) {
            try {
                this._systemdStdin.close(null);
            } catch (e) {
                // Ignore close errors
            }
            this._systemdStdin = null;
        }
        if (this._systemdProc) {
            try {
                this._systemdProc.force_exit();
            } catch (e) {
                // Ignore force_exit errors
            }
            this._systemdProc = null;
        }
    }

    destroy() {
        this.uninhibit();
        this._sessionProxy = null;
    }
};
