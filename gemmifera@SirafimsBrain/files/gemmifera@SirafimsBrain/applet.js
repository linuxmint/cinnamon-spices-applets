// Gemmifera - clipboard history applet for Cinnamon.
// Tracks clipboard changes through Meta.Selection, keeps a persistent
// text and image history, shows it in a left-click popup menu and restores
// a chosen entry. Counts of text and image entries are drawn over the
// panel icon.

const Applet = imports.ui.applet;
const PopupMenu = imports.ui.popupMenu;
const Settings = imports.ui.settings;
const Gettext = imports.gettext;
const Gio = imports.gi.Gio;
const GLib = imports.gi.GLib;
const St = imports.gi.St;
const Clutter = imports.gi.Clutter;
const Pango = imports.gi.Pango;
const Atk = imports.gi.Atk;
const Main = imports.ui.main;
const Tooltips = imports.ui.tooltips;

let _ = function(str) {
    return str;
};

// Loaded in main() from the applet lib directory (imports.searchPath is restored afterwards).
let HistoryStore = null;
let Clipboard = null;

const PREVIEW_HEIGHT = 100;
const PREVIEW_WIDTH = Math.round(PREVIEW_HEIGHT * 16 / 9);
const DEFAULT_THUMBNAIL_HEIGHT = 64;
const DEFAULT_HISTORY_SIZE = 10;
const MAX_HISTORY_SIZE = 100;
const DEFAULT_COUNT_COLOR = "#ffffff";
const DEFAULT_ICON_SIZE = 24;
const MIN_BADGE_FONT_SIZE = 8;

function _clampHistorySize(value) {
    const size = parseInt(value, 10);
    if (!(size > 0)) {
        return DEFAULT_HISTORY_SIZE;
    }
    return Math.min(MAX_HISTORY_SIZE, size);
}

// Short format name shown on image rows instead of a translated word:
// PNG, JPEG, WebP and so on, taken from the stored image MIME type.
function _imageFormatLabel(mime) {
    const base = String(mime || "").split(";")[0].trim().toLowerCase();
    const subtype = base.indexOf("image/") === 0 ? base.slice(6).replace(/^x-/, "") : "";
    if (!subtype) {
        return "IMG";
    }
    if (subtype === "jpeg" || subtype === "jpg") {
        return "JPEG";
    }
    return subtype.toUpperCase();
}

function _cssColor(value, fallback) {
    const color = String(value || "").trim();
    if (/^#[0-9a-fA-F]{6}$/.test(color)) {
        return color;
    }
    if (/^rgba?\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}(\s*,\s*(0|1|0?\.\d+))?\s*\)$/.test(color)) {
        return color;
    }
    return fallback;
}

class GemmiferaApplet extends Applet.IconApplet {
    constructor(metadata, orientation, panel_height, instance_id) {
        super(orientation, panel_height, instance_id);

        this._metadata = metadata;
        this.set_applet_icon_path(GLib.build_filenamev([metadata.path, "icon.png"]));
        this.set_applet_tooltip(_("Clipboard history"));
        this.setAllowedLayout(Applet.AllowedLayout.BOTH);

        this._items = [];
        this._previewOwner = null;
        this._previewToken = 0;
        this._history = null;
        this._historyChangedBound = null;
        this._watcher = null;
        this._destroyed = false;
        this._menuDirty = false;
        this._toggleBusy = false;
        this._lastToggleAt = -1000000;

        this._createBadges();

        this.menu = new Applet.AppletPopupMenu(this, orientation);
        this._menuManager.addMenu(this.menu);
        // Both menus share this applet actor as their source actor and the
        // same PopupMenuManager. While one of them holds the modal grab, the
        // manager's enter-event/key-focus-in handler on the source actor calls
        // _changeMenu() for the other menu. Any pointer motion over the icon
        // (for example the jitter right after a right-click over RDP) then
        // closes the context menu and opens this history menu instead, and
        // both menus compete for the modal grab, which can block Cinnamon.
        // Disconnecting only these two handlers on this applet's own manager
        // removes the hover-switch path without overriding any core method.
        // This workaround can be removed once Cinnamon's PopupMenuManager
        // ignores enter events from a menu that shares the active menu's
        // source actor (upstream linuxmint/cinnamon#14306, PR #14307).
        const manager = this._menuManager;
        if (manager) {
            try {
                const managerSignals = manager._signals;
                if (managerSignals && typeof managerSignals.disconnect === "function") {
                    managerSignals.disconnect("enter-event", this.actor);
                    managerSignals.disconnect("key-focus-in", this.actor);
                } else {
                    global.logError("Gemmifera: menu manager signal store is missing; hover-switching guard inactive");
                }
            } catch (e) {
                global.logError("Gemmifera: could not disconnect menu hover-switching handlers: " + e.message);
            }
        }
        this.menu.connect("open-state-changed", (menu, open) => {
            if (open) {
                // Mutual exclusion with the applet context menu: opening one
                // menu directly does not close the other one in
                // PopupMenuManager, so both could stay open over one grab.
                // The manager's own open-state handler runs before this one
                // (it was connected by addMenu() above), so the opening menu
                // is already active and closing the other one keeps the grab.
                if (this._applet_context_menu && this._applet_context_menu.isOpen) {
                    this._applet_context_menu.close(true);
                }
                if (this._menuDirty) {
                    this._rebuildMenu();
                }
            } else {
                this._hidePreview();
            }
        });
        if (this._applet_context_menu) {
            this._applet_context_menu.connect("open-state-changed", (menu, open) => {
                if (open && this.menu && this.menu.isOpen) {
                    this.menu.close(true);
                }
            });
        }
        this._buildMenuStructure();
        this._createPreview();

        this._settings = new Settings.AppletSettings(this, metadata.uuid, instance_id);
        this._settings.bind("thumbnail-height", "thumbnailHeight", () => this._onThumbnailHeightChanged());
        this._settings.bind("history-size", "historySize", () => this._onHistorySizeChanged());
        this._settings.bind("exclude-secrets", "excludeSecrets", () => this._onExcludeSecretsChanged());
        this._settings.bind("capture-text", "captureText", () => this._onCaptureOptionsChanged());
        this._settings.bind("capture-images", "captureImages", () => this._onCaptureOptionsChanged());
        this._settings.bind("capture-files", "captureFiles", () => this._onCaptureOptionsChanged());
        this._settings.bind("capture-other", "captureOther", () => this._onCaptureOptionsChanged());
        this._settings.bind("memory-only", "memoryOnly", () => this._onMemoryOnlyChanged());
        this._settings.bind("key-toggle", "keyToggle", () => this._bindHotkey());
        this._settings.bind("show-counts", "showCounts", () => this._updateBadges());
        this._settings.bind("count-text-color", "countTextColor", () => this._updateBadges());
        this._settings.bind("count-image-color", "countImageColor", () => this._updateBadges());
        this._settings.bind("decode-unicode-escapes", "decodeUnicodeEscapes", () => this._onDecodeUnicodeEscapesChanged());
        this._settings.connect("changed::clear-history", (settings, key, oldValue, newValue) => this._onClearHistoryRequested(newValue));
        this._bindHotkey();

        // The index is loaded asynchronously; _onHistoryChanged refreshes the
        // badges and marks an open menu dirty when loading finishes. The
        // History store is shared between applet objects in this process.
        this._historyChangedBound = () => this._onHistoryChanged();
        this._history = HistoryStore.acquireHistory(
            this._historySize(), this._historyChangedBound, this.memoryOnly === true,
            (reason) => this._onPinnedEvicted(reason));
        this._updateBadges();

        this._watcher = new Clipboard.ClipboardWatcher(
            (content) => this._onClipboardContent(content),
            {
                excludeSecrets: this.excludeSecrets !== false,
                captureText: this.captureText !== false,
                captureImages: this.captureImages !== false,
                captureFiles: this.captureFiles !== false,
                captureOther: this.captureOther === true,
            });
        if (!this._watcher.start()) {
            global.logError("Gemmifera: clipboard monitoring is not available in this session");
        } else {
            global.log("Gemmifera: clipboard monitoring started through Meta.Selection");
        }
    }

    _buildMenuStructure() {
        // No fixed max-height is set here: PopupMenu.setMaxHeight() bounds
        // the menu actor from the monitor and panel height, and the scroll
        // view fills the remaining menu height (y_expand/y_fill) only when
        // the rows exceed it.
        this._scrollBox = new St.ScrollView({
            x_fill: true,
            y_fill: true,
            y_expand: true,
            y_align: St.Align.START,
            style_class: "vfade",
        });
        this._scrollBox.set_auto_scrolling(true);
        this._scrollBox.set_policy(St.PolicyType.NEVER, St.PolicyType.AUTOMATIC);
        this._itemsBox = new St.BoxLayout({ vertical: true });
        this._scrollBox.add_actor(this._itemsBox);
        this.menu.addActor(this._scrollBox);
    }

    _createBadges() {
        // The icon keeps its normal St.Icon size. Two labels are layered over
        // the square icon with a fixed layout: text count top-left, image
        // count top-right. The labels are not reactive, so clicks still open
        // the applet menu.
        const iconSize = this._iconSizeForBadges();
        this._iconStack = new St.Widget({
            layout_manager: new Clutter.FixedLayout(),
        });
        this._iconStack.set_size(iconSize, iconSize);
        this._textCountLabel = new St.Label({ text: "", reactive: false });
        this._imageCountLabel = new St.Label({ text: "", reactive: false });
        this._textCountLabel.set_position(0, 0);
        this._imageCountLabel.set_position(0, 0);
        this._iconWrap = new St.Bin({
            x_align: St.Align.MIDDLE,
            y_align: St.Align.MIDDLE,
        });
        this._iconWrap.set_fill(false, false);
        this._applet_icon_box.set_child(this._iconWrap);
        this._iconWrap.set_child(this._iconStack);
        this._applet_icon.set_position(0, 0);
        this._iconStack.add_child(this._applet_icon);
        this._iconStack.add_child(this._textCountLabel);
        this._iconStack.add_child(this._imageCountLabel);
        this._textCountLabel.hide();
        this._imageCountLabel.hide();
    }

    _iconSizeForBadges() {
        const size = this._applet_icon && this._applet_icon.get_icon_size ?
            this._applet_icon.get_icon_size() : 0;
        return size > 0 ? size : DEFAULT_ICON_SIZE;
    }

    _createPreview() {
        // Theme classes menu/popup-menu-content provide the active theme
        // background, text colour, border and shadow. The compact geometry
        // (padding/min-width/border-radius) is in stylesheet.css.
        this._preview = new St.Bin({
            style_class: "menu popup-menu-content gemmifera-preview",
            reactive: false,
            visible: false,
        });
        this._previewImage = new St.Bin({
            width: PREVIEW_WIDTH,
            height: PREVIEW_HEIGHT,
            x_align: St.Align.MIDDLE,
            y_align: St.Align.MIDDLE,
        });
        this._preview.set_child(this._previewImage);
        Main.uiGroup.add_actor(this._preview);
        this._preview.hide();
    }

    _thumbnailHeight() {
        const height = parseInt(this.thumbnailHeight, 10);
        return height > 0 ? height : DEFAULT_THUMBNAIL_HEIGHT;
    }

    _historySize() {
        return _clampHistorySize(this.historySize);
    }

    _onThumbnailHeightChanged() {
        this._markMenuDirty();
    }

    // Any change that affects the menu while it is open only marks it dirty;
    // the menu is rebuilt on its next open, never under the pointer.
    _markMenuDirty() {
        if (this.menu && this.menu.isOpen) {
            this._menuDirty = true;
        }
    }

    _onHistorySizeChanged() {
        if (this._history) {
            this._history.setLimit(this._historySize());
        }
    }

    _onExcludeSecretsChanged() {
        if (this._watcher) {
            this._watcher.setExcludeSecrets(this.excludeSecrets !== false);
        }
    }

    // Showing and restoring decoded escapes is decided when the menu is
    // built and when an entry is restored, so a change only needs the next
    // menu open to rebuild rows. Stored entries are never modified.
    _onDecodeUnicodeEscapesChanged() {
        this._hidePreview();
        this._markMenuDirty();
    }

    _onCaptureOptionsChanged() {
        if (this._watcher) {
            this._watcher.setCaptureOptions({
                captureText: this.captureText !== false,
                captureImages: this.captureImages !== false,
                captureFiles: this.captureFiles !== false,
                captureOther: this.captureOther === true,
            });
        }
    }

    _onMemoryOnlyChanged() {
        if (this._history) {
            const memoryOnly = this.memoryOnly === true;
            if (this._history.setMemoryOnly(memoryOnly)) {
                global.log("Gemmifera: clipboard history is now " +
                    (memoryOnly ? "kept only in memory" : "stored on disk again"));
            }
        }
    }

    _onClearHistoryRequested(value) {
        // The custom settings button writes a positive timestamp. Zero is the
        // schema default and is ignored so "Reset to defaults" keeps history.
        if (!value || !this._history) {
            return;
        }
        this._history.clear();
        global.log("Gemmifera: clipboard history cleared from settings");
    }

    _onHistoryChanged() {
        if (this._destroyed) {
            return;
        }
        this._hidePreview();
        this._updateBadges();
        this._markMenuDirty();
    }

    _badgeStyle(colorValue, fontSize) {
        const color = _cssColor(colorValue, DEFAULT_COUNT_COLOR);
        return "color: " + color + ";" +
            " font-size: " + fontSize + "px;" +
            " font-weight: bold;" +
            " padding: 0px 1px;" +
            " margin: 0px;" +
            " border-radius: 3px;" +
            " background-color: rgba(0, 0, 0, 0.55);";
    }

    _updateBadges() {
        if (this._destroyed || !this._textCountLabel || !this._imageCountLabel) {
            return;
        }
        if (this.showCounts === false) {
            this._textCountLabel.hide();
            this._imageCountLabel.hide();
            return;
        }
        let textCount = 0;
        let imageCount = 0;
        if (this._history) {
            for (const entry of this._history.entries()) {
                if (entry.kind === "image") {
                    imageCount++;
                } else {
                    // Text, files and opaque entries share the top-left
                    // badge; the icon has room for only two counts.
                    textCount++;
                }
            }
        }
        const showText = textCount > 0;
        const showImage = imageCount > 0;
        if (showText) {
            this._textCountLabel.set_text(String(textCount));
            this._textCountLabel.show();
        } else {
            this._textCountLabel.hide();
        }
        if (showImage) {
            this._imageCountLabel.set_text(String(imageCount));
            this._imageCountLabel.show();
        } else {
            this._imageCountLabel.hide();
        }
        if (!showText && !showImage) {
            return;
        }

        // Target half the icon height. When both counts side by side would
        // overlap on the current icon size, shrink until they fit.
        const iconSize = this._iconSizeForBadges();
        let fontSize = Math.max(MIN_BADGE_FONT_SIZE, Math.round(iconSize * 0.5));
        let textWidth = 0;
        let imageWidth = 0;
        for (;;) {
            this._textCountLabel.set_style(this._badgeStyle(this.countTextColor, fontSize));
            this._imageCountLabel.set_style(this._badgeStyle(this.countImageColor, fontSize));
            textWidth = showText ? this._textCountLabel.get_preferred_width(-1)[1] : 0;
            imageWidth = showImage ? this._imageCountLabel.get_preferred_width(-1)[1] : 0;
            if (textWidth + imageWidth <= iconSize || fontSize <= MIN_BADGE_FONT_SIZE) {
                break;
            }
            fontSize--;
        }
        this._textCountLabel.set_position(0, 0);
        this._imageCountLabel.set_position(Math.max(0, iconSize - imageWidth), 0);
    }

    _bindHotkey() {
        if (!Main.keybindingManager) {
            return;
        }
        try {
            Main.keybindingManager.removeXletHotKey(this, "gemmifera-toggle");
            const binding = String(this.keyToggle || "").trim();
            if (binding) {
                Main.keybindingManager.addXletHotKey(this, "gemmifera-toggle", binding, () => this._toggleMenu());
            }
        } catch (e) {
            global.logError("Gemmifera: could not register the hotkey: " + e.message);
        }
    }

    _onPinnedEvicted(reason) {
        if (this._destroyed) {
            return;
        }
        if (reason === "memory") {
            Main.notify(_("Pinned entry removed: memory limit reached"));
        } else {
            Main.notify(_("Pinned entry removed: history is full"));
        }
    }

    _toggleMenu() {
        // Serialize toggles. A left click and a right click landing within
        // a few hundred milliseconds toggle two different Cinnamon menus
        // (this history popup and the applet context menu) in the same
        // event dispatch; both menus compete for the pointer grab held by
        // PopupMenuManager, which can leave Cinnamon hung. The base class
        // closes the context menu before a left click reaches us, but the
        // hotkey path and re-entrant helper calls still race. Ignore
        // re-entrant and too-fast repeat toggles instead. A right click while
        // this menu is open closes it synchronously in _onButtonPressEvent()
        // before the base class opens the context menu. (The hover-switch
        // half of this race is fixed in the constructor.)
        const now = GLib.get_monotonic_time() / 1000;
        if (this._toggleBusy || now - this._lastToggleAt < 250) {
            return;
        }
        this._toggleBusy = true;
        this._lastToggleAt = now;
        try {
            if (this._applet_context_menu && this._applet_context_menu.isOpen) {
                this._applet_context_menu.close(true);
            }
            if (this.menu.isOpen) {
                this.menu.close(true);
            } else {
                // Rebuild while the menu is closed, so items are never
                // replaced under the pointer or an active keyboard grab.
                this._menuDirty = false;
                this._rebuildMenu();
                this.menu.open(true);
            }
        } finally {
            this._toggleBusy = false;
        }
    }

    // A right-click on the panel icon while the history menu is open closes
    // the history menu synchronously (no animation, so the grab is released
    // before the base class runs) and then lets the base class open the
    // standard applet context menu. Without this, both menus could stay open
    // over one pointer grab. Other button events go through unchanged.
    _onButtonPressEvent(actor, event) {
        if (event.get_button() === 3 && this.menu && this.menu.isOpen) {
            this.menu.close(false);
        }
        return super._onButtonPressEvent(actor, event);
    }

    _onClipboardContent(content) {
        if (this._destroyed || !this._history) {
            return;
        }
        if (content.kind === "text") {
            this._history.addText(content.text, content.bytes);
        } else if (content.kind === "image") {
            this._history.addImage(content.mime, content.bytes);
        } else if (content.kind === "files") {
            this._history.addFiles(content.mime, content.uris, content.cut);
        } else if (content.kind === "opaque") {
            this._history.addOpaque(content.mime, content.bytes);
        }
    }

    _rebuildMenu() {
        if (!this._history) {
            return;
        }
        this._menuDirty = false;
        this._hidePreview();
        for (const item of this._items) {
            item.destroy();
        }
        this._items = [];

        // Pinned entries are shown first without changing the stored order;
        // Array.prototype.sort is stable, so the relative order inside both
        // groups stays the same as in the history.
        const entries = this._history.entries().slice()
            .sort((a, b) => (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0));
        if (entries.length === 0) {
            const empty = new PopupMenu.PopupMenuItem(_("Clipboard history is empty"), { reactive: false });
            empty.actor.add_style_class_name("popup-inactive-menu-item");
            this._itemsBox.add_child(empty.actor);
            this._items.push(empty);
            if (this.excludeSecrets !== false) {
                const hint = new PopupMenu.PopupMenuItem(
                    _("Secrets marked by password managers are skipped"), { reactive: false });
                hint.actor.add_style_class_name("popup-inactive-menu-item");
                this._itemsBox.add_child(hint.actor);
                this._items.push(hint);
            }
            return;
        }

        // The menu's own max-height (PopupMenu.setMaxHeight) bounds the
        // list; the scroll view expands into that height and scrolls.
        for (const entry of entries) {
            this._addEntryItem(entry);
        }
    }

    // Icon-only action button. The icon is a bundled symbolic SVG (see
    // icons/), recoloured by St.Icon with the current theme foreground
    // colour; the accessible name and tooltip carry the localized action
    // text. The button handles its own press events, so clicking it does
    // not activate the history row underneath.
    _createActionButton(iconName, label, onClick) {
        const icon = new St.Icon({
            icon_name: iconName,
            icon_type: St.IconType.SYMBOLIC,
            icon_size: 16,
        });
        const button = new St.Button({
            style_class: "gemmifera-action-button",
            child: icon,
            reactive: true,
            can_focus: true,
            track_hover: true,
            accessible_role: Atk.Role.BUTTON,
        });
        button.set_accessible_name(label);
        button._icon = icon;
        button._tooltip = null;
        button._tooltipText = label;
        // Create the tooltip on first hover: each Tooltips.Tooltip creates a
        // Gio.Settings instance, and a full menu can have up to 200 buttons
        // that would otherwise recreate those settings on every rebuild.
        button.connect("notify::hover", () => {
            if (!button._tooltip) {
                button._tooltip = new Tooltips.Tooltip(button, button._tooltipText);
            }
        });
        button.connect("clicked", onClick);
        return button;
    }

    _addEntryItem(entry) {
        const item = new PopupMenu.PopupBaseMenuItem({ focusOnHover: true });
        item._destroyed = false;
        item.connect("destroy", () => {
            item._destroyed = true;
            if (this._previewOwner === item) {
                this._hidePreview();
            }
        });

        // Only image rows have a leading thumbnail slot. Text, files and
        // opaque rows show no leading icon: the row starts with its label,
        // so no meaningless empty or symbolic column appears in the menu.
        // Pinned state is shown by the row tint and the unpin button, with no
        // second pin ornament.
        const boxHeight = this._thumbnailHeight();
        const boxWidth = Math.round(boxHeight * 16 / 9);

        if (entry.kind === "text" || entry.kind === "files" || entry.kind === "opaque") {
            // The preview shows the stored entry; text previews are decoded
            // for display only when the user enabled the opt-in \uXXXX
            // conversion. Stored text stays verbatim.
            const rawPreview = entry.preview || "";
            const preview = entry.kind === "text" && this.decodeUnicodeEscapes === true ?
                Clipboard.decodeUnicodeEscapes(rawPreview) : rawPreview;
            const labelText = entry.kind === "text" ?
                preview :
                (entry.kind === "files" ?
                    _("%d files: %s").format(entry.length || 0, preview) :
                    (preview ? _("%s — %s").format(entry.mime || "", preview) :
                        (entry.mime || "")));
            const label = new St.Label({
                text: labelText,
                x_expand: true,
                y_expand: true,
                y_align: Clutter.ActorAlign.CENTER,
            });
            // A bounded label width keeps the menu compact and prevents a
            // single long URL or paragraph from stretching it across the
            // screen; the full entry is restored on click.
            label.set_style("max-width: 22em;");
            label.clutter_text.ellipsize = Pango.EllipsizeMode.END;
            // span: 1 (not -1): a child with span -1 takes all remaining
            // width, so the action buttons must come after it as the last
            // child with span -1.
            item.addActor(label, { span: 1 });
            item.connect("active-changed", (menuItem, active) => {
                if (!active && this._previewOwner === menuItem) {
                    this._hidePreview();
                }
            });
        } else {
            const iconBin = new St.Bin({
                width: boxWidth,
                x_align: St.Align.MIDDLE,
                y_align: St.Align.MIDDLE,
            });
            iconBin.set_height(boxHeight);
            item.addActor(iconBin, { span: 0 });
            // St CSS has no opacity property, so the secondary dimming
            // (0.75 * 255 = 191) is applied to the actor; the colour stays
            // inherited from the theme.
            const label = new St.Label({
                text: _("%s %d x %d").format(_imageFormatLabel(entry.mime), entry.width, entry.height),
                style_class: "gemmifera-meta",
                y_align: Clutter.ActorAlign.CENTER,
                opacity: 191,
            });
            item.addActor(label, { span: 1 });

            if (entry.previewBytes && entry.previewBytes.length > 0) {
                // Memory-only entry: no preview file exists, draw the
                // stored PNG preview bytes directly.
                const actor = this._thumbActorFromBytes(entry.previewBytes, boxHeight);
                if (actor) {
                    iconBin.set_child(actor);
                }
            } else if (entry.previewPath) {
                item._thumbHandle = St.TextureCache.get_default().load_image_from_file_async(
                    entry.previewPath, boxWidth, boxHeight,
                    (cache, handle, actor) => {
                        if (item._destroyed || handle !== item._thumbHandle) {
                            if (actor) {
                                actor.destroy();
                            }
                            return;
                        }
                        actor.x_align = Clutter.ActorAlign.CENTER;
                        actor.y_align = Clutter.ActorAlign.CENTER;
                        iconBin.set_child(actor);
                    });
            }

            item.connect("active-changed", (menuItem, active) => {
                if (active) {
                    this._showPreview(entry, menuItem);
                } else if (this._previewOwner === menuItem) {
                    this._hidePreview();
                }
            });
        }

        // Per-entry actions. The buttons handle their own press events, so
        // clicking one does not activate (restore) the item underneath. The
        // action box is the last actor with span -1: PopupBaseMenuItem lays
        // children out left to right, and a span -1 child takes all the
        // remaining width, so anything added after it gets no width at all.
        // The action buttons are icon-only symbolic SVGs; their localized
        // names live in the tooltip and accessible name.
        const pinButton = this._createActionButton(
            entry.pinned ? "gemmifera-unpin" : "gemmifera-pin",
            entry.pinned ? _("Unpin") : _("Pin"),
            () => {
                if (!this._history) {
                    return;
                }
                if (!entry.pinned && this._history.pinnedCount() >= this._history.maxPinned()) {
                    Main.notify(_("No free slots left for pinned entries"));
                    return;
                }
                if (this._history.togglePinned(entry)) {
                    const pinned = entry.pinned === true;
                    const label = pinned ? _("Unpin") : _("Pin");
                    pinButton.set_accessible_name(label);
                    pinButton._tooltipText = label;
                    if (pinButton._tooltip) {
                        pinButton._tooltip.set_text(label);
                    }
                    pinButton._icon.set_icon_name(pinned ? "gemmifera-unpin" : "gemmifera-pin");
                    if (pinned) {
                        pinButton.add_style_class_name("gemmifera-action-pinned");
                        item.actor.add_style_class_name("gemmifera-pinned");
                    } else {
                        pinButton.remove_style_class_name("gemmifera-action-pinned");
                        item.actor.remove_style_class_name("gemmifera-pinned");
                    }
                }
            });
        if (entry.pinned) {
            pinButton.add_style_class_name("gemmifera-action-pinned");
        }

        const deleteButton = this._createActionButton(
            "gemmifera-delete",
            _("Delete"),
            () => {
                if (this._history && this._history.removeEntry(entry)) {
                    global.log("Gemmifera: clipboard entry deleted from the history menu");
                }
                // Keep the menu open like the pin button does. Remove the
                // row from the bookkeeping now and destroy its actor from an
                // idle callback (after the button's signal handler returns),
                // so the row no longer takes part in the menu column widths
                // and the menu is not rebuilt under the pointer.
                const index = this._items.indexOf(item);
                if (index !== -1) {
                    this._items.splice(index, 1);
                }
                GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
                    if (!this._destroyed && !item._destroyed) {
                        item.destroy();
                    }
                    return GLib.SOURCE_REMOVE;
                });
                this._markMenuDirty();
            });

        const actions = new St.BoxLayout({ style_class: "gemmifera-actions" });
        actions.add_actor(pinButton);
        actions.add_actor(deleteButton);
        const actionsBin = new St.Bin({ x_align: St.Align.END, child: actions });
        item.addActor(actionsBin, { span: -1, expand: true, align: St.Align.END });

        if (entry.pinned) {
            item.actor.add_style_class_name("gemmifera-pinned");
        }

        item.connect("activate", () => this._restoreEntry(entry));
        this._itemsBox.add_child(item.actor);
        this._items.push(item);
    }

    // Builds an icon actor from PNG preview bytes for memory-only entries,
    // which have no preview file for TextureCache. St.Icon fits the image
    // inside the square icon box without stretching it.
    _thumbActorFromBytes(bytes, size) {
        if (!bytes || bytes.length === 0) {
            return null;
        }
        const icon = new St.Icon({
            gicon: new Gio.BytesIcon({ bytes: GLib.Bytes.new(bytes) }),
            icon_size: size,
        });
        icon.x_align = Clutter.ActorAlign.CENTER;
        icon.y_align = Clutter.ActorAlign.CENTER;
        return icon;
    }

    _showPreview(entry, item) {
        if (!this.menu.isOpen) {
            return;
        }
        this._hidePreview();
        this._previewOwner = item;
        if (entry.previewBytes && entry.previewBytes.length > 0) {
            const actor = this._thumbActorFromBytes(entry.previewBytes, PREVIEW_HEIGHT);
            if (actor) {
                this._previewImage.set_child(actor);
                this._positionPreview(item);
                this._preview.show();
                this._preview.raise_top();
            }
            return;
        }
        if (!entry.previewPath) {
            return;
        }
        const token = ++this._previewToken;
        St.TextureCache.get_default().load_image_from_file_async(
            entry.previewPath, PREVIEW_WIDTH, PREVIEW_HEIGHT,
            (cache, handle, actor) => {
                if (token !== this._previewToken || item._destroyed || this._previewOwner !== item || !this.menu.isOpen) {
                    if (actor) {
                        actor.destroy();
                    }
                    return;
                }
                actor.x_align = Clutter.ActorAlign.CENTER;
                actor.y_align = Clutter.ActorAlign.CENTER;
                this._previewImage.set_child(actor);
                this._positionPreview(item);
                this._preview.show();
                this._preview.raise_top();
            });
    }

    _positionPreview(item) {
        const monitor = Main.layoutManager.findMonitorForActor(item.actor);
        const [itemX, itemY] = item.actor.get_transformed_position();
        const [itemWidth, itemHeight] = item.actor.get_transformed_size();
        const [, , previewWidth, previewHeight] = this._preview.get_preferred_size();

        let x = itemX + itemWidth + 8;
        let y = itemY + (itemHeight - previewHeight) / 2;
        if (x + previewWidth > monitor.x + monitor.width) {
            x = itemX - previewWidth - 8;
        }
        x = Math.max(monitor.x, Math.min(x, monitor.x + monitor.width - previewWidth));
        y = Math.max(monitor.y, Math.min(y, monitor.y + monitor.height - previewHeight));
        this._preview.set_position(Math.round(x), Math.round(y));
    }

    _hidePreview() {
        this._previewToken++;
        this._previewOwner = null;
        if (!this._preview || !this._previewImage) {
            return;
        }
        const child = this._previewImage.get_child();
        if (child) {
            this._previewImage.set_child(null);
            child.destroy();
        }
        this._preview.hide();
    }

    _restoreFailed(error) {
        if (error) {
            global.logError("Gemmifera: could not restore the clipboard entry: " + error.message);
        } else {
            global.logError("Gemmifera: clipboard entry is no longer available to restore");
        }
        Main.notify(_("Could not restore clipboard entry"));
    }

    // Restores a files entry as "copy". file:// URIs are checked
    // asynchronously first: missing files are reported and skipped, and
    // the restore is aborted when none of them exist any more. Non-file
    // URIs (plain links from a uri-list) cannot be checked this way and
    // are kept as they are.
    _restoreFiles(entry, mime, uris) {
        const fileUris = uris.filter((uri) => uri.indexOf("file:") === 0);
        const otherUris = uris.filter((uri) => uri.indexOf("file:") !== 0);
        if (fileUris.length === 0) {
            this._history.promote(entry);
            Clipboard.writeFiles(mime, uris, this._watcher, (error) => {
                if (error) {
                    this._restoreFailed(error);
                }
            });
            return;
        }
        const existing = [];
        let remaining = fileUris.length;
        const finish = () => {
            if (this._destroyed || !this._history || !this._history.contains(entry)) {
                if (!this._destroyed) {
                    this._restoreFailed(null);
                }
                return;
            }
            const missing = fileUris.length - existing.length;
            if (missing > 0) {
                Main.notify(_("%d files are no longer available").format(missing));
            }
            const restored = existing.concat(otherUris);
            if (restored.length === 0) {
                this._restoreFailed(null);
                return;
            }
            this._history.promote(entry);
            Clipboard.writeFiles(mime, restored, this._watcher, (error) => {
                if (error) {
                    this._restoreFailed(error);
                }
            });
        };
        for (const uri of fileUris) {
            try {
                Gio.File.new_for_uri(uri).query_info_async(
                    "standard::type", Gio.FileQueryInfoFlags.NONE, GLib.PRIORITY_DEFAULT_IDLE, null,
                    (file, result) => {
                        try {
                            file.query_info_finish(result);
                            existing.push(uri);
                        } catch (e) {
                            // Missing or unreadable: counted as unavailable.
                        }
                        if (--remaining === 0) {
                            finish();
                        }
                    });
            } catch (e) {
                if (--remaining === 0) {
                    finish();
                }
            }
        }
    }

    _restoreEntry(entry) {
        this.menu.close(true);
        if (!this._history || !entry) {
            return;
        }
        // The entry may have been removed by rotation or a clear while
        // the menu was open (the menu is only marked dirty then). Check
        // again after every async read, before promoting or writing, so
        // a stale menu item cannot resurrect a deleted entry or write
        // bytes of a file that is already gone.
        if (!this._history.contains(entry)) {
            this._restoreFailed(null);
            return;
        }
        if (entry.kind === "text") {
            this._history.readTextBytes(entry, (bytes) => {
                if (this._destroyed || !this._history) {
                    return;
                }
                if (bytes === null || !this._history.contains(entry)) {
                    this._restoreFailed(null);
                    return;
                }
                this._history.promote(entry);
                Clipboard.writeTextBytes(bytes, this._watcher, (error) => {
                    if (error) {
                        this._restoreFailed(error);
                    }
                }, this.decodeUnicodeEscapes === true);
            });
            return;
        }
        if (entry.kind === "files") {
            this._history.readFiles(entry, (result) => {
                if (this._destroyed || !this._history) {
                    return;
                }
                if (!result || !this._history.contains(entry)) {
                    this._restoreFailed(null);
                    return;
                }
                this._restoreFiles(entry, result.mime, result.uris);
            });
            return;
        }
        if (entry.kind === "opaque") {
            this._history.readOpaqueBytes(entry, (error, bytes) => {
                if (this._destroyed || !this._history) {
                    return;
                }
                if (error || !bytes || !this._history.contains(entry)) {
                    this._restoreFailed(error || null);
                    return;
                }
                this._history.promote(entry);
                Clipboard.writeContentBytes(entry.mime, bytes, this._watcher, (writeError) => {
                    if (writeError) {
                        this._restoreFailed(writeError);
                    }
                });
            });
            return;
        }
        this._history.readImageBytes(entry, (error, bytes) => {
            if (this._destroyed || !this._history) {
                return;
            }
            if (error || !bytes || !this._history.contains(entry)) {
                this._restoreFailed(error || null);
                return;
            }
            this._history.promote(entry);
            // Restored images are offered as PNG (stored originals stay
            // verbatim); the helper falls back to the original format.
            Clipboard.writeImageAsPng(entry.mime, bytes, this._watcher, (writeError) => {
                if (writeError) {
                    this._restoreFailed(writeError);
                }
            });
        });
    }

    _resizeIconStack(size) {
        if (!this._iconStack) {
            return;
        }
        const iconSize = size > 0 ? size : this._iconSizeForBadges();
        this._iconStack.set_size(iconSize, iconSize);
        if (this._applet_icon) {
            this._applet_icon.set_position(0, 0);
        }
        this._updateBadges();
    }

    on_panel_height_changed() {
        this._resizeIconStack(0);
    }

    on_panel_icon_size_changed(size) {
        this._resizeIconStack(size);
    }

    on_applet_clicked(event) {
        this._toggleMenu();
    }

    on_applet_removed_from_panel() {
        this._destroyed = true;
        if (this._watcher) {
            this._watcher.stop();
            this._watcher = null;
        }
        if (Main.keybindingManager) {
            try {
                Main.keybindingManager.removeXletHotKey(this, "gemmifera-toggle");
            } catch (e) {
                global.logError("Gemmifera: could not remove the hotkey: " + e.message);
            }
        }
        this._hidePreview();
        if (this._preview) {
            Main.uiGroup.remove_actor(this._preview);
            this._preview.destroy();
            this._preview = null;
            this._previewImage = null;
        }
        if (this._items) {
            for (const item of this._items) {
                if (!item._destroyed) {
                    item.destroy();
                }
            }
            this._items = [];
        }
        if (this.menu) {
            this.menu.destroy();
            this.menu = null;
        }
        // The history stays on disk between Cinnamon sessions. Releasing the
        // shared store starts the last pending index write asynchronously and
        // cancels queued work when the last applet object in the process is
        // gone.
        if (this._history) {
            HistoryStore.releaseHistory(this._history, this._historyChangedBound);
            this._history = null;
            this._historyChangedBound = null;
        }
        this._settings.finalize();
    }
}

// Imports the helper modules from the applet lib directory. The directory
// is added to imports.searchPath only for the two imports and removed again
// immediately, so the global search path of other Cinnamon code is unchanged.
function _loadLib(metadata) {
    const basePath = metadata && metadata.path;
    if (!basePath) {
        global.logError("Gemmifera: applet metadata has no path; cannot load libraries");
        return false;
    }
    const libPath = GLib.build_filenamev([basePath, "lib"]);
    const added = imports.searchPath.indexOf(libPath) === -1;
    if (added) {
        imports.searchPath.unshift(libPath);
    }
    try {
        Clipboard = imports.gemmiferaClipboard;
        HistoryStore = imports.gemmiferaHistory;
    } finally {
        if (added) {
            const index = imports.searchPath.indexOf(libPath);
            if (index !== -1) {
                imports.searchPath.splice(index, 1);
            }
        }
    }
    return !!(Clipboard && HistoryStore);
}

function main(metadata, orientation, panel_height, instance_id) {
    const uuid = metadata.uuid;
    Gettext.bindtextdomain(uuid, GLib.get_home_dir() + "/.local/share/locale");
    _ = function(str) {
        return Gettext.dgettext(uuid, str);
    };

    if (!_loadLib(metadata)) {
        throw new Error("Gemmifera: helper modules are not available");
    }
    return new GemmiferaApplet(metadata, orientation, panel_height, instance_id);
}
