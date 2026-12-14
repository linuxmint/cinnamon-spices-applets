"""Widgets for the settings page: the icon picker, the app folders, the list of hidden apps and the About page."""
import gettext
import hashlib
import json
import os
import re
import shutil
import subprocess

import gi
gi.require_version("Gtk", "3.0")
gi.require_version("XApp", "1.0")
from gi.repository import Gdk, GdkPixbuf, Gio, GLib, Gtk, Pango, XApp

from JsonSettingsWidgets import JSONSettingsBackend, SettingsWidget

UUID = "cinnapad@m-badawi"
_ = gettext.translation(UUID, os.path.expanduser("~/.local/share/locale"), fallback=True).gettext

ICON_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "icons")
CUSTOM = "custom-icons"  # the setting with the icons that were chosen before
ICON_KEYS = ("panel-icon", "dock-icon")
CUSTOM_DIR = os.path.join(GLib.get_user_config_dir(), "cinnapad", "icons")
SIZE = 40
# file in the icons folder, or the name of an icon that comes with Cinnamon
PREBUILT = [
    ("cinnamon-all-applications-symbolic", _("All applications")),
    ("grid-symbolic", _("Grid")), ("dots-symbolic", _("Dots")), ("rocket-symbolic", _("Rocket")),
    ("apps-light", _("Colourful, light")), ("apps-dark", _("Colourful, dark")),
    ("grid-blue", _("Blue")), ("grid-purple", _("Purple")), ("grid-mint", _("Green")),
    ("rocket-silver", _("Rocket, silver")), ("rocket-night", _("Rocket, night")),
]


class IconGallery(SettingsWidget, JSONSettingsBackend):
    """The prebuilt icons, and every other icon that was ever chosen. Both pickers share those."""
    bind_dir = None  # the widget reads and writes the setting itself

    def __init__(self, info, key, settings):
        SettingsWidget.__init__(self)
        self.key = info["setting"]  # Cinnamon can't keep a value for a custom widget itself
        self.settings = settings
        self.buttons = {}  # value -> button
        self.prebuilt = []
        self.updating = False

        self.set_orientation(Gtk.Orientation.VERTICAL)
        self.set_spacing(8)
        self.pack_start(Gtk.Label(label=info["description"], xalign=0), False, False, 0)

        self.flow = Gtk.FlowBox(selection_mode=Gtk.SelectionMode.NONE, max_children_per_line=10,
                                min_children_per_line=5, column_spacing=4, row_spacing=4, homogeneous=True)
        self.pack_start(self.flow, False, False, 0)
        self.content_widget = self.flow
        for name, label in PREBUILT:
            path = os.path.join(ICON_DIR, name + ".svg")
            value = "builtin:" + name if os.path.exists(path) else name
            self.add_button(value, path if os.path.exists(path) else name, label)
            self.prebuilt.append(value)

        row = Gtk.Box(spacing=8)
        self.pack_start(row, False, False, 0)
        choose = Gtk.Button(label=_("Choose another icon…"))
        choose.connect("clicked", self.on_choose)
        row.pack_start(choose, False, False, 0)
        self.remove = Gtk.Button(label=_("Remove this icon"), no_show_all=True)
        self.remove.connect("clicked", self.on_remove)
        row.pack_start(self.remove, False, False, 0)

        self.settings.listen(CUSTOM, self.on_setting_changed)  # the other picker can change the list
        self.attach()

    def add_button(self, value, icon, label):
        button = Gtk.ToggleButton(relief=Gtk.ReliefStyle.NONE, tooltip_text=label)
        button.add(self.image(icon))
        button.get_accessible().set_name(label)
        button.connect("toggled", self.on_toggled, value)
        self.buttons[value] = button
        self.flow.add(button)
        button.get_parent().show_all()

    @staticmethod
    def image(icon, size=SIZE):
        """icon: a path, or the name of an icon in the theme."""
        if not icon.startswith("/") or icon.endswith("-symbolic.svg"):  # symbolic: in the colour of the text
            if icon.startswith("/"):
                image = Gtk.Image.new_from_gicon(Gio.FileIcon.new(Gio.File.new_for_path(icon)),
                                                 Gtk.IconSize.DIALOG)
            else:
                image = Gtk.Image.new_from_icon_name(icon, Gtk.IconSize.DIALOG)
            image.set_pixel_size(size - 8)
            return image
        try:
            return Gtk.Image.new_from_pixbuf(GdkPixbuf.Pixbuf.new_from_file_at_size(icon, size, size))
        except GLib.Error:
            return Gtk.Image.new_from_icon_name("image-missing", Gtk.IconSize.DND)

    @staticmethod
    def keep(path):
        """Copies an icon to a place of our own, so that it stays when the original is moved or deleted."""
        try:
            with open(path, "rb") as file:
                digest = hashlib.sha256(file.read()).hexdigest()[:10]
            name, extension = os.path.splitext(os.path.basename(path))
            # the end of the name says whether it takes the colour of the panel
            symbolic = "-symbolic" if name.endswith("-symbolic") else ""
            target = os.path.join(CUSTOM_DIR, f"{name.removesuffix(symbolic)}-{digest}{symbolic}{extension}")
            os.makedirs(CUSTOM_DIR, exist_ok=True)
            if not os.path.exists(target):
                shutil.copyfile(path, target)
            return target
        except OSError:
            return path

    def on_toggled(self, _button, value):
        if self.updating:
            return
        self.set_value(value)
        self.on_setting_changed()  # also keeps the chosen one pressed when it's clicked again

    def on_choose(self, *_args):
        dialog = XApp.IconChooserDialog(transient_for=self.get_toplevel(), modal=True)
        response = dialog.run()
        icon = dialog.get_icon_string()
        dialog.destroy()
        if response == Gtk.ResponseType.OK and icon:
            if icon.startswith("/") and not icon.startswith(CUSTOM_DIR + os.sep):
                icon = self.keep(icon)
            self.set_value(icon)
            self.on_setting_changed()

    def on_remove(self, *_args):
        icon = self.get_value()
        self.set_value(self.prebuilt[0])
        if icon not in [self.settings.get_value(key) for key in ICON_KEYS]:  # the other picker may use it
            self.settings.set_value(CUSTOM, [i for i in self.settings.get_value(CUSTOM) if i != icon])
            if icon.startswith(CUSTOM_DIR + os.sep) and os.path.exists(icon):
                os.remove(icon)
        self.on_setting_changed()

    def on_setting_changed(self, *_args):
        value, custom = self.get_value(), self.settings.get_value(CUSTOM)
        if value not in self.prebuilt and value not in custom:
            self.settings.set_value(CUSTOM, custom + [value])  # this calls us again
            return

        self.updating = True
        for icon in [i for i in self.buttons if i not in self.prebuilt and i not in custom]:
            self.buttons.pop(icon).get_parent().destroy()
        for icon in custom:
            if icon not in self.buttons and icon not in self.prebuilt:
                label = re.sub(r"(-[0-9a-f]{10})?(-symbolic)?(\.\w+)?$", "", os.path.basename(icon))
                self.add_button(icon, icon, label or icon)
        for icon, button in self.buttons.items():
            button.set_active(icon == value)
        self.remove.set_visible(value not in self.prebuilt)
        self.updating = False

    def connect_widget_handlers(self, *_args):
        pass


class HiddenApps(SettingsWidget, JSONSettingsBackend):
    bind_dir = None

    def __init__(self, info, key, settings):
        SettingsWidget.__init__(self)
        self.key = info["setting"]
        self.settings = settings

        self.set_orientation(Gtk.Orientation.VERTICAL)
        self.set_spacing(8)
        self.count = Gtk.Label(xalign=0)
        self.pack_start(self.count, False, False, 0)
        self.list = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=4)
        self.content_widget = self.list
        self.pack_start(self.list, False, False, 0)
        hint = Gtk.Label(label=info["description"], xalign=0, wrap=True)
        hint.get_style_context().add_class("dim-label")
        self.pack_start(hint, False, False, 0)

        self.attach()

    @staticmethod
    def describe(app_id):
        try:
            app = Gio.DesktopAppInfo.new(app_id)
            return app.get_display_name(), app.get_icon()
        except TypeError:  # not installed any more
            return app_id, None

    def on_setting_changed(self, *_args):
        for child in self.list.get_children():
            child.destroy()
        hidden = self.get_value()
        self.count.set_text(_("Hidden apps: %d") % len(hidden) if hidden else _("No hidden apps"))
        for app_id in sorted(hidden, key=lambda i: self.describe(i)[0].lower()):
            name, icon = self.describe(app_id)
            row = Gtk.Box(spacing=10)
            image = Gtk.Image.new_from_gicon(icon or Gio.ThemedIcon.new("application-x-executable"),
                                             Gtk.IconSize.DND)
            image.set_pixel_size(28)
            row.pack_start(image, False, False, 0)
            row.pack_start(Gtk.Label(label=name, xalign=0), True, True, 0)
            button = Gtk.Button(label=_("Show again"))
            button.connect("clicked", self.on_show, app_id)
            row.pack_end(button, False, False, 0)
            self.list.pack_start(row, False, False, 0)
        self.list.show_all()

    def on_show(self, _button, app_id):
        self.set_value([i for i in self.get_value() if i != app_id])
        self.on_setting_changed()

    def connect_widget_handlers(self, *_args):
        pass


class AppFolders(SettingsWidget, JSONSettingsBackend):
    bind_dir = None

    def __init__(self, info, key, settings):
        SettingsWidget.__init__(self)
        self.key = info["setting"]
        self.settings = settings

        self.set_orientation(Gtk.Orientation.VERTICAL)
        self.set_spacing(8)
        self.list = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=4)
        self.content_widget = self.list
        self.pack_start(self.list, False, False, 0)
        add = Gtk.Button(label=_("Add folder…"), halign=Gtk.Align.START)
        add.connect("clicked", self.on_add)
        self.pack_start(add, False, False, 0)
        hint = Gtk.Label(label=info["description"], xalign=0, wrap=True)
        hint.get_style_context().add_class("dim-label")
        self.pack_start(hint, False, False, 0)

        self.attach()

    def on_setting_changed(self, *_args):
        for child in self.list.get_children():
            child.destroy()
        folders = self.get_value()
        if not folders:
            self.list.pack_start(Gtk.Label(label=_("No folders yet"), xalign=0), False, False, 0)
        for path in folders:
            row = Gtk.Box(spacing=10)
            row.pack_start(Gtk.Image.new_from_icon_name("folder", Gtk.IconSize.LARGE_TOOLBAR), False, False, 0)
            label = path.replace(os.path.expanduser("~"), "~", 1)
            if not os.path.isdir(path):
                label = _("%s (not found)") % label
            row.pack_start(Gtk.Label(label=label, xalign=0, ellipsize=Pango.EllipsizeMode.MIDDLE), True, True, 0)
            button = Gtk.Button(label=_("Remove"))
            button.connect("clicked", self.on_remove, path)
            row.pack_end(button, False, False, 0)
            self.list.pack_start(row, False, False, 0)
        self.list.show_all()

    def on_add(self, *_args):
        dialog = Gtk.FileChooserDialog(title=_("Choose a folder with AppImages"), transient_for=self.get_toplevel(),
                                       modal=True, action=Gtk.FileChooserAction.SELECT_FOLDER)
        dialog.add_buttons(Gtk.STOCK_CANCEL, Gtk.ResponseType.CANCEL, Gtk.STOCK_OPEN, Gtk.ResponseType.OK)
        dialog.set_current_folder(os.path.expanduser("~"))
        response, path = dialog.run(), dialog.get_filename()
        dialog.destroy()
        if response == Gtk.ResponseType.OK and path and path not in self.get_value():
            self.set_value(self.get_value() + [path])
            self.on_setting_changed()

    def on_remove(self, _button, path):
        self.set_value([p for p in self.get_value() if p != path])
        self.on_setting_changed()

    def connect_widget_handlers(self, *_args):
        pass


def dim_label(text):
    label = Gtk.Label(label=text, xalign=0, wrap=True)
    label.get_style_context().add_class("dim-label")
    return label


class About(SettingsWidget):
    """The icon, name, version and description."""

    def __init__(self, info, key, settings):
        SettingsWidget.__init__(self)
        folder = os.path.dirname(os.path.abspath(__file__))
        with open(os.path.join(folder, "metadata.json"), encoding="utf-8") as file:
            self.metadata = json.load(file)

        self.set_spacing(16)
        self.pack_start(IconGallery.image(os.path.join(folder, "icon.png"), 64), False, False, 0)
        texts = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=4, valign=Gtk.Align.CENTER)
        name = Gtk.Label(xalign=0)
        name.set_markup("<span size='x-large' weight='bold'>%s</span>"
                        % GLib.markup_escape_text(self.metadata["name"]))
        texts.pack_start(name, False, False, 0)
        texts.pack_start(Gtk.Label(label=_("Version %s") % self.metadata["version"], xalign=0), False, False, 0)
        texts.pack_start(dim_label(info["description"]), False, False, 0)
        self.pack_start(texts, True, True, 0)


class Link(SettingsWidget):
    """A description, with a button that opens a web page."""
    label = _("Open")

    def __init__(self, info, key, settings):
        SettingsWidget.__init__(self)
        self.url = info["url"]
        texts = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=2, valign=Gtk.Align.CENTER)
        texts.pack_start(Gtk.Label(label=info["description"], xalign=0, wrap=True), False, False, 0)
        texts.pack_start(dim_label(self.url.split("://")[-1]), False, False, 0)
        self.pack_start(texts, True, True, 0)
        button = Gtk.Button(label=self.label, tooltip_text=self.url, valign=Gtk.Align.CENTER)
        button.get_accessible().set_name(info["description"])
        button.connect("clicked", self.on_open)
        self.pack_end(button, False, False, 0)

    def on_open(self, *_args):
        Gtk.show_uri_on_window(self.get_toplevel(), self.url, Gdk.CURRENT_TIME)


class Donate(Link):
    label = _("Donate")


class SystemDetails(SettingsWidget):
    """What a bug report needs. Nothing is sent, it only goes to the clipboard."""

    def __init__(self, info, key, settings):
        SettingsWidget.__init__(self)
        self.pack_start(Gtk.Label(label=info["description"], xalign=0, wrap=True), True, True, 0)
        self.button = Gtk.Button(label=_("Copy"), valign=Gtk.Align.CENTER)
        self.button.connect("clicked", self.on_copy)
        self.pack_end(self.button, False, False, 0)

    @staticmethod
    def details():
        with open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "metadata.json"), encoding="utf-8") as file:
            version = json.load(file)["version"]
        try:
            cinnamon = subprocess.run(["cinnamon", "--version"], capture_output=True, text=True,
                                      timeout=5, check=False).stdout.strip()
        except (OSError, subprocess.TimeoutExpired):
            cinnamon = ""
        display = Gdk.Display.get_default()
        sizes = []
        for i in range(display.get_n_monitors()):
            monitor = display.get_monitor(i)
            area, scale = monitor.get_geometry(), monitor.get_scale_factor()
            sizes.append(f"{area.width * scale}x{area.height * scale}" + (f" at {scale * 100}%" if scale > 1 else ""))
        # in English, for whoever reads the report
        return "\n".join([
            f"CinnaPad {version}",
            cinnamon or "Cinnamon (unknown version)",
            GLib.get_os_info("PRETTY_NAME") or "Unknown system",
            f"Session: {os.environ.get('XDG_SESSION_TYPE') or 'unknown'}",
            f"Screens: {', '.join(sizes)}",
        ])

    def on_copy(self, *_args):
        clipboard = Gtk.Clipboard.get(Gdk.SELECTION_CLIPBOARD)
        clipboard.set_text(self.details(), -1)
        clipboard.store()
        self.button.set_label(_("Copied"))
