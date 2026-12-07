"""gettext：Cinnamon 安裝 Spices 時把 po/*.po 編譯到 ~/.local/share/locale/<語系>/LC_MESSAGES/<UUID>.mo。找不到時退回英文原文。

語言可由設定覆寫（config 鍵 ui_language）：
  "system"（預設）依系統語系；"en" 英文原文；"zh_TW"、"zh_CN"、"ja" 等直接指定 po 檔名對應的語系。
環境變數 HEALTHTICK_LANGUAGE 在行程啟動時給初始值（applet 啟動設定／統計視窗時帶入）；
HEALTHTICK_LOCALEDIR 可改目錄（測試用）。長駐的資料服務用 set_language() 隨設定即時切換。
"""
import gettext
import os

UUID = "healthtick-cinnamon@KanTakahiro"
SYSTEM = "system"

# (代碼, 顯示名稱)：名稱用各語言的自稱，不翻譯
LANGUAGES = [("en", "English"), ("zh_TW", "繁體中文"), ("zh_CN", "简体中文"), ("ja", "日本語")]

_translation = gettext.NullTranslations()


def _localedir():
    return os.environ.get("HEALTHTICK_LOCALEDIR") or os.path.expanduser("~/.local/share/locale")


def set_language(code):
    """切換語言。未知或沒有對應 .mo 時退回英文原文（指定語言）或系統語系（system）。"""
    global _translation
    if not code or code == SYSTEM:
        _translation = gettext.translation(UUID, _localedir(), fallback=True)
    elif code == "en":
        _translation = gettext.NullTranslations()
    else:
        _translation = gettext.translation(UUID, _localedir(), languages=[code], fallback=True)


def _(message):
    return _translation.gettext(message)


def N_(message):
    """只標記要擷取的字串，不翻譯（用於模組層級常數，使用時再呼叫 _()）。"""
    return message


set_language(os.environ.get("HEALTHTICK_LANGUAGE", SYSTEM))
