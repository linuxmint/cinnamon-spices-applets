const Gio = imports.gi.Gio;
const GLib = imports.gi.GLib;
const Clutter = imports.gi.Clutter;
const St = imports.gi.St;
const Atk = imports.gi.Atk;
const Meta = imports.gi.Meta;
const Main = imports.ui.main;
const Util = imports.misc.util;
const {SignalManager} = imports.misc.signalManager;
const {EllipsizeMode} = imports.gi.Pango;
const {DragMotionResult, makeDraggable} = imports.ui.dnd;
const Extension = imports.ui.extension;

function _require(relPath) {
    if (Extension.getCurrentExtension) {
        var Me = Extension.getCurrentExtension();
        return Me.imports[relPath];
    } else {
        return require(relPath);
    }
}

const {
    _,
    wordWrap,
    getThumbnail_gicon,
    showTooltip,
    hideTooltipIfVisible,
    scrollToButton
} = _require('./utils');
const ApplicationsViewMode = Object.freeze({LIST: 0, GRID: 1});
const DescriptionPlacement = Object.freeze({TOOLTIP: 0, UNDER: 1, NONE: 2});

class AppButton {
    constructor(applet, app) {
        this.applet = applet;
        this.app = app;
        const isListView = this.applet.settings.applicationsViewMode === ApplicationsViewMode.LIST;
        this.signals = new SignalManager(null);

        //----------ICON---------------------------------------------
        if (this.app.icon) { // isSearchResult(excl. emoji), isClearRecentsButton, isBackButton
            this.icon = this.app.icon;
        } else if (this.app.icon_filename) { // some of isSearchResult
            const gicon = new Gio.FileIcon({file: Gio.file_new_for_path(this.app.icon_filename)});
            this.icon = new St.Icon({gicon: gicon, icon_size: this.applet.getAppIconSize()});
        } else if (this.app.gicon) { // isRecentFile, isFavoriteFile,
                                     // isFolderviewFile/Directory, some of isSearchResult
            let gicon = this.app.gicon;
            this.icon = new St.Icon({gicon: gicon, icon_size: this.applet.getAppIconSize()});
            if (!this.app.isSearchResult) {
                getThumbnail_gicon(this.app.uri, this.app.mimeType, (thumbnailGicon) => {
                    if (thumbnailGicon && this.icon) {
                        this.icon.gicon = thumbnailGicon;
            }
                });
            }
        } else if (this.app.emoji) {//emoji search result
            this.icon = new St.Label({ style: 'color: white; font-size: ' +
                                            (Math.round(this.applet.getAppIconSize() * 0.85)) + 'px;'});
            this.icon.get_clutter_text().set_text(this.app.emoji);
        } else if (this.app.isApplication) {//isApplication
            this.icon = this.applet.getAppIcon(this.app, this.applet.getAppIconSize());
        } else if (this.app.iconFactory) {//isPlace
            this.icon = this.app.iconFactory(this.applet.getAppIconSize());
            if (!this.icon) {
                this.icon = new St.Icon({icon_name: 'folder', icon_size: this.applet.getAppIconSize()});
            }
        }
        if (!this.icon) {
            this.icon = new St.Icon({icon_name: 'dialog-error', icon_size: this.applet.getAppIconSize()});
        }

        //--------Label------------------------------------
        this.label = new St.Label({ style_class: 'menu-application-button-label' });
        if (this.app.isClearRecentsButton) {
            this.label.style = 'font-weight: bold;';
        }
        //set label text
        let name = this.app.name.replace(/&/g, '&amp;').replace(/</g, '&lt;');
        let description = this.app.description ?
                            this.app.description.replace(/&/g, '&amp;').replace(/</g, '&lt;') : '';
        let markup = '<span>' + name + '</span>';
        if (this.applet.settings.descriptionPlacement === DescriptionPlacement.UNDER && description) {
            markup += '\n<span size="small">' + description + '</span>';
        }
        const clutterText = this.label.get_clutter_text();
        clutterText.set_markup(markup);
        clutterText.ellipsize = EllipsizeMode.END;

        //-------------actor---------------------
        this.actor = new St.BoxLayout({
            vertical: !isListView,
            reactive: true,
            accessible_role: Atk.Role.MENU_ITEM
        });

        if (!isListView) {
            this.setGridButtonWidth();
        }

        if (this.icon && this.applet.getAppIconSize() > 0) {
            this.actor.add(this.icon, {
                x_fill: false,
                y_fill: false,
                x_align: St.Align.MIDDLE,
                y_align: St.Align.MIDDLE
            });
        }
        this.actor.add(this.label, {
            x_fill: false,
            y_fill: false,
            x_align: isListView ? St.Align.START : St.Align.MIDDLE,
            y_align: St.Align.MIDDLE
        });

        this._setNewAppHighlightClass();

        //----------dnd--------------

        if (this.app.isApplication) {
            //make apps drag targets (they only act as drag targets when currentCategory is favorite_apps)
            this.actor._delegate = {
                handleDragOver: (source) => {
                    if (source.isDraggableApp && source.id !== this.app.id &&
                                                    this.applet.currentCategory === 'favorite_apps') {
                        this._resetAllAppsOpacity();
                        this.actor.set_opacity(40);
                        return DragMotionResult.MOVE_DROP;
                    }
                    return DragMotionResult.NO_DROP; },
                handleDragOut: () => {  this.actor.set_opacity(255); },
                acceptDrop: (source) => {
                    if (source.isDraggableApp && source.id !== this.app.id &&
                                                    this.applet.currentCategory === 'favorite_apps') {
                        this.actor.set_opacity(255);
                        this.applet.addFavoriteAppToPos(source.id, this.app.id);
                        return true;
                    } else {
                        this.actor.set_opacity(255);
                        return DragMotionResult.NO_DROP;
                    } }
            };

            // make apps draggable.
            Object.assign(this.actor._delegate, {
                getDragActorSource: () => this.actor,
                _getDragActor: () => new Clutter.Clone({source: this.actor}),
                getDragActor: () => new Clutter.Clone({source: this.icon}),
                id: this.app.id,
                get_app_id: () => this.app.id, // used when eg. dragging to panel launcher
                isDraggableApp: true
            });

            this.draggable = makeDraggable(this.actor);
            this.signals.connect(this.draggable, 'drag-begin', () => hideTooltipIfVisible());
            this.signals.connect(this.draggable, 'drag-end', () => this._resetAllAppsOpacity());
        }

        //make files and folders draggable
        if (this.app.isFolderviewFile || this.app.isDirectory || this.app.isRecentFile ) {
            this.actor._delegate = {
                handleDragOver: (source) => { return DragMotionResult.NO_DROP; },
                handleDragOut: () => {},
                acceptDrop: (source) => { return DragMotionResult.NO_DROP; },
                getDragActorSource: () => this.actor,
                _getDragActor: () => new Clutter.Clone({source: this.actor}),
                getDragActor: () => new Clutter.Clone({source: this.icon}),
                id: this.app.id,
                get_app_id: () => this.app.id, //used when eg. dragging to panel launcher
                isDraggableFile: true,
                uri: this.app.uri
            };

            this.draggable = makeDraggable(this.actor);
            this.signals.connect(this.draggable, 'drag-begin', () => hideTooltipIfVisible());
        }

        this.signals.connect(this.actor, 'button-release-event', this._handleButtonRelease.bind(this));
        this.signals.connect(this.actor, 'enter-event', this.handleEnter.bind(this));
        this.signals.connect(this.actor, 'leave-event', this.handleLeave.bind(this));
    }

    _setButtonStyleNormal() {
        this.has_focus = false;
        this.actor.set_style_class_name('menu-application-button');
        if (this.applet.settings.useTileStyle) this._addTileStyle();
    }

    _setButtonStyleSelected() {
        this.has_focus = true;
        this.actor.set_style_class_name('menu-application-button-selected');

        if (this.applet.settings.useTileStyle) this._addTileStyle();
    }

    _addTileStyle() {
        const toRgbaString = (col) => {
            const decPlaces2 = (n) => Math.round(n * 100) / 100;
            return `rgba(${col.red},${col.green},${col.blue},${decPlaces2(col.alpha / 255)})`;
        };

        const isColorLight = (col) => (col.red + col.green + col.blue) > 381;

        const lightenOrDarkenColor = (col) => { //lighten a dark color or darken a light color
            const amt = isColorLight(col) ? -15 : 15;
            col.red += amt;
            col.green += amt;
            col.blue += amt;
            return col;
        };

        //const opaqueify = (col) => { //make color 1/3 more opaque
        //            col.alpha = Math.floor((col.alpha + col.alpha + 255) / 3);
        //            return col; };
        const bgColor = this.applet.menu.actor.get_theme_node().get_background_color();
        if (bgColor.to_string().startsWith('#00000000')) { //bg color unknown
            const fgColor = this.applet.menu.actor.get_theme_node().get_foreground_color();
            if (isColorLight(fgColor)) {
                Object.assign(bgColor, {red: 30, green: 30, blue: 30, alpha: 200});
            } else {
                Object.assign(bgColor, {red: 250, green: 250, blue: 250, alpha: 200});
            }
        }

        let tileStyle = `border: 2px; border-color: ${toRgbaString(bgColor)}; `;
        if (!this.has_focus) {
            tileStyle += `background-color: ${toRgbaString(lightenOrDarkenColor(bgColor))}; `;
        }
        this.actor.set_style(tileStyle);
    }

    _setNewAppHighlightClass() {
        if (this.app.newAppShouldHighlight) {
            if (!this.actor.has_style_pseudo_class('highlighted')) {
                this.actor.add_style_pseudo_class('highlighted'); //'font-weight: bold;';
            }
        } else {
            if (this.actor.has_style_pseudo_class('highlighted')) {
                this.actor.remove_style_pseudo_class('highlighted');
            }
        }
    }

    setGridButtonWidth() {
        this.actor.width = this.applet.display.appsView.getGridValues().columnWidth;
    }

    handleEnter(actor, event) {
        if (this.applet.display.contextMenu.isOpen ) {
            return Clutter.EVENT_PROPAGATE;
        }

        if (event) {//mouse
            this.applet.display.clearFocusedActors();
        } else { // Keyboard navigation
            scrollToButton(this, this.applet.settings.enableAnimation);
        }
        this._setButtonStyleSelected();

        //------show tooltip
        if (this.applet.settings.descriptionPlacement != DescriptionPlacement.TOOLTIP) {
            return Clutter.EVENT_STOP;
        }

        let tooltipMarkup = '<span>' + wordWrap(this.app.name) + '</span>';
        if (this.app.description) {
            tooltipMarkup += '\n<span size="small">' + wordWrap(this.app.description) + '</span>';
        }
        tooltipMarkup = tooltipMarkup.replace(/&/g, '&amp;');

        let [x, y] = this.actor.get_transformed_position();
        let {width, height} = this.actor;
        let center_x = false; //should tooltip x pos. be centered on x
        if (this.applet.settings.applicationsViewMode === ApplicationsViewMode.LIST) {
            x += 175 * global.ui_scale;
            y += height + 8 * global.ui_scale;
        } else { // grid view
            x += Math.floor(width / 2);
            y += height + 8 * global.ui_scale;
            center_x = true;
        }
        showTooltip(this.actor, x, y, center_x, tooltipMarkup);
        return Clutter.EVENT_STOP;
    }

    handleLeave(actor, event) {
        if (this.applet.display.contextMenu.isOpen) {
            return false;
        }
        this._setButtonStyleNormal();
        hideTooltipIfVisible();
    }

    _handleButtonRelease(actor, event) {
        const button = event.get_button();
        if (button === Clutter.BUTTON_PRIMARY) {
            if (this.applet.display.contextMenu.isOpen) {
                this.applet.display.contextMenu.close();
                this.applet.display.clearFocusedActors();
                this.handleEnter();
            } else {
                this.activate(event);
            }
            return Clutter.EVENT_STOP;
        } else if (button === Clutter.BUTTON_SECONDARY) {
            if (this.applet.display.contextMenu.isOpen) {
                this.applet.display.contextMenu.close();
                this.applet.display.clearFocusedActors();
                this.handleEnter();
                return Clutter.EVENT_STOP;
            } else {
                if (this.app.isApplication || this.app.isFolderviewFile ||
                    this.app.isDirectory || this.app.isFavoriteFile ||
                    this.app.emoji || this.app.isRecentFile){
                    this.openContextMenu(event);
                }
                return Clutter.EVENT_STOP;
            }
        }
        return Clutter.EVENT_PROPAGATE;
    }

    activate() {
        if (this.app.isApplication) {
            if (this.app.newAppShouldHighlight) {
                this.app.newAppShouldHighlight = false;
                this._setNewAppHighlightClass();
                this.applet.display.categoriesView.updateCategoriesShouldHighlight();
            }
            this.applet.recentApps.add(this.app.id);
            this.app.open_new_window(-1);
            this.applet.menu.close();
        } else if ((this.app.isDirectory && !this.app.isPlace) || this.app.isBackButton) {
            this.applet.setActiveCategory(Gio.File.new_for_uri(this.app.uri).get_path());
            // don't menu.close()
        } else if (this.app.isFolderviewFile || this.app.isRecentFile ||
                   this.app.isFavoriteFile || (this.app.isDirectory && this.app.isPlace)) {
            try {
                Gio.app_info_launch_default_for_uri(this.app.uri, global.create_app_launch_context());
                this.applet.menu.close();
            } catch (e) {
                Main.notify(_('Error while opening file:'), e.message);
                // don't menu.close()
            }
        } else if (this.app.isClearRecentsButton) {
            this.applet.recentApps.clear();
            this.applet.recentManagerDefault.purge_items();
            this.applet.setActiveCategory('recents');
            // don't menu.close
        } else if (this.app.isSearchResult && this.app.emoji) {
            this.applet.menu.close();
            Meta.later_add(Meta.LaterType.IDLE,
                () => {
                    const clipboard = St.Clipboard.get_default();
                    clipboard.set_text(St.ClipboardType.CLIPBOARD, this.app.emoji);

                    // Simulate "ctrl+v".
                    const seat = Clutter.get_default_backend().get_default_seat();
                    const virtualDevice = seat.create_virtual_device(Clutter.InputDeviceType.KEYBOARD_DEVICE);
                    const time_us = GLib.get_monotonic_time();
                    virtualDevice.notify_keyval(time_us, Clutter.KEY_Control_L, Clutter.KeyState.PRESSED);
                    virtualDevice.notify_keyval(time_us, Clutter.KEY_v, Clutter.KeyState.PRESSED);
                    virtualDevice.notify_keyval(time_us, Clutter.KEY_v, Clutter.KeyState.RELEASED);
                    virtualDevice.notify_keyval(time_us, Clutter.KEY_Control_L, Clutter.KeyState.RELEASED);
                }
            );
        } else if (this.app.isSearchResult || this.app.isPlace) {
            this.app.activate(this.app);
            this.applet.menu.close();
        }
    }

    activateAsRoot() {
        if (this.app.isApplication) {
            if (this.app.newAppShouldHighlight) {
                this.app.newAppShouldHighlight = false;
                this._setNewAppHighlightClass();
                this.applet.display.categoriesView.updateCategoriesShouldHighlight();
            }
            this.applet.recentApps.add(this.app.id);
            Util.spawn([this.applet.metadata.path + '/rar.sh', this.app.get_app_info().get_executable()]);
            this.applet.menu.close();
        }
    }

    openContextMenu(e) {
        this._setButtonStyleSelected();
        hideTooltipIfVisible();
        this.applet.display.contextMenu.openAppContextMenu(this.app, e, this.actor);
    }

    _resetAllAppsOpacity() {
        this.applet.display.appsView.getActiveContainer().get_children().forEach(
                                                                child => child.set_opacity(255));
    }

    destroy() {
        this.signals.disconnectAllSignals();
        hideTooltipIfVisible();

        this.label.destroy();
        if (this.icon) {
            this.icon.destroy();
        }
        this.actor.destroy();
    }
}

class Subheading {
    constructor(applet, subheadingText, clickAction) {
        this.applet = applet;
        this.subheadingText = subheadingText;
        this.clickAction = clickAction;
        this.signals = new SignalManager(null);
        this.subheading = new St.Label({
            text: subheadingText,
            x_expand: true,
            reactive: true,
            accessible_role: Atk.Role.HEADING
        });
        const subheadingStyleClass =
                clickAction?'menu-applications-subheading-clickable':'menu-applications-subheading';
        this.subheadingBox = new St.BoxLayout({ style_class: subheadingStyleClass, reactive: true });
        this.subheadingBox.add(this.subheading, {});

        if (this.clickAction) {
            this.signals.connect(this.subheading, 'button-press-event', (...args) =>
                                                                this._handleButtonPress(...args));
        }
        this.signals.connect(this.subheadingBox, 'enter-event', this.handleEnter.bind(this));
        this.signals.connect(this.subheadingBox, 'leave-event', this.handleLeave.bind(this));
    }

    _handleButtonPress(actor, e) {
        const button = e.get_button();
        if (button === Clutter.BUTTON_PRIMARY) {
            if (this.applet.display.contextMenu.isOpen) {
                this.applet.display.contextMenu.close();
                return Clutter.EVENT_STOP;
            }
            if (this.clickAction) {
                this.clickAction();
            }
            return Clutter.EVENT_STOP;
        }
        return Clutter.EVENT_PROPAGATE;
    }

    handleEnter(actor, event) {
        if (this.applet.display.contextMenu.isOpen || !this.clickAction) {
            return Clutter.EVENT_PROPAGATE;
        }

        if (event) {//mouse
            this.applet.display.clearFocusedActors();
        }

        this.subheadingBox.add_style_pseudo_class('hover');

        return Clutter.EVENT_STOP;
    }

    handleLeave(actor, event) {
        if (this.applet.display.contextMenu.isOpen || !this.clickAction) {
            return Clutter.EVENT_PROPAGATE;
        }
        if (this.subheadingBox.has_style_pseudo_class('hover')) {
            this.subheadingBox.remove_style_pseudo_class('hover');
        }
        hideTooltipIfVisible();

        return Clutter.EVENT_STOP;
    }


    destroy(){
        this.signals.disconnectAllSignals();
        this.subheading.destroy();
        this.subheadingBox.destroy();
    }
}

/* Creates and populates the main applications view. Method populate_add() takes an array of app
 * objects and creates AppButton objs with .app as a property. These AppButton objs are then stored
 * in this.buttonStore[] array for later reuse otherwise new AppButton's would need to be created
 * each time a category is clicked on. Only the .actor property of the AppButton is used to populate
 * the actual GridLayout*/
var AppsView = class AppsView {
    constructor(applet) {
        this.applet = applet;
        this.buttonStore = [];
        this.appsViewSignals = new SignalManager(null);

        this.applicationsListBox = new St.BoxLayout({ vertical: true });
        this.applicationsGridBox = new St.Bin({
            style_class: 'menu-applications-grid-box',
            x_fill: true,
            y_fill: true
        });
        this.applicationsGridLayout = new Clutter.Actor({ layout_manager: new Clutter.GridLayout() });
        this.applicationsGridBox.set_child(this.applicationsGridLayout);
        this.headerText = new St.Label({ style_class: 'menu-applications-header-text' });
        this.applicationsBoxWrapper = new St.BoxLayout({
            style_class: 'menu-applications-inner-box',
            vertical: true
        });

        this.applicationsBoxWrapper.add(this.headerText, { x_fill: false, x_align: St.Align.MIDDLE });
        this.applicationsBoxWrapper.add(this.applicationsGridBox, {});
        this.applicationsBoxWrapper.add(this.applicationsListBox, {});
        // Add additional box with 0 padding as a workaround to bug github.com/linuxmint/cinnamon/issues/11760
        this.bugfixBox = new St.BoxLayout({ style: 'padding: 0px; margin: 0px; spacing: 0px;' });
        this.bugfixBox.add_actor(this.applicationsBoxWrapper);
        this.applicationsScrollBox = new St.ScrollView(
                                            { style_class: 'vfade menu-applications-scrollbox' });
        const vscrollApplications = this.applicationsScrollBox.get_vscroll_bar();
        this.appsViewSignals.connect(vscrollApplications, 'scroll-start',
                                                () => { this.applet.menu.passEvents = true; });
        this.appsViewSignals.connect(vscrollApplications, 'scroll-stop',
                                                () => { this.applet.menu.passEvents = false; });
        this.applicationsScrollBox.add_actor(this.bugfixBox);
        this.applicationsScrollBox.set_policy(St.PolicyType.NEVER, St.PolicyType.AUTOMATIC);
        this.applicationsScrollBox.set_clip_to_allocation(true);
        this.applicationsScrollBox.set_auto_scrolling(this.applet.settings.enableAutoScroll);
        this.applicationsScrollBox.set_mouse_scrolling(true);
        this.appsViewSignals.connect(this.applicationsScrollBox, 'button-release-event',
            (actor, event) => {
                if (event.get_button() === Clutter.BUTTON_SECONDARY  &&
                            !this.applet.display.contextMenu.isOpen &&
                            (this.applet.currentCategory === 'all' ||
                            this.applet.currentCategory.startsWith('/'))) {
                    hideTooltipIfVisible();
                    this.applet.display.contextMenu.openAppsViewContextMenu(event);
                    return Clutter.EVENT_STOP;
                }
                return Clutter.EVENT_PROPAGATE;
            }
        );
    }

    populate(appList, headerText = null) {
        //too many actors in applicationsGridBox causes display errors, don't know why. Plus, it takes a long time
        if (appList.length > 1000) {
            appList.length = 1000; //truncate array
            headerText = _('Too many entries - showing first 1000 entries only');
        }
        this.populate_init(headerText);
        this.populate_add(appList, null);
        this.populate_finish();
    }

    populate_init(headerText = null) {
        this.applicationsListBox.hide();//hide while populating for performance.
        //this.applicationsGridBox.hide();//gridBox is slower when hidden!
        this.clearAppsView();
        this.applicationsScrollBox.vscroll.adjustment.set_value(0);//scroll to top

        if (headerText) {
            this.headerText.set_text(headerText);
            this.headerText.show();
        } else {
            this.headerText.hide();
        }

        this.column = 0;
        this.rownum = 0;

        this.subheadings = [];
    }

    populate_add(appList, subheadingText = null, subheadingClickAction = null) {
        const gridLayout = this.applicationsGridLayout.layout_manager;

        if (subheadingText) {
            if (this.column !== 0) {
                this.column = 0;
                this.rownum++;
            }

            const subheading = new Subheading(this.applet, subheadingText, subheadingClickAction);
            if (this.applet.settings.applicationsViewMode === ApplicationsViewMode.LIST) {
                this.applicationsListBox.add(subheading.subheadingBox);
            } else {
                gridLayout.attach(
                    subheading.subheadingBox,
                    this.column,
                    this.rownum,
                    this.getGridValues().columns,
                    1
                );
                this.rownum++;
            }

            subheading.subheadingBox.show();
            this.subheadings.push(subheading);
        }

        appList.forEach(app => {
            let appButton = this.buttonStore.find(button => button.app === app);

            if (!appButton) {
                appButton = new AppButton(this.applet, app);
                this.buttonStore.push(appButton);
            }
            if (this.applet.settings.applicationsViewMode === ApplicationsViewMode.LIST) {
                this.applicationsListBox.add_actor(appButton.actor);
            } else {
                appButton.setGridButtonWidth();// In case menu has been resized.
                gridLayout.attach(appButton.actor, this.column, this.rownum, 1, 1);
                appButton.actor.layout_column = this.column;//used for key navigation
                this.column++;

                if (this.column > this.getGridValues().columns - 1) {
                    this.column = 0;
                    this.rownum++;
                }
            }

            appButton._setButtonStyleNormal();
        });
    }

    populate_finish() {
        if (this.applet.settings.applicationsViewMode === ApplicationsViewMode.LIST) {
            this.applicationsListBox.show();
        } else {
            this.applicationsGridBox.show();
        }

        this.currentGridViewColumnCount = this.getGridValues().columns;
    }

    focusFirstItem() {
        const buttons = this.getActiveButtons();
        if (buttons[0] && !buttons[0].has_focus) {
            this.applet.display.clearFocusedActors();
            buttons[0].handleEnter();
        }
    }

    resizeGrid() {
        this.applicationsGridBox.hide();//for performance

        const newcolumnCount = this.getGridValues().columns;
        if (this.currentGridViewColumnCount === newcolumnCount) {
            //Number of columns are the same so just adjust button widths only.
            this.applicationsGridLayout.get_children().forEach(actor => {
                if (actor.has_style_class_name('menu-application-button') ||
                        actor.has_style_class_name('menu-application-button-selected')) {
                    actor.width = this.getGridValues().columnWidth;
                }
            });
        } else {//Rearrange buttons to fit new number of columns.
            this.applicationsGridBox.hide();//
            const buttons = this.applicationsGridLayout.get_children();
            this.applicationsGridLayout.remove_all_children();
            let column = 0;
            let rownum = 0;
            const gridLayout = this.applicationsGridLayout.layout_manager;
            const newColumnWidth = this.getGridValues().columnWidth;
            buttons.forEach(actor => {
                if (actor.has_style_class_name('menu-application-button') ||
                    actor.has_style_class_name('menu-application-button-selected')) {
                    actor.width = newColumnWidth;
                    gridLayout.attach(actor, column, rownum, 1, 1);
                    actor.layout_column = column;//used for key navigation
                    column++;
                    if (column > newcolumnCount - 1) {
                        column = 0;
                        rownum++;
                    }
                } else { //subheading label
                    if (column !== 0) {
                        column = 0;
                        rownum++;
                    }
                    gridLayout.attach(actor, column, rownum, newcolumnCount, 1);
                    rownum++;
                }
            });
            this.applicationsGridBox.show();
        }

        this.applicationsGridBox.show();
        this.currentGridViewColumnCount = newcolumnCount;
    }

    getGridValues() {
        const gridBoxUsableWidth = this.applet.display.currentGridBoxUsableWidth;
        const minColumnWidth = Math.max(140, this.applet.settings.appsGridIconSize * 1.2);
        const columns = Math.floor(gridBoxUsableWidth / (minColumnWidth * global.ui_scale));
        const columnWidth = Math.floor(gridBoxUsableWidth / columns);

        return {columnWidth: columnWidth, columns: columns};
    }

    getActiveButtons() {
        const activeButtons = [];
        this.getActiveContainer().get_children().forEach(child => {
            const foundButton = this.buttonStore.find(button => button.actor === child);
            if (foundButton) {
                activeButtons.push(foundButton);
            }
        });
        return activeButtons;
    }

    clearAppsView() {
        this.leaveAppsViewFocusedActor();

        //destroy subheading labels
        if(this.subheadings){
            this.subheadings.forEach(subheading => subheading.destroy());
        }
        this.subheadings = [];

        this.getActiveContainer().remove_all_children();
    }

    leaveAppsViewFocusedActor() {
        this.getActiveButtons().forEach(button => { if (button.has_focus) button.handleLeave(); });
    }

    getActiveContainer() {
        return this.applet.settings.applicationsViewMode === ApplicationsViewMode.LIST ?
                                        this.applicationsListBox : this.applicationsGridLayout;
    }

    buttonStoreCleanup() {
        //delete all buttons which won't be reused
        const buttonStore = this.buttonStore.filter(button => {
            if (button.app.deleteAfterUse) {
                button.destroy();
                return false;
            } else {
                return true;
            } });
        this.buttonStore = buttonStore;
    }

    destroy() {
        this.appsViewSignals.disconnectAllSignals();
        this.headerText.destroy();
        this.applicationsListBox.destroy();
        this.applicationsGridBox.destroy();
        this.applicationsGridLayout.destroy();
        this.applicationsBoxWrapper.destroy();
        this.applicationsScrollBox.destroy();
        this.buttonStore.forEach(button => { if (button) button.destroy(); });
        this.buttonStore = [];
    }
}

if (!Extension.getCurrentExtension) module.exports = {AppsView};
