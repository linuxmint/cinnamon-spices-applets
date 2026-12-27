#!/bin/bash
# Umlaut applet - privileged removal. Run via: pkexec <this script>
# Removes /etc/udev/rules.d/71-umlaut-uaccess.rules, clears the ACLs it granted
# (setfacl -b) and re-triggers udev so other rules (e.g. Steam's) re-apply theirs.
# Distro packages are left installed. Idempotent, no arguments.
# Test overrides (UMLAUT_TEST=1, honoured ONLY when not root):
#   UMLAUT_RULES_DIR, UMLAUT_CMD_PREFIX (dir with stub setfacl/udevadm), UMLAUT_DEV_GLOB (device paths)
set -eu
export PATH=/usr/sbin:/usr/bin:/sbin:/bin
IFS=$' \t\n'

RULE_NAME=71-umlaut-uaccess.rules
RULES_DIR=/etc/udev/rules.d
CMD_PREFIX=""
DEVS=(/dev/input/event* /dev/uinput)
if [ "$(id -u)" -eq 0 ]; then
  if [ -n "${UMLAUT_TEST:-}${UMLAUT_RULES_DIR:-}${UMLAUT_CMD_PREFIX:-}${UMLAUT_DEV_GLOB:-}" ]; then
    echo "refusing to run as root with UMLAUT_* overrides set" >&2; exit 1
  fi
elif [ "${UMLAUT_TEST:-}" = 1 ]; then
  RULES_DIR="${UMLAUT_RULES_DIR:-$RULES_DIR}"
  CMD_PREFIX="${UMLAUT_CMD_PREFIX:-}"
  # shellcheck disable=SC2206
  [ -n "${UMLAUT_DEV_GLOB:-}" ] && DEVS=(${UMLAUT_DEV_GLOB})
else
  echo "must run as root (use pkexec)" >&2; exit 1
fi
cmd() { local n="$1"; shift; if [ -n "$CMD_PREFIX" ]; then "$CMD_PREFIX/$n" "$@"; else "$n" "$@"; fi; }
have() { if [ -n "$CMD_PREFIX" ]; then [ -x "$CMD_PREFIX/$1" ]; else command -v "$1" >/dev/null 2>&1; fi; }

if [ -e "$RULES_DIR/$RULE_NAME" ]; then rm -f "$RULES_DIR/$RULE_NAME"; echo "udev rule removed"; else echo "udev rule not present"; fi
cmd udevadm control --reload-rules

if have setfacl; then
  for d in "${DEVS[@]}"; do [ -e "$d" ] && cmd setfacl -b "$d" 2>/dev/null || true; done
  echo "ACLs cleared"
else
  echo "setfacl not found: ACLs will clear on next device change or reboot"
fi
cmd udevadm trigger --action=change --subsystem-match=input
cmd udevadm trigger --action=change --subsystem-match=misc --sysname-match=uinput
echo "uninstall-root done"
