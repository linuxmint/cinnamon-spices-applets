#!/usr/bin/python3
"""Loads and saves pictures for background.js, outside Cinnamon: gdk-pixbuf's loader (glycin) can hang for
good, and inside Cinnamon that freezes the whole desktop.

  image.py load URI WIDTH      raw pixels to stdout, after width, height, channels and rowstride
  image.py save FILE WIDTH HEIGHT CHANNELS ROWSTRIDE      raw pixels from stdin to a PNG
"""
import struct
import sys

import gi
gi.require_version("GdkPixbuf", "2.0")
from gi.repository import GdkPixbuf, Gio, GLib

if sys.argv[1] == "load":
    stream = Gio.File.new_for_uri(sys.argv[2]).read(None)
    p = GdkPixbuf.Pixbuf.new_from_stream_at_scale(stream, int(sys.argv[3]), -1, True, None)
    sys.stdout.buffer.write(struct.pack("<4I", p.get_width(), p.get_height(), p.get_n_channels(), p.get_rowstride()))
    sys.stdout.buffer.write(p.get_pixels())
elif sys.argv[1] == "save":
    width, height, channels, stride = map(int, sys.argv[3:7])
    p = GdkPixbuf.Pixbuf.new_from_bytes(GLib.Bytes.new(sys.stdin.buffer.read()), GdkPixbuf.Colorspace.RGB,
                                        channels == 4, 8, width, height, stride)
    p.savev(sys.argv[2], "png", [], [])
