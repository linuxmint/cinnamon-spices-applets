#!/usr/bin/python3
"""바로가기 메뉴의 오른쪽 클릭 작업 (이름 바꾸기, 새 폴더, 이동, 복사, 삭제)

  file_actions.py rename     대상
  file_actions.py new-folder 만들_위치
  file_actions.py move|copy  대상 목적_폴더
  file_actions.py delete     대상

메뉴(XWayland)와 따로 실행해야 입력창에서 한글이 정상으로 입력된다.
"""
import os
import shutil
import sys

import gi

gi.require_version("Gtk", "3.0")
from gi.repository import Gio, GLib, Gtk

from i18n import _

GROUP = "Desktop Entry"


def is_shortcut(path):
    return path.endswith(".desktop") and os.path.isfile(path)


def display_name(path):
    """메뉴에 보이는 이름"""
    if is_shortcut(path):
        try:
            return Gio.DesktopAppInfo.new_from_filename(path).get_name()
        except (TypeError, AttributeError):
            pass
    return os.path.basename(path)


def unique_path(directory, name):
    """덮어쓰지 않도록 '이름 (2)' 형식의 빈 경로"""
    stem, ext = os.path.splitext(name)
    if os.path.isdir(os.path.join(directory, name)) or not ext[1:].isalnum():
        stem, ext = name, ""
    path, number = os.path.join(directory, name), 2
    while os.path.lexists(path):
        path = os.path.join(directory, f"{stem} ({number}){ext}")
        number += 1
    return path


def check_name(name):
    name = name.strip()
    if not name or name in (".", "..") or "/" in name:
        raise ValueError(_("Invalid name. It cannot be empty or contain '/'."))
    return name


def check_destination(source, directory):
    if not os.path.isdir(directory):
        raise ValueError(_("No such folder: {path}").format(path=directory))
    real_source, real_directory = os.path.realpath(source), os.path.realpath(directory)
    if os.path.isdir(source) and os.path.commonpath([real_source, real_directory]) == real_source:
        raise ValueError(_("A folder cannot be moved or copied into itself."))


def move(source, directory):
    check_destination(source, directory)
    if os.path.realpath(os.path.dirname(source)) == os.path.realpath(directory):
        return source
    target = unique_path(directory, os.path.basename(source))
    relocate(source, target)
    return target


def copy(source, directory):
    check_destination(source, directory)
    target = unique_path(directory, os.path.basename(source))
    if os.path.isdir(source) and not os.path.islink(source):
        shutil.copytree(source, target, symlinks=True)
    else:
        shutil.copy2(source, target, follow_symlinks=False)
    write_icon(target, read_icon(source))
    return target


def read_icon(path):
    """지정한 아이콘 (Nemo의 metadata)"""
    info = Gio.File.new_for_path(path).query_info("metadata::*", Gio.FileQueryInfoFlags.NONE, None)
    keys = ("metadata::custom-icon", "metadata::custom-icon-name")
    return {key: info.get_attribute_string(key) for key in keys if info.get_attribute_string(key)}


def write_icon(path, icon):
    for key, value in icon.items():
        Gio.File.new_for_path(path).set_attribute_string(key, value, Gio.FileQueryInfoFlags.NONE, None)


def relocate(source, target):
    icon = read_icon(source)  # 옮기면 아이콘 정보가 따라오지 않을 수 있어 다시 적는다
    Gio.File.new_for_path(source).move(Gio.File.new_for_path(target), Gio.FileCopyFlags.NOFOLLOW_SYMLINKS)
    write_icon(target, icon)


def new_folder(directory, name):
    target = unique_path(directory, check_name(name))
    os.mkdir(target)
    return target


def rename(source, name):
    """바로가기는 메뉴에 보이는 이름(Name)을, 폴더와 파일은 파일 이름을 바꾼다"""
    if is_shortcut(source):
        name = name.strip()
        if not name:
            raise ValueError(_("The name is empty."))
        mode = os.stat(source).st_mode
        entry = GLib.KeyFile()
        entry.load_from_file(source, GLib.KeyFileFlags.KEEP_COMMENTS | GLib.KeyFileFlags.KEEP_TRANSLATIONS)
        for key in entry.get_keys(GROUP)[0]:
            if key.startswith("Name["):
                entry.remove_key(GROUP, key)
        entry.set_string(GROUP, "Name", name)
        entry.save_to_file(source)
        os.chmod(source, mode)
        return source
    name = check_name(name)
    if name == os.path.basename(source):
        return source
    target = unique_path(os.path.dirname(source), name)
    relocate(source, target)
    return target


def delete(source):
    Gio.File.new_for_path(source).trash(None)


def ask_name(title, value=""):
    dialog = Gtk.Dialog(title=title)
    dialog.add_buttons(_("Cancel"), Gtk.ResponseType.CANCEL, _("OK"), Gtk.ResponseType.OK)
    dialog.set_default_response(Gtk.ResponseType.OK)
    dialog.set_default_size(360, -1)
    entry = Gtk.Entry(text=value, activates_default=True, margin=12)
    dialog.get_content_area().add(entry)
    dialog.show_all()
    dialog.present()
    answer = entry.get_text() if dialog.run() == Gtk.ResponseType.OK else None
    dialog.destroy()
    return answer


def message(kind, buttons, text):
    dialog = Gtk.MessageDialog(message_type=kind, buttons=buttons, text=text)
    dialog.set_title(_("Shortcuts"))
    response = dialog.run()
    dialog.destroy()
    return response


def main(action, path, destination=None):
    if action == "rename":
        name = ask_name(_("Rename"), display_name(path))
        if name is not None:
            rename(path, name)
    elif action == "new-folder":
        name = ask_name(_("New folder"))
        if name is not None:
            new_folder(path, name)
    elif action == "move":
        move(path, destination)
    elif action == "copy":
        copy(path, destination)
    elif action == "delete":
        if os.path.isdir(path) and not os.path.islink(path) and os.listdir(path):
            question = _("Move the folder '{name}' and its {count} items to the Trash?").format(
                name=display_name(path), count=len(os.listdir(path)))
            if message(Gtk.MessageType.QUESTION, Gtk.ButtonsType.YES_NO, question) != Gtk.ResponseType.YES:
                return
        delete(path)


if __name__ == "__main__":
    try:
        main(*sys.argv[1:])
    except (OSError, ValueError, GLib.Error) as error:
        message(Gtk.MessageType.ERROR, Gtk.ButtonsType.OK, str(error))
        sys.exit(1)
