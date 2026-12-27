/*
 * Paymos Monitor for Cinnamon (paymos-monitor@paymos.io)
 * Monitor Paymos Merchant API v1 server clock skew and read-only payout balances.
 *
 * Copyright (c) 2026 Paymos Labs
 * SPDX-License-Identifier: MIT
 */

'use strict';

const Applet = imports.ui.applet;
const PopupMenu = imports.ui.popupMenu;
const Settings = imports.ui.settings;
const GLib = imports.gi.GLib;
const Gio = imports.gi.Gio;
const St = imports.gi.St;
const Soup = imports.gi.Soup;

let Secret = null;
try {
    if (imports.gi.versions && !imports.gi.versions.Secret) {
        imports.gi.versions.Secret = '1';
    }
    Secret = imports.gi.Secret;
} catch (_e) {
    Secret = null;
}

const UUID = 'paymos-monitor@paymos.io';
const HTTP_TIMEOUT_SECONDS = 15;

function _loadPaymosCore(uuid) {
    try {
        const Extension = imports.ui.extension;
        if (Extension && typeof Extension.getCurrentExtension === 'function') {
            const current = Extension.getCurrentExtension();
            if (current && current.imports && current.imports['paymos-core']) {
                return current.imports['paymos-core'];
            }
        }
        if (Extension && typeof Extension.getExtension === 'function') {
            const ext = Extension.getExtension(uuid);
            if (ext && ext.imports && ext.imports['paymos-core']) {
                return ext.imports['paymos-core'];
            }
        }
    } catch (_e) {
        // Fall through to legacy appletManager lookup
    }

    try {
        const AppletManager = imports.ui.appletManager;
        if (AppletManager && AppletManager.applets && AppletManager.applets[uuid]) {
            const mod = AppletManager.applets[uuid]['paymos-core'];
            if (mod) return mod;
        }
    } catch (_e) {
        // Fall through
    }

    throw new Error('Unable to load PaymosCore module for ' + uuid);
}

const PaymosCore = _loadPaymosCore(UUID);

let SECRET_SCHEMA = null;
if (Secret && typeof Secret.Schema !== 'undefined' && typeof Secret.SchemaFlags !== 'undefined') {
    try {
        SECRET_SCHEMA = new Secret.Schema(
            'io.paymos.cinnamon.monitor',
            Secret.SchemaFlags.NONE,
            {
                application: Secret.SchemaAttributeType.STRING,
                credential: Secret.SchemaAttributeType.STRING,
                instance: Secret.SchemaAttributeType.STRING,
            }
        );
    } catch (_e) {
        SECRET_SCHEMA = null;
    }
}

class PaymosMonitorApplet extends Applet.TextIconApplet {
    constructor(metadata, orientation, panelHeight, instanceId) {
        super(orientation, panelHeight, instanceId);

        this._metadata = metadata;
        this._instanceId = String(instanceId);
        this._destroyed = false;
        this._timerId = 0;
        this._pollGeneration = 0;
        this._activeCancellables = new Set();

        this._runtimeApiSecret = '';
        this._secretInKeyring = false;
        this._keyringLoaded = false;
        this._keyringLoading = false;
        this._keyringStatusMessage = '';
        this._activeCancelCallbacks = new Set();

        this.pollIntervalSeconds = PaymosCore.DEFAULT_POLL_INTERVAL_SECONDS;
        this.showBalances = false;
        this.displayCurrency = 'USDT';
        this.apiKey = '';
        this.apiSecret = '';

        this._state = {
            loading: true,
            isSandbox: false,
            serverTime: null,
            timeError: null,
            balances: null,
            balanceError: null,
            lastUpdatedUnix: null,
        };

        this._initIcon();
        this.set_applet_label('Paymos: ...');
        this.set_applet_tooltip('Paymos Monitor (https://api.paymos.io)');

        this._httpSession = this._createHttpSession();
        this._initSettings(instanceId);
        this._initMenu(orientation);

        // Start timer immediately and never block unsigned /v1/time polling on libsecret.
        this._rescheduleTimer();
        if (this.showBalances) {
            this._ensureKeyringSecretLoaded();
        }
        if (this._pollGeneration === 0) {
            this._triggerPoll();
        }
    }

    _initIcon() {
        try {
            if (this._metadata && typeof this._metadata.path === 'string' && this._metadata.path.length > 0) {
                const iconPath = GLib.build_filenamev([this._metadata.path, 'icon.png']);
                this.set_applet_icon_path(iconPath);
                return;
            }
        } catch (_e) {
            // Fall back to symbolic icon
        }
        if (typeof this.set_applet_icon_symbolic_name === 'function') {
            this.set_applet_icon_symbolic_name('network-transmit-receive-symbolic');
        }
    }

    _createHttpSession() {
        const isSoup3 =
            (typeof Soup.MAJOR_VERSION === 'number' && Soup.MAJOR_VERSION >= 3) ||
            (typeof Soup.Session === 'function' &&
                Soup.Session.prototype &&
                typeof Soup.Session.prototype.send_and_read_async === 'function');

        const session = new Soup.Session();

        if (!isSoup3) {
            try {
                session.ssl_use_system_ca_file = true;
            } catch (_e) {
                // Ignore if property is unavailable
            }
            try {
                session.ssl_strict = true;
            } catch (_e) {
                // Ignore if property is unavailable
            }
        }

        try {
            session.timeout = HTTP_TIMEOUT_SECONDS;
        } catch (_e) {
            // Ignore read-only timeout property on older bindings
        }
        try {
            session.user_agent = PaymosCore.PAYMOS_USER_AGENT;
        } catch (_e) {
            // User-Agent is also set explicitly per request
        }
        return session;
    }

    _initSettings(instanceId) {
        this.settings = new Settings.AppletSettings(this, UUID, instanceId);

        this.settings.bind(
            'poll-interval-seconds',
            'pollIntervalSeconds',
            () => this._onSettingsChanged(true)
        );
        this.settings.bind(
            'show-balances',
            'showBalances',
            () => this._onSettingsChanged(false)
        );
        this.settings.bind(
            'display-currency',
            'displayCurrency',
            () => this._renderUi()
        );
        this.settings.bind(
            'api-key',
            'apiKey',
            () => this._onSettingsChanged(false)
        );
        this.settings.bind(
            'api-secret',
            'apiSecret',
            () => this._onSettingsChanged(false)
        );
    }

    _initMenu(orientation) {
        this.menuManager = new PopupMenu.PopupMenuManager(this);
        this.menu = new Applet.AppletPopupMenu(this, orientation);
        this.menuManager.addMenu(this.menu);

        this._headerItem = new PopupMenu.PopupMenuItem('Paymos Monitor (api.paymos.io)', {
            reactive: false,
        });
        if (typeof this._headerItem.addActor === 'function' && typeof St.Label === 'function') {
            this._apiBadgeLabel = new St.Label({
                text: 'API v1',
                style_class: 'popup-inactive-menu-item',
            });
            this._headerItem.addActor(this._apiBadgeLabel, { align: St.Align ? St.Align.END : 2 });
        }
        this._modeItem = new PopupMenu.PopupMenuItem('Mode: Unsigned Health Only', {
            reactive: false,
        });
        this._apiStatusItem = new PopupMenu.PopupMenuItem('API Status: Checking...', {
            reactive: false,
        });
        this._serverTimeItem = new PopupMenu.PopupMenuItem('Server Time (UTC): --', {
            reactive: false,
        });
        this._clockSkewItem = new PopupMenu.PopupMenuItem('Clock Skew: --', {
            reactive: false,
        });

        this.menu.addMenuItem(this._headerItem);
        this.menu.addMenuItem(this._modeItem);
        this.menu.addMenuItem(this._apiStatusItem);
        this.menu.addMenuItem(this._serverTimeItem);
        this.menu.addMenuItem(this._clockSkewItem);
        this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());

        this._balancesHeaderItem = new PopupMenu.PopupMenuItem('Read-Only Balances (GET /v1/balances)', {
            reactive: false,
        });
        this.menu.addMenuItem(this._balancesHeaderItem);

        this._balancesSection = new PopupMenu.PopupMenuSection();
        this.menu.addMenuItem(this._balancesSection);

        this._keyringNoteItem = new PopupMenu.PopupMenuItem('', {
            reactive: false,
        });
        this._keyringNoteItem.actor.visible = false;
        this.menu.addMenuItem(this._keyringNoteItem);

        this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());

        this._refreshItem = new PopupMenu.PopupMenuItem('Refresh Now');
        this._refreshItem.connect('activate', () => {
            this._triggerPoll();
        });
        this.menu.addMenuItem(this._refreshItem);

        const dashboardItem = new PopupMenu.PopupMenuItem('Open Paymos Dashboard');
        dashboardItem.connect('activate', () => {
            this._openAllowedUrl('https://app.paymos.io');
        });
        this.menu.addMenuItem(dashboardItem);

        const docsItem = new PopupMenu.PopupMenuItem('Open Paymos Docs');
        docsItem.connect('activate', () => {
            this._openAllowedUrl('https://paymos.io/docs/overview');
        });
        this.menu.addMenuItem(docsItem);

        const webhooksItem = new PopupMenu.PopupMenuItem('Webhook Verification Docs');
        webhooksItem.connect('activate', () => {
            this._openAllowedUrl('https://paymos.io/docs/webhooks/verify');
        });
        this.menu.addMenuItem(webhooksItem);

        this._renderUi();
    }

    on_applet_clicked() {
        this.menu.toggle();
    }

    _getEffectiveApiSecret() {
        if (typeof this.apiSecret === 'string' && this.apiSecret.trim().length > 0) {
            return this.apiSecret.trim();
        }
        if (typeof this._runtimeApiSecret === 'string' && this._runtimeApiSecret.length > 0) {
            return this._runtimeApiSecret;
        }
        return '';
    }

    _getActiveSecrets() {
        const list = [];
        if (typeof this.apiKey === 'string' && this.apiKey.trim().length > 0) {
            list.push(this.apiKey.trim());
        }
        if (typeof this.apiSecret === 'string' && this.apiSecret.trim().length > 0) {
            list.push(this.apiSecret.trim());
        }
        if (typeof this._runtimeApiSecret === 'string' && this._runtimeApiSecret.length > 0) {
            list.push(this._runtimeApiSecret);
        }
        return list;
    }

    _logError(context, detail) {
        const safeLine = PaymosCore.redactAndTruncate(
            '[' + UUID + '] ' + String(context || 'error') + ': ' + String(detail || ''),
            200,
            this._getActiveSecrets()
        );
        if (typeof global !== 'undefined' && global && typeof global.logError === 'function') {
            global.logError(safeLine);
        }
    }

    _openAllowedUrl(url) {
        if (!PaymosCore.isSafeExternalPaymosUrl(url)) {
            this._logError('open_url', 'Blocked non-allowlisted URI.');
            return false;
        }
        try {
            Gio.AppInfo.launch_default_for_uri(url, null);
            return true;
        } catch (_e) {
            this._logError('open_url', 'Unable to launch default browser for allowlisted Paymos URI.');
            return false;
        }
    }

    _getKeyringAttributes() {
        return {
            application: UUID,
            credential: 'api-secret',
            instance: this._instanceId,
        };
    }

    _ensureKeyringSecretLoaded() {
        if (this._destroyed || this._keyringLoaded || this._keyringLoading) {
            return;
        }
        this._keyringLoading = true;
        this._loadKeyringSecretAsync((foundSecret) => {
            this._keyringLoading = false;
            this._keyringLoaded = true;
            if (!this._destroyed && this.showBalances) {
                if (foundSecret || !this._getEffectiveApiSecret()) {
                    this._triggerPoll();
                }
            }
        });
    }

    _loadKeyringSecretAsync(done) {
        if (!SECRET_SCHEMA || !Secret || typeof Secret.password_lookup !== 'function') {
            done(false);
            return;
        }
        try {
            Secret.password_lookup(SECRET_SCHEMA, this._getKeyringAttributes(), null, (_src, res) => {
                if (this._destroyed) return;
                let foundSecret = false;
                try {
                    const stored = Secret.password_lookup_finish(res);
                    if (typeof stored === 'string' && stored.length > 0) {
                        this._runtimeApiSecret = stored;
                        this._secretInKeyring = true;
                        this._keyringStatusMessage = 'Secret storage: desktop keyring (libsecret)';
                        foundSecret = true;
                    }
                } catch (_err) {
                    // Keyring locked or unavailable; fall back cleanly without exposing details
                }
                done(foundSecret);
            });
        } catch (_e) {
            done(false);
        }
    }

    on_store_secret_in_keyring() {
        if (this._destroyed) return;
        const candidate = this._getEffectiveApiSecret();
        if (!candidate) {
            this._keyringStatusMessage = 'Enter sk_live_* or sk_test_* before storing in keyring.';
            this._renderUi();
            return;
        }
        try {
            PaymosCore.validateApiSecret(candidate);
        } catch (_err) {
            this._keyringStatusMessage = 'Invalid secret prefix: expected sk_live_* or sk_test_*.';
            this._renderUi();
            return;
        }
        if (!SECRET_SCHEMA || !Secret || typeof Secret.password_store !== 'function') {
            this._keyringStatusMessage = 'libsecret unavailable; ensure settings JSON is 0600.';
            this._renderUi();
            return;
        }

        const collection =
            typeof Secret.COLLECTION_DEFAULT !== 'undefined' ? Secret.COLLECTION_DEFAULT : 'default';
        try {
            Secret.password_store(
                SECRET_SCHEMA,
                this._getKeyringAttributes(),
                collection,
                'Paymos Monitor API Signing Secret',
                candidate,
                null,
                (_src, res) => {
                    if (this._destroyed) return;
                    try {
                        const ok = Secret.password_store_finish(res);
                        if (ok) {
                            this._runtimeApiSecret = candidate;
                            this._secretInKeyring = true;
                            this._keyringLoaded = true;
                            if (this.settings && typeof this.settings.setValue === 'function') {
                                this.settings.setValue('api-secret', '');
                            } else {
                                this.apiSecret = '';
                            }
                            this._keyringStatusMessage = 'Secret moved to desktop keyring (libsecret).';
                            this._triggerPoll();
                        } else {
                            this._keyringStatusMessage = 'Keyring store declined; verify keyring unlock.';
                            this._renderUi();
                        }
                    } catch (_err) {
                        this._logError('keyring_store', 'Failed to store secret in libsecret.');
                        this._keyringStatusMessage = 'Keyring store failed; verify keyring unlock.';
                        this._renderUi();
                    }
                }
            );
        } catch (_e) {
            this._logError('keyring_store', 'Failed to initiate libsecret store.');
            this._keyringStatusMessage = 'Keyring store unavailable.';
            this._renderUi();
        }
    }

    on_clear_credentials() {
        if (this._destroyed) return;
        this._runtimeApiSecret = '';
        this._secretInKeyring = false;
        this._keyringLoaded = true;
        this._state.balances = null;
        this._state.balanceError = null;
        this._state.isSandbox = false;

        if (this.settings && typeof this.settings.setValue === 'function') {
            this.settings.setValue('api-key', '');
            this.settings.setValue('api-secret', '');
            this.settings.setValue('show-balances', false);
        } else {
            this.apiKey = '';
            this.apiSecret = '';
            this.showBalances = false;
        }

        if (SECRET_SCHEMA && Secret && typeof Secret.password_clear === 'function') {
            try {
                Secret.password_clear(SECRET_SCHEMA, this._getKeyringAttributes(), null, (_src, res) => {
                    if (this._destroyed) return;
                    try {
                        Secret.password_clear_finish(res);
                    } catch (_err) {
                        // Ignore absent keyring entry
                    }
                });
            } catch (_e) {
                // Ignore keyring clear errors
            }
        }

        this._keyringStatusMessage = 'Credentials cleared; unsigned /v1/time mode active.';
        this._triggerPoll();
    }

    _onSettingsChanged(rescheduleTimer) {
        if (this._destroyed) return;
        if (rescheduleTimer) {
            this._rescheduleTimer();
        }
        if (this.showBalances && !this._keyringLoaded && !this._keyringLoading) {
            this._ensureKeyringSecretLoaded();
        }
        this._triggerPoll();
    }

    _rescheduleTimer() {
        if (this._timerId > 0) {
            GLib.source_remove(this._timerId);
            this._timerId = 0;
        }
        if (this._destroyed) return;
        const intervalSec = PaymosCore.clampPollIntervalSeconds(this.pollIntervalSeconds);
        this._timerId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, intervalSec, () => {
            if (this._destroyed) {
                this._timerId = 0;
                return GLib.SOURCE_REMOVE !== undefined ? GLib.SOURCE_REMOVE : false;
            }
            this._triggerPoll();
            return GLib.SOURCE_CONTINUE !== undefined ? GLib.SOURCE_CONTINUE : true;
        });
    }

    _cancelInFlightRequests() {
        this._activeCancelCallbacks.forEach((cancelFn) => {
            try {
                cancelFn();
            } catch (_e) {
                // Ignore cancel errors
            }
        });
        this._activeCancelCallbacks.clear();

        this._activeCancellables.forEach((cancellable) => {
            try {
                if (cancellable && typeof cancellable.cancel === 'function') {
                    cancellable.cancel();
                }
            } catch (_e) {
                // Ignore cancel errors
            }
        });
        this._activeCancellables.clear();
    }

    _readDeclaredContentLength(msg) {
        try {
            const respHeaders =
                typeof msg.get_response_headers === 'function'
                    ? msg.get_response_headers()
                    : msg.response_headers;
            if (!respHeaders) return -1;
            if (typeof respHeaders.get_content_length === 'function') {
                const len = respHeaders.get_content_length();
                if (typeof len === 'number' && Number.isFinite(len) && len >= 0) {
                    return len;
                }
            }
            if (typeof respHeaders.get_one === 'function') {
                const raw = respHeaders.get_one('Content-Length');
                if (typeof raw === 'string' && /^\d+$/.test(raw.trim())) {
                    return Number(raw.trim());
                }
            }
        } catch (_e) {
            // Ignore header inspection errors
        }
        return -1;
    }

    _httpGetAsync(req, generation, onResult) {
        if (this._destroyed || generation !== this._pollGeneration) return;

        const validatedUrl = req && typeof req.url === 'string'
            ? PaymosCore.validateApiRequestUrl(req.url)
            : null;
        if (!validatedUrl) {
            onResult({ ok: false, status: 0, code: 'invalid_origin', body: '' });
            return;
        }

        const msg = Soup.Message.new(req.method || 'GET', validatedUrl.url);
        if (!msg) {
            onResult({ ok: false, status: 0, code: 'request_build_failed', body: '' });
            return;
        }

        // Strictly refuse HTTP redirects on API traffic.
        if (Soup.MessageFlags && Soup.MessageFlags.NO_REDIRECT !== undefined) {
            if (typeof msg.set_flags === 'function') {
                msg.set_flags(Soup.MessageFlags.NO_REDIRECT);
            } else {
                msg.flags = Soup.MessageFlags.NO_REDIRECT;
            }
        }

        const reqHeaders =
            typeof msg.get_request_headers === 'function'
                ? msg.get_request_headers()
                : msg.request_headers;
        if (reqHeaders && req.headers) {
            const headerKeys = Object.keys(req.headers);
            for (let i = 0; i < headerKeys.length; i += 1) {
                const key = headerKeys[i];
                const val = req.headers[key];
                if (typeof reqHeaders.replace === 'function') {
                    reqHeaders.replace(key, String(val));
                } else if (typeof reqHeaders.append === 'function') {
                    reqHeaders.append(key, String(val));
                }
            }
        }

        const cancellable = typeof Gio.Cancellable === 'function' ? new Gio.Cancellable() : null;
        if (cancellable) {
            this._activeCancellables.add(cancellable);
        }

        const isSoup3 = typeof this._httpSession.send_and_read_async === 'function';
        const soupCancelledStatus =
            Soup.Status && typeof Soup.Status.CANCELLED === 'number' ? Soup.Status.CANCELLED : 1;

        let finished = false;
        let abortedOversize = false;
        let soup2Cancelled = false;
        let gotHeadersId = 0;
        let cancellableSignalId = 0;

        const cancelSoup2Message = () => {
            if (soup2Cancelled) return;
            soup2Cancelled = true;
            if (!isSoup3 && this._httpSession && typeof this._httpSession.cancel_message === 'function') {
                try {
                    this._httpSession.cancel_message(msg, soupCancelledStatus);
                } catch (_e) {
                    // Ignore cancel_message errors
                }
            }
        };

        if (!isSoup3) {
            this._activeCancelCallbacks.add(cancelSoup2Message);
            if (cancellable && typeof cancellable.connect === 'function') {
                try {
                    cancellableSignalId = cancellable.connect(() => {
                        cancelSoup2Message();
                    });
                } catch (_e) {
                    cancellableSignalId = 0;
                }
            }
        }

        const cleanupHandles = () => {
            if (gotHeadersId && typeof msg.disconnect === 'function') {
                try {
                    msg.disconnect(gotHeadersId);
                } catch (_e) {
                    // Ignore disconnect errors
                }
                gotHeadersId = 0;
            }
            if (cancellableSignalId && cancellable && typeof cancellable.disconnect === 'function') {
                try {
                    cancellable.disconnect(cancellableSignalId);
                } catch (_e) {
                    // Ignore disconnect errors
                }
                cancellableSignalId = 0;
            }
            this._activeCancelCallbacks.delete(cancelSoup2Message);
            if (cancellable) {
                this._activeCancellables.delete(cancellable);
            }
        };

        const finishOnce = (result) => {
            if (finished) return;
            finished = true;
            cleanupHandles();
            if (this._destroyed || generation !== this._pollGeneration) return;
            onResult(result);
        };

        // Abort before buffering if server declares Content-Length > MAX_RESPONSE_BYTES.
        if (typeof msg.connect === 'function') {
            try {
                gotHeadersId = msg.connect('got-headers', () => {
                    if (finished || this._destroyed || generation !== this._pollGeneration) return;
                    const declaredLen = this._readDeclaredContentLength(msg);
                    if (declaredLen > PaymosCore.MAX_RESPONSE_BYTES) {
                        abortedOversize = true;
                        const status =
                            typeof msg.get_status === 'function' ? msg.get_status() : msg.status_code || 0;
                        if (isSoup3) {
                            if (cancellable && typeof cancellable.cancel === 'function') {
                                cancellable.cancel();
                            }
                        } else {
                            cancelSoup2Message();
                        }
                        finishOnce({ ok: false, status: status, code: 'response_too_large', body: '' });
                    }
                });
            } catch (_e) {
                gotHeadersId = 0;
            }
        }

        const decodeResponseBytes = (status, rawBytes) => {
            if (status >= 300 && status < 400) {
                finishOnce({ ok: false, status: status, code: 'redirect_refused', body: '' });
                return;
            }
            if (rawBytes && rawBytes.length > PaymosCore.MAX_RESPONSE_BYTES) {
                finishOnce({ ok: false, status: status, code: 'response_too_large', body: '' });
                return;
            }
            let text = '';
            if (rawBytes && rawBytes.length > 0) {
                try {
                    text = PaymosCore.bytesToUtf8Strict(rawBytes);
                } catch (_utfErr) {
                    finishOnce({ ok: false, status: status, code: 'invalid_utf8', body: '' });
                    return;
                }
            }
            if (status >= 200 && status < 300) {
                finishOnce({ ok: true, status: status, code: 'ok', body: text });
            } else {
                finishOnce({
                    ok: false,
                    status: status,
                    code: status >= 400 ? PaymosCore.mapStatusToCode(status) : 'network_error',
                    body: text,
                });
            }
        };

        // Primary path: libsoup 3.0 async API
        if (isSoup3) {
            try {
                this._httpSession.send_and_read_async(
                    msg,
                    GLib.PRIORITY_DEFAULT,
                    cancellable,
                    (session, res) => {
                        if (finished || abortedOversize) {
                            cleanupHandles();
                            return;
                        }
                        if (this._destroyed || generation !== this._pollGeneration) {
                            cleanupHandles();
                            return;
                        }
                        try {
                            const gbytes = session.send_and_read_finish(res);
                            const status =
                                typeof msg.get_status === 'function' ? msg.get_status() : msg.status_code || 0;
                            if (gbytes && typeof gbytes.get_size === 'function' && gbytes.get_size() > PaymosCore.MAX_RESPONSE_BYTES) {
                                finishOnce({ ok: false, status: status, code: 'response_too_large', body: '' });
                                return;
                            }
                            const rawBytes =
                                gbytes && typeof gbytes.get_data === 'function'
                                    ? gbytes.get_data()
                                    : new Uint8Array(0);
                            decodeResponseBytes(status, rawBytes);
                        } catch (_err) {
                            if (cancellable && typeof cancellable.is_cancelled === 'function' && cancellable.is_cancelled()) {
                                cleanupHandles();
                                return;
                            }
                            finishOnce({ ok: false, status: 0, code: 'network_error', body: '' });
                        }
                    }
                );
            } catch (_err) {
                finishOnce({ ok: false, status: 0, code: 'network_error', body: '' });
            }
            return;
        }

        // Fallback path: libsoup 2.4 async API (never synchronous send_message)
        if (typeof this._httpSession.queue_message === 'function') {
            try {
                this._httpSession.queue_message(msg, (_session, message) => {
                    if (finished || abortedOversize) {
                        cleanupHandles();
                        return;
                    }
                    if (this._destroyed || generation !== this._pollGeneration) {
                        cleanupHandles();
                        return;
                    }
                    if (cancellable && typeof cancellable.is_cancelled === 'function' && cancellable.is_cancelled()) {
                        cleanupHandles();
                        return;
                    }
                    const status = message ? message.status_code || 0 : 0;
                    if (status === soupCancelledStatus) {
                        cleanupHandles();
                        return;
                    }
                    if (status >= 300 && status < 400) {
                        finishOnce({ ok: false, status: status, code: 'redirect_refused', body: '' });
                        return;
                    }
                    let rawBytes = new Uint8Array(0);
                    if (message && message.response_body) {
                        // Enforce response size cap BEFORE calling flatten() on libsoup 2.4.
                        if (
                            typeof message.response_body.length === 'number' &&
                            message.response_body.length > PaymosCore.MAX_RESPONSE_BYTES
                        ) {
                            finishOnce({ ok: false, status: status, code: 'response_too_large', body: '' });
                            return;
                        }
                        if (typeof message.response_body.flatten === 'function') {
                            const flat = message.response_body.flatten();
                            if (flat && typeof flat.get_data === 'function') {
                                rawBytes = flat.get_data();
                            }
                        } else if (typeof message.response_body.data === 'string') {
                            if (message.response_body.data.length > PaymosCore.MAX_RESPONSE_BYTES) {
                                finishOnce({ ok: false, status: status, code: 'response_too_large', body: '' });
                                return;
                            }
                            rawBytes = PaymosCore.utf8ToBytes(message.response_body.data);
                        }
                    }
                    decodeResponseBytes(status, rawBytes);
                });
            } catch (_err) {
                finishOnce({ ok: false, status: 0, code: 'network_error', body: '' });
            }
            return;
        }

        finishOnce({ ok: false, status: 0, code: 'unsupported_http_backend', body: '' });
    }

    _triggerPoll() {
        if (this._destroyed) return;
        this._cancelInFlightRequests();
        this._pollGeneration += 1;
        const gen = this._pollGeneration;

        const timeReq = PaymosCore.buildServerTimeRequest();
        this._httpGetAsync(timeReq, gen, (res) => {
            if (this._destroyed || gen !== this._pollGeneration) return;
            this._state.loading = false;
            const localNow = Math.floor(Date.now() / 1000);
            this._state.lastUpdatedUnix = localNow;

            if (!res.ok) {
                const safeMsg = PaymosCore.formatSafeErrorMessage(
                    res.status,
                    res.body,
                    res.code,
                    this._getActiveSecrets()
                );
                this._state.serverTime = null;
                this._state.timeError = {
                    status: res.status,
                    code: res.code,
                    message: safeMsg,
                };
                this._logError('poll_time', safeMsg);
                this._renderUi();
                return;
            }

            try {
                this._state.serverTime = PaymosCore.parseServerTimeResponse(res.body, localNow);
                this._state.timeError = null;
            } catch (parseErr) {
                const errCode = (parseErr && parseErr.code) || 'invalid_server_time';
                const safeMsg = PaymosCore.formatSafeErrorMessage(200, '', errCode, this._getActiveSecrets());
                this._state.serverTime = null;
                this._state.timeError = {
                    status: 0,
                    code: errCode,
                    message: safeMsg,
                };
                this._logError('parse_time', safeMsg);
                this._renderUi();
                return;
            }

            if (this.showBalances) {
                this._renderUi();
                this._pollBalances(gen, this._state.serverTime.serverTime);
            } else {
                this._state.balances = null;
                this._state.balanceError = null;
                this._state.isSandbox = false;
                this._renderUi();
            }
        });
    }

    _pollBalances(generation, serverTimeUnix) {
        const key = typeof this.apiKey === 'string' ? this.apiKey.trim() : '';
        const secret = this._getEffectiveApiSecret();

        if (!secret && this._keyringLoading) {
            this._state.balances = null;
            this._state.balanceError = null;
            this._renderUi();
            return;
        }

        if (!key && !secret) {
            this._state.balances = null;
            this._state.balanceError = {
                status: 0,
                code: 'invalid_credentials',
                message: 'Configure a Payout API key (rk_*) and signing secret (sk_*) in settings.',
            };
            this._state.isSandbox = false;
            this._renderUi();
            return;
        }

        let balancesReq;
        try {
            balancesReq = PaymosCore.buildBalancesRequest({
                apiKey: key,
                apiSecret: secret,
                timestamp: serverTimeUnix || Math.floor(Date.now() / 1000),
            });
        } catch (credErr) {
            const code = (credErr && credErr.code) || 'invalid_credentials';
            const safeMsg = PaymosCore.formatSafeErrorMessage(0, '', code, this._getActiveSecrets());
            this._state.balances = null;
            this._state.balanceError = {
                status: 0,
                code: code,
                message: safeMsg,
            };
            this._state.isSandbox = false;
            this._logError('balances_auth', safeMsg);
            this._renderUi();
            return;
        }

        this._state.isSandbox = Boolean(balancesReq.isSandbox);
        this._httpGetAsync(balancesReq, generation, (res) => {
            if (this._destroyed || generation !== this._pollGeneration) return;

            if (!res.ok) {
                const safeMsg = PaymosCore.formatSafeErrorMessage(
                    res.status,
                    res.body,
                    res.code,
                    this._getActiveSecrets()
                );
                this._state.balances = null;
                this._state.balanceError = {
                    status: res.status,
                    code: res.code,
                    message: safeMsg,
                };
                this._logError('poll_balances', safeMsg);
                this._renderUi();
                return;
            }

            try {
                this._state.balances = PaymosCore.parseBalancesResponse(res.body);
                this._state.balanceError = null;
            } catch (parseErr) {
                const errCode = (parseErr && parseErr.code) || 'invalid_balances_payload';
                const safeMsg = PaymosCore.formatSafeErrorMessage(
                    200,
                    '',
                    errCode,
                    this._getActiveSecrets()
                );
                this._state.balances = null;
                this._state.balanceError = {
                    status: 0,
                    code: errCode,
                    message: safeMsg,
                };
                this._logError('parse_balances', safeMsg);
            }
            this._renderUi();
        });
    }

    _renderUi() {
        if (this._destroyed) return;
        const secrets = this._getActiveSecrets();
        const opts = {
            showBalances: Boolean(this.showBalances),
            displayCurrency: this.displayCurrency,
            apiKey: typeof this.apiKey === 'string' ? this.apiKey.trim() : '',
            secrets: secrets,
        };

        const panelLabel = PaymosCore.formatPanelLabel(this._state, opts);
        const tooltipText = PaymosCore.formatTooltipText(this._state, opts);
        this.set_applet_label(panelLabel);
        this.set_applet_tooltip(tooltipText);

        if (this.showBalances) {
            const maskedKey = opts.apiKey ? PaymosCore.maskKeyId(opts.apiKey) : 'unconfigured';
            const isSandboxKey =
                this._state.isSandbox ||
                opts.apiKey.indexOf('rk_test_') === 0 ||
                opts.apiKey.indexOf('pk_test_') === 0;
            const isLiveKey =
                opts.apiKey.indexOf('rk_live_') === 0 ||
                opts.apiKey.indexOf('pk_live_') === 0;
            const envText = isSandboxKey ? 'Sandbox' : isLiveKey ? 'Live' : 'Unconfigured';
            this._modeItem.label.set_text('Mode: ' + envText + ' Read-Only (' + maskedKey + ')');
        } else {
            this._modeItem.label.set_text('Mode: Unsigned Health Only (GET /v1/time)');
        }

        if (this._state.loading) {
            this._apiStatusItem.label.set_text('API Status: Checking...');
            this._serverTimeItem.label.set_text('Server Time (UTC): --');
            this._clockSkewItem.label.set_text('Clock Skew: --');
        } else if (this._state.timeError) {
            this._apiStatusItem.label.set_text(
                'API Status: ' + PaymosCore.redactAndTruncate(this._state.timeError.message, 80, secrets)
            );
            this._serverTimeItem.label.set_text('Server Time (UTC): --');
            this._clockSkewItem.label.set_text('Clock Skew: --');
        } else if (this._state.serverTime) {
            const st = this._state.serverTime;
            const skewStateLabel =
                st.skewStatus === 'critical'
                    ? 'CRITICAL'
                    : st.skewStatus === 'warn'
                        ? 'Warning'
                        : 'OK';
            this._apiStatusItem.label.set_text('API Status: Online');
            this._serverTimeItem.label.set_text(
                'Server Time (UTC): ' + PaymosCore.formatUtcIsoFromUnix(st.serverTime)
            );
            this._clockSkewItem.label.set_text(
                'Clock Skew: ' + PaymosCore.formatSkewSigned(st.skewSeconds) + ' (' + skewStateLabel + ')'
            );
        }

        this._balancesSection.removeAll();
        if (!this.showBalances) {
            this._balancesSection.addMenuItem(
                new PopupMenu.PopupMenuItem('  Disabled (unsigned /v1/time health-only mode)', {
                    reactive: false,
                })
            );
        } else if (this._state.balanceError) {
            this._balancesSection.addMenuItem(
                new PopupMenu.PopupMenuItem(
                    '  ' + PaymosCore.redactAndTruncate(this._state.balanceError.message, 90, secrets),
                    { reactive: false }
                )
            );
        } else if (Array.isArray(this._state.balances)) {
            if (this._state.balances.length === 0) {
                this._balancesSection.addMenuItem(
                    new PopupMenu.PopupMenuItem('  No asset balances returned', { reactive: false })
                );
            } else {
                for (let i = 0; i < this._state.balances.length; i += 1) {
                    const b = this._state.balances[i];
                    const assetSuffix = b.currency === 'XAUT' ? ' (Gold-backed)' : '';
                    const line =
                        '  ' + b.currency + assetSuffix + ': ' +
                        PaymosCore.formatBalanceValue(b.currency, b.available);
                    this._balancesSection.addMenuItem(
                        new PopupMenu.PopupMenuItem(line, { reactive: false })
                    );
                }
            }
        } else {
            this._balancesSection.addMenuItem(
                new PopupMenu.PopupMenuItem('  Loading balances...', { reactive: false })
            );
        }

        if (this._keyringStatusMessage) {
            this._keyringNoteItem.label.set_text(
                PaymosCore.redactAndTruncate(this._keyringStatusMessage, 90, secrets)
            );
            this._keyringNoteItem.actor.visible = true;
        } else if (this._secretInKeyring) {
            this._keyringNoteItem.label.set_text('Secret storage: desktop keyring (libsecret)');
            this._keyringNoteItem.actor.visible = true;
        } else {
            this._keyringNoteItem.actor.visible = false;
        }
    }

    on_applet_removed_from_panel() {
        this._destroyed = true;
        this._pollGeneration += 1;

        if (this._timerId > 0) {
            GLib.source_remove(this._timerId);
            this._timerId = 0;
        }

        this._cancelInFlightRequests();

        if (this._httpSession && typeof this._httpSession.abort === 'function') {
            try {
                this._httpSession.abort();
            } catch (_e) {
                // Ignore abort errors during teardown
            }
        }
        this._httpSession = null;

        // Finalize Cinnamon settings FIRST so bound property setters are unbound and
        // cannot overwrite persisted user credentials on disk during restart/logout.
        if (this.settings && typeof this.settings.finalize === 'function') {
            try {
                this.settings.finalize();
            } catch (_e) {
                // Ignore settings finalize errors
            }
        }

        // Zero in-memory credentials only after settings setters are unbound.
        this._runtimeApiSecret = '';
        this.apiSecret = '';
        this.apiKey = '';
        this._secretInKeyring = false;
        this._state = {
            loading: false,
            isSandbox: false,
            serverTime: null,
            timeError: null,
            balances: null,
            balanceError: null,
            lastUpdatedUnix: null,
        };

        if (this.menu && typeof this.menu.destroy === 'function') {
            try {
                this.menu.destroy();
            } catch (_e) {
                // Ignore menu destroy errors
            }
        }
    }
}

function main(metadata, orientation, panelHeight, instanceId) {
    return new PaymosMonitorApplet(metadata, orientation, panelHeight, instanceId);
}
