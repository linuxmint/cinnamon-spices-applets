#!/usr/bin/python3
"""设置说明页"打开 README"按钮（settings-schema.json 的 open-readme 部件）。

点击时把包内 README.md 与 README.en.md **都**渲染成 HTML 写到本扩展目录
（README.html / README.en.html），并用"默认网页浏览器"打开中文版。两页互链
改写为指向渲染版（README.en.md → README.en.html），浏览器里切换中英文打开
的都是排版后的页面。浏览器不走 text/html mime 关联（可能被指到编辑器/
播放器而非浏览器），而是解析 xdg-settings 的 default-web-browser 用 GIO
启动，拿不到才逐级兜底 xdg-open / gio open。

优先用 python3-markdown 渲染；未安装时退回内置简易转换器（标题/表格/列表/
代码块/粗体/行内代码/链接/图片），保证任何配置都能出可读页面。

扩展目录只读（系统级安装 /usr/share/cinnamon/applets）时写不进去，两个页面
一起回退到缓存目录 ~/.cache/ActionCenter@yoo/（同一目录互链才有效）。

（新部件独立成文件并在 schema 指向本文件，见 AGENTS.md Python 侧铁律）
"""
import gettext
import os
import re
import subprocess
import sys

# Gtk 必须自己导入：widgets_common 里的 import 不会进入本文件命名空间
import gi
gi.require_version("Gtk", "3.0")
from gi.repository import Gio, GLib, Gtk

# xlet-settings 用 spec_from_file_location 按路径加载本文件，不会把本目录加进
# sys.path；widgets_common 必须先于下方 ensure 被找到，只能先内联插路径。
_applet_dir = os.path.dirname(os.path.abspath(__file__))
if _applet_dir not in sys.path:
    sys.path.insert(0, _applet_dir)

from widgets_common import UUID, ensure_applet_dir_on_path

ensure_applet_dir_on_path()

from JsonSettingsWidgets import SettingsWidget

# 显式绑定 applet 翻译（对导入顺序免疫）：Cinnamon 的 KeybindingWidgets /
# ChooserButtonWidgets 在被导入时会 gettext.install("cinnamon") 覆盖 builtins._，
# 依赖 widgets_common 的 install 隐式绑定会让整页文案退回英文
_ = gettext.translation(UUID, GLib.get_user_data_dir() + '/locale',
                        fallback=True).gettext

# (源 markdown, 渲染产物)：中文主文档 + 英文版，两页互链均指向渲染产物
_DOCS = [('README.md', 'README.html'), ('README.en.md', 'README.en.html')]


def _relink(html):
    """页面互链改指向渲染版：README.en.md → README.en.html、README.md → README.html。

    "README.md" 不是 "README.en.md" 的子串，两条替换互不影响。
    """
    html = html.replace('href="README.en.md"', 'href="README.en.html"')
    html = html.replace('href="README.md"', 'href="README.html"')
    return html


def _render_docs(target_dir):
    """渲染全部文档写进 target_dir，返回 (中文版路径, 失败原因 or None)。"""
    pages = []
    for src_name, out_name in _DOCS:
        src = os.path.join(_applet_dir, src_name)
        try:
            with open(src, encoding='utf-8') as f:
                text = f.read()
        except OSError as e:
            return None, '无法读取 %s: %s' % (src, e)
        title = re.search(r'^#\s+(.+)$', text, re.M)
        html = _TEMPLATE % (title.group(1).strip() if title else src_name,
                            _CSS, _render(text))
        pages.append((out_name, _relink(html)))
    for out_name, html in pages:
        try:
            with open(os.path.join(target_dir, out_name), 'w',
                      encoding='utf-8') as f:
                f.write(html)
        except OSError as e:
            return None, '写入 %s 失败: %s' % (out_name, e)
    return os.path.join(target_dir, 'README.html'), None

_CSS = """\
body{font-family:system-ui,-apple-system,'Segoe UI',Roboto,'Noto Sans CJK SC',sans-serif;
max-width:860px;margin:0 auto;padding:24px 20px 64px;line-height:1.65;color:#1f2328}
h1,h2{border-bottom:1px solid #d8dee4;padding-bottom:.3em}
h2{margin-top:2em}h3{margin-top:1.5em}
table{border-collapse:collapse;width:100%;margin:1em 0}
th,td{border:1px solid #d8dee4;padding:6px 10px;text-align:left;vertical-align:top}
th{background:#f6f8fa}
code{background:#f0f1f2;border-radius:4px;padding:1px 5px;
font-family:'JetBrains Mono','Noto Sans Mono',monospace;font-size:.92em}
pre{background:#f6f8fa;border:1px solid #d8dee4;border-radius:8px;
padding:12px 14px;overflow-x:auto}
pre code{background:none;padding:0}
blockquote{border-left:4px solid #d0d7de;margin:0;padding:2px 14px;color:#59636e}
img{max-width:100%}
a{color:#0969da;text-decoration:none}a:hover{text-decoration:underline}
hr{border:0;border-top:1px solid #d8dee4;margin:2em 0}
@media (prefers-color-scheme:dark){body{color:#e6e8eb;background:#0d1117}
h1,h2{border-color:#30363d}th{background:#161b22}th,td{border-color:#30363d}
code{background:#21262d}pre{background:#161b22;border-color:#30363d}
blockquote{border-color:#30363d;color:#9ea7b3}hr{border-color:#30363d}
a{color:#58a6ff}}
"""

_TEMPLATE = '<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8">\
<meta name="viewport" content="width=device-width, initial-scale=1">\
<title>%s</title><style>%s</style></head><body>%s</body></html>'


def _inline(s):
    """行内元素：图片链接、链接、粗体、行内代码。输入需已转义 HTML。"""
    s = re.sub(r'\[!\[([^\]]*)\]\(([^)\s]+)\)\]\(([^)\s]+)\)',
               r'<a href="\3"><img src="\2" alt="\1"></a>', s)
    s = re.sub(r'`([^`]+)`', r'<code>\1</code>', s)
    s = re.sub(r'\*\*([^*]+)\*\*', r'<strong>\1</strong>', s)
    s = re.sub(r'\[([^\]]+)\]\(([^)\s]+)\)', r'<a href="\2">\1</a>', s)
    return s


def _render_fallback(text):
    """无 python3-markdown 时的简易转换器：覆盖 README 用到的全部语法。"""
    out, i, lines = [], 0, text.splitlines()
    while i < len(lines):
        ln = lines[i]
        if ln.startswith('```'):                      # 围栏代码块
            lang = ln[3:].strip()
            i += 1
            code = []
            while i < len(lines) and not lines[i].startswith('```'):
                code.append(lines[i]); i += 1
            i += 1
            cls = ' class="language-%s"' % lang if lang else ''
            out.append('<pre><code%s>%s</code></pre>' % (
                cls, '\n'.join(code).replace('&', '&amp;')
                     .replace('<', '&lt;').replace('>', '&gt;')))
            continue
        m = re.match(r'^(#{1,6})\s+(.*)$', ln)        # 标题
        if m:
            lv = len(m.group(1))
            out.append('<h%d>%s</h%d>' % (lv, _inline(m.group(2)), lv))
            i += 1; continue
        if re.match(r'^\s*[-*_]{3,}\s*$', ln):        # 分隔线
            out.append('<hr>'); i += 1; continue
        if ln.lstrip().startswith('|') and i + 1 < len(lines) and \
                re.match(r'^\s*\|[\s:|-]+\|\s*$', lines[i + 1]):  # 表格
            head = [c.strip() for c in ln.strip().strip('|').split('|')]
            i += 2
            rows = []
            while i < len(lines) and lines[i].lstrip().startswith('|'):
                rows.append([c.strip() for c in
                             lines[i].strip().strip('|').split('|')])
                i += 1
            th = ''.join('<th>%s</th>' % _inline(c) for c in head)
            trs = ''.join('<tr>%s</tr>' % ''.join(
                '<td>%s</td>' % _inline(c) for c in r) for r in rows)
            out.append('<table><thead><tr>%s</tr></thead><tbody>%s</tbody>'
                       '</table>' % (th, trs))
            continue
        if re.match(r'^\s*[-*]\s+', ln):              # 无序列表
            items = []
            while i < len(lines) and re.match(r'^\s*[-*]\s+', lines[i]):
                items.append(re.sub(r'^\s*[-*]\s+', '', lines[i])); i += 1
            out.append('<ul>%s</ul>' % ''.join(
                '<li>%s</li>' % _inline(x) for x in items))
            continue
        if re.match(r'^\s*\d+\.\s+', ln):             # 有序列表
            items = []
            while i < len(lines) and re.match(r'^\s*\d+\.\s+', lines[i]):
                items.append(re.sub(r'^\s*\d+\.\s+', '', lines[i])); i += 1
            out.append('<ol>%s</ol>' % ''.join(
                '<li>%s</li>' % _inline(x) for x in items))
            continue
        if ln.strip().startswith('>'):                # 引用
            quote = []
            while i < len(lines) and lines[i].strip().startswith('>'):
                quote.append(lines[i].lstrip()[1:].strip()); i += 1
            out.append('<blockquote>%s</blockquote>' %
                       _inline(' '.join(quote)))
            continue
        if not ln.strip():                            # 空行
            i += 1; continue
        para = []                                     # 普通段落（连续行）
        while i < len(lines) and lines[i].strip() and \
                not re.match(r'^(#|```|\||\s*[-*]\s|\s*\d+\.\s|>)', lines[i]) \
                and not re.match(r'^\s*[-*_]{3,}\s*$', lines[i]):
            para.append(lines[i].strip()); i += 1
        out.append('<p>%s</p>' % _inline(' '.join(para)))
    return '\n'.join(out)


def _render(text):
    try:
        import markdown
        return markdown.markdown(text, extensions=['tables', 'fenced_code'])
    except Exception:
        return _render_fallback(text)


def _open_in_browser(path):
    """用"默认网页浏览器"打开，而不是 xdg-open。

    xdg-open 走 file 的 mime 关联（text/html），用户把它指给编辑器/音乐
    播放器时 README 就不会出现在浏览器里；这里直接解析 xdg-settings 的
    default-web-browser 用 GIO 启动，拿不到才逐级兜底。返回是否已启动。
    """
    uri = GLib.filename_to_uri(path, None)
    browser = ''
    try:
        r = subprocess.run(['xdg-settings', 'get', 'default-web-browser'],
                           capture_output=True, text=True, timeout=5)
        browser = (r.stdout or '').strip()
    except Exception:
        pass
    if browser.endswith('.desktop'):
        try:
            app = Gio.DesktopAppInfo.new(browser)
            if app is not None and app.launch_uris([uri], None):
                return True
        except Exception:
            pass
    for cmd in (['xdg-open', uri], ['gio', 'open', uri]):
        try:
            subprocess.Popen(cmd, stdout=subprocess.DEVNULL,
                             stderr=subprocess.DEVNULL,
                             start_new_session=True)
            return True
        except Exception:
            continue
    return False


class ReadmeButton(SettingsWidget):
    def __init__(self, info, key, settings):
        super().__init__()
        self.key = key
        self.settings = settings

        self.set_orientation(Gtk.Orientation.HORIZONTAL)
        self.set_spacing(8)

        btn = Gtk.Button(label=_('Open README in Browser'))
        btn.set_tooltip_text(_('Renders README.md to HTML and opens the '
                               'default browser'))
        btn.connect('clicked', self._on_clicked)
        self.pack_start(btn, False, False, 0)

    def _on_clicked(self, btn):
        # 两个文档都渲染、写同一目录（互链才有效）；扩展目录只读（系统级
        # 安装）时整体回退缓存目录
        target, err = _render_docs(_applet_dir)
        if target is None:
            cache = os.path.join(GLib.get_user_cache_dir(), 'ActionCenter@yoo')
            os.makedirs(cache, exist_ok=True)
            target, err = _render_docs(cache)
        if target is None:
            print('QS readme_button: %s' % err, file=sys.stderr)
            return
        if not _open_in_browser(target):
            print('QS readme_button: 浏览器启动失败，文件在 ' + target,
                  file=sys.stderr)
