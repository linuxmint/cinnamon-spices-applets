"""Scrollable skin selector loaded by Cinnamon's settings window only."""
from gi.repository import Gtk, GLib
from xapp.SettingsWidgets import SettingsWidget, SettingsLabel


class SkinButton(Gtk.MenuButton):
    """GTK 3 skin selector with a bounded, scrollable list."""

    def __init__(self, names, title, on_pick):
        super().__init__()
        self.on_pick = on_pick
        self.names = names
        self.title = title
        self.caption = Gtk.Label(xalign=0)
        box = Gtk.Box(spacing=12)
        box.pack_start(self.caption, True, True, 0)
        box.pack_end(Gtk.Image.new_from_icon_name("pan-down-symbolic", Gtk.IconSize.MENU),
                     False, False, 0)
        self.add(box)
        self.menu = Gtk.Popover.new(self)
        self.scroll = Gtk.ScrolledWindow()
        self.scroll.set_policy(Gtk.PolicyType.NEVER, Gtk.PolicyType.ALWAYS)
        self.scroll.set_overlay_scrolling(False)
        self.rows = Gtk.ListBox()
        for name in names:
            self.rows.add(Gtk.Label(label=name, xalign=0, margin=7))
        self.scroll.add(self.rows)
        self.menu.add(self.scroll)
        self.scroll.show_all()
        self.set_popover(self.menu)
        self.menu.connect("map", self.opened)
        self.rows.connect("row-activated", self.picked)
        self.connect("map", self.size_list)

    def choose(self, index):
        self.current = index
        self.caption.set_text(self.names[index])
        self.get_accessible().set_name(self.title + " – " + self.names[index])

    def opened(self, menu):
        row = self.rows.get_row_at_index(self.current)
        self.rows.select_row(row)
        row.grab_focus()
        GLib.idle_add(self.reveal)

    def reveal(self):
        if self.menu.get_mapped():
            row = self.rows.get_selected_row()
            if row:
                area = row.get_allocation()
                adj = self.scroll.get_vadjustment()
                adj.set_value(area.y + (area.height - adj.get_page_size()) / 2)
        return False

    def picked(self, rows, row):
        self.menu.popdown()
        self.on_pick(row.get_index())

    def size_list(self, button):
        height = max(row.get_preferred_height()[1] for row in self.rows.get_children())
        self.scroll.set_min_content_height(min(10, len(self.names)) * height)
        self.set_size_request(self.scroll.get_preferred_width()[1] + 8, -1)


class SkinChooser(SettingsWidget):
    def __init__(self, info, _key, settings):
        super().__init__()
        self.settings = settings
        self.values = list(info["options"].values())
        self.default = settings.get_property("skin", "default")
        self.label = SettingsLabel(info["description"])
        self.content_widget = SkinButton(list(info["options"]), info["description"], self.pick)
        self.content_widget.set_valign(Gtk.Align.CENTER)
        self.pack_start(self.label, False, False, 0)
        self.pack_end(self.content_widget, False, False, 0)
        self.refresh("skin", settings.get_value("skin"))
        settings.listen("skin", self.refresh)

    def pick(self, index):
        self.settings.set_value("skin", self.values[index])

    def refresh(self, _key, value):
        if value not in self.values:
            value = self.default
        self.content_widget.choose(self.values.index(value))
