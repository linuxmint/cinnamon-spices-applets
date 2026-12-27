#!/bin/bash
# Umlaut applet - privileged first-run setup. Run via: pkexec <this script>
# Constant behaviour, takes no arguments, idempotent:
#   1. install missing distro packages (apt only)
#   2. write /etc/udev/rules.d/71-umlaut-uaccess.rules (uaccess ACL for the
#      active-seat user on keyboards + /dev/uinput; no group, no re-login)
#   3. load the uinput module if /dev/uinput is missing
#   4. reload udev rules and re-trigger input + uinput so the ACL applies now
# Exit codes: 0 ok, 1 failure, 2 unsupported system (no apt).
# Test overrides (UMLAUT_TEST=1, honoured ONLY when not running as root):
#   UMLAUT_RULES_DIR, UMLAUT_CMD_PREFIX (dir with stub apt-get/dpkg-query/udevadm/modprobe)
set -eu
export PATH=/usr/sbin:/usr/bin:/sbin:/bin
IFS=$' \t\n'

PACKAGES=(python3-evdev xdotool python3-gi gir1.2-gtk-3.0)
RULE_NAME=71-umlaut-uaccess.rules
RULES_DIR=/etc/udev/rules.d
CMD_PREFIX=""
if [ "$(id -u)" -eq 0 ]; then
  # Running privileged: environment overrides are never allowed.
  if [ -n "${UMLAUT_TEST:-}${UMLAUT_RULES_DIR:-}${UMLAUT_CMD_PREFIX:-}" ]; then
    echo "refusing to run as root with UMLAUT_* overrides set" >&2; exit 1
  fi
elif [ "${UMLAUT_TEST:-}" = 1 ]; then
  RULES_DIR="${UMLAUT_RULES_DIR:-$RULES_DIR}"
  CMD_PREFIX="${UMLAUT_CMD_PREFIX:-}"
else
  echo "must run as root (use pkexec)" >&2; exit 1
fi
cmd() { local n="$1"; shift; if [ -n "$CMD_PREFIX" ]; then "$CMD_PREFIX/$n" "$@"; else "$n" "$@"; fi; }
have() { if [ -n "$CMD_PREFIX" ]; then [ -x "$CMD_PREFIX/$1" ]; else command -v "$1" >/dev/null 2>&1; fi; }

# --- 1. packages
if ! have apt-get || ! have dpkg-query; then
  echo "unsupported system: apt not found. Install manually: ${PACKAGES[*]}" >&2; exit 2
fi
missing=()
for p in "${PACKAGES[@]}"; do
  st="$(cmd dpkg-query -W -f='${Status}' "$p" 2>/dev/null || true)"
  [ "$st" = "install ok installed" ] || missing+=("$p")
done
if [ "${#missing[@]}" -gt 0 ]; then
  echo "installing: ${missing[*]}"
  DEBIAN_FRONTEND=noninteractive cmd apt-get install -y --no-install-recommends "${missing[@]}" \
    || { echo "apt-get failed" >&2; exit 1; }
else
  echo "packages present"
fi

# --- 2. udev rule
mkdir -p "$RULES_DIR"
new="$(mktemp "$RULES_DIR/.umlaut-rule.XXXXXX")"; trap 'rm -f "$new"' EXIT
cat > "$new" <<'RULE'
# Managed by the Umlaut applet. Grants the logged-in (active seat) user access
# to keyboards and /dev/uinput via ACL; no group membership or re-login needed.
SUBSYSTEM=="input", KERNEL=="event*", ENV{ID_INPUT_KEYBOARD}=="1", TAG+="uaccess"
KERNEL=="uinput", SUBSYSTEM=="misc", TAG+="uaccess", OPTIONS+="static_node=uinput"
RULE
if cmp -s "$new" "$RULES_DIR/$RULE_NAME" 2>/dev/null; then
  echo "udev rule unchanged"
else
  chmod 644 "$new"; mv -f "$new" "$RULES_DIR/$RULE_NAME"; echo "udev rule written"
fi

# --- 3. uinput module
if [ -z "$CMD_PREFIX" ] && [ ! -e /dev/uinput ]; then
  cmd modprobe uinput || { echo "modprobe uinput failed" >&2; exit 1; }
elif [ -n "$CMD_PREFIX" ] && have modprobe; then
  cmd modprobe uinput
fi

# --- 4. apply now
cmd udevadm control --reload-rules
cmd udevadm trigger --action=change --subsystem-match=input
cmd udevadm trigger --action=change --subsystem-match=misc --sysname-match=uinput
echo "setup-root done"
