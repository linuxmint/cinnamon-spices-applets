#!/usr/bin/python3
"""AppImage / .desktop 文件解析与图标提取。

纯函数模块，无 Gtk 依赖，供 widgets.py 的设置界面调用。
"""
import os
import re
import shutil
import subprocess
import tempfile
import gi

from gi.repository import GLib


def parse_desktop_file(path):
    """解析 .desktop 文件，返回 {name, icon, command, type}；失败返回 None。"""
    kf = GLib.KeyFile()
    try:
        kf.load_from_file(path, GLib.KeyFileFlags.NONE)
    except GLib.Error:
        return None

    def get(key):
        # 优先本地化名称（Name[zh_CN]），回退到 Name
        try:
            return kf.get_locale_string('Desktop Entry', key, None)
        except GLib.Error:
            try:
                return kf.get_string('Desktop Entry', key)
            except GLib.Error:
                return ''

    name = get('Name')
    icon = get('Icon') or 'application-x-executable'
    command = get('Exec')
    # 去掉 Exec 中的 %u %U %f %F 等占位符
    command = re.sub(r'\s+%[uUfFiIcCkK]', '', command).strip()
    command = re.sub(r'%[uUfFiIcCkK]', '', command).strip()

    if not name or not command:
        return None
    return {'name': name, 'icon': icon, 'command': command, 'type': 'command'}


# AppImage 文件名的常见架构/平台后缀
APPIMAGE_ARCH_SUFFIXES = (
    '-x86_64', '-aarch64', '-i386', '-i686', '-x64', '-amd64',
    '-arm64', '-armhf', '-universal',
    '_x86_64', '_aarch64', '_i386', '_i686', '_x64', '_amd64',
    '_arm64', '_armhf',
)
APPIMAGE_PLATFORM_SUFFIXES = (
    '-linux', '-mac', '-macos', '-darwin', '-windows', '-win',
    '_linux', '_mac', '_macos', '_windows', '_win',
)


def parse_appimage_file(path):
    """从 AppImage 文件路径生成菜单项数据，返回 {name, icon, command}。"""
    base = os.path.basename(path)
    # 去掉 .AppImage 后缀（大小写不敏感）
    if base.lower().endswith('.appimage'):
        base = base[:base.lower().rfind('.appimage')]
    # 去掉架构/平台后缀与末尾版本号（如 -x86_64、-linux、-1.2.3）
    lowered = base.lower()
    for suffix in APPIMAGE_ARCH_SUFFIXES:
        if lowered.endswith(suffix):
            base = base[:-len(suffix)]
            lowered = base.lower()
            break
    for suffix in APPIMAGE_PLATFORM_SUFFIXES:
        if lowered.endswith(suffix) and len(base) > len(suffix):
            base = base[:-len(suffix)]
            break
    base = re.sub(r'[-_]\d+(\.\d+)*$', '', base)
    name = base or os.path.basename(path)

    # 同目录下找同名图标（appimaged 导出的常见布局）
    icon = 'application-x-executable'
    stem = os.path.splitext(os.path.basename(path))[0]
    folder = os.path.dirname(path)
    for ext in ('.png', '.svg', '.xpm'):
        candidate = os.path.join(folder, stem + ext)
        if os.path.isfile(candidate):
            icon = candidate
            break

    if icon == 'application-x-executable':
        extracted = extract_appimage_icon(path, name)
        if extracted:
            icon = extracted

    return {'name': name, 'icon': icon,
            'command': GLib.shell_quote(path)}


def _appimage_icon_candidates(icon_name):
    """根据内嵌 .desktop 的 Icon 值，生成包内图标候选路径（按优先级排序）。"""
    candidates = ['.DirIcon']
    if icon_name:
        icon_name = icon_name.strip()
        if icon_name.startswith('/'):
            candidates.append(icon_name.lstrip('/'))
        else:
            stem = icon_name
            if '.' in os.path.basename(stem):
                candidates.append(stem)
                stem = os.path.splitext(stem)[0]
            candidates += [stem + '.png', stem + '.svg', stem + '.xpm']
            for size in ('512x512', '256x256', '128x128',
                         '64x64', '48x48'):
                candidates.append(
                    'usr/share/icons/hicolor/%s/apps/%s.png' % (size, stem))
            candidates.append(
                'usr/share/icons/hicolor/scalable/apps/%s.svg' % stem)
            candidates.append('usr/share/pixmaps/%s.png' % stem)
    seen = set()
    ordered = []
    for candidate in candidates:
        if candidate and candidate not in seen:
            seen.add(candidate)
            ordered.append(candidate)
    return ordered


def extract_appimage_icon(appimage_path, app_name, timeout=10):
    """用 --appimage-extract 从包内取图标，存到 ~/.local/share/icons。

    先取内嵌 .desktop 读 Icon 键，再按候选路径取图标文件。
    成功返回存好的图标绝对路径，失败返回 None。"""
    dest_dir = os.path.expanduser('~/.local/share/icons')
    try:
        os.makedirs(dest_dir, exist_ok=True)
    except OSError:
        return None
    if not os.access(appimage_path, os.X_OK | os.R_OK):
        return None

    tmp = tempfile.mkdtemp(prefix='appimage-icon-')
    squashfs_root = os.path.join(tmp, 'squashfs-root')
    try:
        # 部分 runtime 的 --appimage-extract 只接受单个参数，逐个调用
        for pattern in ('*.desktop', '.DirIcon'):
            try:
                subprocess.run(
                    [appimage_path, '--appimage-extract', pattern],
                    cwd=tmp, stdout=subprocess.DEVNULL,
                    stderr=subprocess.DEVNULL, timeout=timeout, check=False)
            except (OSError, subprocess.SubprocessError):
                return None

        icon_name = ''
        for root, _dirs, files in os.walk(tmp):
            for filename in files:
                if filename.endswith('.desktop'):
                    kf = GLib.KeyFile()
                    try:
                        kf.load_from_file(os.path.join(root, filename),
                                          GLib.KeyFileFlags.NONE)
                        icon_name = kf.get_string(
                            'Desktop Entry', 'Icon')
                    except GLib.Error:
                        pass
                    break
            if icon_name:
                break

        # 第二步：按候选路径取图标（第一步已命中的直接用）；
        # .DirIcon 常是多级悬空链，追踪缺失环节继续提取
        if not os.path.isdir(squashfs_root):
            squashfs_root = tmp
        wanted = list(_appimage_icon_candidates(icon_name))
        tried = set()
        attempted = set()
        real = None
        for _round in range(30):
            for candidate_path in _pick_extracted_icons(tmp, icon_name):
                if candidate_path in tried:
                    continue
                tried.add(candidate_path)
                real = _resolve_icon_file(candidate_path, squashfs_root)
                if real is not None:
                    break
                missing = _missing_link_target(candidate_path,
                                               squashfs_root)
                if missing and missing not in wanted:
                    wanted.append(missing)
            if real is not None:
                break
            nxt = None
            for candidate in wanted:
                if (candidate not in attempted
                        and not _extracted_has_relpath(tmp, candidate)):
                    nxt = candidate
                    break
            if nxt is None:
                break
            attempted.add(nxt)
            try:
                subprocess.run(
                    [appimage_path, '--appimage-extract', nxt],
                    cwd=tmp, stdout=subprocess.DEVNULL,
                    stderr=subprocess.DEVNULL, timeout=timeout,
                    check=False)
            except (OSError, subprocess.SubprocessError):
                return None
        if real is None:
            return None

        safe_name = re.sub(r'[^A-Za-z0-9._-]', '_', app_name or 'appimage')
        ext = os.path.splitext(real)[1] or '.png'
        dest = os.path.join(dest_dir, safe_name + ext)
        try:
            shutil.copyfile(real, dest)
        except OSError:
            return None
        return dest
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


def _extracted_has_basename(tmpdir, inner_path):
    """已解出的文件里是否有该包内路径的文件名（避免重复提取）。"""
    target = os.path.basename(inner_path).lower()
    for _root, _dirs, files in os.walk(tmpdir):
        for filename in files:
            if filename.lower() == target:
                return True
    return False


def _resolve_icon_file(path, squashfs_root=None):
    """跟随 symlink 链（如 AppImage 内常见的 .DirIcon 多级链接），返回真实文件。

    包内绝对路径按 squashfs 根目录换算。解析失败返回 None。"""
    try:
        current = path
        for _i in range(8):
            if os.path.islink(current):
                target = os.readlink(current)
                if os.path.isabs(target):
                    if squashfs_root:
                        target = os.path.join(squashfs_root,
                                              target.lstrip('/'))
                else:
                    target = os.path.normpath(
                        os.path.join(os.path.dirname(current), target))
                current = target
                continue
            if os.path.isfile(current):
                return current
            return None
    except OSError:
        pass
    return None


def _missing_link_target(path, squashfs_root):
    """找出 symlink 链上第一个缺失的环节，转成包内相对路径返回。

    无缺失（已解析或非链接）时返回 None，调用方可据此继续提取。"""
    try:
        current = path
        for _i in range(8):
            if os.path.islink(current):
                target = os.readlink(current)
                if os.path.isabs(target):
                    target = os.path.join(squashfs_root, target.lstrip('/'))
                else:
                    target = os.path.normpath(
                        os.path.join(os.path.dirname(current), target))
                if os.path.lexists(target):
                    current = target
                    continue
                try:
                    return os.path.relpath(target, squashfs_root)
                except ValueError:
                    return os.path.basename(target)
            return None
    except OSError:
        pass
    return None


def _extracted_has_relpath(tmpdir, inner_path):
    """包内路径是否已解出（按 squashfs 相对路径精确判断）。"""
    for base in (os.path.join(tmpdir, 'squashfs-root'), tmpdir):
        try:
            if os.path.exists(os.path.join(base, inner_path)):
                return True
        except (OSError, ValueError):
            pass
    # 纯文件名模式（如 .DirIcon）：退化为按文件名判断
    if '/' not in inner_path.strip('/'):
        return _extracted_has_basename(tmpdir, inner_path)
    return False


def _pick_extracted_icons(tmpdir, icon_name):
    """从已解出的文件里按优先级返回候选图标列表：同名优先，其次 .DirIcon。"""
    stem = ''
    if icon_name:
        stem = os.path.splitext(
            os.path.basename(icon_name.strip()))[0].lower()
    same = []
    diricon = None
    others = []
    for root, _dirs, files in os.walk(tmpdir):
        for filename in files:
            lower = filename.lower()
            full = os.path.join(root, filename)
            if lower == '.diricon':
                diricon = full
                continue
            if not lower.endswith(('.png', '.svg', '.xpm')):
                continue
            if stem and os.path.splitext(lower)[0] == stem:
                same.append(full)
            else:
                others.append(full)
    same.sort(key=lambda p: ({'.svg': 0, '.png': 1, '.xpm': 2}.get(
        os.path.splitext(p)[1].lower(), 3), p))
    ranked = same + ([diricon] if diricon else []) + sorted(others)
    return ranked

