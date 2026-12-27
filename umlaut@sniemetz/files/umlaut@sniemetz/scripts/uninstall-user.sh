#!/bin/bash
# Umlaut applet - unprivileged removal. Idempotent, no sudo.
# Stops + disables the user service and removes its unit.
# Keeps ~/.config/umlaut (your settings and sequences) and distro packages.
# Env (for tests): UMLAUT_SYSTEMCTL overrides the systemctl command.
set -eu
UNIT="${HOME:?}/.config/systemd/user/umlaut.service"
SYSTEMCTL="${UMLAUT_SYSTEMCTL:-systemctl}"

"$SYSTEMCTL" --user stop umlaut 2>/dev/null || true
"$SYSTEMCTL" --user disable umlaut 2>/dev/null || true
if [ -e "$UNIT" ]; then rm -f "$UNIT"; echo "unit removed"; else echo "unit not present"; fi
"$SYSTEMCTL" --user daemon-reload 2>/dev/null || true
"$SYSTEMCTL" --user reset-failed umlaut 2>/dev/null || true
echo "uninstall-user done (kept ~/.config/umlaut)"
