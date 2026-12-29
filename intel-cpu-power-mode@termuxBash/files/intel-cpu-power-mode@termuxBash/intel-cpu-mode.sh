#!/usr/bin/env bash

epp_files=(/sys/devices/system/cpu/cpu*/cpufreq/energy_performance_preference)

askpass() {
  local prompt=${1:-"Administrator password required to change the CPU mode"}
  zenity --password --title="Intel CPU Energy Mode" --text="$prompt"
}

if [[ ${1:-} == --askpass ]]; then
  askpass "$@"
  exit $?
fi

if [[ ! -e ${epp_files[0]} ]]; then
  printf '%s\n' "No CPU energy-performance preference controls were found." >&2
  exit 1
fi

read_mode() {
  local mode="" file
  for file in "${epp_files[@]}"; do
    local value
    value=$(cat "$file") || return 1
    if [[ -z $mode ]]; then
      mode=$value
    elif [[ $mode != "$value" ]]; then
      printf '%s\n' mixed
      return 0
    fi
  done
  printf '%s\n' "$mode"
}

set_mode() {
  local selected=$1 profile file actual
  case "$selected" in
    balance_power|balance_performance) profile=balanced ;;
    performance) profile=performance ;;
    power) profile=power-saver ;;
    *)
      printf '%s\n' "Unrecognized CPU mode: $selected" >&2
      return 2
      ;;
  esac

  if command -v powerprofilesctl >/dev/null 2>&1; then
    powerprofilesctl set "$profile" 2>/dev/null || true
  fi
  sleep 0.1

  local askpass_path
  askpass_path=$(readlink -f "$0") || return 1
  if ! printf '%s\n' "$selected" |
    SUDO_ASKPASS="$askpass_path" sudo -A tee "${epp_files[@]}" >/dev/null; then
    printf '%s\n' "Could not write the CPU mode." >&2
    return 1
  fi

  for file in "${epp_files[@]}"; do
    actual=$(cat "$file") || return 1
    if [[ $actual != "$selected" ]]; then
      printf '%s\n' "The requested mode was not applied to every CPU." >&2
      return 1
    fi
  done
}

case "${1:-}" in
  --status)
    read_mode
    ;;
  --set)
    if [[ $# -ne 2 ]]; then
      printf '%s\n' "Usage: $0 --set MODE" >&2
      exit 2
    fi
    set_mode "$2"
    ;;
  --askpass)
    askpass "$@"
    ;;
  "")
    if ! command -v zenity >/dev/null 2>&1; then
      printf '%s\n' "Zenity is required to choose a CPU mode." >&2
      exit 1
    fi
    current=$(read_mode) || exit 1
    balance_power=FALSE
    balance_performance=FALSE
    performance=FALSE
    power=FALSE
    case "$current" in
      balance_power) balance_power=TRUE ;;
      balance_performance) balance_performance=TRUE ;;
      performance) performance=TRUE ;;
      power) power=TRUE ;;
    esac
    if selected=$(zenity --list --radiolist \
      --title="Intel CPU Energy Mode" \
      --text="Current mode: $current\nChoose a CPU mode:" \
      --column="" --column="Mode" --column="CPU EPP" \
      --print-column=3 --width=560 --height=300 \
      "$balance_power" "Quiet / battery balanced" "balance_power" \
      "$balance_performance" "Balanced performance" "balance_performance" \
      "$performance" "Maximum performance" "performance" \
      "$power" "Maximum power saving" "power"); then
      set_mode "$selected" || {
        zenity --error --title="Intel CPU Energy Mode" \
          --text="Could not apply the selected CPU mode."
        exit 1
      }
      notify-send -i utilities-system-monitor "Intel CPU Energy Mode" \
        "All CPUs are using $selected."
    else
      exit 0
    fi
    ;;
  *)
    printf '%s\n' "Usage: $0 [--status | --set MODE]" >&2
    exit 2
    ;;
esac
