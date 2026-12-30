const Applet = imports.ui.applet;
const PopupMenu = imports.ui.popupMenu;
const Gio = imports.gi.Gio;
const St = imports.gi.St;
const Lang = imports.lang;
const MessageTray = imports.ui.messageTray;
const Main = imports.ui.main;
const Pango = imports.gi.Pango;
const Clutter = imports.gi.Clutter;
const Tooltips = imports.ui.tooltips;
const Settings = imports.ui.settings;
const GLib = imports.gi.GLib;
const Gettext = imports.gettext;
const ByteArray = imports.byteArray;
const UUID = "cheaty@centurix";

Gettext.bindtextdomain(UUID, GLib.get_home_dir() + "/.local/share/locale")

function _(str) {
  return Gettext.dgettext(UUID, str);
}

const APPLET_PATH = global.userdatadir + "/applets/" + UUID;
const REFDOCS = APPLET_PATH + "/refdocs";


function saveChange(sheet, path, name, value, cancellable, done) {
	// Work on a snapshot so a failed write leaves the displayed sheet unchanged.
	let contents = JSON.parse(JSON.stringify(sheet.contents));
	let folder = contents.sections;
	for (let key of path) {
		folder = folder[key];
	}
	if (value === null) {
		delete folder[name];
	} else {
		if (Object.prototype.hasOwnProperty.call(folder, name)) {
			done(_("This folder already contains that name."));
			return;
		}
		// Define an own key even when the name is "__proto__".
		Object.defineProperty(folder, name, { value, enumerable: true });
	}
	let bytes = new GLib.Bytes(ByteArray.fromString(JSON.stringify(contents, null, "\t") + "\n"));
	sheet.file.replace_contents_bytes_async(bytes, sheet.etag, false, Gio.FileCreateFlags.NONE,
		cancellable, (file, result) => {
			try {
				file.replace_contents_finish(result);
			} catch (error) {
				if (!cancellable.is_cancelled()) {
					let conflict = error.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.WRONG_ETAG);
					done(conflict ? _("The sheet changed on disk. Reopen it and try again.")
						: _("Could not save the sheet: %s").format(error.message), conflict);
				}
				return;
			}
			if (!cancellable.is_cancelled()) done(null);
		});
}

class SheetRow extends PopupMenu.PopupSubMenuMenuItem {
	_onButtonReleaseEvent(actor, event) {
		if (event.get_button() === Clutter.BUTTON_SECONDARY) {
			if (this.showActions) this.showActions();
			return Clutter.EVENT_STOP;
		}
		return super._onButtonReleaseEvent(actor, event);
	}
}

function SheetMenuItem()
{
	this._init.apply(this, arguments);
}

SheetMenuItem.prototype = 
{
	__proto__: SheetRow.prototype,

	_init: function(sheet, icon, params)
	{
		// We're changing the order of the PopupSubMenuMenuItem's actors, keep everything except the init
        PopupMenu.PopupBaseMenuItem.prototype._init.call(this);

        this._triangle = null;

        // This check allows PopupSubMenu to be used as a generic scrollable container.
        if (typeof sheet.name === 'string') {
            this.actor.add_style_class_name('popup-submenu-menu-item');
            this.actor.add_style_class_name('cheatsheet');

            let iconFile = Gio.file_new_for_path(icon);
            if (iconFile.query_exists(null)) {
            	let gicon = new Gio.FileIcon({ file: iconFile });
            	this.icon = new St.Icon({
            		gicon: gicon,
            		icon_size: 32,
            		icon_type: St.IconType.FULLCOLOR,
            		style_class: "sheeticon"
            	});
            	this.addActor(this.icon);
            }

            this.label = new St.Label({
            	text: sheet.name,
                y_expand: true,
                y_align: Clutter.ActorAlign.CENTER
            });
            this.addActor(this.label);
            this.actor.label_actor = this.label;

            this._triangleBin = new St.Bin({
            	x_align: St.Align.END
            });
            this.addActor(
            	this._triangleBin, {
            		expand: true,
                    span: -1,
                    align: St.Align.END
                }
            );

            this._triangle = PopupMenu.arrowIcon(St.Side.RIGHT);
            this._triangle.pivot_point = new Clutter.Point({ x: 0.5, y: 0.5 });
            this._triangleBin.child = this._triangle;
        }

        this.menu = new PopupMenu.PopupSubMenu(this.actor, this._triangle);
        this._signals.connect(this.menu, 'open-state-changed', Lang.bind(this, this._subMenuOpenStateChanged));
		this._tooltip = new Tooltips.Tooltip(this.actor, sheet.name + " (" + _("version") + " " + sheet.version + ")\n" + sheet.description + "\n" + _("Author:") + " " + sheet.author + "\n" + _("Email:") + " " + sheet.email + "\n" + _("Repository:") + " " + sheet.repository);
	}
}

function DescriptionMenuItem()
{
	this._init.apply(this, arguments);
}

DescriptionMenuItem.prototype =
{
	__proto__: PopupMenu.PopupBaseMenuItem.prototype,

	_init: function(item, callback, params)
	{
		PopupMenu.PopupBaseMenuItem.prototype._init.call(this, params);

		this.actor.add_style_class_name("sheet-item");

		this.code = item.code;

		let container = new St.BoxLayout({});
		container.set_vertical(true);

		let description_box = new St.BoxLayout({});
		let description = new St.Label({ text: item.description, style_class: 'sheet-item-description' });

		description.get_clutter_text().set_line_wrap(true);
		description.get_clutter_text().set_line_wrap_mode(Pango.WrapMode.WORD_CHAR);

		description.set_width(400);
		description.get_clutter_text().ellipsize = Pango.EllipsizeMode.NONE;

		description_box.add(description);

		container.add_actor(description_box);

		let code_box = new St.BoxLayout({});
		code_box.set_vertical(true);
		let code_label = new St.Label({ text: item.code, style_class: 'sheet-item-code'});
		code_box.add(code_label);

		if (item.alternatives) {
			for (var alternative in item.alternatives) {
				let alt_label = new St.Label({ text: 'Alt: ' + item.alternatives[alternative].code, style_class: 'sheet-item-code-alternative'});
				code_box.add(alt_label);
			}
		}

		container.add_actor(code_box);

		this.addActor(container);

		return this;
	}
};


function Cheaty(metadata, orientation, panelHeight, instanceId) {
	this.instance_id = instanceId;
	this.installDir = Gio.File.new_for_path(metadata.path);
	this.settings = new Settings.AppletSettings(this, metadata.uuid, instanceId);
	this._init(orientation, panelHeight, instanceId);
}

Cheaty.prototype = {
	__proto__: Applet.IconApplet.prototype,

	_init: function(orientation, panelHeight, instanceId) {
		Applet.IconApplet.prototype._init.call(this, orientation, panelHeight, instanceId);
		this.set_applet_icon_path(this.installDir.get_child("icon.png").get_path());
		this.set_applet_tooltip(_("Cheaty: Easy access cheatsheets"));

		this.menuManager = new PopupMenu.PopupMenuManager(this);
		this.menu = new Applet.AppletPopupMenu(this, orientation);
		this.menuManager.addMenu(this.menu);

		this.settingsApiCheck();

		this.cheatsheetFolder = REFDOCS;

		// Fill in our sheets from the folder
		this.cheatsheets = [];

		this.settings.bindProperty(
			Settings.BindingDirection.IN, 
			"cheatsheetFolder",
			"cheatsheetFolder",
			this.onCheatsheetFolderUpdate, 
			null
		);
		this.settings.bind("keyOpen", "keyOpen", this._setKeybinding);
		this._setKeybinding();
		this.settings.bindProperty(
			Settings.BindingDirection.BIDIRECTIONAL,
			"cheatsheets",
			"cheatsheets",
			this.onCheatsheetsUpdate,
			null
		);


		this._msgsrc = new MessageTray.SystemNotificationSource("Cheaty");
		Main.messageTray.add(this._msgsrc);
		this.refresh(true);
	},

	refresh: function(updateSettings=false) {
		this._clearActions();
		if (this._checks) this._checks.cancel();
		this._checks = new Gio.Cancellable();
		this.menu.removeAll();

		let currentDir = sheetDirectory(this.cheatsheetFolder);

		// The development copy also points at the regular installation by default.
		let installs = [this.installDir, Gio.File.new_for_path(APPLET_PATH)];
		let custom = !installs.some(dir => currentDir.equal(dir) || currentDir.has_prefix(dir));

		let enumerator;
		try {
			enumerator = currentDir.enumerate_children("standard::*", Gio.FileQueryInfoFlags.NONE, null);
		} catch (error) {
			Main.notify("Cheaty", error.message);
			return;
		}
		let file;

		let current_sheets = [];
		let tmp_sheets = this.settings.getValue("cheatsheets")
		tmp_sheets.forEach((sheet) => {
			current_sheets.push(sheet.name);
		});

		while ((file = enumerator.next_file(null)) !== null) {
			if (file.get_file_type() === Gio.FileType.DIRECTORY) {
				let sheetName = file.get_name();
				// For this to be a valid cheat sheet it must have a sheet.json file
				try {
					let directory = currentDir.get_child(sheetName);
					let sheet = directory.get_child("sheet.json");
					if (!sheet.query_exists(null)) {
						global.log('No valid sheet.json file found in "' + sheetName + '"');
						continue;
					}

					let [ok, data, etag] = sheet.load_contents(null);
					if (ok) {
						let contents = JSON.parse(ByteArray.toString(data));

						if (!current_sheets.includes(contents.name)) {
							// Detected a new sheet, add it to the settings
							tmp_sheets.push({
								"enabled": true,
								"name": contents.name,
								"description": contents.description,
								"author": contents.author
							})
						} else {
							// Get the enabled state from the settings
							let breaker = false;
							tmp_sheets.forEach((sheet) => {
								if (sheet.name == contents.name && !sheet.enabled) {
									breaker = true;
								}
							})
							if (breaker) {
								continue;
							}
						}

						let iconPath = directory.get_child("icon.svg").get_path();

						let root = new SheetMenuItem(contents, iconPath);
						let editable = custom && !file.get_is_symlink() && etag
							? { file: sheet, contents, etag } : null;
						if (editable) this._checkWritable(editable, currentDir);
						this._populateFolder(root, contents.sections, editable, []);
						this.menu.addMenuItem(root);
					}
				} catch (e) {
					global.log('Exception: ' + e)
				}
			}
		}
		if (updateSettings) {
			this.settings.setValue("cheatsheets", tmp_sheets);
		}
	},

	_checkWritable: function(sheet, directory) {
		// Follow neither a linked sheet file nor a linked collection into bundled data.
		let check = (file, next) => {
			file.query_info_async("standard::is-symlink,access::can-write",
				Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, GLib.PRIORITY_DEFAULT, this._checks,
				(source, result) => {
					let info;
					try {
						info = source.query_info_finish(result);
					} catch (error) {
						return;
					}
					if (!info.get_is_symlink()) next(info);
				});
		};
		check(directory, () => check(sheet.file, info => {
			sheet.writable = info.get_attribute_boolean("access::can-write");
		}));
	},

	_populateFolder: function(folder, children, sheet, path) {
		if (sheet) {
			folder.showActions = () => {
				if (sheet.writable) this._showActions(folder, sheet, path);
			};
		}
		for (let [name, value] of Object.entries(children)) {
			let label = "\t".repeat(path.length + 1) + name;
			let row;

			if (typeof value.code === "string") {
				row = new SheetRow(label);
				if (sheet) {
					row.showActions = () => {
						if (sheet.writable) this._showActions(row, sheet, path.concat(name), true);
					};
				}
				let code = new DescriptionMenuItem(value);
				code.connect("activate", Lang.bind(this, this.copyToClipboard));
				row.menu.addMenuItem(code);
			} else {
				row = new SheetRow(label);
				this._populateFolder(row, value, sheet, path.concat(name));
			}
			folder.menu.addMenuItem(row);
		}
	},

	_clearActions: function() {
		if (!this._actions) return;
		this._actions.close(false);
		this.menu.removeChildMenu(this._actions);
		this._actions.destroy();
		this._actions = null;
	},

	_showActions: function(target, sheet, path, entry = false) {
		this._clearActions();
		let actions = new PopupMenu.PopupMenu(target.actor, St.Side.LEFT);
		this._actions = actions;
		Main.uiGroup.add_actor(actions.actor);
		actions.actor.hide();
		this.menu.addChildMenu(actions);
		let addChoice = (label, isEntry, deleting = false) => {
			let choice = new PopupMenu.PopupMenuItem(label);
			// Normal action activation closes the popup. Keep it open for the form.
			choice.activate = () => {
				for (let item of actions.box.get_children()) item.hide();
				this._showEditor(actions, sheet, path, isEntry, deleting);
			};
			actions.addMenuItem(choice);
		};
		if (!entry) {
			addChoice(_("New folder"), false);
			addChoice(_("New entry"), true);
		}
		if (path.length) addChoice(_("Delete"), entry, true);
		actions.open(false);
	},

	_showEditor: function(actions, sheet, path, isEntry, deleting) {
		let row = new PopupMenu.PopupBaseMenuItem({ reactive: false });
		let form = new St.BoxLayout({ vertical: true });
		row.addActor(form);
		actions.addMenuItem(row);
		let cancellable = new Gio.Cancellable();
		row.actor.connect("destroy", () => cancellable.cancel());

		let addField = label => {
			form.add_child(new St.Label({ text: label, style_class: "cheaty-label" }));
			let field = new St.Entry({ can_focus: true, style_class: "run-dialog-entry cheaty-field" });
			form.add_child(field);
			return field;
		};
		let title, description, code;
		let name = path[path.length - 1];
		if (deleting) {
			let question = isEntry ? _("Delete entry '%s'?")
				: _("Delete folder '%s' and all its subfolders and entries?");
			let prompt = new St.Label({ text: question.format(name), style_class: "cheaty-confirm" });
			prompt.clutter_text.line_wrap = true;
			prompt.clutter_text.line_wrap_mode = Pango.WrapMode.WORD_CHAR;
			prompt.clutter_text.ellipsize = Pango.EllipsizeMode.NONE;
			form.add_child(prompt);
		} else {
			title = addField(isEntry ? _("Title") : _("Folder name"));
			description = isEntry ? addField(_("Description")) : null;
			code = isEntry ? addField(_("Code")) : null;
		}
		let error = new St.Label({ style_class: "cheaty-error", visible: false });
		error.clutter_text.line_wrap = true;
		form.add_child(error);

		let saving = false;
		let apply = () => {
			if (saving) return;
			let value = null;
			if (!deleting) {
				name = title.get_text().trim();
				let details = isEntry ? description.get_text().trim() : "";
				if (!name || (isEntry && (!details || !code.get_text().trim()))) {
					error.text = _("Fill in all fields.");
					error.show();
					return;
				}
				value = isEntry ? { description: details, code: code.get_text() } : {};
			}
			saving = true;
			saveChange(sheet, deleting ? path.slice(0, -1) : path, name, value, cancellable, (message, conflict) => {
				saving = false;
				if (message && !conflict && actions.isOpen) {
					error.text = message;
					error.show();
					return;
				}
				if (message) Main.notify("Cheaty", message);
				actions.close(false);
				if (!message || conflict) this.refresh();
			});
		};
		let buttons = new St.BoxLayout({ style_class: "cheaty-buttons" });
		let cancel = new St.Button({ label: _("Cancel"), style_class: "button", can_focus: true, x_expand: true });
		let submit = new St.Button({ label: deleting ? _("Delete") : _("Create"), style_class: "button", can_focus: true, x_expand: true });
		cancel.connect("clicked", () => {
			if (!saving) actions.close(false);
		});
		submit.connect("clicked", apply);
		buttons.add_child(cancel);
		buttons.add_child(submit);
		form.add_child(buttons);

		if (deleting) {
			cancel.grab_key_focus();
			return;
		}

		if (isEntry) {
			title.clutter_text.connect("activate", () => description.clutter_text.grab_key_focus());
			description.clutter_text.connect("activate", () => code.clutter_text.grab_key_focus());
		}
		(code || title).clutter_text.connect("activate", apply);
		// Wait for the popup to lay out the form after the menu choice is hidden.
		let focusId = title.connect("notify::allocation", () => {
			title.disconnect(focusId);
			if (!actions.isOpen || !title.mapped) return;
			if (isEntry) {
				global.stage.set_key_focus(title);
				return;
			}

			// Let the smaller folder popup finish repositioning under the pointer.
			let pending = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
				pending = 0;
				let focus = global.stage.get_key_focus();
				if (actions.isOpen && title.mapped && (!focus || !buttons.contains(focus)))
					global.stage.set_key_focus(title);
				return GLib.SOURCE_REMOVE;
			});
			title.connect("destroy", () => {
				if (pending) GLib.source_remove(pending);
			});
		});
	},

	_setKeybinding: function () {
		Main.keybindingManager.addHotKey("cheaty-show-" + this.instance_id, this.keyOpen, Lang.bind(this, this._openMenu));
	},

	on_applet_removed_from_panel: function () {
		this._clearActions();
		if (this._checks) this._checks.cancel();
		Main.keybindingManager.removeHotKey("cheaty-show-" + this.instance_id);
	},

	_openMenu: function () {
		this.menu.toggle();
	},

	onCheatsheetFolderUpdate: function() {
		this.refresh(true);
	},

	onCheatsheetsUpdate: function(newValue) {
		this.refresh(false);
	},

	settingsApiCheck: function() {
		const Config = imports.misc.config;
		const SETTINGS_API_MIN_VERSION = 2;
		const CMD_SETTINGS = "cinnamon-settings applets " + UUID;

		let cinnamonVersion = Config.PACKAGE_VERSION.split('.');
		let majorVersion = parseInt(cinnamonVersion[0]);

		if (majorVersion >= SETTINGS_API_MIN_VERSION) {
			return;
		}

		let mi = new Applet.MenuItem(_("Configure..."), Gtk.STOCK_EDIT, Lang.bind(this, function() {
			Util.spawnCommandLine(CMD_SETTINGS)
		}));
		this._applet_context_menu.addMenuItem(mi);
	},

	notification: function(message) {
		let notification = new MessageTray.Notification(this._msgsrc, "Cheaty", message);
		notification.setTransient(true);
		this._msgsrc.notify(notification);
	},

	copyToClipboard: function(text) {
		St.Clipboard.get_default().set_text(St.ClipboardType.CLIPBOARD, text.code);
		this.notification(_("Code copied to the clipboard"));
	},

	on_applet_clicked: function(event) {
		this._openMenu();
	}
}

function sheetDirectory(path) {
	// Cinnamon's file chooser returns a URI, while the default uses ~/.
	if (path.startsWith("file:")) return Gio.File.new_for_uri(path);
	return Gio.File.new_for_path(path.replace(/^~(?=\/|$)/, GLib.get_home_dir()));
}

function showProperties(debug_object) {
	global.log('SHOWING PROPERTIES FOR: ' + debug_object);
	for (var prop in debug_object) {
		global.log('PROP: ' + prop);
	}
}

function main(metadata, orientation, panelHeight, instanceId) {
	return new Cheaty(metadata, orientation, panelHeight, instanceId);
}
