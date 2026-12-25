const GLib = imports.gi.GLib;
const C = require('./constants');
const SubmenuKit = require('./submenu_kit');
const { _ } = C;

function PowerMenu(applet) {
    this._applet = applet;
    this._kit = new SubmenuKit(applet);
}

// 关机二级菜单：两种模式（完整菜单 / 系统对话框）由 power-mode 设置切换，改设置后重建。
PowerMenu.prototype = {
    buildPowerMenu: function() {
        let applet = this._applet;
        let kit = this._kit;

        // 总开关：关则关机菜单不建（顶部按钮整行同隐）
        if (applet._settings && !applet._settings.getValue('show-section-topbar')) {
            applet._powerSection = null;
            applet._powerMenuVisible = false;
            return;
        }

        let box = kit.box();
        kit.header(box, 'system-shutdown-symbolic', _("Power Off"), 20);

        let useSystemDialog = applet._settings && applet._settings.getValue('power-mode');

        if (useSystemDialog) {
            // 系统对话框模式：Power Off + 分隔线 + Log Out
            this._addRow(box, _("Power Off"), function() {
                applet._spawnDetached(['cinnamon-session-quit', '--power-off']);
            });
            kit.separator(box);
            this._addRow(box, _("Log Out"), function() {
                applet._spawnDetached(['cinnamon-session-quit', '--logout']);
            });
            this._addRow(box, _("Lock Screen"), function() {
                applet._spawnDetached(['cinnamon-screensaver-command', '--lock']);
            });
        } else {
            // 完整菜单模式。
            // 关机/重启不再 systemctl 直调：那会绕过 Cinnamon 会话管理（不询问
            // 未保存文档、不走会话抑制），与紧凑模式的 cinnamon-session-quit 双标。
            // suspend 优先 loginctl（logind 挂起，无需会话参与），缺则回退 systemctl。
            applet._powerItems = {};

            let suspendCmd = GLib.find_program_in_path('loginctl')
                ? ['loginctl', 'suspend'] : ['systemctl', 'suspend'];
            applet._powerItems.suspend = this._addRow(box, _("Suspend"), function() {
                applet._spawnDetached(suspendCmd);
            });
            applet._powerItems.reboot = this._addRow(box, _("Reboot"), function() {
                applet._spawnDetached(['cinnamon-session-quit', '--reboot', '--no-prompt']);
            });
            applet._powerItems.off = this._addRow(box, _("Power Off"), function() {
                applet._spawnDetached(['cinnamon-session-quit', '--power-off', '--no-prompt']);
            });

            kit.separator(box);

            applet._powerItems.logout = this._addRow(box, _("Log Out"), function() { applet._spawnDetached(['cinnamon-session-quit', '--logout', '--no-prompt']); });
            if (GLib.find_program_in_path('dm-tool')) {
                // LightDM：真正切回 greeter 换用户登录
                applet._powerItems.switchuser = this._addRow(box, _("Switch User"), function() {
                    applet._spawnDetached(['dm-tool', 'switch-to-greeter']);
                });
            } else {
                // 非 LightDM 无 dm-tool：无法真正切换用户，退化为锁屏并如实命名
                //（原来是挂"Switch User"名实际只锁屏）
                applet._powerItems.switchuser = this._addRow(box, _("Lock Screen"), function() {
                    applet._spawnDetached(['cinnamon-screensaver-command', '--lock']);
                });
            }
        }

        // 无响应 wrapper 塞进菜单；_powerSection 仍指向 wrapper，外部调用兼容
        let wrapper = kit.wrapSubmenu(box);
        applet._powerSection = wrapper;
    },

    // 关机行：点后关主菜单再 idle 执行（套 kit 纯文本行，closeMenu 模式）
    _addRow: function(box, label, onActivate) {
        return this._kit.row(box, label, onActivate, { closeMenu: true });
    },

    rebuildPowerMenu: function() {
        let applet = this._applet;
        let wasVisible = applet._powerMenuVisible;
        if (applet._powerSection) {
            try { applet._powerSection.actor.destroy(); } catch(e) {}
            applet._powerSection = null;
        }
        this.buildPowerMenu();
        if (wasVisible && applet._powerSection) {
            applet._powerSection.actor.show();
        }
    },

    togglePowerMenu: function() {
        let applet = this._applet;

        // 总开关关时无 section，直接忽略
        if (!applet._powerSection) return;
        applet._startIgnoreClose();

        applet._powerMenuVisible = !applet._powerMenuVisible;
        if (applet._powerMenuVisible) {
            if (applet._brightnessVisible && applet._brightnessSection) {
                applet._brightnessVisible = false;
                applet._brightnessSection.actor.hide();
            }
            if (applet._topBtns) applet._topBtns.hideOtherSubmenus('power');
            if (applet._mprisController) applet._mprisController._collapseChooser();
            applet._animateSubmenu(applet._powerSection.actor, true);
        } else {
            applet._animateSubmenu(applet._powerSection.actor, false);
        }
    }
};
module.exports = PowerMenu;
