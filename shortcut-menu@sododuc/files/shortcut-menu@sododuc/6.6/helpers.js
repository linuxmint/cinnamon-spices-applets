const GLib = imports.gi.GLib;
const Gio = imports.gi.Gio;
const Gettext = imports.gettext;

var UUID = "shortcut-menu@sododuc";

Gettext.bindtextdomain(UUID, GLib.get_home_dir() + "/.local/share/locale");

// 원문은 영어. po/ 의 번역이 시스템 언어에 맞게 쓰인다
function _(text) {
    return Gettext.dgettext(UUID, text);
}

/**
 * Normalize a URI path, converting ~ to home directory and ensuring file:// prefix
 */
function normalizeUri(path) {
    if (!path) path = GLib.get_home_dir();

    if (path[0] == "~") {
        path = GLib.get_home_dir() + path.slice(1);
    }

    if (!path.startsWith("file://")) {
        path = "file://" + path;
    }

    return path;
}

/**
 * 앱의 .desktop 파일을 바로가기 폴더에 복사한다.
 * 같은 이름이 이미 있으면 덮어쓰지 않고 false 를 돌려준다.
 */
function addLauncher(desktopPath, folderUri) {
    let source = Gio.File.new_for_path(desktopPath);
    let target = Gio.File.new_for_uri(folderUri).get_child(source.get_basename());

    try {
        source.copy(target, Gio.FileCopyFlags.NONE, null, null);
    } catch (e) {
        if (e.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.EXISTS)) return false;
        throw e;
    }
    return true;
}
