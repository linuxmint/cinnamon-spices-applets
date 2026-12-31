// The open windows that match a search, as cards below the apps.
const Clutter = imports.gi.Clutter;
const Cinnamon = imports.gi.Cinnamon;
const Meta = imports.gi.Meta;
const St = imports.gi.St;
const Main = imports.ui.main;
const {EllipsizeMode} = imports.gi.Pango;

const {getCurrentExtension} = imports.ui.extension; // Cinnamon 6.8 and newer; before that, require()
const load = name => getCurrentExtension ? getCurrentExtension().imports[name] : require('./' + name);
const {_} = load('i18n');
const {fold} = load('model');

const HEADING = 30, CARD_W = 270, MAX_CARD_W = 340, CARD_H = 46, GAP = 8; // before scaling
const MAX_ROWS = 3;

// The most recently used first, as with Alt+Tab, from all workspaces.
const openWindows = () => global.display.get_tab_list(Meta.TabList.NORMAL_ALL, null);

// The windows with every word in their title or the name of their app.
function findWindows(text, model) {
    const words = fold(text).trim().split(/\s+/);
    const tracker = Cinnamon.WindowTracker.get_default();
    return openWindows().map(window => {
        const app = tracker.get_window_app(window), known = app && model.apps.get(app.get_id());
        const appName = known ? known.name : app ? app.get_name() : '';
        return {window, app, appName, title: window.get_title() || appName};
    }).filter(({app, appName, title}) => {
        if (app && model.hidden.has(app.get_id()) && !model.searchHidden)
            return false;
        const str = fold(`${title} ${appName}`), parts = str.split(/[^\p{L}\p{N}+#]+/u);
        return words.every(w => parts.some(p => p.startsWith(w)) || (w.length > 2 && str.includes(w)));
    });
}

// Goes to the window, also when it's minimized or on another workspace.
function activateWindow(window) {
    if (openWindows().includes(window)) // it may have been closed meanwhile
        Main.activateWindow(window, global.get_current_time(), window.get_workspace().index());
}

var WindowResults = class WindowResults {
    constructor(onActivate) {
        this.onActivate = onActivate;
        this.actor = new St.Widget({visible: false});
        this.cards = [];
        this.columns = 1;
        this.selected = -1;
    }

    find(text, model) {
        this.found = text ? findWindows(text, model) : [];
        return this.found.length;
    }

    // What it needs for one row of cards.
    minHeight() {
        return (HEADING + CARD_H + GAP) * global.ui_scale;
    }

    // Shows what find() found, inside this area.
    show(x, y, width, height) {
        const scale = global.ui_scale, gap = GAP * scale, cardH = CARD_H * scale;
        const before = this.selected >= 0 ? this.cards[this.selected].window : null;
        this.actor.destroy_all_children();
        this.cards = [];
        this.selected = -1;
        this.actor.visible = this.found.length > 0;
        if (!this.found.length)
            return;
        this.actor.set_position(x, y);
        this.actor.set_size(width, height);
        this.actor.add_actor(new St.Label({text: _('Open windows'), style_class: 'cinnapad-windows-heading'}));

        this.columns = Math.max(1, Math.floor((width + gap) / (CARD_W * scale + gap)));
        const cardW = Math.min(MAX_CARD_W * scale, Math.floor((width + gap) / this.columns) - gap);
        const rows = Math.max(1, Math.min(MAX_ROWS, Math.floor((height - HEADING * scale) / (cardH + gap))));
        this.cards = this.found.slice(0, rows * this.columns).map((result, i) => {
            const card = this._card(result, cardW, cardH);
            card.set_position((i % this.columns) * (cardW + gap),
                HEADING * scale + Math.floor(i / this.columns) * (cardH + gap));
            this.actor.add_actor(card);
            return {window: result.window, actor: card};
        });
        this.select(this.cards.findIndex(card => card.window === before));
    }

    _card({window, app, appName, title}, width, height) {
        const size = 28, row = new St.BoxLayout({style_class: 'cinnapad-window-row'});
        const icon = app ? app.create_icon_texture(size)
            : new St.Icon({icon_name: 'application-x-executable', icon_size: size});
        row.add(icon, {y_fill: false, y_align: St.Align.MIDDLE});
        const texts = new St.BoxLayout({vertical: true});
        const line = (text, style) => {
            const label = new St.Label({text, style_class: style});
            label.clutter_text.ellipsize = EllipsizeMode.END;
            texts.add(label);
        };
        line(title, 'cinnapad-window-title');
        if (appName && appName !== title)
            line(appName, 'cinnapad-window-app');
        row.add(texts, {expand: true, y_fill: false, y_align: St.Align.MIDDLE});
        // not an St.Button, because that misses very short clicks
        const card = new St.Bin({style_class: 'cinnapad-window-card', child: row, width, height,
                                 x_fill: true, y_fill: true, reactive: true, track_hover: true});
        card.connect('button-press-event', (a, event) => {
            this._pressed = event.get_button() === 1 ? window : null;
            return Clutter.EVENT_STOP;
        });
        card.connect('button-release-event', (a, event) => {
            if (event.get_button() === 1 && this._pressed === window)
                this.onActivate(window);
            this._pressed = null;
            return Clutter.EVENT_STOP;
        });
        return card;
    }

    select(index) {
        const mark = on => {
            const card = this.cards[this.selected];
            if (card && on)
                card.actor.add_style_pseudo_class('active');
            else if (card)
                card.actor.remove_style_pseudo_class('active');
        };
        mark(false);
        this.selected = index;
        mark(true);
    }

    // Returns false when that leaves the cards at the top.
    moveSelection(dx, dy) {
        const target = this.selected + dx + dy * this.columns, last = this.cards.length - 1;
        if (target < 0)
            return false;
        if (target <= last)
            this.select(target);
        else if (dy && Math.floor(last / this.columns) > Math.floor(this.selected / this.columns))
            this.select(last);
        return true;
    }

    activateSelected() {
        this.onActivate(this.cards[this.selected].window);
    }
};
