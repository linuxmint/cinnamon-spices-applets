// 休息遮罩 UI：實作 StateMachine 的 ports.ui（除通知／音效外）。依 PoC 實測成立的做法：
//  - Main.layoutManager.addChrome(actor, {visibleInFullscreen: true}) 可蓋過全螢幕應用；
//  - 強制全螢幕用 Main.pushModal 攔截輸入；熱鍵 allowedModes 必須含 SYSTEM_MODAL；
//  - 卡片模式 reactive 僅限有按鈕的卡片，不搶焦點。
// 緊急出口：全螢幕休息中連按 3 次 Esc（2 秒內）→ actions.forceEnd（記為跳過）。

const St = imports.gi.St;
const Clutter = imports.gi.Clutter;
const Meta = imports.gi.Meta;
const GLib = imports.gi.GLib;
const Cinnamon = imports.gi.Cinnamon;
const Main = imports.ui.main;
// Cinnamon 6.8：xlet 內部模組須經 getCurrentExtension().imports 取得
const { _ } = imports.ui.extension.getCurrentExtension().imports.lib.i18n;

const HK_NAME = 'healthtick-quick-confirm';
const HK_MODES = Cinnamon.ActionMode.NORMAL | Cinnamon.ActionMode.POPUP | Cinnamon.ActionMode.SYSTEM_MODAL;
const ESC_COUNT = 3;
const ESC_WINDOW_US = 2 * 1000 * 1000;

// 以 getter 取值：語系在載入 applet 後才確定
var STR = {
    get alertTitle() { return _('Time for a break'); },
    get start() { return _('Start break'); },
    get snooze() { return _('Snooze 5 min'); },
    get skip() { return _('Skip'); },
    get breaking() { return _('On break'); },
    get breakingLong() { return _('On a long break'); },
    get held() { return _('Activity detected, break paused'); },
    get emergency() { return _('Press Esc 3 times to end the break early'); },
    get waitingTitle() { return _('Break complete'); },
    get back() { return _('Back to work'); },
};

function fmt(sec) {
    const m = Math.floor(sec / 60), s = sec % 60;
    return `${m}:${String(s).padStart(2, '0')}`;
}

var Overlay = class Overlay {
    /**
     * @param getConfig () => {position: 'fullscreen'|'top_right'|'top_left'|'center'|'menu_window', hotkey: string|''}
     * @param actions {confirmBreak, snooze(min), skip, confirmReturn, forceEnd}
     * @param log (msg) => void
     * @param menuHost 'menu_window' 模式的承載者 {present(actor), clear()}：把內容嵌進面板彈出選單
     */
    constructor(getConfig, actions, log, menuHost) {
        this._menuHost = menuHost || null;
        this._getConfig = getConfig;
        this._a = actions;
        this._log = log || (() => {});
        this._actors = [];
        this._modal = null;
        this._countdown = null;
        this._status = null;
        this._hotkeyOn = false;
        this._escTimes = [];
        this._kind = null;     // 'alert' | 'break' | 'waiting'
    }

    // ---------- ports.ui ----------
    showAlert(reminder) {
        this._show('alert', { title: STR.alertTitle, body: reminder, buttons: [
            [STR.start, () => this._a.confirmBreak()],
            [STR.snooze, () => this._a.snooze(5)],
            [STR.skip, () => this._a.skip()],
        ] }, () => this._a.confirmBreak());
    }

    showBreak(seconds, isLong, reminder) {
        this._show('break', { title: isLong ? STR.breakingLong : STR.breaking, body: reminder, countdown: fmt(seconds),
            hint: this._isFull() ? STR.emergency : '', buttons: this._isFull() ? [] : [[STR.skip, () => this._a.forceEnd()]] }, null);
    }

    showWaiting() {
        this._show('waiting', { title: STR.waitingTitle, body: '', buttons: [[STR.back, () => this._a.confirmReturn()]] },
            () => this._a.confirmReturn());
    }

    hide() { this._teardown(); this._kind = null; }

    /** StateMachine.ui.changed(snapshot) */
    update(snap) {
        if (this._kind === 'break' && this._countdown) {
            this._countdown.set_text(fmt(snap.remainingSeconds));
            if (this._status) this._status.set_text(snap.breakHeld ? STR.held : '');
        }
    }

    destroy() { this._teardown(); }

    // ---------- 內部 ----------
    _isFull() { return this._getConfig().position === 'fullscreen'; }
    _isMenu() { return this._getConfig().position === 'menu_window' && !!this._menuHost; }

    _show(kind, spec, defaultAction) {
        this._teardown();
        this._kind = kind;
        try {
            if (this._isFull()) this._buildFull(spec, defaultAction);
            else if (this._isMenu()) this._buildMenu(spec);
            else this._buildCard(spec);
        } catch (e) {
            this._log(`overlay build failed: ${e}`);
            this._teardown();
            return;
        }
        // 快速確認熱鍵：只在可確認的階段（alert／waiting）註冊，離開即移除
        const hk = this._getConfig().hotkey;
        if (defaultAction && hk) {
            const ok = Main.keybindingManager.addHotKey(HK_NAME, hk, () => {
                try { defaultAction(); } catch (e) { this._log(`hotkey action failed: ${e}`); }
            }, Meta.KeyBindingFlags.IGNORE_AUTOREPEAT, HK_MODES);
            this._hotkeyOn = ok;
            if (!ok) this._log(`addHotKey('${hk}') failed`);
        }
    }

    // compact：嵌在面板選單內時使用——小字級、不指定文字顏色（沿用主題），按鈕也用主題樣式
    _content(spec, compact = false) {
        const box = new St.BoxLayout({ vertical: true, style: compact ? 'spacing: 8px; padding: 6px 4px; min-width: 240px;' : 'spacing: 14px; padding: 24px;' });
        const mk = (text, css) => { const l = new St.Label({ text, style: css }); l.clutter_text.line_wrap = true; return l; };
        const col = c => compact ? '' : `color: ${c};`;
        box.add_actor(mk(spec.title, `font-size: ${compact ? 13 : 20}pt; font-weight: bold; ${col('white')}`));
        if (spec.body) box.add_actor(mk(spec.body, `font-size: ${compact ? 11 : 13}pt; ${col('#ddd')}`));
        if (spec.countdown !== undefined) {
            this._countdown = mk(spec.countdown, `font-size: ${compact ? 26 : 36}pt; font-weight: bold; ${col('white')}`);
            this._status = mk('', 'font-size: 12pt; color: #ffcc66;');
            box.add_actor(this._countdown);
            box.add_actor(this._status);
        }
        if (spec.hint) box.add_actor(mk(spec.hint, `font-size: 10pt; ${col('#999')}`));
        if (spec.buttons.length) {
            const row = new St.BoxLayout({ style: 'spacing: 10px;' });
            for (const [label, fn] of spec.buttons) {
                const b = new St.Button({ label, reactive: true, can_focus: true, style_class: 'button',
                    style: compact ? 'padding: 4px 12px;' : 'padding: 6px 16px; color: white; background-color: rgba(255,255,255,0.18); border-radius: 6px;' });
                b.connect('clicked', () => { try { fn(); } catch (e) { this._log(`button action failed: ${e}`); } });
                row.add_actor(b);
            }
            box.add_actor(row);
        }
        return box;
    }

    _buildMenu(spec) {
        this._menuHost.present(this._content(spec, true));
        this._embedded = true;
    }

    _buildCard(spec) {
        const m = Main.layoutManager.primaryMonitor;
        const pos = this._getConfig().position;
        const card = new St.Bin({
            reactive: spec.buttons.length > 0,
            style: 'background-color: rgba(30,30,30,0.95); border-radius: 14px; border: 1px solid #666;',
        });
        card.set_child(this._content(spec));
        Main.layoutManager.addChrome(card, { visibleInFullscreen: true, affectsInputRegion: spec.buttons.length > 0 });
        const w = 380;
        card.set_width(w);
        const x = pos === 'top_left' ? m.x + 24 : pos === 'center' ? m.x + Math.floor((m.width - w) / 2) : m.x + m.width - w - 24;
        const y = pos === 'center' ? m.y + Math.floor(m.height / 3) : m.y + 48;
        card.set_position(x, y);
        this._actors.push(card);
    }

    _buildFull(spec, defaultAction) {
        const lm = Main.layoutManager;
        lm.monitors.forEach((m, i) => {
            const ov = new St.Bin({ reactive: true, can_focus: true, x: m.x, y: m.y, width: m.width, height: m.height,
                style: 'background-color: rgba(0,0,0,0.90);', x_align: St.Align.MIDDLE, y_align: St.Align.MIDDLE });
            ov.connect('button-press-event', () => Clutter.EVENT_STOP);
            if (i === lm.primaryIndex) {
                ov.set_child(this._content(spec));
                ov.connect('key-press-event', (a, ev) => this._onKey(ev, defaultAction));
            }
            lm.addChrome(ov, { visibleInFullscreen: true, affectsInputRegion: true });
            this._actors.push(ov);
            if (i === lm.primaryIndex) this._primary = ov;
        });
        const target = this._primary || this._actors[0];
        if (Main.pushModal(target)) {
            this._modal = target;
            target.grab_key_focus();
        } else {
            this._log('pushModal failed; fullscreen overlay will not intercept input');
        }
    }

    _onKey(ev, defaultAction) {
        const sym = ev.get_key_symbol();
        if (sym === Clutter.KEY_Escape && this._kind === 'break') {
            const now = GLib.get_monotonic_time();
            this._escTimes = this._escTimes.filter(t => now - t < ESC_WINDOW_US);
            this._escTimes.push(now);
            if (this._escTimes.length >= ESC_COUNT) {
                this._escTimes = [];
                try { this._a.forceEnd(); } catch (e) { this._log(`forceEnd failed: ${e}`); }
            }
        } else if ((sym === Clutter.KEY_Return || sym === Clutter.KEY_space) && defaultAction) {
            try { defaultAction(); } catch (e) { this._log(`default action failed: ${e}`); }
        }
        return Clutter.EVENT_STOP;
    }

    _teardown() {
        if (this._hotkeyOn) { Main.keybindingManager.removeHotKey(HK_NAME); this._hotkeyOn = false; }
        if (this._modal) { Main.popModal(this._modal); this._modal = null; }
        for (const a of this._actors) { Main.layoutManager.removeChrome(a); a.destroy(); }
        this._actors = [];
        if (this._embedded) {
            this._embedded = false;
            try { this._menuHost.clear(); } catch (e) { this._log(`menu host clear failed: ${e}`); }
        }
        this._primary = null;
        this._countdown = null;
        this._status = null;
        this._escTimes = [];
    }
};
