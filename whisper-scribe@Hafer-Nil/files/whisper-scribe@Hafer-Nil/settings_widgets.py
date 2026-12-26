# Custom widgets for the Cinnamon settings window (settings-schema.json,
# "type": "custom").

import gettext
import gi
import json
import os
import re
import shutil
import subprocess
import threading

from gi.repository import Gio, GLib, Gtk
from JsonSettingsWidgets import JSONSettingsComboBox, JSONSettingsRange, JSONSettingsTextView
from xapp.SettingsWidgets import SettingsLabel, SettingsWidget

_SIZE_GROUP = Gtk.SizeGroup(mode=Gtk.SizeGroupMode.BOTH)


# Combo boxes size themselves to their longest option, so the rows of the
# settings page would not line up. AlignedComboBox is a normal settings combo
# box that shares its width and height with all others of its kind.
class AlignedComboBox(JSONSettingsComboBox):
    def __init__(self, info, key, settings):
        super().__init__(key, settings, info)
        _SIZE_GROUP.add_widget(self.content_widget)


# The list of dictation languages: the applet writes the languages of the
# selected model, with their names in the language of the desktop, into the
# setting "language-options" and updates it when the model changes. Cinnamon's
# combo box takes its options from the schema only; fill() replaces them with
# set_options(), clears option_map (value -> row) and shows the current row again.
class LanguageComboBox(AlignedComboBox):
    def __init__(self, info, key, settings):
        # The combo box needs one option to learn the type of the values.
        super().__init__({**info, "options": {"": "auto"}}, key, settings)
        settings.listen("language-options", self.fill)
        self.fill()

    def fill(self, *args):
        options = self.settings.get_value("language-options")
        if options:
            self.option_map = {}
            self.set_options(options)
            self.on_setting_changed()


# The volume of the start and stop sounds. The applet needs GSound (libcanberra)
# to set it; without it the sounds play at the system volume, so the slider
# is switched off and says what is missing.
def _gsound_available():
    try:
        gi.require_version("GSound", "1.0")
        from gi.repository import GSound  # noqa: F401
        return True
    except (ValueError, ImportError):
        return False


class SoundVolumeScale(JSONSettingsRange):
    def __init__(self, info, key, settings):
        super().__init__(key, settings, info)
        if not _gsound_available():
            self.set_sensitive(False)
            self.set_tooltip_text(_(
                "The volume of these sounds needs GSound, which is not installed "
                "(package gir1.2-gsound-1.0). Until then they play at the system "
                "volume; change that with the button below."))


# A settings text view laid out like the other rows: the label on the left,
# the text field filling the rest of the row.
class SideLabelTextView(JSONSettingsTextView):
    def __init__(self, info, key, settings):
        super().__init__(key, settings, info)
        self.set_orientation(Gtk.Orientation.HORIZONTAL)
        self.remove(self.label)
        self.label = SettingsLabel(info["description"])
        self.label.set_valign(Gtk.Align.START)
        # Long labels (in some languages) wrap instead of squeezing the field.
        self.label.set_max_width_chars(30)
        self.pack_start(self.label, False, False, 0)
        self.reorder_child(self.label, 0)
        self.set_child_packing(self.scrolledwindow, True, True, 0, Gtk.PackType.END)
        self.scrolledwindow.set_margin_start(24)
        self.content_widget.set_wrap_mode(Gtk.WrapMode.WORD_CHAR)
        # TextView takes a tooltip but does not show it.
        self.set_tooltip_text(info.get("tooltip", ""))


# ---- Setup status ------------------------------------------------------------

# The same facts as in catalog.js and recorder.js: keep them in sync.
UUID = "whisper-scribe@Hafer-Nil"
FOLDER = "whisper-scribe"   # In the data and cache directories.
ENGINE_PACKAGE = "whisper.cpp"
RECORDERS = ["pw-record", "parecord"]
# The offered models: id -> (name shown to the user, download size in MB), as in
# MODELS and modelName() in catalog.js. The size is not read from the labels of
# the model list: translators may change the unit there.
MODELS = {"tiny-q5_1": ("Tiny", 32), "base-q5_1": ("Base", 60), "small-q5_1": ("Small", 190),
          "medium-q5_0": ("Medium", 539), "large-v3-turbo-q5_0": ("Large Turbo", 574)}
CHECK_SECONDS = 2
_translation = gettext.translation(UUID, os.path.expanduser("~/.local/share/locale"), fallback=True)


def _(text):
    return _translation.gettext(text)


def model_name(model):
    return MODELS[model][0] if model in MODELS else model


# A translated message with the name of a model in italics: the message is
# escaped for Pango markup first, so that only the name is marked up.
def model_markup(template, model, *values):
    name = f"<i>{GLib.markup_escape_text(model_name(model))}</i>"
    values = [GLib.markup_escape_text(v) if isinstance(v, str) else v for v in values]
    return GLib.markup_escape_text(template) % (name, *values)


def _package_available():
    try:
        # LC_ALL=C: apt translates the word "Candidate".
        result = subprocess.run(["apt-cache", "policy", ENGINE_PACKAGE], capture_output=True, text=True, timeout=20,
                                env={**os.environ, "LC_ALL": "C"})
    except (OSError, subprocess.SubprocessError):
        return False
    match = re.search(r"Candidate:\s*(\S+)", result.stdout)
    return bool(match) and match.group(1) != "(none)"


# What the applet is doing: {"model", "percent"} while it downloads a model, {}
# while it installs whisper.cpp, else None. The applet writes this file.
def _running_job():
    try:
        with open(os.path.join(GLib.get_user_cache_dir(), FOLDER, "job.json")) as file:
            return json.load(file)
    except (OSError, ValueError):
        return None


# Checks the setup by itself while the page is shown: whisper.cpp, the selected
# model, a recording program and, when text is typed, the typing tool. Each
# line says what is missing and offers the action that fixes it; the actions
# run in the applet, like the callbacks of normal settings buttons. Models that
# are downloaded but not selected get a line of their own to delete them.
class SetupStatus(SettingsWidget):
    def __init__(self, info, key, settings):
        super().__init__()
        self.set_orientation(Gtk.Orientation.VERTICAL)
        self.set_spacing(8)
        self.settings = settings
        self.timer_id = 0
        self.package = None   # None: not known yet.
        self.rows = {name: self._make_row() for name in ("engine", "recorder", "typing")}
        # One row for each downloaded model, for the selected one and for the one
        # that downloads: { model: row }, in the order shown.
        self.model_rows = {}
        self.models_box = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=8)
        for child in (self.rows["engine"]["box"], self.models_box, self.rows["recorder"]["box"],
                      self.rows["typing"]["box"]):
            self.pack_start(child, False, False, 0)
        self.proxy = Gio.DBusProxy.new_for_bus_sync(Gio.BusType.SESSION, Gio.DBusProxyFlags.NONE, None,
                                                    "org.Cinnamon", "/org/Cinnamon", "org.Cinnamon", None)
        settings.listen("model", lambda *args: self.check())
        settings.listen("insert-mode", lambda *args: self.check())
        self.connect("map", self.on_map)
        self.connect("unmap", self.on_unmap)
        threading.Thread(target=self._find_package, daemon=True).start()
        self._call("onSettingsOpened")

    def _make_row(self):
        box = Gtk.Box(spacing=10)
        icon = Gtk.Image()
        spinner = Gtk.Spinner()
        label = Gtk.Label(xalign=0, wrap=True)
        button = Gtk.Button(valign=Gtk.Align.CENTER)
        row = {"box": box, "icon": icon, "spinner": spinner, "label": label, "button": button, "action": None}
        button.connect("clicked", lambda b: self._run(row["action"]))
        box.pack_start(icon, False, False, 0)
        box.pack_start(spinner, False, False, 0)
        box.pack_start(label, True, True, 0)
        box.pack_end(button, False, False, 0)
        return row

    def _find_package(self):
        GLib.idle_add(self._package_found, _package_available())

    def _package_found(self, available):
        self.package = available
        self.check()
        return GLib.SOURCE_REMOVE

    # An action is the name of an applet callback or a function of this widget.
    def _run(self, action):
        if callable(action):
            action()
        else:
            self._call(action)

    def _call(self, callback):
        self.proxy.call("activateCallback",
                        GLib.Variant("(sss)", (callback, self.settings.uuid, str(self.settings.instance_id))),
                        Gio.DBusCallFlags.NONE, -1, None, None, None)
        GLib.timeout_add(500, self.check)

    def on_map(self, *args):
        self.check()
        if not self.timer_id:
            self.timer_id = GLib.timeout_add_seconds(CHECK_SECONDS, self.on_timer)

    def on_unmap(self, *args):
        if self.timer_id:
            GLib.source_remove(self.timer_id)
            self.timer_id = 0

    def on_timer(self):
        self.check()
        return GLib.SOURCE_CONTINUE

    # state: "ok", "missing" or "busy"; action: (button label, action for _run);
    # markup: whether `text` is Pango markup; enabled: whether the button works.
    def _show(self, row, state, text, action=None, markup=False, enabled=True):
        row["box"].show()
        row["icon"].set_from_icon_name("xsi-emblem-ok-symbolic" if state == "ok" else "xsi-dialog-warning-symbolic",
                                       Gtk.IconSize.MENU)
        row["icon"].set_visible(state != "busy")
        row["spinner"].set_visible(state == "busy")
        row["spinner"].props.active = state == "busy"
        if markup:
            row["label"].set_markup(text)
        else:
            row["label"].set_text(text)
        row["action"] = action[1] if action else None
        row["button"].set_visible(bool(action))
        row["button"].set_sensitive(enabled)
        if action:
            row["button"].set_label(action[0])

    def check(self):
        job = _running_job()
        self._check_engine(job)
        self._check_models(job)
        self._check_recorder()
        self._check_typing()
        return False

    def _check_engine(self, job):
        row = self.rows["engine"]
        server = shutil.which("whisper-server")
        cli = shutil.which("whisper-cli")
        if server and cli:
            self._show(row, "ok", _("whisper.cpp is installed (CLI and server)"))
        elif server:
            self._show(row, "ok", _("whisper.cpp is installed (server only)"))
        elif cli:
            self._show(row, "ok", _("whisper.cpp is installed (CLI only)"))
        elif job == {}:
            self._show(row, "busy", _("Installing whisper.cpp…"))
        elif self.package is None:
            self._show(row, "busy", _("Checking whether whisper.cpp can be installed…"))
        elif self.package:
            self._show(row, "missing", _("whisper.cpp is not installed"), (_("Install"), "onInstallEngineClicked"))
        else:
            self._show(row, "missing", _("whisper.cpp is not available for this system yet. "
                                         "It is offered by Ubuntu 26.04 and by Linux Mint releases based on it."))

    def _models_dir(self):
        return os.path.join(GLib.get_user_data_dir(), FOLDER, "models")

    # The downloaded models as { id: (path, size) }.
    def _downloaded_models(self):
        try:
            names = os.listdir(self._models_dir())
        except OSError:
            return {}
        found = {}
        for name in names:
            path = os.path.join(self._models_dir(), name)
            if re.fullmatch(r"ggml-.+\.bin", name) and os.path.getsize(path) > 0:
                found[name[5:-4]] = (path, os.path.getsize(path))
        return found

    # A row for every downloaded model, for the selected one and for the one
    # that is being downloaded, by size, as in the model list of the settings.
    # The applet runs one job at a time: while it does, no other download or
    # deletion of the selected model starts, so those buttons are off.
    def _check_models(self, job):
        selected = self.settings.get_value("model")
        downloading = job.get("model") if job else None
        idle = job is None
        found = self._downloaded_models()
        order = list(MODELS)
        ids = sorted(set(found) | {selected, downloading} - {None},
                     key=lambda m: (order.index(m) if m in order else len(order), found[m][1] if m in found else 0))
        if ids != list(self.model_rows):
            for child in self.models_box.get_children():
                child.destroy()
            self.model_rows = {}
            for model in ids:
                row = self._make_row()
                self.models_box.pack_start(row["box"], False, False, 0)
                row["label"].show()
                self.model_rows[model] = row
        for model in ids:
            row = self.model_rows[model]
            if model == downloading:
                self._show(row, "busy", model_markup(_("Downloading model %s… %d %%"), model, job["percent"]),
                           (_("Cancel"), "onCancelDownloadClicked"), markup=True)
            elif model in found:
                path, size = found[model]
                # The selected model may be loaded by the server: the applet deletes it.
                action = "onDeleteModelClicked" if model == selected else (lambda p=path: self._delete_file(p))
                self._show(row, "ok", model_markup(_("Model %s is downloaded (%d MB)"), model, round(size / 1e6)),
                           (_("Delete"), action), markup=True, enabled=model != selected or idle)
            else:
                size = f"{MODELS[model][1]} MB" if model in MODELS else "? MB"
                self._show(row, "missing", model_markup(_("Model %s is not downloaded (%s)"), model, size),
                           (_("Download"), "onDownloadModelClicked"), markup=True, enabled=idle)

    # Models that are not selected are not loaded, so the file can just go.
    def _delete_file(self, path):
        try:
            os.remove(path)
        except OSError:
            pass
        self.check()

    def _check_recorder(self):
        recorder = next((name for name in RECORDERS if shutil.which(name)), None)
        if recorder:
            self._show(self.rows["recorder"], "ok", _("Recording with %s") % recorder)
        else:
            self._show(self.rows["recorder"], "missing", _("No recording program found. Install pipewire-bin."))

    def _check_typing(self):
        row = self.rows["typing"]
        typing = self.settings.get_value("insert-mode") == "type"
        tool = "wtype" if os.environ.get("XDG_SESSION_TYPE") == "wayland" else "xdotool"
        if not typing:
            row["box"].hide()
        elif shutil.which(tool):
            self._show(row, "ok", _("Typing with %s") % tool)
        else:
            self._show(row, "missing", _("Typing the text needs %s. Install it.") % tool)
