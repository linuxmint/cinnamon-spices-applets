#!/usr/bin/python3
"""屏幕取色辅助进程（吸管按钮调用）。

为什么要独立进程：CJS 里拿不到 Cinnamon 外壳窗口的 GdkWindow，
gdk_seat_grab 只能抓在根窗口上，事件根本不会送回 St 的 actor 树
（实测点下去收不到 button-press）。所以照 Gpick 的做法：自己开一个
无内容的 override-redirect 全屏窗口，在**自己的窗口**上抓 seat，
这样压在最上面的应用窗口也照样能收到点击。

用法：python3 pick_point.py
输出（一行，stdout）：
    #rrggbb X Y     取到颜色
    CANCEL          用户按 Esc / 右键取消
    TIMEOUT         60 秒没动
"""
import sys

import gi
gi.require_version('Gtk', '3.0')
from gi.repository import Gtk, Gdk, GLib

TIMEOUT_SEC = 60


def _hex(b):
    return '#%02x%02x%02x' % (b[0] & 255, b[1] & 255, b[2] & 255)


def _pixel(x, y):
    """读屏幕某点颜色（Gdk 直接抓根窗口，1 像素）。"""
    root = Gdk.get_default_root_window()
    pb = Gdk.pixbuf_get_from_window(root, int(x), int(y), 1, 1)
    px = pb.get_pixels()
    # PyGObject 给 3 字节 RGB；个别版本返回 (ok, bytes)
    b = px if len(px) == 3 else px[1]
    return _hex(b)


def main():
    # 窗口只当抓取的"锚点"：seat.grab 之后事件全部重定向到它，
    # 跟窗口大小/位置无关，所以用 1x1 + 透明即可——之前用 fullscreen 的空窗口，
    # GTK 会把它没画到的区域涂成黑色，左上角就露出一块黑块。
    win = Gtk.Window(type=Gtk.WindowType.POPUP)
    win.set_app_paintable(True)
    win.set_keep_above(True)
    win.set_accept_focus(False)
    win.set_decorated(False)
    win.set_skip_taskbar_hint(True)
    win.set_skip_pager_hint(True)
    win.set_default_size(1, 1)
    win.set_size_request(1, 1)
    win.move(0, 0)
    win.set_opacity(0.0)

    def finish(line):
        print(line, flush=True)
        Gtk.main_quit()

    def on_press(_w, event):
        if event.button == 3:
            finish('CANCEL')
            return True
        x, y = int(event.x_root), int(event.y_root)
        try:
            finish('%s %d %d' % (_pixel(x, y), x, y))
        except Exception as e:
            print('ERR %s' % e, flush=True)
            Gtk.main_quit()
        return True

    def on_key(_w, event):
        if event.keyval == Gdk.KEY_Escape:
            finish('CANCEL')
            return True
        return False

    def on_timeout():
        finish('TIMEOUT')
        return False

    win.connect('button-press-event', on_press)
    win.connect('key-press-event', on_key)
    win.show_all()
    # 输入形状清空：窗口对命中测试透明，不影响别的程序判断"点在谁身上"
    try:
        win.input_shape_combine_region(None, 0, 0)
    except Exception:
        pass
    # 抓 seat：键盘+指针全抓，点哪都收得到。
    # 故意传 None 光标（用系统当前指针）：早前传 crosshair 会把 X 根窗口的光标
    # 改成十字且残留，设置窗口里一直显示叉形，得不偿失——只取色不需要准星。
    disp = Gdk.Display.get_default()
    seat = disp.get_default_seat()
    # 优先全抓（指针+键盘，Esc 可取消）；失败再退化为只抓指针（输入法常年占键盘时）。
    # 注意：gdk_seat_grab 返回的是 **Gdk.GrabStatus 枚举**，SUCCESS 的值是 0，
    # 不能当布尔用（当布尔会把成功误判成失败）。目标窗口也必须是自己的窗口：
    # 抓根窗口会拿 GDK_GRAB_NOT_VIEWABLE。
    win_gdk = win.get_window()
    status = None
    for caps in (Gdk.SeatCapabilities.ALL, Gdk.SeatCapabilities.POINTER):
        try:
            status = seat.grab(win_gdk, caps, False, None, None, None, None)
        except Exception as e:
            print('GRABERR %s' % e, flush=True)
            status = None
        if status == Gdk.GrabStatus.SUCCESS:
            break
    if status != Gdk.GrabStatus.SUCCESS:
        # 指针也被别人占着（录屏/另一个拾取器）：立刻回报，别让用户干等 60s
        print('BUSY', flush=True)
        Gtk.main_quit()
        return
    GLib.timeout_add_seconds(TIMEOUT_SEC, on_timeout)
    Gtk.main()
    # 退出会销毁窗口，抓取随之释放
    print('DONE', flush=True)


if __name__ == '__main__':
    try:
        main()
    except Exception as e:
        print('ERR %s' % e, flush=True)
        sys.exit(1)