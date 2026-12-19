#!/bin/bash
# Umlaut applet - unprivileged first-run setup. Idempotent, no sudo.
#   - copy default configs (never overwrite user copies)
#   - seed enabled_sequences in settings.config.json (only if missing)
#   - write ~/.config/systemd/user/umlaut.service pointing at the bundled daemon
#   - systemctl --user daemon-reload, enable --now (restart if the unit changed)
# Env (for tests): UMLAUT_SYSTEMCTL overrides the systemctl command.
set -eu

BUNDLE="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
DAEMON_DIR="$BUNDLE/daemon"
CONF_DIR="${HOME:?}/.config/umlaut"
UNIT_DIR="$HOME/.config/systemd/user"
UNIT="$UNIT_DIR/umlaut.service"
SYSTEMCTL="${UMLAUT_SYSTEMCTL:-systemctl}"

[ -f "$DAEMON_DIR/umlaut_daemon.py" ] || { echo "daemon not found: $DAEMON_DIR/umlaut_daemon.py" >&2; exit 1; }
[ -f "$DAEMON_DIR/umlaut.service" ]   || { echo "unit template not found: $DAEMON_DIR/umlaut.service" >&2; exit 1; }

# Spices may install files without the exec bit; ExecStart needs it.
chmod 755 "$DAEMON_DIR/umlaut_daemon.py" 2>/dev/null || true

# --- configs
mkdir -p "$CONF_DIR"
for f in "$BUNDLE"/config/*.config.json; do
  [ -f "$f" ] || continue
  dest="$CONF_DIR/$(basename "$f")"
  if [ -e "$dest" ]; then echo "kept: $(basename "$f")"; else install -m 644 "$f" "$dest"; echo "installed: $(basename "$f")"; fi
done

# --- enabled_sequences (only when absent; keeps other settings)
python3 -I - "$CONF_DIR/settings.config.json" "$BUNDLE/config" <<'PY'
import glob, json, os, sys
path, cfgdir = sys.argv[1:3]
try:
    with open(path) as f: data = json.load(f)
except FileNotFoundError:
    data = {}
if 'enabled_sequences' not in data:
    data['enabled_sequences'] = sorted(
        os.path.basename(p)[:-len('.config.json')]
        for p in glob.glob(os.path.join(cfgdir, '*.config.json'))
        if os.path.basename(p) != 'settings.config.json')
    tmp = path + '.tmp'
    with open(tmp, 'w') as f: json.dump(data, f, indent=2)
    os.replace(tmp, path)
    print('seeded: enabled_sequences')
PY
rm -f "$CONF_DIR/enabled.sequences"

# --- user unit
mkdir -p "$UNIT_DIR"
new="$(mktemp)"; trap 'rm -f "$new"' EXIT
awk -v exec="ExecStart=$DAEMON_DIR/umlaut_daemon.py" '
  /^ExecStart=/ { print exec; next }
  { print }
  /^\[Service\]/ { print "Environment=PYTHONDONTWRITEBYTECODE=1" }
' "$DAEMON_DIR/umlaut.service" > "$new"
changed=0
if ! cmp -s "$new" "$UNIT" 2>/dev/null; then install -m 644 "$new" "$UNIT"; changed=1; echo "unit written: $UNIT"; else echo "unit unchanged"; fi

# --- enable + start
"$SYSTEMCTL" --user daemon-reload
"$SYSTEMCTL" --user enable umlaut
if [ "$changed" = 1 ] && "$SYSTEMCTL" --user is-active --quiet umlaut; then
  "$SYSTEMCTL" --user restart umlaut; echo "restarted"
else
  "$SYSTEMCTL" --user start umlaut; echo "started"
fi
echo "setup-user done"
