// 菜单 5 大版块顺序由设置里的 order-* 定（值越小越靠上，相同值按默认顺序稳定排）。
// 默认全量顺序：顶栏 / 播放器 / 滑块 / 快捷开关 / 通知。
// 版块内跟随项（关机二级/播放器主体/亮度二级）用 +0.5 粘在主体后。
function MenuOrder(applet) {
    this._applet = applet;
}

MenuOrder.prototype = {
    posOf: function(refItem) {
        try {
            if (!refItem) return -1;
            let items = this._applet.menu._getMenuItems();
            for (let i = 0; i < items.length; i++) {
                if (items[i] === refItem) return i;
            }
        } catch (e) {}
        return -1;
    },

    // 版块组基础 rank（0..4，按 order 值排）
    _groupRank: function(group) {
        let groups = ['topbar', 'player', 'sliders', 'resource', 'toggles', 'notif'];
        let vals = [];
        for (let i = 0; i < groups.length; i++) {
            let v = 99;
            try {
                let s = this._applet._settings;
                if (s) v = parseInt(s.getValue('order-' + groups[i]));
                if (isNaN(v)) v = 99;
            } catch (e) {}
            vals.push(v);
        }
        let idx = [0, 1, 2, 3, 4].sort(function(a, b) {
            return (vals[a] - vals[b]) || (a - b);
        });
        return idx.indexOf(groups.indexOf(group));
    },

    rankOf: function(key) {
        let base = {
            status: 'topbar', power: 'topbar',
            chooser: 'player', player: 'player',
            volume: 'sliders', brightness: 'sliders', brightnessSection: 'sliders',
            resource: 'resource',
            toggle: 'toggles', notifcenter: 'notif'
        }[key];
        if (base === undefined) return -1;
        let r = this._groupRank(base);
        // 组内跟随顺序（小数）：关机二级跟状态行，播放器主体跟选择器，
        // 亮度行跟音量行，亮度二级跟亮度行。异步后建的项也落对位置。
        let sub = {
            status: 0, power: 0.5,
            chooser: 0, player: 0.5,
            volume: 0, brightness: 0.2, brightnessSection: 0.5,
            resource: 0,
            toggle: 0, notifcenter: 0
        }[key];
        return r + (sub || 0);
    },

    // 各版块锚点（key → applet 上的引用路径）。posForKey 与 insertOrdered 共用。
    _refs: function() {
        let applet = this._applet;
        return [
            ['status', applet._statusItem],
            ['power', applet._powerSection],
            ['chooser', applet._mprisController ? applet._mprisController._chooserWrapper : null],
            ['player', applet._mprisController ? applet._mprisController._playerWrapper : null],
            ['volume', applet._volumeItem],
            ['brightness', applet._briItem],
            ['brightnessSection', applet._brightnessSection],
            ['resource', applet._resMon ? applet._resMon._menuItem : null],
            ['toggle', applet._toggleItem],
            // 通知中心在 TopButtons 的子模块 NotifCenter 上（拆分后路径），
            // 不是 T 的直接属性——直接读 T._notifCenterSection 恒 undefined
            ['notifcenter', applet._topBtns && applet._topBtns._notif
                ? applet._topBtns._notif._notifCenterSection : null]
        ];
    },

    posForKey: function(key) {
        let want = this.rankOf(key);
        let refs = this._refs();
        let pos = 0;
        for (let i = 0; i < refs.length; i++) {
            if (this.rankOf(refs[i][0]) < want && this.posOf(refs[i][1]) >= 0) {
                pos++;
            }
        }
        return pos;
    },

    insertOrdered: function(key, menuItem) {
        let applet = this._applet;
        let want = this.rankOf(key);
        // 锚点式插入：找 rank 恰好比 want 大的【在场】项，按 actor 插到它前面。
        // 不用"数 rank 更小的项数 + addMenuItem(pos)"——那要求菜单当前排列严格
        // 符合 rank 序；运行中一旦偏离（如异步重建时序），数数会错位并固化，
        // 直到下次 applyOrder 才纠正（表现为"选择器跑到播放器下方，重开菜单
        // 恢复"）。锚点式与排列现状解耦，任何时序下都落在正确邻居旁。
        let refs = this._refs();
        let anchor = null;
        let anchorRank = Infinity;
        for (let i = 0; i < refs.length; i++) {
            let r = this.rankOf(refs[i][0]);
            if (r > want && r < anchorRank && refs[i][1] && this.posOf(refs[i][1]) >= 0) {
                anchor = refs[i][1];
                anchorRank = r;
            }
        }
        try {
            // 先 addMenuItem（连键盘导航信号 + 追加），有锚再用
            // set_child_below_sibling 把 actor 挪到锚前。必须用这个 API——
            // insert_child_below 语义是"插入新子项"，对已在容器中的 child
            // 会被 Clutter 拒绝，菜单项就会留在 append 的末尾位置（曾表现为
            // 播放器跑菜单最下方）
            applet.menu.addMenuItem(menuItem);
            if (anchor && anchor.actor && applet.menu.box) {
                applet.menu.box.set_child_below_sibling(menuItem.actor, anchor.actor);
            }
        } catch (e) {
            global.logError("QS insertOrdered(" + key + "): " + e.message);
        }
    },

    // 全量重排：按版块 order 把已存在的菜单项 actor 依次搬到末尾。
    // 隐藏子菜单（关机/通知/磁盘/收藏二级）粘在关机主体后一起走；
    // 不存在的项跳过。排序变更、菜单打开时调。
    applyOrder: function() {
        let applet = this._applet;
        let menu = applet.menu;
        if (!menu || !menu.box) return;
        let T = applet._topBtns;
        let M = applet._mprisController;
        // 顶栏组内顺序：'above' 时二级菜单在前、按钮行垫底（底部面板），
        // 否则按钮行在前、二级菜单跟随其后（默认，顶部面板）
        let subs = [applet._powerSection,
                    T && T._notif ? T._notif._notifSection : null,
                    T && T._drives ? T._drives._driveSection : null,
                    T && T._favs ? T._favs._favSection : null];
        let above = false;
        try { above = applet._submenuAbove(); } catch (e) {}
        let topbar = above ? subs.concat([applet._statusItem])
                           : [applet._statusItem].concat(subs);
        let groups = [
            ['topbar', topbar],
            ['player', [M ? M._chooserWrapper : null, M ? M._playerWrapper : null]],
            ['sliders', [applet._volumeItem, applet._briItem, applet._brightnessSection]],
            ['resource', [applet._resMon ? applet._resMon._menuItem : null]],
            ['toggles', [applet._toggleItem]],
            ['notif', [T && T._notif ? T._notif._notifCenterSection : null]]
        ];
        let defIndex = { topbar: 0, player: 1, sliders: 2, resource: 3, toggles: 4, notif: 5 };
        let oval = function(g) {
            try {
                let v = parseInt(applet._settings.getValue('order-' + g));
                return isNaN(v) ? 99 : v;
            } catch (e) {
                return 99;
            }
        };
        groups.sort(function(a, b) {
            return (oval(a[0]) - oval(b[0])) || (defIndex[a[0]] - defIndex[b[0]]);
        });
        try {
            for (let gi = 0; gi < groups.length; gi++) {
                let items = groups[gi][1];
                for (let i = 0; i < items.length; i++) {
                    let it = items[i];
                    if (!it || !it.actor) continue;
                    // remove_child + menu.box.add() 会被 Clutter 重置 actor.visible = true，
                    // 必须记住原来的显隐状态再恢复。否则隐藏的版块会被重新冲出来
                    // （resource 版块曾因此"设置里关了、菜单里仍显示"）。
                    let wasVisible = it.actor.visible;
                    try {
                        if (it.actor.get_parent() === menu.box) {
                            menu.box.remove_child(it.actor);
                        } else {
                            continue;
                        }
                    } catch (e) {
                        continue;
                    }
                    try {
                        menu.box.add(it.actor);
                        if (!wasVisible) it.actor.visible = false;
                    } catch (e) {}
                }
            }
        } catch (e) {}
    }
};
module.exports = MenuOrder;
