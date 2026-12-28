#!/usr/bin/env bash
# AppMan Manager — helper for the Cinnamon applet.
#
# Designed to be cheap: it reads AppMan's app folders directly instead of
# calling `appman -f` (which runs `du` over every app), and update checks run
# niced, with limited parallelism and hard timeouts.
#
#   helper.sh list                    installed apps (TSV); the header line also
#                                     carries the resolved path of appman
#   helper.sh check [APP...]          check for updates without applying them (TSV)
#   helper.sh bg STAMP ID OUT auto|user DIRECT CMD...
#                                     run CMD in background at lowered priority,
#                                     with its output in the file OUT
#   helper.sh run STAMP ID DIRECT CMD...   run an AppMan command inside a terminal
#   helper.sh stable APPMAN APP...    switch apps from pre-releases to stable releases
#
# "list" prints: name, version, state, icon, folder, AppMan's checksum result
# (ok, fail, or empty when not verified), full version, releases that its updater
# takes from GitHub: "any" (the newest one, pre-releases included) or "latest".
# "check" prints: name, status, latest version, detail code, full latest version.
# The full version is what AM-updater scripts compare (often the download URL).
# The short one is for display only: nightly builds can keep it unchanged.
#
# "bg" and "run" write "start ID" to the file STAMP when the command begins and
# "done ID EXITCODE" when it ends. The applet watches it with inotify.
#
# DIRECT is a comma-separated list of apps to download directly instead of
# with appimageupdatetool, or "-" for none: see _direct_downloads.
#
# Program lookups (appman, nice, ionice) happen here, in a separate process,
# so the applet never blocks Cinnamon with synchronous PATH walks.
#
# How "check" works: every AM-updater script made from the AM templates looks like
#     version0=$(cat .../version)        <- installed version/URL
#     version=$(curl ... | grep ...)     <- latest version/URL online
#     if command -v appimageupdatetool ... / if [ "$version" != "$version0" ]; then <download>
# We copy only the part before the first download/compare block into a temp
# file and run that. It does the same online lookup that `appman -u` does, but
# never downloads or changes anything.

set -u
# LC_ALL=C (predictable parsing) is set only for "list" and "check". AppMan
# itself must not run under plain C: it inserts spaces with sed, and under C
# [✖✓🔒] matches single bytes, which splits UTF-8 characters. So "bg" uses
# C.UTF-8 (English messages, which the applet parses, but UTF-8 aware) and
# "run" (a terminal a person reads) keeps the user's locale.

CONFIG_HOME="${XDG_CONFIG_HOME:-$HOME/.config}"
DATA_HOME="${XDG_DATA_HOME:-$HOME/.local/share}"
AMDATADIR="$DATA_HOME/AM"
JOBS="${APPMAN_APPLET_JOBS:-4}"
CHECK_TIMEOUT="${APPMAN_APPLET_TIMEOUT:-45}"

_appspath() {
	local cfg="$CONFIG_HOME/appman/appman-config" p=""
	[ -f "$cfg" ] && IFS= read -r p < "$cfg"
	p="${p/#\~/$HOME}"
	printf '%s' "${p%/}"
}

APPSPATH="$(_appspath)"

# appman from the applet setting (APPMAN_SETTING), else PATH, else ~/.local/bin.
_appman_bin() {
	local p="${APPMAN_SETTING:-}"
	p="${p/#\~/$HOME}"
	if [ -n "$p" ]; then
		case "$p" in
			*/*) [ -x "$p" ] && printf '%s' "$p" ;;
			*) command -v -- "$p" ;;
		esac
		return
	fi
	command -v appman 2>/dev/null && return
	[ -x "$HOME/.local/bin/appman" ] && printf '%s' "$HOME/.local/bin/appman"
}

# Lower this process' priority; children inherit it.
#   $1 = nice level, $2 = "idle" to also use the idle I/O class
_lower_priority() {
	renice -n "$1" -p $$ >/dev/null 2>&1
	[ "${2:-}" = idle ] && ionice -c 3 -p $$ >/dev/null 2>&1
	return 0
}

# GitHub's REST API allows 60 requests an hour without a token, and asking for
# the remaining quota does not count against it. Prints "REMAINING RESET"
# (RESET = Unix time), or nothing when the quota is unknown (offline, bad token).
_gh_quota() {
	local auth=() json rem reset
	[ -n "$GH_AUTH" ] && auth=(-H "Authorization: token $GH_AUTH")
	json=$(curl -fsS --max-time 10 "${auth[@]}" https://api.github.com/rate_limit 2>/dev/null |
		tr -d ' \t\r\n' | grep -o '"core":{[^}]*}')
	rem=$(printf '%s' "$json" | grep -o '"remaining":[0-9]*' | cut -d: -f2)
	reset=$(printf '%s' "$json" | grep -o '"reset":[0-9]*' | cut -d: -f2)
	[ -n "$rem" ] && [ -n "$reset" ] && printf '%s %s\n' "$rem" "$reset"
}

_uses_github_api() { grep -q 'api\.github\.com' "$APPSPATH/$1/AM-updater" 2>/dev/null; }

# AM-updater scripts made from the AM templates first try
#     appimageupdatetool -Or ./"$APP" && ... && echo "$version" > ./version && exit 0
# and download "$version" with wget only when that fails or the tool is
# missing. appimageupdatetool follows the update information embedded in the
# AppImage, which can point to another release than the one AM tracks (a
# fixed tag, or "latest" stable for an app AM follows on the nightly
# channel). Then it keeps the wrong file while the script records the new
# version, and AppMan's checksum check fails again on every update.
#
# For the apps in $1 (comma-separated), put first in PATH a stand-in
# appimageupdatetool that fails, so their updater falls through to the
# direct download of exactly the file AM tracks. Any other caller (another
# app, "appman -u --launcher") gets the real tool. The updater replaces the
# old file only after a complete download, so a failed download changes nothing.
#
# The real tool is called by absolute path: AppMan may put its own folders
# before ours in PATH, and a lookup by name would find the stand-in again.
DIRECT_DIR=""
_direct_downloads() {
	local list="" name real q="'"
	local -a names
	IFS=, read -r -a names <<< "${1:-}"
	# The names are written into a script: accept plain app names only.
	for name in "${names[@]}"; do
		case "$name" in ''|-|*[!A-Za-z0-9._+-]*) continue ;; esac
		list="$list,$name"
	done
	[ -n "$list" ] || return 0
	real=$(command -v appimageupdatetool 2>/dev/null)
	DIRECT_DIR=$(mktemp -d "${XDG_RUNTIME_DIR:-/tmp}/appman-applet-bin.XXXXXX") || { DIRECT_DIR=""; return 0; }
	{
		printf '#!/bin/sh\n'
		printf 'case "%s," in *",${PWD##*/},"*) exit 1 ;; esac\n' "$list"
		if [ -n "$real" ]; then
			# Single-quoted for sh, whatever the path contains.
			printf "exec '%s' \"\$@\"\n" "${real//$q/$q\\$q$q}"
		else
			printf 'exit 127\n'
		fi
	} > "$DIRECT_DIR/appimageupdatetool"
	chmod 755 "$DIRECT_DIR/appimageupdatetool"
	export PATH="$DIRECT_DIR:$PATH"
}

# Same version extraction as appman's _check_version_filters (AM 10.x),
# so versions shown in the applet match `appman -f`.
_version_filter() {
	sed "s/x86_64\|x64\.\|amd64\|aarch64\|i686\|i386/XXXX/gi" | awk '
	{
		count = 0; pos5 = 0; posL = 0
		for (i = 1; i <= length($0); i++) {
			if (substr($0, i, 1) == "/") {
				posL = i; count++
				if ((match($0, /github.com|codeberg.org|gitlab.com/)) && (count == 5)) pos5 = i
			}
		}
		for (i = 0; i <= 1; i++) {
			type[i] = ""; version[i] = ""
			if (i == 0) vstr = substr($0, pos5, length($0))
			if (i == 1) vstr = substr($0, posL, length($0))
			if (match(vstr, /r[0-9]+\.[0-9a-f]+-[0-9]+/)) { version[i] = substr(vstr, RSTART, RLENGTH); type[i] = 0 }
			else if (match(vstr, /v?[0-9]+(\.[0-9]+)+(rc|r|alpha|beta|pre|patch|rev|final|release)?[0-9]*([._-](rc|r|alpha|beta|pre|patch|rev|final|release)?[0-9]+)?/)) { version[i] = substr(vstr, RSTART, RLENGTH); type[i] = 1 }
			else if (match(vstr, /[0-9]+-[0-9a-f]{7,}/)) { version[i] = substr(vstr, RSTART, RLENGTH); type[i] = 2 }
			else if (match(vstr, /[0-9]+[a-z0-9]*/)) { if ((RLENGTH > 1) && (RLENGTH < 8)) { version[i] = substr(vstr, RSTART, RLENGTH); type[i] = 3 } }
			if (((type[i] == "") || (type[i] == 3)) && match(vstr, /[\/_%\-][0-9a-f]{7,40}/)) { version[i] = substr(vstr, RSTART+1, RLENGTH-1); type[i] = 4 }
			if (type[i] == "") { version[i] = "-"; type[i] = 5 }
		}
		if (type[0] == type[1]) { if (length(version[0]) > length(version[1])) print version[0]; else print version[1] }
		else if (type[0] < 4) print version[0]
		else if (type[1] < 4) print version[1]
		else if (type[0] < type[1]) print version[0]
		else print version[1]
	}' | sed 's/^v//'
}

# _human_versions NAMES FULL OUT (names of arrays): fill OUT with the short
# versions. One pipeline for all the apps instead of one per app.
_human_versions() {
	local -n _names="$1" _full="$2" _out="$3"
	local i
	_out=()
	[ ${#_full[@]} -gt 0 ] || return 0
	mapfile -t _out < <(printf '%s\n' "${_full[@]}" | _version_filter | tr '[:upper:]' '[:lower:]')
	for i in "${!_names[@]}"; do
		_out[i]="${_out[i]//"${_names[i]}"/}"
	done
}

_app_dirs() {
	[ -d "$APPSPATH" ] || return 0
	local d
	for d in "$APPSPATH"/*/; do
		d="${d%/}"
		# AppMan treats a folder as an app when it holds an executable "remove"
		# script ("appman hide" clears that bit).
		[ -x "$d/remove" ] && printf '%s\n' "$d"
	done
}

cmd_list() {
	local bin amver="" d f name i text
	local -a dirs=() names=() firsts=() fulls=() states=() icons=() verifies=() versions=() releases=() lines
	bin=$(_appman_bin)
	if [ -n "$bin" ]; then
		amver=$(grep -m1 '^AMVERSION="' "$bin" 2>/dev/null)
		amver="${amver#*\"}"
		amver="${amver%%\"*}"
	fi
	printf '#\t%s\t%s\t%s\n' "${amver:-?}" "$APPSPATH" "$bin"

	mapfile -t dirs < <(_app_dirs)
	for d in "${dirs[@]}"; do
		name="${d##*/}"
		names+=("$name")

		lines=()
		[ -f "$d/version" ] && mapfile -t lines < "$d/version"
		text="${lines[*]:-}"
		fulls+=("${text//$'\t'/ }")
		# AppMan shows the first line in sort order.
		[ ${#lines[@]} -gt 1 ] && mapfile -t lines < <(sort "$d/version")
		firsts+=("${lines[0]:-}")

		if [ -f "$d/AM-updater" ]; then states+=(updatable)
		elif [ -f "$d/AM-LOCK" ]; then states+=(locked)
		else states+=(self)
		fi

		# "any" is what "appman --force-latest" can change to "latest".
		text=""
		[ -f "$d/AM-updater" ] && IFS= read -r -d '' text < "$d/AM-updater"
		case "$text" in
			*api.github.com*"/releases | "*|*api.github.com*"/releases' "*) releases+=(any) ;;
			*api.github.com*/releases/latest*) releases+=(latest) ;;
			*) releases+=("") ;;
		esac

		text=""
		for f in "$d"/icons/*; do [ -f "$f" ] && { text="$f"; break; }; done
		icons+=("$text")

		# AM-VERIFIED holds the hashes when the download matched the digest
		# published upstream, and "Checksum failure" when it did not.
		text=""
		if [ -f "$d/AM-VERIFIED" ]; then
			IFS= read -r -d '' text < "$d/AM-VERIFIED"
			case "$text" in *"Checksum failure"*) text=fail ;; *) text=ok ;; esac
		fi
		verifies+=("$text")
	done

	_human_versions names firsts versions
	for i in "${!names[@]}"; do
		d="${dirs[i]}"
		text="${versions[i]:--}"
		if [ ! -f "$d/version" ]; then
			text="?"
			[ -f "$d/${names[i]}" ] && text=$(date -r "$d/${names[i]}" "+%Y.%m.%d")
		fi
		printf '%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\n' "${names[i]}" "$text" "${states[i]}" \
			"${icons[i]}" "$d" "${verifies[i]}" "${fulls[i]}" "${releases[i]}"
	done
}

# Print one TSV line: app, status, latest version (first line), detail code,
# full latest version. cmd_check shortens the third column for display.
# Detail codes (translated by the applet): no-updater, nonstandard, unsafe,
# failed, empty, ratelimit.
#
# A failed checksum is not reported here as an update: "list" carries it, and
# the applet offers to download the app again, directly (see _direct_downloads:
# a plain `appman -u` can fail the same way again).
_out() { printf '%s\t%s\t%s\t%s\t%s\n' "$1" "$2" "${3:-}" "${4:-}" "${5:-}"; }

# $2 = updater script to look at, if not the one of the app.
_check_one() {
	local app="$1" dir="$APPSPATH/$1" upd cut tmp res status first full pid="" token=""
	case "$app" in ''|.*|*/*) return ;; esac
	upd="${2:-$dir/AM-updater}"
	[ -f "$upd" ] || { _out "$app" unsupported "" no-updater; return; }

	cut=$(grep -n -m1 -E '^[[:space:]]*if[[:space:]]+(command -v appimageupdatetool|\[ "\$version" != "\$version0" \])' "$upd" | cut -d: -f1)
	if [ -z "$cut" ] || ! grep -q '^version0=' "$upd" || ! grep -qE '(^|[[:space:];)])version=' "$upd"; then
		_out "$app" unsupported "" nonstandard; return
	fi

	tmp="$WORKDIR/$app"
	mkdir -p "$tmp"
	# Use the user's own GitHub token (set with "appman apikey"), like appman
	# does. Recent AM-updater scripts read it by themselves; a second
	# Authorization header would make the request fail.
	grep -qE 'ghapikey|gh[ps]_[A-Za-z0-9]{36}|github_pat_' "$upd" || token="$GH_AUTH"
	{
		# Ask for compressed answers: GitHub's release lists shrink from about
		# 500 KB to 40 KB per app.
		cat <<'EOF'
curl() {
	case "$*" in
		*https://api.github.com/*)
			[ -z "$APPMAN_APPLET_TOKEN" ] || set -- --header "Authorization: token $APPMAN_APPLET_TOKEN" "$@" ;;
	esac
	command curl $APPMAN_APPLET_CURL "$@"
}
EOF
		head -n $((cut - 1)) "$upd"
	} > "$tmp/check.sh"

	# Refuse anything that is more than an online lookup.
	if grep -qE '(^|[;&|(`]|then|do|else)[[:space:]]*(wget|curl[^|]*[[:space:]]-[oO]|mv|cp|rm|mkdir|chmod|ln|tar|unzip|7z|notify-send|appimageupdatetool|sudo|doas)([[:space:]]|$)' "$tmp/check.sh"; then
		_out "$app" unsupported "" unsafe; return
	fi

	cat >> "$tmp/check.sh" <<'EOF'

[ "$version" != "$version0" ] && __s=update || __s=current
printf 'AMCHK\t%s\t%s\t%s\n' "$__s" "$(printf '%s\n' "$version" | head -n1 | tr '\t' ' ')" "$(printf '%s' "$version" | tr '\n\t' '  ')"
EOF

	# In background, so that a signal ends the lookup right away: "timeout"
	# passes it on to everything it started.
	trap '[ -n "$pid" ] && kill "$pid" 2>/dev/null; exit 143' TERM
	(cd "$tmp" && APPMAN_APPLET_TOKEN="$token" APPMAN_APPLET_CURL="$CURL_OPTIONS" exec timeout "$CHECK_TIMEOUT" sh ./check.sh) > "$tmp/out" 2>/dev/null &
	pid=$!
	wait "$pid"
	pid=""

	res=$(grep -m1 '^AMCHK' "$tmp/out")
	if [ -z "$res" ]; then
		_out "$app" error "" failed; return
	fi
	res="${res#*$'\t'}"
	status="${res%%$'\t'*}"
	res="${res#*$'\t'}"
	first="${res%%$'\t'*}"
	full="${res#*$'\t'}"
	if [ -z "$first" ]; then
		_out "$app" error "" empty; return
	fi
	_out "$app" "$status" "$first" "" "$full"
}

# Stop the lookups still running, then remove the temporary files.
_check_cleanup() {
	local -a pids
	mapfile -t pids < <(jobs -p)
	if [ ${#pids[@]} -gt 0 ]; then
		kill "${pids[@]}" 2>/dev/null
		wait
	fi
	rm -rf "$WORKDIR"
}

# What _check_one needs. The temporary files are removed on exit.
_check_begin() {
	WORKDIR=$(mktemp -d "${XDG_RUNTIME_DIR:-/tmp}/appman-applet.XXXXXX") || exit 1
	trap _check_cleanup EXIT
	trap 'exit 143' HUP INT TERM

	GH_AUTH=""
	[ -f "$AMDATADIR/ghapikey.txt" ] && IFS= read -r GH_AUTH < "$AMDATADIR/ghapikey.txt"
	CURL_OPTIONS=""
	curl --version 2>/dev/null | grep -q libz && CURL_OPTIONS="--compressed"
}

cmd_check() {
	local apps=() d n
	_lower_priority 15 idle
	if [ $# -gt 0 ]; then
		apps=("$@")
	else
		while IFS= read -r d; do apps+=("${d##*/}"); done < <(_app_dirs)
	fi

	_check_begin

	# Apps that query the GitHub API. With the quota known, check only as
	# many as it allows; the others would fail anyway.
	local gh=() budget=-1 reset="" quota limited=0
	local -A is_gh=()
	for n in "${apps[@]}"; do _uses_github_api "$n" && { gh+=("$n"); is_gh[$n]=1; }; done
	if [ ${#gh[@]} -gt 0 ]; then
		quota=$(_gh_quota)
		[ -n "$quota" ] && { budget=${quota% *}; reset=${quota#* }; }
	fi

	local out="$WORKDIR/results.tsv" running=0
	: > "$out"
	for n in "${apps[@]}"; do
		if [ "$budget" -ge 0 ] && [ -n "${is_gh[$n]:-}" ]; then
			if [ "$budget" -le 0 ]; then
				_out "$n" error "" ratelimit >> "$out"
				limited=1
				continue
			fi
			budget=$((budget - 1))
		fi
		_check_one "$n" >> "$out" &
		running=$((running + 1))
		if [ "$running" -ge "$JOBS" ]; then
			wait -n
			running=$((running - 1))
		fi
	done
	wait

	# Lookups can still run out of quota midway (or another program used it):
	# if GitHub lookups failed and the quota is now 0, say so.
	local failed_gh
	failed_gh=$(awk -F'\t' 'NR == FNR { gh[$0] = 1; next }
		($1 in gh) && $2 == "error" && ($4 == "failed" || $4 == "empty") { print $1 }' \
		<(printf '%s\n' "${gh[@]}") "$out")
	if [ -n "$failed_gh" ]; then
		quota=$(_gh_quota)
		if [ -n "$quota" ] && [ "${quota% *}" -eq 0 ]; then
			reset=${quota#* }
			limited=1
			awk -F'\t' -v OFS='\t' 'NR == FNR { f[$0] = 1; next } ($1 in f) { $4 = "ratelimit" } 1' \
				<(printf '%s\n' "$failed_gh") "$out" > "$out.tmp" && mv "$out.tmp" "$out"
		fi
	fi

	# Header line for the applet: when the GitHub quota resets.
	[ "$limited" -eq 1 ] && printf '#ratelimit\t%s\n' "$reset"

	local -a names=() firsts=() versions=()
	mapfile -t names < <(cut -f1 "$out")
	mapfile -t firsts < <(cut -f3 "$out")
	_human_versions names firsts versions
	local i=0 app status first detail full
	while IFS= read -r n; do
		# Not "IFS=<tab> read": it would merge empty columns.
		app="${n%%$'\t'*}"; n="${n#*$'\t'}"
		status="${n%%$'\t'*}"; n="${n#*$'\t'}"
		first="${n%%$'\t'*}"; n="${n#*$'\t'}"
		detail="${n%%$'\t'*}"; full="${n#*$'\t'}"
		_out "$app" "$status" "${first:+${versions[i]}}" "$detail" "$full"
		i=$((i + 1))
	done < "$out"
}

# Switch apps to stable releases: "appman --force-latest" makes their updater
# ask GitHub for the latest release that is not a pre-release, and installs it.
# AppMan does not check that there is one, and without it the app could never
# be updated again. So look it up first.
#
# The apps must also be in DIRECT: appimageupdatetool would follow the channel
# embedded in the installed nightly build, and download a nightly build again.
cmd_stable() { # $1 = appman, then the apps
	local bin="$1" app rc=0
	shift
	_check_begin
	for app in "$@"; do
		sed "s#/releases | #/releases/latest | #g; s#/releases' #/releases/latest' #g" \
			"$APPSPATH/$app/AM-updater" > "$WORKDIR/.stable"
		case "$(_check_one "$app" "$WORKDIR/.stable" | cut -f2)" in
			update|current) "$bin" -y --force-latest "$app" || rc=$? ;;
			*) printf ' ✖ %s: no stable release found, nothing changed.\n' "$app"; rc=1 ;;
		esac
	done
	return "$rc"
}

# Common to "bg" and "run": the stamp file and the folder of _direct_downloads.
_op_begin() { # $1 = stamp file, $2 = id, $3 = apps to download directly
	OP_STAMP="$1" OP_ID="$2" OP_RC=130
	trap _op_end EXIT
	trap 'exit 130' HUP INT TERM
	_direct_downloads "$3"
	printf 'start %s\n' "$OP_ID" > "$OP_STAMP" 2>/dev/null
}

_op_end() {
	trap - EXIT
	[ -n "$DIRECT_DIR" ] && rm -rf "$DIRECT_DIR"
	printf 'done %s %s\n' "$OP_ID" "$OP_RC" > "$OP_STAMP" 2>/dev/null
}

# Background operations: lower priority (idle I/O for automatic ones), then
# run the command. Its standard input is empty, so a prompt that "-y" does not
# answer gets an empty answer instead of waiting forever.
#
# The output goes to a file, not to a pipe read by the applet: if Cinnamon
# restarts, AppMan goes on undisturbed and the new applet still finds the
# output and the exit code.
cmd_bg() {
	local out="$3" mode="$4"
	exec > "$out" 2>&1 < /dev/null
	if [ "$mode" = auto ]; then _lower_priority 15 idle; else _lower_priority 10; fi
	_op_begin "$1" "$2" "$5"
	shift 5
	"$@"
	OP_RC=$?
	exit "$OP_RC"
}

cmd_run() {
	_op_begin "$1" "$2" "$3"
	shift 3
	printf '\033[1;34m:: %s\033[0m\n\n' "${*##*/}"
	"$@"
	OP_RC=$?
	echo
	if [ "$OP_RC" -eq 0 ]; then
		printf '\033[1;32m:: Done.\033[0m '
	else
		printf '\033[1;31m:: Finished with exit code %s.\033[0m ' "$OP_RC"
	fi
	_op_end
	read -r -p "Press Enter to close…" _ || true
	exit "$OP_RC"
}

case "${1:-}" in
	list) shift; export LC_ALL=C; cmd_list "$@" ;;
	check) shift; export LC_ALL=C; cmd_check "$@" ;;
	bg) shift; export LC_ALL=C.UTF-8; cmd_bg "$@" ;;
	run) shift; cmd_run "$@" ;;
	stable) shift; cmd_stable "$@" ;;
	*) echo "usage: $0 {list|check [APP...]|bg STAMP ID OUT auto|user DIRECT CMD...|run STAMP ID DIRECT CMD...|stable APPMAN APP...}" >&2; exit 2 ;;
esac
