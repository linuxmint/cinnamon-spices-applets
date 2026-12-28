"""메뉴와 대화상자의 번역. 원문은 영어이고 po/ 의 번역이 시스템 언어에 맞게 쓰인다."""
import gettext
import os

UUID = "shortcut-menu@sododuc"
_ = gettext.translation(UUID, os.path.expanduser("~/.local/share/locale"), fallback=True).gettext
