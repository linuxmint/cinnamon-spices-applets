# SPDX-License-Identifier: GPL-2.0-or-later

"""Device actions run outside the Cinnamon process so dialogs never block the panel."""
import subprocess
import sys
from urllib.parse import urlsplit

import gi
gi.require_version("Gtk", "3.0")
from gi.repository import Gio, GLib, Gtk


def dialog(title, text, confirm=False):
    box = Gtk.MessageDialog(text=title, buttons=Gtk.ButtonsType.OK_CANCEL if confirm else Gtk.ButtonsType.CLOSE)
    box.format_secondary_text(text)
    box.set_default_response(Gtk.ResponseType.CANCEL if confirm else Gtk.ResponseType.CLOSE)
    result = box.run()
    box.destroy()
    return result == Gtk.ResponseType.OK


def prompt(title, choices=None):
    box = Gtk.Dialog(title=title)
    box.add_buttons("Cancel", Gtk.ResponseType.CANCEL, "Continue", Gtk.ResponseType.OK)
    field = Gtk.ComboBoxText() if choices else Gtk.Entry()
    if choices:
        for label in choices:
            field.append_text(label)
        field.set_active(0)
    field.set_size_request(360, -1)
    box.get_content_area().set_border_width(12)
    box.get_content_area().add(field)
    box.show_all()
    ok = box.run() == Gtk.ResponseType.OK
    value = field.get_active() if choices else field.get_text()
    box.destroy()
    return value if ok else None


def run(device, action):
    bus = Gio.bus_get_sync(Gio.BusType.SESSION, None)
    path = "/modules/kdeconnect/devices/" + device

    def call(plugin, method, args=None, properties=False):
        interface = "org.kde.kdeconnect.device." + plugin
        if properties:
            args = GLib.Variant("(s)", (interface,))
            interface = "org.freedesktop.DBus.Properties"
        return bus.call_sync("org.kde.kdeconnect", path + "/" + plugin, interface,
                             method, args, None, Gio.DBusCallFlags.NONE, 20000, None).unpack()

    def cli(*args):
        result = subprocess.run(["kdeconnect-cli", "--device", device, *args],
                                capture_output=True, text=True, timeout=30, stdin=subprocess.DEVNULL)
        if result.returncode:
            raise RuntimeError(result.stderr.strip() or result.stdout.strip() or "Device unavailable")
        return result.stdout.strip()

    def props(plugin):
        return call(plugin, "GetAll", properties=True)[0]

    if action in ("ring", "ping"):
        cli("--" + action)
    elif action in ("clipboard", "unpair", "lock", "unlock", "contacts"):
        question = {"clipboard": "Send your current clipboard?", "unpair": "Remove this pairing?",
                    "lock": "Lock this device?", "unlock": "Unlock this device?",
                    "contacts": "Sync contacts from this device?"}
        if dialog(question[action], "KDE Connect", True):
            if action == "contacts":
                call("contacts", "synchronizeRemoteWithLocal")
            else:
                cli("--send-clipboard" if action == "clipboard" else "--" + action)
    elif action == "file":
        chooser = Gtk.FileChooserDialog(title="Send files with KDE Connect", action=Gtk.FileChooserAction.OPEN)
        chooser.add_buttons("Cancel", Gtk.ResponseType.CANCEL, "Send", Gtk.ResponseType.OK)
        chooser.set_select_multiple(True)
        files = chooser.get_uris() if chooser.run() == Gtk.ResponseType.OK else []
        chooser.destroy()
        if files:
            call("share", "shareUrls", GLib.Variant("(as)", (files,)))
    elif action in ("text", "url", "pingmsg", "keys"):
        titles = {"text": "Send text", "url": "Send web link", "pingmsg": "Custom ping",
                  "keys": "Type on remote device"}
        text = prompt(titles[action])
        if not text:
            return
        if action == "url":
            url = urlsplit(text)
            if url.scheme not in ("https", "http") or not url.hostname:
                raise ValueError("Enter a link starting with https:// or http://")
            call("share", "shareUrl", GLib.Variant("(s)", (text,)))
        elif action == "text":
            call("share", "shareText", GLib.Variant("(s)", (text,)))
        elif action == "keys":
            call("remotekeyboard", "sendKeyPress", GLib.Variant("(s)", (text,)))
        else:
            cli("--ping-msg=" + text)
    elif action == "browse":
        if not call("sftp", "startBrowsing")[0]:
            raise RuntimeError("Could not browse files. Check file access on the device.")
    elif action == "unmount":
        call("sftp", "unmount")
    elif action in ("notifications", "info"):
        output = cli("--list-notifications" if action == "notifications" else "--encryption-info")
        box = Gtk.Dialog(title="Notifications" if action == "notifications" else "Encryption information")
        box.add_button("Close", Gtk.ResponseType.CLOSE)
        view = Gtk.TextView(editable=False, wrap_mode=Gtk.WrapMode.WORD_CHAR, margin=12)
        view.get_buffer().set_text(output or "Nothing to display")
        scroll = Gtk.ScrolledWindow()
        scroll.add(view)
        box.get_content_area().add(scroll)
        box.set_default_size(460, 340)
        box.show_all()
        box.run()
        box.destroy()
    elif action == "editcommands":
        if props("remotecommands").get("canAddCommand"):
            call("remotecommands", "editCommands")
        else:
            dialog("Remote commands", "Add commands on the paired device.")
    elif action == "commands":
        commands = [line.split(": ", 1) for line in cli("--list-commands").splitlines() if ": " in line]
        if not commands:
            return dialog("Remote commands", "No commands available.")
        selected = prompt("Choose a remote command", [label for _, label in commands])
        if selected is not None and dialog("Run remote command?", commands[selected][1], True):
            cli("--execute-command", commands[selected][0])
    elif action in ("previous", "play", "next"):
        if not props("mprisremote").get("player"):
            raise RuntimeError("Start a media player on your device first.")
        command = {"previous": "Previous", "play": "PlayPause", "next": "Next"}[action]
        call("mprisremote", "sendAction", GLib.Variant("(s)", (command,)))


if __name__ == "__main__":
    try:
        run(*sys.argv[1:])
    except (GLib.Error, OSError, RuntimeError, ValueError, KeyError, subprocess.SubprocessError) as error:
        dialog("KDE Connect", str(error))
