#!/bin/sh
# Installa le traduzioni della finestra delle impostazioni (inglese, francese, spagnolo, tedesco).
# Il pannello dell'applet e' gia' tradotto senza questo passaggio: serve solo per le Impostazioni.
# Uso:  sh install-translations.sh
D="$(cd "$(dirname "$0")" && pwd)"
for L in "$D"/locale/*/; do
    N="$(basename "$L")"
    mkdir -p "$HOME/.local/share/locale/$N/LC_MESSAGES"
    cp "$L/LC_MESSAGES/quick-settings@angelo.mo" "$HOME/.local/share/locale/$N/LC_MESSAGES/"
done
echo "Traduzioni installate. Chiudi e riapri la finestra delle impostazioni dell'applet."
