"""
KNOWN ISSUES

- This version is not as fast to load as the GJS-only version.
  I have no quantitative data, but since the code is essentially the same,
  I'd say that the extra delay is due exclusively to starting a new Python process.
  Especially because submenus load as fast as always.

- This script is triggered on mouse release. If you double-click on the applet, the mouse will have been released twice.
  The second trigger will still work as expected, but the first release event will trigger a process that never terminates,
  because it seems that popup_at_rect never shows the menu if the mouse is held at the time it's called.
  So, just don't double-click on the applet. None of the built-in ones requires double-clicking, after all.

- If this applet is on a panel set to automatically hide, the panel will hide as soon as any submenu opens.
  This is otherwise completely harmless.
  I don't think there is an easy solution here; attempting to "grab" the same way Cinnamon's PopupMenuManager does
  just ends up freezing the whole desktop environment.
  And even the XApp Status Icons have the same issue (I tried the client for Zoom, the video conference app, which puts a status icon there).
"""

#!/usr/bin/python3

import cairo
import signal
import subprocess
import sys
import os

import json
from collections import defaultdict

import gi
gi.require_version("Gtk", "3.0")
gi.require_version("Gdk", "3.0")
gi.require_version("GLib", "2.0")
gi.require_version("XApp", "1.0")
from gi.repository import Gio, Gtk, Gdk, GLib, XApp

# 메뉴만 XWayland를 쓰고, 여기서 실행하는 앱에는 물려주지 않는다
os.environ.pop("GDK_BACKEND", None)

EXCLUDED_FOLDERS = set()  # 메뉴에서 숨길 최상위 폴더 이름
ICON_SIZE = 24

from i18n import _

HOME = os.path.expanduser("~")

# low number is higher priority
STANDARD_PRIORITY = 50
FAVORITE_PRIORITY_MOD = -30
PINNED_PRIORITY_MOD = -10
DIRECTORY_PRIORITY_MOD = -1

def log(message):
    with open("/tmp/DM-remake-log.txt", "a") as f:
        f.write(str(message) + "\n")
    print(message, file=sys.stderr)


def modification_sort_key(info):
    try:
        return -info.get_modification_date_time().to_unix()
    except AttributeError:  # in case info.get_modification_date_time() is None
        log(f"Unknown last edit time: {info.display_name}")
        return 0

# MEMO keep these in line with settings-scheme.json !!
SORT_KEYS = [
    # sort by name
    lambda info: info.sort_name,
    # sort by date modified
    modification_sort_key,
]


class Cassettone:

    # https://lazka.github.io/pgi-docs/index.html#Gtk-3.0/classes/ImageMenuItem.html
    def new_image_menu_item(self, label_text, icon):
        box = Gtk.Box.new(Gtk.Orientation.HORIZONTAL, 6)
        label = Gtk.Label.new(label_text)
        menu_item = Gtk.MenuItem.new()

        box.add(icon)
        box.add(label)

        menu_item.add(box)

        return menu_item

    def populate_menu_with_directory(self, menu, directory_uri):
        directory = Gio.File.new_for_uri(directory_uri)
        # // First, the two directory actions: Open Folder and Open In Terminal

        if self.show_header:
            open_image = Gtk.Image.new_from_icon_name("folder", Gtk.IconSize.MENU)
            open_item = self.new_image_menu_item(_("Open Folder"), open_image)
            open_item.connect("activate", lambda _: self.launch(directory.get_uri(), Gtk.get_current_event_time()))
            menu.append(open_item)

            term_image = Gtk.Image.new_from_icon_name("terminal", Gtk.IconSize.MENU)
            term_item = self.new_image_menu_item(_("Open in Terminal"), term_image)
            term_item.connect("activate", lambda _: self.open_terminal_at_path(directory.get_path()))
            menu.append(term_item)

            menu.append(Gtk.SeparatorMenuItem.new())

        # log(directory_uri)

        dir_iter = directory.enumerate_children(
            'standard::*,metadata::pinned-to-top,metadata::custom-icon,metadata::custom-icon-name,time::modified,time::modified-usec',
            Gio.FileQueryInfoFlags.NONE,
            None
        )

        priority_bins = defaultdict(list)

        info = dir_iter.next_file(None)
        while info != None:
            if ((not info.get_is_hidden() or self.show_hidden)
                    and not (directory_uri == self.starting_uri and info.get_name() in EXCLUDED_FOLDERS)):
                info.display_name = info.get_display_name()
                info.content_type = info.get_content_type()
                info.display_name_is_desktop = info.get_name().endswith(".desktop")
                info.file = directory.get_child_for_display_name(info.display_name)
                info.is_directory = (info.get_content_type() == "inode/directory")

                info.app = None
                if not info.is_directory and info.display_name_is_desktop:
                    info.app = self.read_app(info.file.get_path())
                info.sort_name = (info.app.get_name() if info.app else info.display_name).lower()

                priority = STANDARD_PRIORITY
                if self.favorites_first and self.favorites.find_by_uri(info.file.get_uri()):
                    priority += FAVORITE_PRIORITY_MOD
                if self.pinned_first and info.get_attribute_as_string("metadata::pinned-to-top") == "true":
                    priority += PINNED_PRIORITY_MOD

                if info.is_directory:
                    priority += DIRECTORY_PRIORITY_MOD

                priority_bins[priority].append(info)

            info = dir_iter.next_file(None)

        ordered = []
        for priority in sorted(priority_bins.keys()):
            ordered += sorted(priority_bins[priority], key=SORT_KEYS[self.order_by])
        if self.reverse_order:  # 첫 항목이 아래(패널 쪽)에 오도록
            ordered.reverse()
            ordered.sort(key=lambda info: not info.is_directory)  # 폴더는 그대로 위, 파일은 아래
        for info in ordered:
            self.add_to_menu_from_gioinfo(menu, info)

    def add_to_menu_from_gioinfo(self, menu, info):
        display_text = info.display_name
        if self.character_limit > -1 and len(display_text) > self.character_limit:
            display_text = display_text[:self.character_limit] + "..."

        icon = Gio.content_type_get_icon(info.content_type)
        if info.app:
            display_text = info.app.get_name()
            icon = info.app.get_icon() or icon
        icon = self.custom_icon(info) or icon
        image = Gtk.Image.new_from_gicon(icon, Gtk.IconSize.MENU)
        image.set_pixel_size(ICON_SIZE)

        uri = info.file.get_uri()

        item = self.new_image_menu_item(display_text, image)

        if info.is_directory:
            subMenu = self.create_subdirectory_submenu(uri)
            item.set_submenu(subMenu)
        elif info.app:
            path = info.file.get_path()
            item.connect("activate", lambda _: subprocess.run(["gio", "launch", path], check=False))
        else:
            item.connect("activate", lambda _: self.launch(uri, Gtk.get_current_event_time()))

        if self.allow_edit:
            target = info.file.get_path()
            item.connect("button-press-event", self.on_item_button, target, info.is_directory)
            item.connect("button-release-event", self.on_item_button, target, info.is_directory)

        menu.append(item)

    def on_item_button(self, item, event, path, is_directory):
        if event.button != 3:
            return False  # 왼쪽 클릭은 평소대로
        if event.type == Gdk.EventType.BUTTON_RELEASE:
            self.context_menu = self.create_context_menu(path, is_directory)
            self.context_menu.show_all()
            self.context_menu.popup_at_pointer(event)
        return True

    def create_context_menu(self, path, is_directory):
        menu = Gtk.Menu.new()
        menu.set_reserve_toggle_size(False)
        parent = os.path.dirname(path)

        def add(target_menu, label, *action):
            item = Gtk.MenuItem.new_with_label(label)
            if action:
                item.connect("activate", lambda _: self.run_after_close(*action))
            target_menu.append(item)
            return item

        add(menu, _("Rename…"), "rename", path)
        add(menu, _("New folder…"), "new-folder", parent)
        if is_directory:
            add(menu, _("New folder inside this folder…"), "new-folder", path)
        menu.append(Gtk.SeparatorMenuItem.new())
        for action, label in (("move", _("Move")), ("copy", _("Copy"))):
            destinations = Gtk.Menu.new()
            destinations.set_reserve_toggle_size(False)
            for folder, name in self.destination_folders(path, is_directory):
                if action == "move" and folder == parent:
                    continue
                add(destinations, name, action, path, folder)
            item = add(menu, label)
            item.set_submenu(destinations)
            item.set_sensitive(bool(destinations.get_children()))
        menu.append(Gtk.SeparatorMenuItem.new())
        add(menu, _("Delete (Trash)"), "delete", path)
        return menu

    def destination_folders(self, source, is_directory):
        """바로가기 폴더 안의 모든 폴더 (자기 자신과 그 아래는 제외)"""
        root = Gio.File.new_for_uri(self.starting_uri).get_path().rstrip("/")
        result = [(root, _("Top"))]
        for current, folders, files in os.walk(root):
            folders[:] = sorted(
                (f for f in folders
                 if (self.show_hidden or not f.startswith("."))
                 and not (is_directory and os.path.join(current, f) == source)),
                key=str.lower)
            if current != root:
                result.append((current, os.path.relpath(current, root).replace("/", " ▸ ")))
        # os.walk는 위 폴더를 먼저 돌므로 경로순으로 정렬하면 트리 순서가 된다
        return result[:1] + sorted(result[1:], key=lambda r: r[0].lower().split("/"))

    def run_after_close(self, *action):
        self.pending_action = list(action)
        self.main_menu.popdown()
        Gtk.main_quit()

    def custom_icon(self, info):
        """Nemo에서 지정한 아이콘 (속성 창의 아이콘 변경)"""
        name = info.get_attribute_string("metadata::custom-icon-name")
        if name:
            return Gio.ThemedIcon.new(name)
        uri = info.get_attribute_string("metadata::custom-icon")
        if uri:
            image = Gio.File.new_for_commandline_arg(uri)
            if image.query_exists(None):
                return Gio.FileIcon.new(image)
        return None

    def read_app(self, path):
        try:
            return Gio.DesktopAppInfo.new_from_filename(path)
        except TypeError:
            return None

    def create_subdirectory_submenu(self, uri):
        subMenu = Gtk.Menu.new()
        subMenu.set_reserve_toggle_size(False)

        def f(_):
            self.populate_menu_with_directory(subMenu, uri)
            subMenu.show_all()

        subMenu.connect("show", f)

        subMenu.connect("hide", lambda _: self.destroy_all_children_later(subMenu))

        return subMenu

    def launch(self, uri, timestamp):
        print(json.dumps({
            "action": "launch_default_for_uri",
            "uri": uri,
            "timestamp": timestamp,
        }))
        subprocess.run(['/usr/bin/xdg-open', uri], check=False)

    def open_terminal_at_path(self, path):
        print(json.dumps({
            "action": "open_terminal_at_path",
            "path": path,
        }))
        terminal_preferences = Gio.Settings.new("org.cinnamon.desktop.default-applications.terminal")
        argv = terminal_preferences.get_string("exec").split()
        spawn_flags = GLib.SpawnFlags.SEARCH_PATH | GLib.SpawnFlags.STDOUT_TO_DEV_NULL | GLib.SpawnFlags.STDERR_TO_DEV_NULL
        GLib.spawn_async(working_directory=path, argv=argv, flags=spawn_flags)

    def destroy_subitem_later(self, subItem):
        def g2():
            subItem.destroy()
            return False
        # // destroy at some future instant, but not right now so we have time for the activate event
        GLib.idle_add(priority=GLib.PRIORITY_HIGH_IDLE, function=g2)

    def destroy_all_children_later(self, menu):
        menu.foreach(self.destroy_subitem_later)


    # https://github.com/linuxmint/xapp/blob/master/libxapp/xapp-status-icon.c#L197
    def synthesize_event(self):
        display = Gdk.Display.get_default()
        seat = display.get_default_seat()
        pointer = seat.get_pointer()

        if self.orientation == int(Gtk.PositionType.TOP):
            posx = self.x
            posy = self.y - self.PRIV_ICON_SIZE
            rect_anchor = Gdk.Gravity.SOUTH_WEST
            menu_anchor = Gdk.Gravity.NORTH_WEST
        elif self.orientation == int(Gtk.PositionType.LEFT):
            posx = self.x - self.PRIV_ICON_SIZE
            posy = self.y
            rect_anchor = Gdk.Gravity.NORTH_EAST
            menu_anchor = Gdk.Gravity.NORTH_WEST
        elif self.orientation == int(Gtk.PositionType.RIGHT):
            posx = self.x
            posy = self.y
            rect_anchor = Gdk.Gravity.NORTH_WEST
            menu_anchor = Gdk.Gravity.NORTH_EAST
        else: # int(Gtk.PositionType.BOTTOM) is default
            posx = self.x
            posy = self.y
            rect_anchor = Gdk.Gravity.NORTH_WEST
            menu_anchor = Gdk.Gravity.SOUTH_WEST

        attributes = Gdk.WindowAttr()
        attributes.window_type = Gdk.WindowType.CHILD
        attributes.x = posx
        attributes.y = posy
        attributes.width = self.PRIV_ICON_SIZE
        attributes.height = self.PRIV_ICON_SIZE

        attributes_mask = Gdk.WindowAttributesType.X | Gdk.WindowAttributesType.Y

        window = Gdk.Window.new(None, attributes, attributes_mask)

        win_rect = Gdk.Rectangle()
        win_rect.x = 0
        win_rect.y = 0
        win_rect.width = self.PRIV_ICON_SIZE
        win_rect.height = self.PRIV_ICON_SIZE

        event = Gdk.Event.new(Gdk.EventType.BUTTON_RELEASE)
        event.any.window = window
        event.button.device = pointer

        return event, window, win_rect, rect_anchor, menu_anchor


    def create_click_catcher(self):
        """화면 전체를 덮는 투명 창. 바깥 클릭을 모두 받아 메뉴를 닫는다

        XWayland 메뉴는 Wayland 창이나 바탕화면의 클릭을 알 수 없기 때문"""
        visual = Gdk.Screen.get_default().get_rgba_visual()
        if visual is None:
            return None  # 투명하게 만들 수 없으면 화면이 가려지므로 쓰지 않는다

        def draw_nothing(_, context):
            context.set_operator(cairo.OPERATOR_SOURCE)
            context.set_source_rgba(0, 0, 0, 0)
            context.paint()
            return True

        def close(*_):
            self.main_menu.popdown()
            Gtk.main_quit()
            return True

        root = Gdk.get_default_root_window()
        catcher = Gtk.Window.new(Gtk.WindowType.POPUP)
        catcher.set_visual(visual)
        catcher.set_app_paintable(True)
        catcher.connect("draw", draw_nothing)
        catcher.add_events(Gdk.EventMask.BUTTON_PRESS_MASK)
        catcher.connect("button-press-event", close)
        catcher.move(0, 0)
        catcher.resize(root.get_width(), root.get_height())
        catcher.show()
        return catcher

    # this is the main entry point
    def build_and_show(self, args):

        self.main_menu = Gtk.Menu.new()
        self.main_menu.set_reserve_toggle_size(False)

        catcher = None

        def on_main_menu_hidden(_):
            if catcher:
                catcher.hide()
            self.destroy_all_children_later(self.main_menu)
            Gtk.main_quit()

        self.main_menu.connect("hide", on_main_menu_hidden)

        self.starting_uri = args["starting_uri"]
        self.show_hidden = args["show_hidden"]
        self.x = args["x"]
        self.y = args["y"]
        self.orientation = args["orientation"]
        self.character_limit = args["character_limit"]
        self.favorites_first = args["favorites_first"]
        self.pinned_first = args["pinned_first"]
        self.order_by = args["order_by"]
        self.reverse_order = args.get("reverse_order", False)
        self.allow_edit = args.get("allow_edit", False)
        self.pending_action = None
        self.show_header = args["show_header"]

        self.favorites = XApp.Favorites.get_default()

        # https://github.com/linuxmint/xapp/blob/master/libxapp/xapp-status-icon.c#L222
        # would be nice to determine it somehow, but it might not be so important right now
        self.PRIV_ICON_SIZE = 16

        self.populate_menu_with_directory(self.main_menu, self.starting_uri)

        self.main_menu.show_all()

        if not Gtk.Widget.get_realized(self.main_menu):
            self.main_menu.realize()


        event, window, win_rect, rect_anchor, menu_anchor = self.synthesize_event()


        self.main_menu.rect_window = window   # invece di set_data, facciamo direttamente così nel binding Python
        self.main_menu.window = window
        self.main_menu.anchor_hints = Gdk.AnchorHints.SLIDE_X | Gdk.AnchorHints.SLIDE_Y | Gdk.AnchorHints.RESIZE_X | Gdk.AnchorHints.RESIZE_Y

        catcher = self.create_click_catcher()  # 메뉴보다 먼저 띄워야 메뉴가 위에 온다

        self.main_menu.popup_at_rect(
            window,
            win_rect,
            rect_anchor,
            menu_anchor,
            event
        )

        # Make sure we quit the main loop if the menu is closed, there are cases where the menu is not mapped
        # and then it remains running in the background like a zombie process. This is happening for example
        # some times when the shortcut to open the menu is triggered, for some reason the menu is not mapped
        # and if the shortcut is triggered again, another process is started, leading to multiple zombie processes.
        GLib.timeout_add(200, lambda: Gtk.main_quit() if not self.main_menu.get_mapped() else False)

        Gtk.main()
        # this is a blocking call

        window.destroy()

        if self.pending_action:
            # 메뉴와 투명 막이 사라진 뒤, 일반(Wayland) 프로세스로 실행한다
            script = os.path.join(os.path.dirname(os.path.realpath(__file__)), "file_actions.py")
            subprocess.Popen([sys.executable, script] + self.pending_action, start_new_session=True)

        # This shouldn't be necessary in python.
        # event.free()


def close_running_menus(args_json):
    """이미 떠 있는 메뉴를 닫는다 (XWayland 메뉴는 바깥 클릭을 모를 때가 있다)

    같은 버튼의 메뉴를 닫았으면 True"""
    script = os.path.realpath(__file__)
    found = False
    for name in os.listdir("/proc"):
        if not name.isdigit() or int(name) == os.getpid():
            continue
        try:
            with open(f"/proc/{name}/cmdline", "rb") as f:
                argv = f.read().split(b"\0")
            if len(argv) > 1 and os.path.realpath(os.fsdecode(argv[1])) == script:
                os.kill(int(name), signal.SIGTERM)
                # 다른 버튼의 메뉴였다면 닫고 나서 새 메뉴를 연다
                if len(argv) > 2 and os.fsdecode(argv[2]) == args_json:
                    found = True
        except OSError:
            pass
    return found


# main
if close_running_menus(sys.argv[1]):
    sys.exit(0)  # 버튼을 다시 누르면 닫기만 한다
args = json.loads(sys.argv[1])
Cassettone().build_and_show(args)
