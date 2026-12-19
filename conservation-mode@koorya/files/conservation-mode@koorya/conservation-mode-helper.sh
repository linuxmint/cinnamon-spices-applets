#!/bin/sh
# Privileged helper of the "Battery Conservation Mode" Cinnamon applet.
# The applet runs it through pkexec, only after the user asks for it:
#   install USER  - install a udev rule that lets USER's primary group
#                   write conservation_mode, and apply it right away
#   remove        - remove the rule and restore root-only access
#   set 0|1       - switch conservation mode once (no rule needed)
set -eu

RULE=/etc/udev/rules.d/90-ideapad-conservation-mode.rules
DRV=/sys/bus/platform/drivers/ideapad_acpi

for_each_control_file() {
    for f in "$DRV"/*/conservation_mode; do
        if [ -e "$f" ]; then "$@" "$f"; fi
    done
}

case "${1:-}" in
install)
    user="${2:-}"
    group="$(id -gn -- "$user")" || { echo "Unknown user: $user" >&2; exit 2; }
    case "$group" in
        ''|*[!A-Za-z0-9._-]*) echo "Unsupported group name: $group" >&2; exit 2 ;;
    esac
    cat > "$RULE" <<RULE_EOF
# Installed by the "Battery Conservation Mode" Cinnamon applet (conservation-mode@koorya).
# Lets group "$group" switch Lenovo battery conservation mode without a password.
# Remove it from the applet settings, or delete this file.
ACTION=="add|bind", SUBSYSTEM=="platform", DRIVER=="ideapad_acpi", RUN+="/bin/sh -c 'chgrp $group /sys%p/conservation_mode && chmod g+w /sys%p/conservation_mode'"
RULE_EOF
    udevadm control --reload 2>/dev/null || true
    for_each_control_file chgrp "$group"
    for_each_control_file chmod g+w
    ;;
remove)
    rm -f "$RULE"
    udevadm control --reload 2>/dev/null || true
    for_each_control_file chgrp root
    for_each_control_file chmod g-w
    ;;
set)
    case "${2:-}" in
        0|1) ;;
        *) echo "Value must be 0 or 1" >&2; exit 2 ;;
    esac
    found=
    for f in "$DRV"/*/conservation_mode; do
        if [ -e "$f" ]; then printf '%s' "$2" > "$f"; found=1; fi
    done
    [ -n "$found" ] || { echo "conservation_mode not found" >&2; exit 3; }
    ;;
*)
    echo "Usage: $0 install USER | remove | set 0|1" >&2
    exit 2
    ;;
esac
