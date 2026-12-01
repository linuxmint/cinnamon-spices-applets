#!/usr/bin/python3
"""设置 Help 页「打开 README 文档」部件（settings-schema.json 的 open_readme，type: custom）。

点击时把 README.md 与 README.en.md **现场**渲染成 HTML 写到 applet 目录，再用默认网页
浏览器打开——README 改动即时生效，不存在预渲染产物过期的问题。两页互链改写为指向
渲染版，浏览器里切换中英文打开的都是排版后的页面。

浏览器不走 text/html mime 关联（可能被指到编辑器而非浏览器），而是解析 xdg-settings
的 default-web-browser 用 GIO 启动，拿不到才逐级兜底 xdg-open / gio open。

优先用 python3-markdown 渲染；未安装时退回内置简易转换器（标题/表格/列表/代码块/
粗体/行内代码/链接/引用/分隔线）。applet 目录只读（系统级安装）时，两个页面一起
回退 ~/.cache/<UUID>/（互链同目录才有效）。
"""
import os
import re
import subprocess
import sys

import gi
gi.require_version("Gtk", "3.0")
from gi.repository import GLib, Gio, Gtk

from JsonSettingsWidgets import SettingsWidget

UUID = 'ShutdownMenu-change@yoo'

# 本文件位于 settings_widgets/ 内，文档与渲染产物都在上一级（applet 根目录）
APPLET_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

# (源 markdown, 渲染产物, html lang)：中文主文档 + 英文版，两页互链均指向渲染产物
_DOCS = [('README.md', 'README.html', 'zh-CN'),
         ('README.en.md', 'README.en.html', 'en')]


def _relink(html):
    """页面互链改指向渲染版：README.en.md → README.en.html、README.md → README.html。

    "README.md" 不是 "README.en.md" 的子串，两条替换互不影响。
    """
    html = html.replace('href="README.en.md"', 'href="README.en.html"')
    html = html.replace('href="README.md"', 'href="README.html"')
    return html


def _escape_angle_brackets(text):
    """把正文里裸露的尖括号转义成实体——python-markdown 会把 `<foo>` 当原生
    HTML 标签吞掉，浏览器里整段文字消失。围栏代码块与行内代码不动（markdown
    自己会转义，预转义会变 &amp;lt; 双重转义乱码）。"""
    out, in_fence = [], False
    for ln in text.split('\n'):
        if ln.lstrip().startswith('```'):
            in_fence = not in_fence
            out.append(ln)
            continue
        if in_fence:
            out.append(ln)
            continue
        # 按反引号分段：奇数段是行内代码不转义，偶数段是正文转义
        segs = ln.split('`')
        for i in range(0, len(segs), 2):
            segs[i] = segs[i].replace('<', '&lt;')
        out.append('`'.join(segs))
    return '\n'.join(out)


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

_TEMPLATE = ('<!DOCTYPE html><html lang="%s"><head><meta charset="utf-8">'
             '<meta name="viewport" content="width=device-width, initial-scale=1">'
             '<title>%s</title><style>%s</style></head><body>%s</body></html>')


def _inline(s):
    """行内元素：链接、粗体、行内代码。行内代码内容必须 HTML 转义。"""
    s = re.sub(r'`([^`]+)`',
               lambda m: '<code>%s</code>' % m.group(1)
               .replace('&', '&amp;').replace('<', '&lt;').replace('>', '&gt;'), s)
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
        m = re.match(r'^(#{1,6})\s+(.*)$', ln)        # 标题（带锚点 id 供目录跳转）
        if m:
            lv = len(m.group(1))
            out.append('<h%d id="%s">%s</h%d>' % (
                lv, _slugify(m.group(2)), _inline(m.group(2)), lv))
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
            out.append('<table><thead><tr>%s</thead><tbody>%s</tbody>'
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


def _slugify(text):
    """标题转锚点 id：保留中文等 Unicode 字母数字，剥离 emoji/标点，空格转连字符。

    python-markdown 的 toc 扩展与回退转换器共用本规则，保证两条渲染路径
    生成的目录锚点一致（默认 slugify 会把中文整体丢掉，不可用）。
    """
    s = re.sub(r'[^\w\s-]', '', text, flags=re.UNICODE).strip().lower()
    # 每个空格各转一个连字符（与 GitHub 惯例一致，"a & b" -> "a--b"）
    return re.sub(r'\s', '-', s)


def _render(text):
    try:
        import markdown
        # toc 扩展为标题生成 id，目录锚点才能跳转；slugify 换成 Unicode 版本
        return markdown.markdown(
            text, extensions=['tables', 'fenced_code', 'toc'],
            extension_configs={'toc': {'slugify': lambda v, sep: _slugify(v)}})
    except Exception:
        return _render_fallback(text)


def _render_docs(target_dir):
    """渲染全部文档写进 target_dir，返回 (中文版路径, 失败原因 or None)。"""
    pages = []
    for src_name, out_name, lang in _DOCS:
        src = os.path.join(APPLET_DIR, src_name)
        try:
            with open(src, encoding='utf-8') as f:
                text = f.read()
        except OSError as e:
            return None, _('Cannot read README: %s') % e
        text = _escape_angle_brackets(text)
        title = re.search(r'^#\s+(.+)$', text, re.M)
        html = _TEMPLATE % (lang,
                            title.group(1).strip() if title else src_name,
                            _CSS, _render(text))
        pages.append((out_name, _relink(html)))
    for out_name, html in pages:
        try:
            with open(os.path.join(target_dir, out_name), 'w',
                      encoding='utf-8') as f:
                f.write(html)
        except OSError as e:
            return None, _('Cannot write README: %s') % e
    return os.path.join(target_dir, 'README.html'), None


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

        btn = Gtk.Button(label=_('Open README'))
        btn.connect('clicked', self._on_clicked)
        self.pack_start(btn, False, False, 0)

    def _show_error(self, secondary):
        """渲染或启动失败时给出可见反馈，并留一条 stderr 日志。"""
        print('ShutdownMenu-change readme_button: %s' % secondary,
              file=sys.stderr)
        try:
            dlg = Gtk.MessageDialog(
                transient_for=self.get_toplevel(), modal=True,
                message_type=Gtk.MessageType.ERROR,
                buttons=Gtk.ButtonsType.OK, text=_('Failed to open README'))
            dlg.format_secondary_text(secondary)
            dlg.run()
            dlg.destroy()
        except Exception:
            pass

    def _on_clicked(self, btn):
        # 两个文档都渲染、写同一目录（互链才有效）；applet 目录只读（系统级
        # 安装）时整体回退缓存目录
        target, err = _render_docs(APPLET_DIR)
        if target is None:
            cache = os.path.join(GLib.get_user_cache_dir(), UUID)
            try:
                os.makedirs(cache, exist_ok=True)
            except OSError:
                self._show_error(err)
                return
            target, err = _render_docs(cache)
        if target is None:
            self._show_error(err)
            return
        if not _open_in_browser(target):
            self._show_error(_('Failed to launch browser. Rendered file: %s')
                             % target)
