#!/bin/bash
# Kompiluje pliki .po do .mo i instaluje je dla apletu control-center@iwona
# w ~/.local/share/locale (tam szuka ich Cinnamon i gettext).
# Wymaga programu msgfmt:  sudo apt install gettext
# Po instalacji przeładuj Cinnamona (Alt+F2, wpisz r, Enter).

set -e

UUID="control-center@iwona"
DIR="$(cd "$(dirname "$0")" && pwd)"
TARGET="${XDG_DATA_HOME:-$HOME/.local/share}/locale"

if ! command -v msgfmt >/dev/null 2>&1; then
    echo "Brak programu msgfmt. Zainstaluj go poleceniem: sudo apt install gettext" >&2
    exit 1
fi

installed=0
skipped=0

for po in "$DIR"/*.po; do
    lang="$(basename "$po" .po)"

    # Pliki bez żadnego tłumaczenia (szablony) są pomijane
    if msgfmt --statistics -o /dev/null "$po" 2>&1 | grep -q '^0 translated'; then
        skipped=$((skipped + 1))
        continue
    fi

    mkdir -p "$TARGET/$lang/LC_MESSAGES"
    msgfmt -o "$TARGET/$lang/LC_MESSAGES/$UUID.mo" "$po"
    installed=$((installed + 1))
done

echo "Zainstalowano tłumaczeń: $installed (pominięto szablony bez tłumaczeń: $skipped)"
echo "Katalog: $TARGET"
