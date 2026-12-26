#!/usr/bin/python3

import gettext
import os

import gi
gi.require_version("Gdk", "3.0")
gi.require_version("Gtk", "3.0")
from gi.repository import Gdk, Gio, GLib, Gtk
from JsonSettingsWidgets import SettingsWidget

UUID = "miau-focus@zuzk1"
LOCALE = os.path.expanduser("~/.local/share/locale")
COLUMNAS = 9


def _(texto):
    return gettext.translation(UUID, LOCALE, fallback=True).gettext(texto)


PALETA_GTK = """
    99C1F1 62A0EA 3584E4 1C71D8 1A5FB4
    8FF0A4 57E389 33D17A 2EC27E 26A269
    F9F06B F8E45C F6D32D F5C211 E5A50A
    FFBE6F FFA348 FF7800 E66100 C64600
    F66151 ED333B E01B24 C01C28 A51D2D
    DC8ADD C061CB 9141AC 813D9C 613583
    CDAB8F B5835A 986A44 865E3C 63452C
    FFFFFF F6F5F4 DEDDDA C0BFBC 9A9996
    77767B 5E5C64 3D3846 241F31 000000
"""

COLORES = [
    ("#FF6F61", _("Coral")),
    ("#F5A800", _("Mustard")),
    ("#F7F328", _("Neon")),
    ("#8ACD00", _("Lime")),
    ("#00BCD4", _("Turquoise")),
    ("#2196F3", _("Blue")),
    ("#7E57C2", _("Lavender")),
    ("#ED298B", _("Pink")),
    ("#868C7F", _("Sage")),
    ("#E53935", _("Red")),
    ("#FF9800", _("Orange")),
    ("#E9D983", _("Vanilla")),
    ("#43A047", _("Green")),
    ("#84AEB2", _("Aquamarine")),
    ("#607BB3", _("Denim")),
    ("#57329C", _("Violet")),
    ("#9C27B0", _("Purple")),
    ("#707070", _("Graphite")),
    ("#910005", _("Crimson")),
    ("#735D59", _("Cocoa")),
    ("#C3AA82", _("Sand")),
    ("#789088", _("Eucalyptus")),
    ("#02505A", _("Petrol")),
    ("#044FA3", _("Navy blue")),
    ("#270CD3", _("Ultramarine")),
    ("#58096A", _("Eggplant")),
    ("#0A334F", _("Midnight")),
]


def a_rgba(texto):
    color = Gdk.RGBA()
    color.parse(texto)
    return color


def descendientes(widget):
    hijos = []
    if isinstance(widget, Gtk.Container):
        widget.forall(hijos.append)
    for hijo in hijos:
        yield hijo
        yield from descendientes(hijo)


def olvidar_colores_propios():
    propios = {a_rgba(codigo).to_string() for codigo, _nombre in COLORES}

    def es_propio(r, g, b):
        return "rgb(%d,%d,%d)" % (round(r * 255), round(g * 255), round(b * 255)) in propios

    ajustes = Gio.Settings.new("org.gtk.Settings.ColorChooser")
    guardados = ajustes.get_value("custom-colors").unpack()
    ajenos = [c for c in guardados if not es_propio(*c[:3])]
    if len(ajenos) != len(guardados):
        ajustes.set_value("custom-colors", GLib.Variant("a(dddd)", ajenos))
    if es_propio(*ajustes.get_value("selected-color").unpack()[1:4]):
        ajustes.reset("selected-color")


class SelectorColor(SettingsWidget):
    def __init__(self, info, key, settings):
        SettingsWidget.__init__(self)
        self.key = key
        self.settings = settings
        self.titulo = _(info["description"])
        self.pack_start(Gtk.Label(label=self.titulo, halign=Gtk.Align.START), False, False, 0)
        self.muestra = Gtk.DrawingArea()
        self.muestra.set_size_request(28, 20)
        self.muestra.connect("draw", self.dibujar_muestra)
        boton = Gtk.Button(valign=Gtk.Align.CENTER)
        boton.add(self.muestra)
        boton.connect("clicked", self.abrir)
        self.pack_end(boton, False, False, 0)
        self.settings.listen(key, lambda *args: self.muestra.queue_draw())

    def dibujar_muestra(self, area, cr):
        Gdk.cairo_set_source_rgba(cr, a_rgba(self.settings.get_value(self.key)))
        cr.paint()

    def rotular_paleta(self, dialogo):
        rejillas = [w for w in descendientes(dialogo.get_content_area()) if isinstance(w, Gtk.Grid)]
        propia = next((r for r in rejillas if len(r.get_children()) == len(COLORES)), None)
        if propia is None:
            return
        for casilla in propia.get_children():
            columna = propia.child_get_property(casilla, "left-attach")
            fila = propia.child_get_property(casilla, "top-attach")
            casilla.set_tooltip_text(COLORES[fila * COLUMNAS + columna][1])
        caja = propia.get_parent()
        if isinstance(caja, Gtk.Box):
            titulo = Gtk.Label(label="Miau Focus", halign=Gtk.Align.START, visible=True)
            caja.pack_start(titulo, False, False, 0)
            caja.reorder_child(titulo, caja.child_get_property(propia, "position"))

    def abrir(self, boton):
        olvidar_colores_propios()
        dialogo = Gtk.ColorChooserDialog(title=self.titulo, transient_for=self.get_toplevel(), modal=True)
        dialogo.set_use_alpha(False)
        dialogo.add_palette(Gtk.Orientation.VERTICAL, 5, [a_rgba("#" + c) for c in PALETA_GTK.split()])
        dialogo.add_palette(Gtk.Orientation.HORIZONTAL, COLUMNAS, [a_rgba(c) for c, _nombre in COLORES])
        self.rotular_paleta(dialogo)
        dialogo.set_rgba(a_rgba(self.settings.get_value(self.key)))
        if dialogo.run() == Gtk.ResponseType.OK:
            self.settings.set_value(self.key, dialogo.get_rgba().to_string())
            self.muestra.queue_draw()
        dialogo.destroy()
        olvidar_colores_propios()
