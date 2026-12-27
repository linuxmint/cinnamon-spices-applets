const Applet = imports.ui.applet;
// Volume massimo con l'amplificazione attiva (1.5 = 150%); se e' disattivata nelle impostazioni audio il limite e' 100%
const AMPLIFIED_VOLUME = 1.5;
const SOUND_SCHEMA = 'org.cinnamon.desktop.sound';
const AMPLIFY_KEY = 'allow-amplified-volume';

const PopupMenu = imports.ui.popupMenu;
const ModalDialog = imports.ui.modalDialog;
const Settings = imports.ui.settings;
const Mainloop = imports.mainloop;
const Util = imports.misc.util;
const St = imports.gi.St;
const GLib = imports.gi.GLib;
const Gio = imports.gi.Gio;
const Gtk = imports.gi.Gtk;
const Clutter = imports.gi.Clutter;
const ByteArray = imports.byteArray;
const Pango = imports.gi.Pango;
const GdkPixbuf = imports.gi.GdkPixbuf;
const Meta = imports.gi.Meta;
const Cinnamon = imports.gi.Cinnamon;
const Main = imports.ui.main;
const Tooltips = imports.ui.tooltips;
const Tweener = imports.ui.tweener;

// ---------------------------------------------------------------- Traduzioni
// Il testo nel codice e' in italiano (lingua originale). _() lo traduce nella lingua scelta
// (impostazione "Lingua"; "Automatico" = lingua del sistema). Lingue: it, en, fr, es, de.
const LANGS = ['it', 'en', 'fr', 'es', 'de'];
const TR = {
 "Rete": [
  "Network",
  "Réseau",
  "Red",
  "Netzwerk"
 ],
 "Caffeina": [
  "Caffeine",
  "Caféine",
  "Cafeína",
  "Koffein"
 ],
 "Impostazioni rapide": [
  "Quick settings",
  "Réglages rapides",
  "Ajustes rápidos",
  "Schnelleinstellungen"
 ],
 "Volume": [
  "Volume",
  "Volume",
  "Volumen",
  "Lautstärke"
 ],
 "Registrazione schermo": [
  "Screen recording",
  "Enregistrement de l’écran",
  "Grabación de pantalla",
  "Bildschirmaufnahme"
 ],
 "ffmpeg non trovato. Installalo con: sudo apt install ffmpeg": [
  "ffmpeg not found. Install it with: sudo apt install ffmpeg",
  "ffmpeg introuvable. Installez-le avec : sudo apt install ffmpeg",
  "ffmpeg no encontrado. Instálalo con: sudo apt install ffmpeg",
  "ffmpeg nicht gefunden. Installiere es mit: sudo apt install ffmpeg"
 ],
 "Impossibile creare la cartella:": [
  "Could not create the folder:",
  "Impossible de créer le dossier :",
  "No se pudo crear la carpeta:",
  "Ordner konnte nicht erstellt werden:"
 ],
 "Registrazione schermo avviata": [
  "Screen recording started",
  "Enregistrement de l’écran démarré",
  "Grabación de pantalla iniciada",
  "Bildschirmaufnahme gestartet"
 ],
 "Apri Impostazioni rapide e premi il pulsante di stop per terminare.": [
  "Open Quick settings and press the stop button to finish.",
  "Ouvrez les Réglages rapides et appuyez sur le bouton d’arrêt pour terminer.",
  "Abre Ajustes rápidos y pulsa el botón de parada para terminar.",
  "Öffne die Schnelleinstellungen und drücke die Stopp-Taste, um die Aufnahme zu beenden."
 ],
 "Registrazione schermo salvata": [
  "Screen recording saved",
  "Enregistrement de l’écran sauvegardé",
  "Grabación de pantalla guardada",
  "Bildschirmaufnahme gespeichert"
 ],
 "Cavo scollegato": [
  "Cable unplugged",
  "Câble débranché",
  "Cable desconectado",
  "Kabel nicht angeschlossen"
 ],
 "Disconnesso": [
  "Disconnected",
  "Déconnecté",
  "Desconectado",
  "Getrennt"
 ],
 "Luce notturna": [
  "Night light",
  "Éclairage nocturne",
  "Luz nocturna",
  "Nachtlicht"
 ],
 "Nessuno strumento supportato trovato. Installa redshift con: sudo apt install redshift": [
  "No supported tool found. Install redshift with: sudo apt install redshift",
  "Aucun outil compatible trouvé. Installez redshift avec : sudo apt install redshift",
  "No se encontró ninguna herramienta compatible. Instala redshift con: sudo apt install redshift",
  "Kein unterstütztes Werkzeug gefunden. Installiere redshift mit: sudo apt install redshift"
 ],
 "Stile scuro": [
  "Dark style",
  "Style sombre",
  "Estilo oscuro",
  "Dunkler Stil"
 ],
 "Non disturbare": [
  "Do not disturb",
  "Ne pas déranger",
  "No molestar",
  "Nicht stören"
 ],
 "Sessione attuale": [
  "Current session",
  "Session actuelle",
  "Sesión actual",
  "Aktuelle Sitzung"
 ],
 "Al prossimo accesso": [
  "At next login",
  "À la prochaine connexion",
  "En el próximo inicio de sesión",
  "Bei der nächsten Anmeldung"
 ],
 "Tastiera": [
  "Keyboard",
  "Clavier",
  "Teclado",
  "Tastatur"
 ],
 "Modalità aereo": [
  "Airplane mode",
  "Mode avion",
  "Modo avión",
  "Flugmodus"
 ],
 "Governor CPU": [
  "CPU governor",
  "Gouverneur CPU",
  "Gobernador de CPU",
  "CPU-Governor"
 ],
 "Sessione": [
  "Session",
  "Session",
  "Sesión",
  "Sitzung"
 ],
 "La sessione Cinnamon Wayland non è installata (cinnamon-wayland.desktop non trovato).": [
  "The Cinnamon Wayland session is not installed (cinnamon-wayland.desktop not found).",
  "La session Cinnamon Wayland n’est pas installée (cinnamon-wayland.desktop introuvable).",
  "La sesión de Cinnamon Wayland no está instalada (no se encontró cinnamon-wayland.desktop).",
  "Die Cinnamon-Wayland-Sitzung ist nicht installiert (cinnamon-wayland.desktop nicht gefunden)."
 ],
 "Passare a %s?\nLa modifica verrà applicata al prossimo accesso. Salva il lavoro prima di uscire.": [
  "Switch to %s?\nThe change will take effect at your next login. Save your work before logging out.",
  "Passer à %s ?\nLe changement sera appliqué à la prochaine connexion. Enregistrez votre travail avant de vous déconnecter.",
  "¿Cambiar a %s?\nEl cambio se aplicará en el próximo inicio de sesión. Guarda tu trabajo antes de salir.",
  "Zu %s wechseln?\nDie Änderung wird bei der nächsten Anmeldung wirksam. Speichere deine Arbeit, bevor du dich abmeldest."
 ],
 "Annulla": [
  "Cancel",
  "Annuler",
  "Cancelar",
  "Abbrechen"
 ],
 "Solo al prossimo accesso": [
  "Only at next login",
  "Seulement à la prochaine connexion",
  "Solo en el próximo inicio de sesión",
  "Nur bei der nächsten Anmeldung"
 ],
 "Al prossimo accesso verrà usato %s": [
  "Next login will use %s",
  "La prochaine connexion utilisera %s",
  "El próximo inicio de sesión usará %s",
  "Bei der nächsten Anmeldung wird %s verwendet"
 ],
 "Esci ora": [
  "Log out now",
  "Se déconnecter maintenant",
  "Cerrar sesión ahora",
  "Jetzt abmelden"
 ],
 "Risparmio energetico": [
  "Power saver",
  "Économie d’énergie",
  "Ahorro de energía",
  "Energie sparen"
 ],
 "Bilanciato": [
  "Balanced",
  "Équilibré",
  "Equilibrado",
  "Ausgewogen"
 ],
 "Prestazioni": [
  "Performance",
  "Performances",
  "Rendimiento",
  "Leistung"
 ],
 "Non disponibile": [
  "Not available",
  "Non disponible",
  "No disponible",
  "Nicht verfügbar"
 ],
 "Non supportato qui. Installalo con: sudo apt install power-profiles-daemon": [
  "Not supported here. Install it with: sudo apt install power-profiles-daemon",
  "Non pris en charge ici. Installez-le avec : sudo apt install power-profiles-daemon",
  "No compatible aquí. Instálalo con: sudo apt install power-profiles-daemon",
  "Hier nicht unterstützt. Installiere es mit: sudo apt install power-profiles-daemon"
 ],
 "Installa power-profiles-daemon per usarlo": [
  "Install power-profiles-daemon to use it",
  "Installez power-profiles-daemon pour l’utiliser",
  "Instala power-profiles-daemon para usarlo",
  "Installiere power-profiles-daemon, um es zu verwenden"
 ],
 "Wi-Fi": [
  "Wi-Fi",
  "Wi-Fi",
  "Wi-Fi",
  "WLAN"
 ],
 "Il Wi-Fi è disattivato": [
  "Wi-Fi is turned off",
  "Le Wi-Fi est désactivé",
  "El Wi-Fi está desactivado",
  "WLAN ist ausgeschaltet"
 ],
 "Nessuna rete trovata": [
  "No networks found",
  "Aucun réseau trouvé",
  "No se encontraron redes",
  "Keine Netzwerke gefunden"
 ],
 "Ricerca in corso…": [
  "Searching…",
  "Recherche en cours…",
  "Buscando…",
  "Suche läuft…"
 ],
 "Password per %s": [
  "Password for %s",
  "Mot de passe pour %s",
  "Contraseña para %s",
  "Passwort für %s"
 ],
 "Impossibile connettersi a %s": [
  "Could not connect to %s",
  "Impossible de se connecter à %s",
  "No se pudo conectar a %s",
  "Verbindung zu %s nicht möglich"
 ],
 "Impostazioni di rete…": [
  "Network settings…",
  "Paramètres réseau…",
  "Ajustes de red…",
  "Netzwerkeinstellungen…"
 ],
 "Caricamento…": [
  "Loading…",
  "Chargement…",
  "Cargando…",
  "Wird geladen…"
 ],
 "Nessun dispositivo associato": [
  "No paired devices",
  "Aucun appareil associé",
  "Ningún dispositivo emparejado",
  "Keine gekoppelten Geräte"
 ],
 "Connesso": [
  "Connected",
  "Connecté",
  "Conectado",
  "Verbunden"
 ],
 "Impostazioni Bluetooth…": [
  "Bluetooth settings…",
  "Paramètres Bluetooth…",
  "Ajustes de Bluetooth…",
  "Bluetooth-Einstellungen…"
 ],
 "Avatar": [
  "Avatar",
  "Avatar",
  "Avatar",
  "Avatar"
 ],
 "Nessuna immagine personalizzata": [
  "No custom images",
  "Aucune image personnalisée",
  "Ninguna imagen personalizada",
  "Keine eigenen Bilder"
 ],
 "＋  Aggiungi immagini…": [
  "＋  Add images…",
  "＋  Ajouter des images…",
  "＋  Añadir imágenes…",
  "＋  Bilder hinzufügen…"
 ],
 "Rimuovi immagine selezionata": [
  "Remove selected image",
  "Supprimer l’image sélectionnée",
  "Quitar la imagen seleccionada",
  "Ausgewähltes Bild entfernen"
 ],
 "Usa foto di sistema": [
  "Use system photo",
  "Utiliser la photo du système",
  "Usar la foto del sistema",
  "Systemfoto verwenden"
 ],
 "Scegli le immagini per l'avatar": [
  "Choose images for the avatar",
  "Choisissez les images pour l’avatar",
  "Elige las imágenes para el avatar",
  "Bilder für den Avatar auswählen"
 ],
 "Immagini": [
  "Images",
  "Images",
  "Imágenes",
  "Bilder"
 ],
 "Impossibile caricare le immagini selezionate": [
  "Could not load the selected images",
  "Impossible de charger les images sélectionnées",
  "No se pudieron cargar las imágenes seleccionadas",
  "Die ausgewählten Bilder konnten nicht geladen werden"
 ],
 "Uscita": [
  "Output",
  "Sortie",
  "Salida",
  "Ausgabe"
 ],
 "Ingresso": [
  "Input",
  "Entrée",
  "Entrada",
  "Eingang"
 ],
 "Nessun dispositivo trovato": [
  "No devices found",
  "Aucun appareil trouvé",
  "No se encontraron dispositivos",
  "Keine Geräte gefunden"
 ],
 "Impostazioni audio…": [
  "Sound settings…",
  "Paramètres du son…",
  "Ajustes de sonido…",
  "Audioeinstellungen…"
 ],
 "Disco": [
  "Disk",
  "Disque",
  "Disco",
  "Datenträger"
 ],
 "attivo da %d g %d h": [
  "up %d d %d h",
  "actif depuis %d j %d h",
  "activo desde hace %d d %d h",
  "seit %d T %d Std. aktiv"
 ],
 "attivo da %d h %d min": [
  "up %d h %d min",
  "actif depuis %d h %d min",
  "activo desde hace %d h %d min",
  "seit %d Std. %d Min. aktiv"
 ],
 "attivo da %d min": [
  "up %d min",
  "actif depuis %d min",
  "activo desde hace %d min",
  "seit %d Min. aktiv"
 ],
 "1 finestra": [
  "1 window",
  "1 fenêtre",
  "1 ventana",
  "1 Fenster"
 ],
 "%d finestre": [
  "%d windows",
  "%d fenêtres",
  "%d ventanas",
  "%d Fenster"
 ],
 "Nessuna finestra aperta": [
  "No open windows",
  "Aucune fenêtre ouverte",
  "No hay ventanas abiertas",
  "Keine offenen Fenster"
 ],
 "Senza titolo": [
  "Untitled",
  "Sans titre",
  "Sin título",
  "Ohne Titel"
 ],
 "Disattivato": [
  "Off",
  "Désactivé",
  "Desactivado",
  "Aus"
 ],
 "Non connesso": [
  "Not connected",
  "Non connecté",
  "No conectado",
  "Nicht verbunden"
 ],
 "1 dispositivo connesso": [
  "1 device connected",
  "1 appareil connecté",
  "1 dispositivo conectado",
  "1 Gerät verbunden"
 ],
 "%d dispositivi connessi": [
  "%d devices connected",
  "%d appareils connectés",
  "%d dispositivos conectados",
  "%d Geräte verbunden"
 ],
 "Governor «%s» non disponibile. Disponibili: %s": [
  "Governor “%s” not available. Available: %s",
  "Governor « %s » non disponible. Disponibles : %s",
  "Governor «%s» no disponible. Disponibles: %s",
  "Governor „%s“ nicht verfügbar. Verfügbar: %s"
 ],
 "Nessun dispositivo": [
  "No devices",
  "Aucun appareil",
  "Ningún dispositivo",
  "Keine Geräte"
 ],
 "Microfono": [
  "Microphone",
  "Microphone",
  "Micrófono",
  "Mikrofon"
 ],
 "Uscita audio": [
  "Audio output",
  "Sortie audio",
  "Salida de audio",
  "Audioausgabe"
 ],
 "Muto": [
  "Muted",
  "Muet",
  "Silenciado",
  "Stumm"
 ],
 "Caffeina (tieni lo schermo acceso)": [
  "Caffeine (keep the screen on)",
  "Caféine (garder l’écran allumé)",
  "Cafeína (mantener la pantalla encendida)",
  "Koffein (Bildschirm eingeschaltet lassen)"
 ],
 "Batteria": [
  "Battery",
  "Batterie",
  "Batería",
  "Akku"
 ],
 "In carica": [
  "Charging",
  "En charge",
  "Cargando",
  "Wird geladen"
 ],
 "In scarica": [
  "Discharging",
  "En décharge",
  "Descargando",
  "Wird entladen"
 ],
 "Collegata alla corrente": [
  "Plugged in",
  "Branchée sur secteur",
  "Conectada a la corriente",
  "Am Netzteil angeschlossen"
 ]
};
function detectLang() {
    try {
        for (let n of GLib.get_language_names()) {
            let l = n.split(/[_.@]/)[0].toLowerCase();
            if (LANGS.indexOf(l) >= 0) return l;
        }
    } catch (e) { logOnce(e); }
    return 'en';
}
let LANG = detectLang();
function setLang(v) { LANG = LANGS.indexOf(v) >= 0 ? v : detectLang(); }
function _(s) {
    if (LANG === 'it') return s;
    let t = TR[s];
    return (t && t[LANGS.indexOf(LANG) - 1]) || s;
}
// Come _(), ma sostituisce in ordine i segnaposto %d / %s con gli argomenti
function _f(s, ...a) { let i = 0; return _(s).replace(/%[ds]/g, () => String(a[i++])); }

// Copia le traduzioni della finestra Impostazioni nella cartella dell'utente, senza comandi manuali
function installTranslations(metadata) {
    for (let l of LANGS) {
        try {
            let name = metadata.uuid + '.mo';
            let src = Gio.File.new_for_path(GLib.build_filenamev([metadata.path, 'locale', l, 'LC_MESSAGES', name]));
            if (!src.query_exists(null)) continue;
            let dir = GLib.build_filenamev([GLib.get_user_data_dir(), 'locale', l, 'LC_MESSAGES']);
            GLib.mkdir_with_parents(dir, 0o755);
            src.copy(Gio.File.new_for_path(GLib.build_filenamev([dir, name])), Gio.FileCopyFlags.OVERWRITE, null, null);
        } catch (e) { logOnce(e); }
    }
}

const KB = 'gdbus call --system --dest org.freedesktop.UPower --object-path /org/freedesktop/UPower/KbdBacklight --method org.freedesktop.UPower.KbdBacklight.';
const BRI = 'gdbus call --session --dest org.cinnamon.SettingsDaemon.Power --object-path /org/cinnamon/SettingsDaemon/Power --method org.cinnamon.SettingsDaemon.Power.Screen.';
const COLOR = 'org.cinnamon.settings-daemon.plugins.color';
const IFACE = 'org.cinnamon.desktop.interface';

// Suono di feedback quando si cambia il volume (come i tasti volume di Cinnamon): sempre attivo
const VOL_SOUND = '(canberra-gtk-play -i audio-volume-change -d "volume" 2>/dev/null || ' +
    'paplay /usr/share/sounds/freedesktop/stereo/audio-volume-change.oga 2>/dev/null)';

// Imposta il volume mantenendo il bilanciamento: il canale piu' alto va a pct%, gli altri in proporzione
// (se tutti i canali sono a 0 non ci sono proporzioni da conservare: ricevono tutti pct%)
function volSetCmd(kind, pct) {
    let dev = kind === 'sink' ? '@DEFAULT_SINK@' : '@DEFAULT_SOURCE@';
    let awk = "{ s = $0; while (match(s, /[0-9]+ *\\/ *[0-9]+%/)) { v[++n] = substr(s, RSTART, RLENGTH) + 0; " +
        "if (v[n] > m) m = v[n]; s = substr(s, RSTART + RLENGTH) } } " +
        "END { t = int(p * 65536 / 100 + 0.5); if (!m) { print p \"%\"; exit } " +
        "for (i = 1; i <= n; i++) printf \"%d \", int(v[i] * t / m + 0.5) }";
    return 'pactl set-' + kind + '-volume ' + dev + ' $(pactl get-' + kind + '-volume ' + dev +
        " 2>/dev/null | head -1 | awk -v p=" + pct + " '" + awk + "')";
}

// Volume mostrato: il canale piu' alto (con il bilanciamento spostato il primo non basta)
function volPct(text) {
    let all = String(text || '').match(/\d+(?=%)/g);
    return all ? Math.max(...all.map(Number)) : null;
}

const REC_PID = '"${XDG_RUNTIME_DIR:-/tmp}/qs-rec.pid"';
const REC_FILE = '"${XDG_RUNTIME_DIR:-/tmp}/qs-rec.file"';

// Larghezza del pannello nello stile Material (px)
const MW = 310;
const MW_MIN = 300; // larghezza minima: sotto questa soglia i 6 pulsanti dell'intestazione sbordano dallo sfondo
const MW_SCALE = 0.8;
const MW_GAP = 8; // spazio tra i riquadri: deve coincidere con 'spacing' di .qsm-row nel CSS

// Caffeina: azzera spegnimento schermo / sospensione e ricorda i valori precedenti
const CAF_DIR = '"$HOME/.cache/quick-settings-custom"';
const CAF_KEYS = 'sleep-display-ac sleep-display-battery sleep-inactive-ac-timeout sleep-inactive-battery-timeout';
const CAF_ON = [
    'D=' + CAF_DIR + '; F="$D/caffeine.bak"; mkdir -p "$D"',
    'if [ ! -f "$F" ]; then',
    '  { echo "idle $(gsettings get org.cinnamon.desktop.session idle-delay 2>/dev/null | sed "s/uint32 //")"',
    '    for k in ' + CAF_KEYS + '; do echo "$k $(gsettings get org.cinnamon.settings-daemon.plugins.power $k 2>/dev/null)"; done; } > "$F"',
    'fi',
    'gsettings set org.cinnamon.desktop.session idle-delay 0',
    'for k in ' + CAF_KEYS + '; do gsettings set org.cinnamon.settings-daemon.plugins.power $k 0 2>/dev/null; done'
].join('\n');
const CAF_OFF = [
    'D=' + CAF_DIR + '; F="$D/caffeine.bak"; [ -f "$F" ] || exit 0',
    'while read -r k v; do',
    '  [ -n "$v" ] || continue',
    '  if [ "$k" = idle ]; then gsettings set org.cinnamon.desktop.session idle-delay "$v"; else gsettings set org.cinnamon.settings-daemon.plugins.power "$k" "$v"; fi',
    'done < "$F"',
    'rm -f "$F"'
].join('\n');

// Un solo script legge tutti gli stati in un colpo, in modo asincrono.
const STATE_SCRIPT = [
    'echo wifi=$(nmcli radio wifi 2>/dev/null)',
    "echo ssid=$(nmcli -t -f active,ssid dev wifi list --rescan no 2>/dev/null | grep '^yes' | head -1 | sed 's/^yes://')",
    'echo wifidev=$(nmcli -t -f TYPE dev 2>/dev/null | grep -c "^wifi$")',
    'echo eth=$(nmcli -t -f DEVICE,TYPE,STATE,CONNECTION dev 2>/dev/null | grep ":ethernet:" | head -1)',
    'echo bton=$(rfkill list bluetooth 2>/dev/null | grep -c "Soft blocked: no")',
    'echo rfall=$(rfkill list all 2>/dev/null | grep -c "Soft blocked")',
    'echo rfon=$(rfkill list all 2>/dev/null | grep -c "Soft blocked: no")',
    'echo prof=$(powerprofilesctl get 2>/dev/null)',
    'echo gov=$(cat /sys/devices/system/cpu/cpu0/cpufreq/scaling_governor 2>/dev/null)',
    'echo govs=$(cat /sys/devices/system/cpu/cpu0/cpufreq/scaling_available_governors 2>/dev/null)',
    'echo night=$(gsettings get ' + COLOR + ' night-light-enabled 2>/dev/null)',
    'echo nlschema=$(gsettings list-keys ' + COLOR + ' 2>/dev/null | grep -c night-light-enabled)',
    'echo theme=$(gsettings get ' + IFACE + ' gtk-theme 2>/dev/null)',
    'echo kbd=$(' + KB + 'GetBrightness 2>/dev/null)',
    'echo rec=$([ -f ' + REC_PID + ' ] && kill -0 $(cat ' + REC_PID + ') 2>/dev/null && echo 1)',
    'echo vol=$(pactl get-sink-volume @DEFAULT_SINK@ 2>/dev/null | head -1)',
    'echo mute=$(pactl get-sink-mute @DEFAULT_SINK@ 2>/dev/null)',
    'echo dnd=$(gsettings get org.cinnamon.desktop.notifications display-notifications 2>/dev/null)',
    'echo sess=$(S=${XDG_SESSION_TYPE:-$(loginctl show-session ${XDG_SESSION_ID:-auto} -p Type --value 2>/dev/null)}; echo $S)',
    'echo wlok=$([ -f /usr/share/wayland-sessions/cinnamon-wayland.desktop ] && echo 1)',
    // --- stile Material
    "echo sig=$(nmcli -t -f active,signal dev wifi list --rescan no 2>/dev/null | grep '^yes' | head -1 | cut -d: -f2)",
    'if rfkill list bluetooth 2>/dev/null | grep -q "Soft blocked: no"; then echo btn=$(timeout 2 bluetoothctl devices Connected 2>/dev/null | grep -c "^Device"); fi',
    'echo mic=$(pactl get-source-volume @DEFAULT_SOURCE@ 2>/dev/null | head -1)',
    'echo micmute=$(pactl get-source-mute @DEFAULT_SOURCE@ 2>/dev/null)',
    `echo sinkdesc=$(D=$(pactl get-default-sink 2>/dev/null); pactl list sinks 2>/dev/null | awk -v n="$D" '$1=="Name:"{m=($2==n)} m&&$1=="Description:"{$1="";sub(/^ /,"");print;exit}')`,
    `echo srcdesc=$(D=$(pactl get-default-source 2>/dev/null); pactl list sources 2>/dev/null | awk -v n="$D" '$1=="Name:"{m=($2==n)} m&&$1=="Description:"{$1="";sub(/^ /,"");print;exit}')`,
    'echo caf=$([ -f "$HOME/.cache/quick-settings-custom/caffeine.bak" ] && echo 1)',
    'bri=$(' + BRI + 'GetPercentage 2>/dev/null); echo bri=$bri; [ -z "$bri" ] && echo bctl=$(brightnessctl -m 2>/dev/null)'
].join('\n');

// Dispositivi audio (uscite/ingressi): testo di pactl, valido su tutte le versioni
const AUDIO_SCRIPT = [
    "echo '@@DEFS'; pactl info 2>/dev/null | grep -E '^Default (Sink|Source):'",
    "echo '@@SINKS'; pactl list sinks 2>/dev/null",
    "echo '@@SOURCES'; pactl list sources 2>/dev/null"
].join('\n');

// Registrazione schermo (ffmpeg + x11grab). mode: none | system | mic | both
const recStart = (w, h, dir, mode) => [
    'sleep 0.6; set -f',
    'command -v ffmpeg >/dev/null || { notify-send ' + q(_('Registrazione schermo')) + ' ' + q(_('ffmpeg non trovato. Installalo con: sudo apt install ffmpeg')) + '; exit 1; }',
    'D=' + q(dir) + '; mkdir -p "$D" || { notify-send ' + q(_('Registrazione schermo')) + ' "' + _('Impossibile creare la cartella:') + ' $D"; exit 1; }; F="$D/Recording-$(date +%Y%m%d-%H%M%S).mp4"',
    'MODE=' + q(mode || 'system'),
    'S=$(pactl get-default-sink 2>/dev/null); M=$(pactl get-default-source 2>/dev/null)',
    'A=""; MAP=""',
    'case "$MODE" in',
    '  system) [ -n "$S" ] && A="-f pulse -i $S.monitor -c:a aac" ;;',
    '  mic)    [ -n "$M" ] && A="-f pulse -i $M -c:a aac" ;;',
    '  both)',
    '    if [ -n "$S" ] && [ -n "$M" ]; then',
    '      A="-f pulse -i $S.monitor -f pulse -i $M -filter_complex [1:a][2:a]amix=inputs=2:duration=longest[a] -map 0:v -map [a] -c:a aac"',
    '    elif [ -n "$S" ]; then A="-f pulse -i $S.monitor -c:a aac"',
    '    elif [ -n "$M" ]; then A="-f pulse -i $M -c:a aac"; fi ;;',
    'esac',
    'nohup ffmpeg -y -loglevel error -f x11grab -framerate 30 -video_size ' + w + 'x' + h + ' -i "$DISPLAY" $A ' +
        '-c:v libx264 -preset ultrafast -pix_fmt yuv420p "$F" >/dev/null 2>&1 &',
    'echo $! > ' + REC_PID + '; echo "$F" > ' + REC_FILE,
    'notify-send ' + q(_('Registrazione schermo avviata')) + ' ' + q(_('Apri Impostazioni rapide e premi il pulsante di stop per terminare.'))
].join('\n');
const recStop = () => [
    'P=$(cat ' + REC_PID + ' 2>/dev/null); [ -n "$P" ] || exit 0',
    'kill -INT $P 2>/dev/null',
    'for i in $(seq 1 60); do kill -0 $P 2>/dev/null || break; sleep 0.1; done',
    'rm -f ' + REC_PID,
    'notify-send ' + q(_('Registrazione schermo salvata')) + ' "$(cat ' + REC_FILE + ')"'
].join('\n');

const IMG_EXT = ['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp', 'svg', 'tif', 'tiff'];

// Come exec ma senza timeout (serve per le finestre di dialogo)
function execLong(cmd, cb) {
    try {
        let p = new Gio.Subprocess({
            argv: ['sh', '-c', 'export LC_ALL=C; ' + cmd],
            flags: Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_SILENCE
        });
        p.init(null);
        p.communicate_utf8_async(null, null, (proc, res) => {
            try {
                let [, out] = proc.communicate_utf8_finish(res);
                cb(out ? out.trim() : '', proc.get_exit_status());
            } catch (e) { cb('', 1); }
        });
    } catch (e) { cb('', 1); }
}

function exec(cmd, cb) {
    try {
        let p = new Gio.Subprocess({
            argv: ['timeout', '10', 'sh', '-c', 'export LC_ALL=C; ' + cmd],
            flags: Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_SILENCE
        });
        p.init(null);
        p.communicate_utf8_async(null, null, (proc, res) => {
            try {
                let [, out] = proc.communicate_utf8_finish(res);
                cb(out ? out.trim() : '', proc.get_exit_status());
            } catch (e) { cb('', 1); }
        });
    } catch (e) { cb('', 1); }
}
// Registra un errore una sola volta (stesso messaggio), cosi' il log di Cinnamon non si riempie
const _loggedErr = new Set();
function logOnce(e) {
    try {
        let m = String((e && e.message) || e);
        if (_loggedErr.size > 60 || _loggedErr.has(m)) return;
        _loggedErr.add(m);
        global.logError('quick-settings: ' + m);
    } catch (x) {}
}
function readFile(p) {
    try { let [ok, b] = GLib.file_get_contents(p); return ok ? ByteArray.toString(b).trim() : ''; }
    catch (e) { return ''; }
}
const WIFI_LIST = 'nmcli -t -f IN-USE,SSID,SIGNAL,SECURITY dev wifi list --rescan no';
const bg = (c) => { if (c) Util.spawn(['sh', '-c', 'export LC_ALL=C; ' + c]); };
const q = (s) => "'" + String(s).replace(/'/g, "'\\''") + "'";

// Colori d'avviso del volume alto
const VOL_ORANGE = '#f5a623';
const VOL_RED = '#e5484d';

// Indicatori di stato nel pannello (compaiono solo se attivi)
const BADGES = [
    { k: 'air', file: 'qs-badge-plane-symbolic.svg' },
    { k: 'bt', file: 'qs-badge-bt-symbolic.svg' },
    { k: 'night', file: 'qs-badge-moon-symbolic.svg' },
    { k: 'dnd', file: 'dnd-symbolic.svg' },
    { k: 'caf', file: 'coffee-symbolic.svg' }
];

class QuickSettings extends Applet.IconApplet {
    constructor(metadata, orientation, panel_height, instance_id) {
        super(orientation, panel_height, instance_id);
        installTranslations(metadata);
        this.appletDir = metadata.path;
        this._metaUuid = metadata.uuid;
        this._light = false;
        this.pills = [];
        this.st = {};
        this.hasKbd = false;
        this.hasEth = false;
        this.hasMic = false;
        this.openPill = null;
        this.timer = 0;
        this.timers = {};
        this._busy = false;

        this._soundInit();

        this.settings = new Settings.AppletSettings(this, metadata.uuid, instance_id);
        this.iconName = '';   // sempre l'icona integrata (non più nelle impostazioni)
        this.settings.bind('icon-style', 'iconStyle', () => this._setIcon());
        this.settings.bind('icon-size', 'iconSize', () => this._setIcon());
        this.settings.bind('icon-spacing', 'iconSpacing', () => this._applySize());
        this.settings.bind('show-volume-label', 'showVolLabel', () => this._volLabelToggle());
        this.settings.bind('panel-show-net', 'panelShowNet', () => this._applyIconVisibility());
        this.settings.bind('panel-show-audio', 'panelShowAudio', () => this._applyIconVisibility());
        this.settings.bind('panel-show-power', 'panelShowPower', () => this._applyIconVisibility());
        this.settings.bind('panel-battery', 'panelBattery', () => this._panelStatusApply());
        this.settings.bind('show-status-badges', 'showBadges', () => this._panelPollStart());
        this.settings.bind('icon-migrated3', 'iconMigrated3');
        this.settings.bind('icon-migrated4', 'iconMigrated4');
        this.settings.bind('mat-migrated1', 'matMigrated1');
        this.settings.bind('width-migrated1', 'widthMigrated1');
        this.settings.bind('light-theme', 'lightTheme');
        this.settings.bind('dark-theme', 'darkTheme');
        this.settings.bind('night-temp', 'nightTemp');
        this.settings.bind('night-always', 'nightAlways');
        this.settings.bind('avatar-current', 'avatarCurrent');
        this.settings.bind('photo-folder', 'photoFolder');
        this.settings.bind('video-folder', 'videoFolder');
        this.settings.bind('rec-audio', 'recAudio');
        this.settings.bind('open-effect', 'openEffect');
        this.settings.bind('anim-speed', 'animSpeed', () => {
            this._wifiLvl = null;
            try { this._updateWifiWarn(); } catch (e) { logOnce(e); }
            this._build();
        });
        this.wifiAnim = true;          // l'icona rete lampeggia se il segnale Wi-Fi è debole (non più nelle impostazioni)
        this.wifiWarnThreshold = 50;   // soglia fissa (%)
        this.settings.bind('avatar-list', 'avatarList');
        for (let k of ['show-wifi', 'show-bluetooth', 'show-night', 'show-dark',
                       'show-kbd', 'show-airplane', 'show-ethernet', 'color-ethernet', 'show-dnd', 'color-dnd', 'show-session', 'color-session', 'show-avatar', 'avatar-size', 'color-on', 'color-off',
                       'color-wifi', 'color-bluetooth', 'color-night', 'color-dark',
                       'color-kbd', 'color-airplane', 'show-power', 'color-power', 'use-general-color', 'color-volume', 'color-brightness',
                       'show-battery',
                       'show-caffeine', 'show-edit', 'color-mic', 'color-output', 'color-caffeine', 'panel-icon-scale', 'panel-width']) {
            this.settings.bind(k, k.replace(/-(\w)/g, (m, c) => c.toUpperCase()), () => this._build());
        }

        this.settings.bind('language', 'language', () => {
            setLang(this.language);
            this.set_applet_tooltip(_('Impostazioni rapide'));
            this._build();
        });
        setLang(this.language);

        // Una tantum: passa all'icona integrata dell'applet (chi ha scelto un'altra icona non viene toccato)
        if (!this.iconMigrated3) {
            if (!this.iconName || /mint/i.test(this.iconName) || this.iconName === 'preferences-system-symbolic') this.iconName = '';
            this.iconMigrated3 = true;
        }
        // Una tantum: azzera icona e colore salvati nelle versioni precedenti (icone bianche invisibili sul pannello chiaro)
        if (!this.iconMigrated4) {
            this.iconName = '';
            this.iconStyle = 'auto';
            this.iconMigrated4 = true;
        }

        this.menuManager = new PopupMenu.PopupMenuManager(this);
        this._orient = orientation;
        this.menu = new Applet.AppletPopupMenu(this, orientation);
        this.menuManager.addMenu(this.menu);

        // Una tantum (v1.17): accento verde acqua dello stile Material, solo se non avevi personalizzato i colori
        if (!this.matMigrated1) {
            const OLD = 'rgb(53,132,228)', NEW = 'rgb(79,149,166)';
            if (this.colorOn === OLD) this.colorOn = NEW;
            if (this.colorVolume === OLD) this.colorVolume = NEW;
            if (this.colorBrightness === OLD) this.colorBrightness = NEW;
            this.matMigrated1 = true;
        }
        // Una tantum: menu più stretto (il valore salvato di 490 era il vecchio minimo)
        if (!this.widthMigrated1) {
            this.panelWidth = 420;
            this.widthMigrated1 = true;
        }
        this.menu.connect('open-state-changed', (m, open) => {
            if (open) {
                this._playOpenEffect();
                this._applyTheme();
                this._later(80, () => { this._fitW = 0; this._fitTiles(); });
                this._refresh();  // asincrono: il menu si apre subito
                this._wifiPrefetch();
                this.timer = Mainloop.timeout_add_seconds(5, () => { this._refresh(); return true; });
            } else {
                if (this.timer) { Mainloop.source_remove(this.timer); this.timer = 0; }
                if (this.openPill) this.openPill.close();
                if (this.avatarItem) this.avatarItem.actor.visible = false;
                if (this.audioItem) this.audioItem.actor.visible = false;
                if (this.volArrowIcon) this.volArrowIcon.icon_name = 'go-next-symbolic';
                this._later(700, () => this._panelPollNow(true));   // gli indicatori seguono i pulsanti appena usati
            }
        });

        this._ethUp = this._probeEthSync();   // stato del cavo noto subito: niente lampo dell'icona Wi-Fi all'avvio
        this._setIcon();
        this._volLabelInit();
        this.set_applet_tooltip(_('Impostazioni rapide'));
        this._scrollDelta = 0;
        this._scrollBusy = false;
        this.actor.connect('scroll-event', (actor, event) => this._onScroll(event));
        this._build();
        this._applyTheme();
        try {
            this._themeCtx = St.ThemeContext.get_for_stage(global.stage);
            this._themeSig = this._themeCtx.connect('changed', () => this._onThemeChanged());
        } catch (e) { logOnce(e); }
        this.actor.connect('style-changed', () => {
            let pl = this._isPanelLight();
            if (pl !== this._panelLight) { this._panelLight = pl; this._setIcon(); }
        });
        this._later(1200, () => { this._setIcon(); this._applyTheme(); });
        this._later(1500, () => this._refresh());
        this._later(2000, () => this._wifiWatchStart());
    }

    // ---- Effetti quando si apre il menu (si scelgono nelle impostazioni)
    // Velocità animazioni: 1 = normale (100%), 2 = doppia velocità, 0.5 = metà
    _spd() {
        let v = +this.animSpeed;
        if (!v || v < 25) v = 100;
        return Math.min(300, v) / 100;
    }

    // durata della transizione CSS dei pulsanti (ms), in base alla velocità
    _trStyle() {
        return 'transition-duration: ' + Math.max(10, Math.round(140 / this._spd())) + 'ms;';
    }

    // applica la durata a tutti i pulsanti/riquadri del menu (a ogni ricostruzione)
    _applyTransitions(actor) {
        try {
            let cls = actor.get_style_class_name ? (actor.get_style_class_name() || '') : '';
            if (/\bqsm-(tile|main|round|round-s|sl-btn|chev)\b/.test(cls))
                actor.set_style((actor.get_style() || '') + this._trStyle());
            let ch = actor.get_children ? actor.get_children() : [];
            for (let c of ch) this._applyTransitions(c);
        } catch (e) { logOnce(e); }
    }

    _openEffectReset(a) {
        try { Tweener.removeTweens(a); a.set_scale(1, 1); a.translation_x = 0; a.translation_y = 0; } catch (e) { logOnce(e); }
    }

    _tweenSeq(a, steps) {
        let i = 0;
        const next = () => {
            if (i >= steps.length) { this._openEffectReset(a); return; }
            let st = steps[i++];
            Tweener.addTween(a, { scale_x: st.x, scale_y: st.y, time: st.t / this._spd(), transition: st.tr || 'easeOutQuad', onComplete: next });
        };
        next();
    }

    _playOpenEffect() {
        try {
            let eff = String(this.openEffect === undefined ? '3' : this.openEffect);
            let a = this.menu.actor;
            this._openEffectReset(a);
            if (!a || eff === '0') return;
            let o = this._orient;
            let py = (o === St.Side.BOTTOM) ? 1 : (o === St.Side.TOP ? 0 : 0.5);
            let px = (o === St.Side.RIGHT) ? 1 : (o === St.Side.LEFT ? 0 : 0.5);
            a.set_pivot_point(px, py);
            if (eff === '1') {          // Blind (vertical)
                a.set_scale(1, 0.02);
                this._tweenSeq(a, [{ x: 1, y: 1, t: 0.22 }]);
            } else if (eff === '2') {   // Slide from left
                a.translation_x = -70;
                Tweener.addTween(a, { translation_x: 0, time: 0.25 / this._spd(), transition: 'easeOutCubic', onComplete: () => this._openEffectReset(a) });
            } else if (eff === '3') {   // Zoom
                a.set_scale(0.8, 0.8);
                this._tweenSeq(a, [{ x: 1, y: 1, t: 0.2, tr: 'easeOutBack' }]);
            } else if (eff === '4') {   // Jelly (gelatina)
                a.set_scale(0.9, 1.1);
                this._tweenSeq(a, [{ x: 1.06, y: 0.94, t: 0.12 }, { x: 0.97, y: 1.03, t: 0.12 }, { x: 1.02, y: 0.99, t: 0.1 }, { x: 1, y: 1, t: 0.1 }]);
            } else if (eff === '5') {   // Heartbeat
                a.set_scale(0.94, 0.94);
                this._tweenSeq(a, [{ x: 1.05, y: 1.05, t: 0.1 }, { x: 0.98, y: 0.98, t: 0.1 }, { x: 1.04, y: 1.04, t: 0.1 }, { x: 1, y: 1, t: 0.15 }]);
            } else if (eff === '6') {   // Rubber band
                a.set_scale(0.7, 1.15);
                this._tweenSeq(a, [{ x: 1.12, y: 0.9, t: 0.14 }, { x: 0.94, y: 1.05, t: 0.12 }, { x: 1.04, y: 0.98, t: 0.1 }, { x: 1, y: 1, t: 0.1 }]);
            }
        } catch (e) { global.logError(e); }
    }

    _later(ms, fn) {
        Mainloop.timeout_add(ms, () => { try { fn(); } catch (e) { logOnce(e); } return false; });
    }

    // Luminosita' (0..1) del colore del testo di un widget: serve a capire se il tema e' chiaro o scuro
    _fgLum(actor) {
        try {
            let c = actor.get_theme_node().get_foreground_color();
            return (0.299 * c.red + 0.587 * c.green + 0.114 * c.blue) / 255;
        } catch (e) { return null; }
    }

    // True se il pannello e' chiaro (testo scuro). Prova prima il pannello, poi l'applet.
    _isPanelLight() {
        if (this.iconStyle === 'dark') return true;
        if (this.iconStyle === 'light') return false;
        let cands = [];
        try { if (this.panel && this.panel.actor) cands.push(this.panel.actor); } catch (e) { logOnce(e); }
        cands.push(this.actor);
        try { if (this._applet_icon_box) cands.push(this._applet_icon_box); } catch (e) { logOnce(e); }
        for (let a of cands) {
            let l = this._fgLum(a);
            if (l !== null) return l < 0.5;
        }
        return false;
    }

    // Icona integrata: di default un'unica icona visibile sia con tema chiaro sia scuro
    _defaultIconPath() {
        // Auto: icona con contorno chiaro e riempimento scuro, visibile su qualsiasi pannello
        let f = 'icon-default.png';
        if (this.iconStyle === 'dark') f = 'icon-dark.png';
        else if (this.iconStyle === 'light') f = 'icon-light.png';
        else {
            // Auto: scelgo in base al colore del testo del pannello (chiaro => icona scura, scuro => icona chiara)
            let lum = null;
            try { if (this.panel && this.panel.actor) lum = this._fgLum(this.panel.actor); } catch (e) { logOnce(e); }
            if (lum === null) lum = this._fgLum(this.actor);
            if (lum !== null) f = lum < 0.5 ? 'icon-dark.png' : 'icon-light.png';
        }
        return GLib.build_filenamev([this.appletDir, f]);
    }

    _setIcon() {
        let n = this.iconName;
        let wantTrio = !(n && ((n[0] === '/' && GLib.file_test(n, GLib.FileTest.EXISTS)) || (n[0] !== '/' && Gtk.IconTheme.get_default().has_icon(n)))) ;
        if (wantTrio && this._trioBox && this._applet_icon_box.child === this._trioBox) { this._recolorTrio(); this._applySize(); return; }
        this._detachVolLabel();   // l'etichetta del volume non deve essere distrutta con la vecchia icona
        this._trioBox = null;
        if (n && n[0] === '/' && GLib.file_test(n, GLib.FileTest.EXISTS)) {
            this.set_applet_icon_path(n);
        } else if (n && n[0] !== '/' && Gtk.IconTheme.get_default().has_icon(n)) {
            if (n.endsWith('-symbolic')) this.set_applet_icon_symbolic_name(n);
            else this.set_applet_icon_name(n);
        } else {
            // nessuna icona scelta (o non valida): icona predefinita in stile Ubuntu (rete + audio + alimentazione)
            if (this._showTrioIcon()) {
                // fatto
            } else {
                this.set_applet_icon_path(this._defaultIconPath());
            }
        }
        this._placeVolLabel();
        this._applySize();
    }

    // Tema chiaro: il menu usa la classe "qs-light" (colori scuri per testi e pulsanti).
    // Nello stile Material il menu ha anche la classe "qsm" e lo sfondo si può forzare chiaro/scuro.
    _applyTheme() {
        try {
            let mat = true;
            let box = this.menu.box;
            let surf = 'auto';
            // la larghezza la decide la radice (this._root); qui solo i margini laterali, simmetrici
            let ws = mat ? 'padding: 12px 26px 14px 26px; ' : '';
            let light;
            if (surf === 'light') { light = true; box.set_style(ws + 'background-color: #f1f7f8;'); }
            else if (surf === 'dark') { light = false; box.set_style(ws + 'background-color: #0f1517;'); }
            else {
                box.set_style(ws);
                let lum = this._fgLum(box);
                light = lum !== null && lum < 0.5;
            }
            if (light) box.add_style_class_name('qs-light');
            else box.remove_style_class_name('qs-light');
            if (mat) box.add_style_class_name('qsm');
            else box.remove_style_class_name('qsm');
            if (light !== this._light) {
                this._light = light;
                this.pills.forEach((p) => p.refresh());
            }
        } catch (e) { global.logError(e); }
    }

    _onThemeChanged() {
        this._later(300, () => { this._setIcon(); this._applyTheme(); });
    }

    // Icona predefinita: tre simboli affiancati (rete, audio, alimentazione) in un unico pulsante.
    // Sono simbolici: Cinnamon li colora come il testo del pannello (visibili con tema chiaro e scuro).
    // Colore del testo del pannello (esadecimale): le icone vengono ridisegnate con questo colore,
    // cosi' si vedono sia con il tema chiaro sia con quello scuro.
    _trioHex() {
        if (this.iconStyle === 'dark') return '#2e2e2e';
        if (this.iconStyle === 'light') return '#eeeeee';
        let cands = [];
        try { if (this.panel && this.panel.actor) cands.push(this.panel.actor); } catch (e) { logOnce(e); }
        cands.push(this.actor);
        for (let a of cands) {
            try {
                let c = a.get_theme_node().get_foreground_color();
                let ch = [c.red, c.green, c.blue];
                // pannello scuro con testo quasi bianco: ammorbidisco il bianco, come il testo degli altri elementi
                if ((0.299 * ch[0] + 0.587 * ch[1] + 0.114 * ch[2]) / 255 > 0.85) ch = ch.map(v => Math.round(v * 0.75));
                return '#' + ch.map(v => ('0' + v.toString(16)).slice(-2)).join('');
            } catch (e) { logOnce(e); }
        }
        return '#eeeeee';
    }

    // Copia l'SVG dell'icona sostituendo il colore segnaposto con quello del pannello (in cache)
    _trioPath(file, hex) {
        let src = GLib.build_filenamev([this.appletDir, 'icons', file]);
        if (!GLib.file_test(src, GLib.FileTest.EXISTS)) return null;
        let dir = GLib.build_filenamev([GLib.get_user_cache_dir(), 'quick-settings@angelo']);
        let dst = GLib.build_filenamev([dir, file.replace('-symbolic.svg', '') + '-r4-' + hex.slice(1) + '.svg']);
        if (!GLib.file_test(dst, GLib.FileTest.EXISTS)) {
            GLib.mkdir_with_parents(dir, 493);
            let [ok, bytes] = GLib.file_get_contents(src);
            if (!ok) return null;
            GLib.file_set_contents(dst, ByteArray.toString(bytes).replace(/#bebebe/gi, hex));
        }
        return dst;
    }

    // Legge subito (senza lanciare processi) se una scheda Ethernet fisica ha il cavo collegato
    _probeEthSync() {
        try {
            let dir = '/sys/class/net/', up = false;
            let en = Gio.File.new_for_path(dir).enumerate_children('standard::name', Gio.FileQueryInfoFlags.NONE, null);
            let info;
            while ((info = en.next_file(null))) {
                let n = info.get_name();
                if (n === 'lo') continue;
                let p = dir + n;
                if (GLib.file_test(p + '/wireless', GLib.FileTest.EXISTS) || GLib.file_test(p + '/phy80211', GLib.FileTest.EXISTS)) continue;
                if (!GLib.file_test(p + '/device', GLib.FileTest.EXISTS)) continue;   // interfacce virtuali (docker, vpn, bridge...)
                let rd = (f) => { try { let [ok, b] = GLib.file_get_contents(p + '/' + f); return ok ? ByteArray.toString(b).trim() : ''; } catch (e) { return ''; } };
                if (rd('type') !== '1') continue;
                if (rd('operstate') === 'up') up = true;
            }
            en.close(null);
            return up;
        } catch (e) { return false; }
    }

    _trioFiles() {
        let au = { muted: 'qs-audio-muted-symbolic.svg', low: 'qs-audio-low-symbolic.svg', mid: 'qs-audio-mid-symbolic.svg' }[this._audioLvl] || 'qs-audio-symbolic.svg';
        return [this._ethUp ? 'qs-ethernet-symbolic.svg' : (this._wifiDown ? 'qs-network-off-symbolic.svg' : 'qs-network-symbolic.svg'), au, 'qs-power-symbolic.svg'];
    }

    // Icona batteria generata al volo (colore del pannello; verde in carica, rossa sotto il 15%), in cache
    _battPath(hex, b) {
        try {
            let chg = b.status === 'Charging';
            let pct = Math.max(0, Math.min(100, b.cap));
            let bk = pct > 0 ? Math.max(5, Math.round(pct / 5) * 5) : 0;
            let low = pct <= 15 && !chg;
            let fill = chg ? '#3fb950' : (low ? '#e5484d' : hex);
            let stroke = low ? '#e5484d' : hex;
            let dir = GLib.build_filenamev([GLib.get_user_cache_dir(), 'quick-settings@angelo']);
            let dst = GLib.build_filenamev([dir, 'qs-bat-' + bk + (chg ? 'c' : 'n') + (low ? 'l' : '') + '-' + hex.slice(1) + '.svg']);
            if (!GLib.file_test(dst, GLib.FileTest.EXISTS)) {
                GLib.mkdir_with_parents(dir, 493);
                let w = (8.4 * bk / 100).toFixed(2);
                let svg = '<?xml version="1.0" encoding="UTF-8"?>\n<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 16 16">' +
                    '<rect x="1" y="4" width="12" height="8" rx="1.8" fill="none" stroke="' + stroke + '" stroke-width="1.3"/>' +
                    '<rect x="13.8" y="6.6" width="1.4" height="2.8" rx=".5" fill="' + stroke + '"/>' +
                    (bk > 0 ? '<rect x="2.8" y="5.8" width="' + w + '" height="4.4" rx=".7" fill="' + fill + '"/>' : '') + '</svg>';
                GLib.file_set_contents(dst, svg);
            }
            return dst;
        } catch (e) { return null; }
    }

    _trioPaths(hex) {
        let paths = this._trioFiles().map(f => this._trioPath(f, hex));
        let b = this.panelBattery ? this._batRead() : null;
        if (b) { let bp = this._battPath(hex, b); if (bp) paths[2] = bp; }
        // Volume sopra il 100%: icona arancione da 120%, rossa a 150%
        if (this._volWarn) {
            let wp = this._trioPath(this._trioFiles()[1], this._volWarn === 2 ? VOL_RED : VOL_ORANGE);
            if (wp) paths[1] = wp;
        }
        return paths;
    }

    _recolorTrio() {
        try {
            if (!this._trioIcons) return;
            let hex = this._trioHex();
            let paths = this._trioPaths(hex);
            if (!paths.every(p => p)) return;
            let key = hex + '|' + paths.join('|');
            if (key === this._trioKeyCur) return;
            let prev = this._trioPathsCur || [];
            let sameHex = hex === this._trioHexCur;
            this._trioIcons.forEach((ic, i) => {
                if (i === 0 && (this._wifiLvl === 1 || this._wifiLvl === 2)) return;   // l'avviso Wi-Fi gestisce da solo la sua icona
                if (prev[i] === paths[i]) return;
                ic.gicon = new Gio.FileIcon({ file: Gio.File.new_for_path(paths[i]) });
                if (i > 0 && prev[i] && sameHex) {
                    // transizione morbida quando audio/batteria cambiano stato
                    try { ic.set_opacity(90); Tweener.addTween(ic, { opacity: 255, time: 0.3, transition: 'easeOutQuad' }); } catch (e) { logOnce(e); }
                }
            });
            if (!sameHex && this._badgeIcons) {
                for (let k in this._badgeIcons) {
                    let bi = this._badgeIcons[k], bp = this._trioPath(bi.file, hex);
                    if (bp) bi.ic.gicon = new Gio.FileIcon({ file: Gio.File.new_for_path(bp) });
                }
            }
            this._trioPathsCur = paths;
            this._trioKeyCur = key;
            this._trioHexCur = hex;
        } catch (e) { global.logError('quick-settings trio recolor: ' + e); }
    }

    _showTrioIcon() {
        try {
            let hex = this._trioHex();
            let paths = this._trioPaths(hex);
            if (!paths.every(p => p)) return false;
            let box = new St.BoxLayout({ style: 'spacing: ' + this._trioSpacing() + 'px;' });
            this._trioIcons = paths.map(p => {
                let ic = new St.Icon({ gicon: new Gio.FileIcon({ file: Gio.File.new_for_path(p) }),
                                       icon_type: St.IconType.FULLCOLOR, style_class: 'system-status-icon' });
                box.add_actor(ic);
                return ic;
            });
            // piccoli indicatori di stato (visibili solo quando attivi)
            this._badgeIcons = {};
            for (let bd of BADGES) {
                let bp = this._trioPath(bd.file, hex);
                if (!bp) continue;
                let bic = new St.Icon({ gicon: new Gio.FileIcon({ file: Gio.File.new_for_path(bp) }),
                                        icon_type: St.IconType.FULLCOLOR, y_align: Clutter.ActorAlign.CENTER });
                bic.visible = false;
                box.add_actor(bic);
                this._badgeIcons[bd.k] = { ic: bic, file: bd.file };
            }
            this._trioHexCur = hex;
            this._trioKeyCur = hex + '|' + paths.join('|');
            this._trioPathsCur = paths;
            this._stopWifiAnim();
            this._wifiLvl = -1;
            if (this._applet_icon_box.child) this._applet_icon_box.child.destroy();
            this._applet_icon_box.child = box;
            this._trioBox = box;
            this._applyIconVisibility();
            this._updateBadges();
            this._updateWifiWarn();
            return true;
        } catch (e) { global.logError('quick-settings trio icon: ' + e); return false; }
    }

    // Quali delle tre icone mostrare (almeno una resta sempre visibile)
    _applyIconVisibility() {
        try {
            if (!this._trioIcons) return;
            let v = [this.panelShowNet !== false, this.panelShowAudio !== false, this.panelShowPower !== false];
            if (!v.some(x => x)) v[1] = true;
            this._trioIcons.forEach((ic, i) => { ic.visible = v[i]; });
        } catch (e) { logOnce(e); }
    }

    _updateBadges() {
        try {
            if (!this._badgeIcons) return;
            let s = this._pst || {};
            let on = {
                air: +s.rfall > 0 && +s.rfon === 0,
                bt: +s.btn > 0,
                night: s.night === 'true' || (!s.night && !!this._nlOn),
                dnd: s.dnd === 'false',
                caf: s.caf === '1'
            };
            for (let k in this._badgeIcons) this._badgeIcons[k].ic.visible = !!this.showBadges && !!on[k];
        } catch (e) { logOnce(e); }
    }

    _trioSpacing() {
        let v = Number(this.iconSpacing);
        return isNaN(v) ? 6 : Math.max(0, Math.min(24, Math.round(v)));
    }

    // ---- Icona rete animata quando il segnale Wi-Fi è debole
    // livello 0 = ok, 1 = debole (pulsa arancione), 2 = molto debole (pulsa rosso più veloce),
    // 3 = non collegato (nessuna animazione: icona fissa, vuota dentro), 4 = Ethernet collegato (icona Ethernet fissa)
    _wifiWarnLevel() {
        if (!this.wifiAnim) return 0;
        if (this._ethUp) return 4;      // cavo Ethernet collegato: icona Ethernet fissa al posto del Wi-Fi
        if (this._wifiDown) return 3;   // Wi-Fi spento o non collegato: icona fissa e vuota dentro (non lampeggia)
        let sg = +this._wifiSig;
        if (!sg) return 0;
        let th = Math.max(10, +this.wifiWarnThreshold || 70);
        return sg < th / 2 ? 2 : (sg < th ? 1 : 0);
    }

    _stopWifiAnim() {
        if (this._wifiAnimId) { Mainloop.source_remove(this._wifiAnimId); this._wifiAnimId = 0; }
    }

    _updateWifiWarn() {
        try {
            let ic = (this._trioBox && this._trioIcons && this._applet_icon_box.child === this._trioBox) ? this._trioIcons[0] : null;
            let lvl = ic ? this._wifiWarnLevel() : 0;
            if (lvl === this._wifiLvl && ic === this._wifiIc) return;
            this._stopWifiAnim();
            this._wifiLvl = lvl;
            this._wifiIc = ic;
            if (!ic) return;
            if (!lvl || lvl >= 3) { ic.set_style(''); ic.set_opacity(255); this._trioHexCur = null; this._trioKeyCur = null; this._trioPathsCur = null; this._recolorTrio(); return; }
            try {
                let wp = this._trioPath('qs-network-symbolic.svg', lvl === 2 ? '#e5484d' : '#f5a623');
                if (wp) ic.gicon = new Gio.FileIcon({ file: Gio.File.new_for_path(wp) });
            } catch (e) { logOnce(e); }
            let period = (lvl === 2 ? 700 : 1400) / this._spd(), t0 = Date.now();
            this._wifiAnimId = Mainloop.timeout_add(70, () => {
                try {
                    let ph = ((Date.now() - t0) % period) / period;
                    ic.set_opacity(Math.round(255 * (0.3 + 0.7 * (0.5 + 0.5 * Math.cos(2 * Math.PI * ph)))));
                } catch (e) { this._wifiAnimId = 0; return false; }
                return true;
            });
        } catch (e) { global.logError(e); }
    }

    // controllo leggero del segnale anche a menu chiuso (ogni 10 s, solo se l'animazione è attiva)
    _wifiWatchStart() {
        if (this._wifiWatchId) { Mainloop.source_remove(this._wifiWatchId); this._wifiWatchId = 0; }
        if (!this.wifiAnim) { this._wifiSig = 0; return; }
        const tick = () => {
            exec('echo radio=$(nmcli radio wifi 2>/dev/null); ' +
                 'echo dev=$(nmcli -t -f TYPE dev 2>/dev/null | grep -c "^wifi$"); ' +
                 'echo eth=$(nmcli -t -f TYPE,STATE dev 2>/dev/null | grep -cE "^ethernet:(connected$|connecting)"); ' +
                 "echo sig=$(nmcli -t -f active,signal dev wifi list --rescan no 2>/dev/null | grep '^yes' | head -1 | cut -d: -f2)", (out) => {
                let o = {};
                for (let l of (out || '').split('\n')) { let i = l.indexOf('='); if (i > 0) o[l.slice(0, i)] = l.slice(i + 1).trim(); }
                this._wifiSig = parseInt(o.sig, 10) || 0;
                this._ethUp = +o.eth > 0;
                this._wifiDown = +o.dev > 0 && (o.radio === 'disabled' || (o.radio === 'enabled' && !this._wifiSig && !(+o.eth > 0)));
                this._updateWifiWarn();
            });
        };
        tick();
        this._wifiWatchId = Mainloop.timeout_add_seconds(10, () => { tick(); return true; });
    }

    _applySize() {
        try {
            if (this._trioBox && this._trioIcons) {
                this._trioBox.set_style('spacing: ' + this._trioSpacing() + 'px;');
                let sz = Math.max(10, Math.round((this.iconSize || 24) * 0.7));
                this._trioIcons.forEach(ic => ic.set_icon_size(sz));
                if (this._badgeIcons) for (let k in this._badgeIcons) this._badgeIcons[k].ic.set_icon_size(Math.max(8, Math.round(sz * 0.62)));
            } else if (this._applet_icon && this.iconSize) this._applet_icon.set_icon_size(this.iconSize);
            if (this._volLabel) this._setVolLabelStyle();
        } catch (e) { logOnce(e); }
    }

    // Rotella sopra l'icona: +/-5% di volume (con stop al 100%) (fino al limite di sistema) senza aprire il menu
    _onScroll(event) {
        let d = 0;
        let dir = event.get_scroll_direction();
        if (dir === Clutter.ScrollDirection.UP) d = 1;
        else if (dir === Clutter.ScrollDirection.DOWN) d = -1;
        else if (dir === Clutter.ScrollDirection.SMOOTH) {
            let [, dy] = event.get_scroll_delta();
            d = dy < 0 ? 1 : (dy > 0 ? -1 : 0);
        }
        if (!d) return Clutter.EVENT_PROPAGATE;
        this._scrollIn(d);
        return Clutter.EVENT_STOP;
    }

    // Ingresso comune degli scatti rotella (icona del pannello e riquadro uscita audio)
    _scrollIn(d) {
        if (Date.now() < (this._detentUntil || 0)) { this._volTipShow(100); return; }   // fermo magnetico: appena arrivati al 100% gli scatti veloci successivi vengono ignorati
        this._scrollDelta += d * 5;
        this._flushScroll();
    }

    _flushScroll() {
        if (this._scrollBusy || !this._scrollDelta) return;
        this._scrollBusy = true;
        let delta = this._scrollDelta;
        this._scrollDelta = 0;
        const apply = (cur) => {
            let max = Math.round(this._maxVol * 100);
            // Scatti sempre allineati ai multipli di 5 (anche se il volume attuale e' es. 98% o 102%)
            let steps = Math.round(Math.abs(delta) / 5) || 1;
            let v = cur;
            for (let i = 0; i < steps; i++) {
                if (delta > 0) v = (Math.floor(v / 5) + 1) * 5;
                else v = (Math.ceil(v / 5) - 1) * 5;
            }
            // Fermata obbligatoria al 100%: attraversandolo ci si ferma esattamente li'
            if ((cur < 100 && v > 100) || (cur > 100 && v < 100)) v = 100;
            v = Math.max(0, Math.min(max, v));
            // Fermo magnetico: arrivati a 100% la rotella "si blocca" per un istante, cosi' non lo si supera di corsa
            if (v === 100 && cur !== 100) { this._detentUntil = Date.now() + 450; this._scrollDelta = 0; }
            // Il volume appena impostato resta in memoria: niente letture di pactl in ritardo tra uno scatto e l'altro
            this._volKnown = v;
            this._volKnownT = Date.now() + 2000;
            bg('pactl set-sink-mute @DEFAULT_SINK@ 0; ' + volSetCmd('sink', v) + '; ' + VOL_SOUND);
            this._slideLock = Date.now() + 1500;
            this._pst = Object.assign({}, this._pst, { vol: 'Volume: ' + v + '%', mute: 'Mute: no' });
            this._panelStatusApply();
            this._volTipShow(v);
            try {
                if (this.volSlider) {
                    this.volSlider.setValue(Math.min(1, v / 100 / this._maxVol));
                }
            } catch (e) { logOnce(e); }
        };
        const done = () => { this._scrollBusy = false; this._flushScroll(); };
        if (this._volKnown !== undefined && Date.now() < (this._volKnownT || 0)) {
            apply(this._volKnown);
            done();
        } else {
            exec('pactl get-sink-volume @DEFAULT_SINK@ 2>/dev/null | head -1', (out) => {
                let cur = volPct(out);
                if (cur !== null) apply(cur);
                done();
            });
        }
    }

    // Fumetto di sistema tenuto visibile durante lo scroll: Cinnamon lo nasconderebbe
    // ogni volta che l'icona cambia larghezza (es. da 95% a 100%)
    _volTipShow(v) {
        try {
            let tt = this._applet_tooltip;
            if (!tt || this.menu.isOpen) return;
            if (!tt._qsHide) {
                tt._qsHide = tt.hide.bind(tt);
                tt.hide = () => { if (Date.now() >= (this._tipHold || 0)) tt._qsHide(); };
            }
            this._tipHold = Date.now() + 1800;
            this._slideLock = this._tipHold;
            this.set_applet_tooltip(_('Volume') + ': ' + v + '%');
            let [x, y] = global.get_pointer();
            tt.mousePosition = [x, y];
            tt.show();
            if (this._tipT) Mainloop.source_remove(this._tipT);
            this._tipT = Mainloop.timeout_add(1850, () => {
                this._tipT = 0;
                if (!this.actor.has_pointer) tt.hide();
                return false;
            });
        } catch (e) { logOnce(e); }
    }

    _volTipHide() {
        this._tipHold = 0;
        if (this._tipT) { Mainloop.source_remove(this._tipT); this._tipT = 0; }
        if (this._applet_tooltip) this._applet_tooltip.hide();
    }

    // ---------- stato del pannello: audio/batteria dinamici, indicatori, tooltip, percentuale (opzionale)
    _volLabelInit() {
        this._pst = this._pst || {};
        try {
            this._volLabel = new St.Label({ style_class: 'applet-label', y_align: Clutter.ActorAlign.CENTER, style: 'padding-left: 0px;' });
            this._volLabel.visible = false;
            this._placeVolLabel();
        } catch (e) { global.logError(e); }
        this._volLabelToggle();
        this._panelPollStart();
        this._audioWatchStart();
    }

    _detachVolLabel() {
        try {
            let l = this._volLabel, par = l && l.get_parent();
            if (par) par.remove_child(l);
        } catch (e) { logOnce(e); }
    }

    // La percentuale sta subito dopo l'icona audio (dentro il gruppo di icone); con l'icona semplice, accanto ad essa
    _placeVolLabel() {
        try {
            let l = this._volLabel;
            if (!l) return;
            let inTrio = !!(this._trioBox && this._applet_icon_box.child === this._trioBox);
            let target = inTrio ? this._trioBox : this.actor;
            if (l.get_parent() === target && (!inTrio || target.get_child_at_index(2) === l)) return;
            this._detachVolLabel();
            if (inTrio) target.insert_child_at_index(l, 2);
            else target.add_actor(l);
            this._setVolLabelStyle();
        } catch (e) { logOnce(e); }
    }

    _setVolLabelStyle() {
        try {
            let inTrio = !!(this._trioBox && this._volLabel.get_parent() === this._trioBox);
            this._volLabel.set_style('padding-left: ' + (inTrio ? 0 : 4) + 'px; font-size: ' + this._volLabelFontPx(inTrio) + 'px;' + (this._volWarn ? ' color: ' + (this._volWarn === 2 ? VOL_RED : VOL_ORANGE) + ';' : ''));
        } catch (e) { logOnce(e); }
    }

    // La dimensione del testo segue la dimensione icona scelta nelle impostazioni
    _volLabelFontPx(inTrio) {
        let base = this.iconSize || 24;
        let ref = inTrio ? base * 0.7 : base;
        return Math.max(8, Math.round(ref * (inTrio ? 0.74 : 0.51)));
    }

    _volLabelToggle() {
        if (!this._volLabel) return;
        this._volLabel.visible = !!this.showVolLabel;
        this._panelStatusApply();
    }

    _panelScript(full) {
        let l = ['echo vol=$(pactl get-sink-volume @DEFAULT_SINK@ 2>/dev/null | head -1)',
                 'echo mute=$(pactl get-sink-mute @DEFAULT_SINK@ 2>/dev/null)'];
        if (full && this.showBadges) l.push(
            'echo night=$(gsettings get ' + COLOR + ' night-light-enabled 2>/dev/null)',
            'echo dnd=$(gsettings get org.cinnamon.desktop.notifications display-notifications 2>/dev/null)',
            'echo caf=$([ -f "$HOME/.cache/quick-settings-custom/caffeine.bak" ] && echo 1)',
            'echo rfall=$(rfkill list all 2>/dev/null | grep -c "Soft blocked")',
            'echo rfon=$(rfkill list all 2>/dev/null | grep -c "Soft blocked: no")',
            'if rfkill list bluetooth 2>/dev/null | grep -q "Soft blocked: no"; then echo btn=$(timeout 2 bluetoothctl devices Connected 2>/dev/null | grep -c "^Device"); fi');
        return l.join('\n');
    }

    // Controllo lento (15 s) per indicatori e batteria; il volume invece e' a eventi (pactl subscribe).
    // Senza indicatori e con l'ascolto attivo non parte nessun processo: si legge solo la batteria da sysfs.
    _panelPollStart() {
        if (this._volPoll) { Mainloop.source_remove(this._volPoll); this._volPoll = 0; }
        this._panelPollNow(true);
        this._volPoll = Mainloop.timeout_add_seconds(15, () => {
            if (this.showBadges || !this._subProc) this._panelPollNow(true);
            else this._panelStatusApply();
            return true;
        });
    }

    _panelPollNow(full) {
        if (this._panelBusy) { if (full) this._panelFullQueued = true; return; }
        this._panelBusy = true;
        exec(this._panelScript(full), (out) => {
            this._panelBusy = false;
            try {
                let st = {};
                for (let l of (out || '').split('\n')) {
                    let i = l.indexOf('=');
                    if (i > 0) st[l.slice(0, i)] = l.slice(i + 1).trim();
                }
                if (full) this._pst = st;
                else if (Date.now() < (this._slideLock || 0)) st = null;   // mentre usi rotella/slider vale il valore appena impostato
                else this._pst = Object.assign({}, this._pst, { vol: st.vol, mute: st.mute });
                if (st) this._panelStatusApply();
            } catch (e) { logOnce(e); }
            if (this._panelFullQueued) { this._panelFullQueued = false; this._panelPollNow(true); }
        });
    }

    // Ascolto degli eventi audio: ogni cambio di volume/muto (da qualsiasi app o tasto) aggiorna subito l'icona
    _audioWatchStart() {
        this._audioWatchStop();
        this._subStopped = false;
        try {
            let proc = new Gio.Subprocess({ argv: ['pactl', 'subscribe'], flags: Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_SILENCE });
            proc.init(null);
            let cancel = new Gio.Cancellable();
            let stream = new Gio.DataInputStream({ base_stream: proc.get_stdout_pipe(), close_base_stream: true });
            this._subProc = proc;
            this._subCancel = cancel;
            const next = () => {
                stream.read_line_async(GLib.PRIORITY_DEFAULT, cancel, (st, res) => {
                    let line = null;
                    try { line = st.read_line_finish_utf8(res)[0]; } catch (e) { line = null; }
                    if (line === null) {
                        // pactl terminato (es. server audio riavviato): controllo a intervalli e riprovo piu' tardi
                        if (this._subProc === proc && !this._subStopped) {
                            this._subProc = null;
                            this._audioFallbackOn();
                            this._subRetry = Mainloop.timeout_add_seconds(10, () => { this._subRetry = 0; this._audioWatchStart(); return false; });
                        }
                        return;
                    }
                    if (/^Event '(change|new|remove)' on (sink|server)/.test(line)) this._audioKick();
                    next();
                });
            };
            next();
        } catch (e) {
            logOnce(e);
            this._subProc = null;
            this._audioFallbackOn();
        }
    }

    _audioWatchStop() {
        this._subStopped = true;
        for (let k of ['_subRetry', '_audioKickT', '_audioFallback']) {
            if (this[k]) { Mainloop.source_remove(this[k]); this[k] = 0; }
        }
        try { if (this._subCancel) this._subCancel.cancel(); } catch (e) { logOnce(e); }
        try { if (this._subProc) this._subProc.force_exit(); } catch (e) { logOnce(e); }
        this._subProc = null;
        this._subCancel = null;
    }

    _audioKick() {
        if (this._audioKickT) return;
        this._audioKickT = Mainloop.timeout_add(120, () => { this._audioKickT = 0; this._panelPollNow(false); return false; });
    }

    // Solo se l'ascolto non e' disponibile: lettura del volume ogni 4 s
    _audioFallbackOn() {
        if (this._audioFallback) return;
        this._audioFallback = Mainloop.timeout_add_seconds(4, () => {
            if (this._subProc) { this._audioFallback = 0; return false; }
            this._panelPollNow(false);
            return true;
        });
    }

    // Dati gia' letti dal menu (stesso stato, senza altri processi)
    _panelMerge(st) {
        this._pst = { vol: st.vol, mute: st.mute, night: st.night, dnd: st.dnd, caf: st.caf, rfall: st.rfall, rfon: st.rfon, btn: st.btn || '' };
        this._panelStatusApply();
    }

    _panelStatusApply() {
        try {
            let s = this._pst || {};
            let p = volPct(s.vol);
            let muted = /yes/.test(s.mute || '');
            this._volWarn = (muted || p === null) ? 0 : (p >= 150 ? 2 : (p >= 120 ? 1 : 0));
            this._styleVolSlider();
            this._setVolLabel(p, muted);
            if (p !== null) this._audioLvl = (muted || p === 0) ? 'muted' : (p < 34 ? 'low' : (p < 67 ? 'mid' : 'high'));
            this._recolorTrio();
            this._updateBadges();
            this._updateTooltip(p, muted);
        } catch (e) { global.logError(e); }
    }

    _updateTooltip(p, muted) {
        try {
            if (Date.now() < (this._slideLock || 0)) return;   // mentre usi la rotella resta il tooltip del volume
            let L = [];
            if (this._ethUp) L.push(_('Rete') + ': Ethernet');
            else if (this._wifiDown) L.push(_('Rete') + ': ' + _('Non connesso'));
            else if (this._wifiSig > 0) L.push(_('Rete') + ': Wi-Fi ' + this._wifiSig + '%');
            if (p !== null) L.push(_('Volume') + ': ' + (muted ? _('Muto') : p + '%'));
            let b = this._batRead();
            if (b) L.push(_('Batteria') + ': ' + b.cap + '%' + (b.status === 'Charging' ? ' (' + _('In carica').toLowerCase() + ')' : ''));
            let s = this._pst || {};
            if (this.showBadges) {
                if (+s.rfall > 0 && +s.rfon === 0) L.push(_('Modalità aereo'));
                if (+s.btn > 0) L.push('Bluetooth: ' + s.btn);
                if (s.night === 'true' || (!s.night && this._nlOn)) L.push(_('Luce notturna'));
                if (s.dnd === 'false') L.push(_('Non disturbare'));
                if (s.caf === '1') L.push(_('Caffeina'));
            }
            if (L.length) this.set_applet_tooltip(L.join('\n'));
        } catch (e) { logOnce(e); }
    }

    _setVolLabel(p, muted) {
        if (!this._volLabel || !this.showVolLabel) return;
        if (p === null || p === undefined) { this._volLabel.set_text(''); return; }
        this._volLabel.set_text(muted ? _('Muto') : p + '%');
        this._setVolLabelStyle();
    }

    on_panel_icon_size_changed(size) { this._applySize(); }
    on_applet_clicked() { this._volTipHide(); this.menu.toggle(); }

    // Segue l'impostazione di sistema "Amplificazione" (Impostazioni di Cinnamon > Audio)
    _soundInit() {
        this._maxVol = AMPLIFIED_VOLUME;
        // Prima controllo che la chiave esista: leggerne una mancante farebbe chiudere Cinnamon
        let schema = Gio.SettingsSchemaSource.get_default().lookup(SOUND_SCHEMA, true);
        if (!schema || !schema.has_key(AMPLIFY_KEY)) return;
        this._sound = new Gio.Settings({ schema_id: SOUND_SCHEMA });
        this._soundSig = this._sound.connect('changed::' + AMPLIFY_KEY, () => this._soundApply(true));
        this._soundApply(false);
    }

    _soundApply(changed) {
        this._maxVol = this._sound.get_boolean(AMPLIFY_KEY) ? AMPLIFIED_VOLUME : 1;
        this._volKnown = undefined;
        // Amplificazione disattivata con il volume sopra il 100%: lo riporto al 100%
        if (this._maxVol === 1) {
            exec('pactl get-sink-volume @DEFAULT_SINK@ 2>/dev/null | head -1', (out) => {
                let cur = volPct(out);
                if (cur !== null && cur > 100 && this._maxVol === 1) bg(volSetCmd('sink', 100));
            });
        }
        // Aggiorno slider e icona del pannello con il nuovo limite
        if (changed) {
            this._slideLock = 0;
            this._later(300, () => this._refresh());
        }
    }

    on_applet_removed_from_panel() {
        if (this._soundSig) this._sound.disconnect(this._soundSig);
        this._volTipHide();
        try { if (this._themeCtx && this._themeSig) this._themeCtx.disconnect(this._themeSig); } catch (e) {}
        if (this.timer) Mainloop.source_remove(this.timer);
        if (this._wifiWatchId) Mainloop.source_remove(this._wifiWatchId);
        if (this._volPoll) Mainloop.source_remove(this._volPoll);
        this._audioWatchStop();
        this._stopWifiAnim();
        for (let k in this.timers) if (this.timers[k]) Mainloop.source_remove(this.timers[k]);
        this.settings.finalize();
    }

    _debounce(key, fn) {
        if (this.timers[key]) Mainloop.source_remove(this.timers[key]);
        this.timers[key] = Mainloop.timeout_add(80, () => { this.timers[key] = 0; fn(); return false; });
    }

    _icon(name, size, noScale) {
        // tutte le icone del menu passano da qui: la dimensione e' moltiplicata per "Dimensione icone" (%)
        let k = noScale ? 1 : (Math.max(100, Math.min(200, +this.panelIconScale || 135)) / 100);
        let px = Math.round((size || 16) * k);
        if (name && name[0] === '/') {
            // icona da file (le icone dell'applet)
            try {
                return new St.Icon({ gicon: new Gio.FileIcon({ file: Gio.File.new_for_path(name) }), icon_type: St.IconType.SYMBOLIC, icon_size: px });
            } catch (e) { logOnce(e); }
        }
        return new St.Icon({ icon_name: name, icon_type: St.IconType.SYMBOLIC, icon_size: px });
    }

    _pick(...names) {
        let th = Gtk.IconTheme.get_default();
        for (let n of names) if (th.has_icon(n)) return n;
        return names[0];
    }

    // Tutte le righe vanno in un'unica radice a larghezza fissa (this._root): cosi' la larghezza
    // non dipende dal padding/margini del tema e i margini laterali sono uguali su qualsiasi computer.
    _row(widget) {
        this._root.add_child(widget);
        return { actor: widget };
    }

    _toggles() {
        let t = [];
        const st = () => this.st;
        if (this.showWifi) t.push({
            id: 'wifi', name: _('Wi-Fi'), icon: GLib.build_filenamev([this.appletDir, 'icons', 'qs-wifi-3-symbolic.svg']), color: this._c(this.colorWifi), panel: (b, r) => this._wifiPanel(b, r),
            state: () => st().wifi === 'enabled',
            sub: () => st().ssid || '',
            set: (on) => { st().wifi = on ? 'enabled' : 'disabled'; bg('nmcli radio wifi ' + (on ? 'on' : 'off')); }
        });
        if (this.showEthernet && this.hasEth) {
            const eth = () => { let f = (st().eth || '').split(':'); return { dev: f[0], state: f[2], conn: f[3] || '' }; };
            t.push({
                id: 'ethernet', name: 'Ethernet', icon: 'network-wired-symbolic', color: this._c(this.colorEthernet), arrow: 'cinnamon-settings network',
                state: () => eth().state === 'connected',
                sub: () => { let e = eth(); return e.state === 'connected' ? e.conn : (e.state === 'unavailable' ? _('Cavo scollegato') : _('Disconnesso')); },
                set: (on) => {
                    let e = eth();
                    st().eth = e.dev + ':ethernet:' + (on ? 'connected' : 'disconnected') + ':' + e.conn;
                    bg('nmcli dev ' + (on ? 'connect ' : 'disconnect ') + e.dev);
                }
            });
        }
        if (this.showBluetooth) t.push({
            id: 'bluetooth', name: 'Bluetooth', icon: 'bluetooth-active-symbolic', color: this._c(this.colorBluetooth), panel: (b, r) => this._btPanel(b, r),
            state: () => +st().bton > 0,
            set: (on) => { st().bton = on ? '1' : '0'; bg('rfkill ' + (on ? 'unblock' : 'block') + ' bluetooth'); }
        });
        if (this.showNight) t.push({
            id: 'night', name: _('Luce notturna'), icon: 'night-light-symbolic', color: this._c(this.colorNight),
            state: () => +st().nlschema > 0 ? st().night === 'true' : !!this._nlOn,
            set: (on) => {
                let T = this.nightTemp || 4000;
                if (+st().nlschema > 0) {
                    // Luce notturna integrata di Cinnamon
                    st().night = String(on);
                    let g = 'gsettings set ' + COLOR + ' ';
                    let c = [];
                    if (on && this.nightAlways) {
                        c.push(g + "night-light-schedule-mode 'manual'", g + 'night-light-schedule-from 0.0', g + 'night-light-schedule-to 23.99');
                    }
                    c.push(g + 'night-light-temperature ' + T, g + 'night-light-enabled ' + on);
                    bg(c.join('; '));
                } else {
                    // Il tuo Cinnamon non ha la luce notturna: uso redshift / xsct / gammastep
                    this._nlOn = on;
                    let cmd = on
                        ? 'if command -v redshift >/dev/null; then redshift -P -O ' + T + '; elif command -v xsct >/dev/null; then xsct ' + T +
                          '; elif command -v gammastep >/dev/null; then gammastep -P -O ' + T + '; else echo none; fi'
                        : 'if command -v redshift >/dev/null; then redshift -x; elif command -v xsct >/dev/null; then xsct 6500; elif command -v gammastep >/dev/null; then gammastep -x; fi';
                    exec(cmd, (out) => {
                        if (out.indexOf('none') >= 0) {
                            this._nlOn = false;
                            this.pills.forEach((p) => p.refresh());
                            bg('notify-send ' + q(_('Luce notturna')) + ' ' + q(_('Nessuno strumento supportato trovato. Installa redshift con: sudo apt install redshift')));
                        }
                    });
                }
            }
        });
        if (this.showDark) t.push({
            id: 'dark', name: _('Stile scuro'), icon: 'weather-clear-night-symbolic', color: this._c(this.colorDark),
            state: () => (st().theme || '').includes('Dark'),
            set: (on) => {
                let th = on ? this.darkTheme : this.lightTheme;
                st().theme = "'" + th + "'";
                bg('gsettings set ' + IFACE + " gtk-theme '" + th + "'; " +
                   "gsettings set org.cinnamon.theme name '" + th + "'; " +
                   "gsettings set org.x.apps.portal color-scheme '" + (on ? 'prefer-dark' : 'default') + "'");
            }
        });
        if (this.showDnd) t.push({
            id: 'dnd', name: _('Non disturbare'), icon: 'notifications-disabled-symbolic', color: this._c(this.colorDnd),
            state: () => st().dnd === 'false',
            set: (on) => { st().dnd = String(!on); bg('gsettings set org.cinnamon.desktop.notifications display-notifications ' + !on); }
        });
        if (this.showSession) {
            const cur = () => ((st().sess || '').toLowerCase() === 'wayland' ? 'wayland' : 'x11');
            for (let [id, label, icon] of [['x11', 'X11', 'video-display-symbolic'], ['wayland', 'Wayland', 'video-display-symbolic']]) {
                t.push({
                    id: 'sess-' + id, name: label, icon: icon, color: this._c(this.colorSession),
                    state: () => cur() === id,
                    sub: () => cur() === id ? _('Sessione attuale') : (this._sessPending === id ? _('Al prossimo accesso') : ''),
                    click: () => this._switchSession(id)
                });
            }
        }
        if (this.showKbd && this.hasKbd) t.push({
            id: 'kbd', name: _('Tastiera'), icon: 'keyboard-brightness-symbolic', color: this._c(this.colorKbd), arrow: 'cinnamon-settings keyboard',
            state: () => { let m = (st().kbd || '').match(/\d+/); return !!m && +m[0] > 0; },
            set: (on) => {
                st().kbd = on ? '(1,)' : '(0,)';
                bg('MX=$(' + KB + "GetMaxBrightness | grep -o '[0-9]*' | head -1); " + KB + 'SetBrightness ' + (on ? '${MX:-1}' : '0'));
            }
        });
        if (this.showAirplane) t.push({
            id: 'airplane', name: _('Modalità aereo'), icon: 'airplane-mode-symbolic', color: this._c(this.colorAirplane),
            state: () => +st().rfall > 0 && +st().rfon === 0,
            set: (on) => { st().rfon = on ? '0' : '1'; st().rfall = '1'; bg('rfkill ' + (on ? 'block' : 'unblock') + ' all'); }
        });
        if (this.showPower) {
            const govIcon = () => {
                let m = this._powerCurrent();
                let n = m === 'power-saver' ? 'saver' : (m === 'performance' ? 'performance' : 'balanced');
                return GLib.build_filenamev([this.appletDir, 'icons', 'qs-gov-' + n + '-symbolic.svg']);
            };
            t.push({
                id: 'power', name: _('Governor CPU'), icon: govIcon, color: this._c(this.colorPower), panel: (b, r) => this._powerPanel(b, r),
                state: () => this._powerCurrent() !== 'balanced' && this._powerCurrent() !== '',
                sub: () => this._powerLabel(),
                click: () => {
                    // il pulsante principale passa al profilo successivo
                    let ids = this._powerModes().map((x) => x.id);
                    let i = ids.indexOf(this._powerCurrent());
                    this._setPower(ids[(i + 1) % ids.length]);
                }
            });
        }
        return t;
    }

    // ------------------------------------------------- Cambio sessione X11 / Wayland
    _switchSession(id) {
        const cur = (this.st.sess || '').toLowerCase() === 'wayland' ? 'wayland' : 'x11';
        const label = id === 'wayland' ? 'Wayland' : 'X11';
        if (id === cur) return;
        if (id === 'wayland' && this.st.wlok !== '1') {
            bg('notify-send ' + q(_('Sessione')) + ' ' + q(_('La sessione Cinnamon Wayland non è installata (cinnamon-wayland.desktop non trovato).')));
            return;
        }
        const name = id === 'wayland' ? 'cinnamon-wayland' : 'cinnamon';
        // Salva la sessione per il prossimo accesso: AccountsService (LightDM / GDM) + ~/.dmrc
        const save = 'U=/org/freedesktop/Accounts/User$(id -u); A="gdbus call --system --dest org.freedesktop.Accounts --object-path $U --method org.freedesktop.Accounts.User."; ' +
            '${A}SetXSession ' + q(name) + ' >/dev/null 2>&1; ${A}SetSession ' + q(name) + ' >/dev/null 2>&1; ' +
            'printf "[Desktop]\\nSession=%s\\n" ' + q(name) + ' > "$HOME/.dmrc"';
        this.menu.close();
        let d = new ModalDialog.ModalDialog();
        d.contentLayout.add_child(new St.Label({
            text: _f('Passare a %s?\nLa modifica verrà applicata al prossimo accesso. Salva il lavoro prima di uscire.', label),
            style: 'padding: 12px 6px; max-width: 26em;'
        }));
        d.setButtons([
            { label: _('Annulla'), action: () => d.close(), key: Clutter.KEY_Escape },
            { label: _('Solo al prossimo accesso'), action: () => {
                d.close();
                this._sessPending = id;
                exec(save, () => bg('notify-send ' + q(_('Sessione')) + ' ' + q(_f('Al prossimo accesso verrà usato %s', label))));
                this.pills.forEach((p) => p.refresh());
            } },
            { label: _('Esci ora'), action: () => {
                d.close();
                this._sessPending = id;
                // Salvataggio (con timeout) e logout in un unico comando di shell, indipendente dalla callback:
                // se gdbus si blocca il logout parte comunque. Fallback su loginctl.
                const saveT = save.replace(/gdbus call/, 'timeout 3 gdbus call');
                GLib.timeout_add(GLib.PRIORITY_DEFAULT, 400, () => {
                    bg('( ' + saveT + ' ); (cinnamon-session-quit --logout --force || cinnamon-session-quit --logout --no-prompt || loginctl terminate-session \"$XDG_SESSION_ID\")');
                    return GLib.SOURCE_REMOVE;
                });
            } }
        ]);
        d.open();
    }

    // Colore del pulsante: se "stesso colore" e' attivo vale sempre il colore generale
    _c(specific) {
        return this.useGeneralColor ? this.colorOn : (specific || this.colorOn);
    }

    // Sfondo del riquadro spento: usa "Colore dello stato spento".
    // Se e' ancora il valore predefinito resta lo stile del tema (cosi' il tema chiaro non si rovina).
    _offBg() {
        let c = String(this.colorOff || '').replace(/\s+/g, '').toLowerCase();
        if (!c || c === 'rgb(58,58,58)' || c === '#3a3a3a') return '';
        return 'background-color: ' + this.colorOff + ';';
    }

    // ------------------------------------------------------- Governo della CPU
    _powerModes() {
        // se l'utente ha scritto un governor per un profilo, ha la precedenza
        const u = (v) => String(v || '').trim().toLowerCase();
        const mk = (id, label, custom, def) => ({ id: id, label: label, custom: u(custom), gov: u(custom) ? [u(custom)] : def });
        return [
            mk('power-saver', _('Risparmio energetico'), '', ['powersave']),
            mk('balanced', _('Bilanciato'), '', ['schedutil', 'ondemand', 'conservative', 'powersave']),
            mk('performance', _('Prestazioni'), '', ['performance'])
        ];
    }

    _powerHasCustom() {
        return this._powerModes().some((m) => !!m.custom);
    }

    _powerBackend() {
        // con un governor personalizzato si scrive direttamente su cpufreq (power-profiles-daemon lo sovrascriverebbe)
        if (this._powerHasCustom() && this.st.gov) return 'gov';
        if (this.st.prof) return 'ppd';
        if (this.st.gov) return 'gov';
        return '';
    }

    _powerCurrent() {
        let b = this._powerBackend();
        if (b === 'ppd') return this.st.prof;
        if (b === 'gov') {
            let g = this.st.gov;
            let hit = this._powerModes().filter((m) => m.custom && m.custom === g)[0];
            if (hit) return hit.id;
            if (g === 'performance') return 'performance';
            if (g === 'powersave') return 'power-saver';
            return 'balanced';
        }
        return '';
    }

    _powerLabel() {
        let id = this._powerCurrent();
        let m = this._powerModes().filter((x) => x.id === id)[0];
        if (m) return (this._powerBackend() === 'gov' && this.st.gov) ? m.label + ' · ' + this.st.gov : m.label;
        return this._powerBackend() ? id : _('Non disponibile');
    }

    _setPower(id) {
        let b = this._powerBackend();
        if (b === 'ppd') {
            this.st.prof = id;
            bg('powerprofilesctl set ' + id);
        } else if (b === 'gov') {
            let avail = (this.st.govs || '').split(/\s+/);
            let m = this._powerModes().filter((x) => x.id === id)[0];
            let g = m.gov.filter((x) => avail.indexOf(x) >= 0)[0];
            if (!g && m.custom) {
                bg('notify-send ' + q(_('Governor CPU')) + ' ' + q(_f('Governor «%s» non disponibile. Disponibili: %s', m.custom, avail.filter(Boolean).join(', '))));
                return;
            }
            if (!g) g = m.gov[m.gov.length - 1];
            this.st.gov = g;
            bg('pkexec sh -c \'for f in /sys/devices/system/cpu/cpu*/cpufreq/scaling_governor; do echo ' + g + ' > "$f"; done\'');
        } else {
            bg('notify-send ' + q(_('Governor CPU')) + ' ' + q(_('Non supportato qui. Installalo con: sudo apt install power-profiles-daemon')));
            return;
        }
        this._later(1200, () => this._refresh());
    }

    _powerPanel(box, redo) {
        let cur = this._powerCurrent();
        box.add_child(this._subLabel(_('Governor CPU')));
        for (let m of this._powerModes()) {
            box.add_child(this._subItem(m.label, m.id === cur, () => {
                this._setPower(m.id);
                this.pills.forEach((p) => p.refresh());
                this._later(500, () => { if (box.visible) redo(); });
            }));
        }
        if (!this._powerBackend()) box.add_child(this._subLabel(_('Installa power-profiles-daemon per usarlo')));
    }

    _subLabel(text) { return new St.Label({ text: text, style_class: 'qs-sub-title' }); }

    _subItem(text, active, cb, right) {
        let b = new St.Button({ style_class: 'qs-sub-item', x_expand: true, x_fill: true, reactive: true, can_focus: true });
        let r = new St.BoxLayout({ x_expand: true });
        let lb = new St.Label({ text: (active ? '✔  ' : '     ') + text, x_expand: true, y_align: Clutter.ActorAlign.CENTER, style: 'max-width: 320px;' });
        lb.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        r.add_child(lb);
        if (right) r.add_child(new St.Label({ text: right, style_class: 'qs-pill-sub' }));
        b.set_child(r);
        b.connect('clicked', cb);
        return b;
    }

    _wifiPanel(box) {
        const LIST = WIFI_LIST;
        let gen = (this._wifiGen = (this._wifiGen || 0) + 1);
        let render = (out, final) => {
            try {
                if (!box.visible || gen !== this._wifiGen) return;
                let nets = out.split('\n')
                    .map((l) => l.split(/(?<!\\):/).map((x) => x.replace(/\\:/g, ':')))
                    .filter((f) => f.length >= 3 && f[1]);
                nets.sort((x, y) => ((y[0] === '*') - (x[0] === '*')) || (y[2] - x[2]));
                let seen = {};
                nets = nets.filter((f) => !seen[f[1]] && (seen[f[1]] = 1)).slice(0, 8);
                box.destroy_all_children();
                if (!nets.length) {
                    box.add_child(this._subLabel(this.st.wifi !== 'enabled' ? _('Il Wi-Fi è disattivato') : (final ? _('Nessuna rete trovata') : _('Ricerca in corso…'))));
                }
                for (let f of nets) {
                    box.add_child(this._subItem(f[1], f[0] === '*', () => {
                        this.menu.close();
                        let S = q(f[1]);
                        bg('nmcli dev wifi connect ' + S + ' || { PW=$(zenity --entry --hide-text --title=Wi-Fi --text=' + q(_f('Password per %s', f[1])) +
                           ' 2>/dev/null); [ -n "$PW" ] && { nmcli dev wifi connect ' + S + ' password "$PW" || notify-send Wi-Fi ' + q(_f('Impossibile connettersi a %s', f[1])) + '; }; }');
                    }, f[2] + '%' + (f[3] ? ' 🔒' : '')));
                }
                box.add_child(this._subItem(_('Impostazioni di rete…'), false, () => { this.menu.close(); bg('cinnamon-settings network'); }));
            } catch (e) { global.logError(e); }
        };
        // 1) subito (senza lanciare processi) l'ultima lista in cache, 2) lista di NetworkManager,
        // 3) nuova scansione con attesa breve, 4) un ultimo aggiornamento
        if (this._wifiCache) render(this._wifiCache, false);
        else box.add_child(this._subLabel(_('Ricerca in corso…')));
        exec(LIST, (out) => {
            let off = this.st.wifi !== 'enabled';
            if (out) this._wifiCache = out;
            render(out, off);
            if (off) return;
            exec('nmcli dev wifi rescan 2>/dev/null; sleep 0.7; ' + LIST, (o2) => {
                if (o2) this._wifiCache = o2;
                this._wifiCacheT = Date.now();
                render(o2, true);
                exec('sleep 1.3; ' + LIST, (o3) => { if (o3) this._wifiCache = o3; render(o3, true); });
            });
        });
    }

    // all'apertura del menu: scansione in background, cosi' la lista e' gia' pronta quando si apre la freccetta
    _wifiPrefetch() {
        if (!this.showWifi || this.st.wifi === 'disabled') return;
        if (Date.now() - (this._wifiCacheT || 0) < 6000) return;
        this._wifiCacheT = Date.now();
        exec('nmcli dev wifi rescan 2>/dev/null; sleep 0.7; ' + WIFI_LIST, (out) => { if (out) this._wifiCache = out; });
    }

    _btPanel(box, redo) {
        box.add_child(this._subLabel(_('Caricamento…')));
        exec('timeout 4 bluetoothctl devices; echo ---; timeout 4 bluetoothctl devices Connected', (out) => {
            try {
                if (!box.visible) return;
                box.destroy_all_children();
                let parts = out.split('---');
                let conn = parts[1] || '';
                let devs = (parts[0] || '').split('\n').map((l) => l.match(/^Device (\S+) (.+)$/)).filter((m) => m).slice(0, 8);
                if (!devs.length) box.add_child(this._subLabel(_('Nessun dispositivo associato')));
                for (let m of devs) {
                    let on = conn.includes(m[1]);
                    box.add_child(this._subItem(m[2], on, () => {
                        bg('bluetoothctl ' + (on ? 'disconnect ' : 'connect ') + m[1]);
                        this._later(2500, () => { if (box.visible) redo(); });
                    }, on ? _('Connesso') : ''));
                }
                box.add_child(this._subItem(_('Impostazioni Bluetooth…'), false, () => { this.menu.close(); bg('blueman-manager'); }));
            } catch (e) { global.logError(e); }
        });
    }

    // ---------------------------------------------------------------- Avatar
    _avatarDir() {
        let d = GLib.build_filenamev([GLib.get_user_data_dir(), 'quick-settings@angelo', 'avatars']);
        GLib.mkdir_with_parents(d, 493);
        return d;
    }

    _avatarPath() {
        let c = this.avatarCurrent;
        if (c && GLib.file_test(c, GLib.FileTest.EXISTS)) return c;
        let face = GLib.build_filenamev([GLib.get_home_dir(), '.face']);
        return GLib.file_test(face, GLib.FileTest.EXISTS) ? face : null;
    }

    _imgStyle(path, size, border) {
        let uri = Gio.File.new_for_path(path).get_uri();
        return 'width: ' + size + 'px; height: ' + size + 'px; border-radius: ' + Math.round(size / 2) + 'px; ' +
               'background-image: url("' + uri + '"); background-size: ' + size + 'px ' + size + 'px; ' +
               (border ? 'border: 2px solid ' + border + ';' : '');
    }

    _updateAvatar() {
        let b = this.avatarBtn;
        if (!b) return;
        let size = this.avatarSize || 48;
        size = Math.round(size * 0.88);
        let path = this._avatarPath();
        try {
            if (path) {
                b.set_child(null);
                b.set_style(this._imgStyle(path, size));
            } else {
                b.set_style('width: ' + size + 'px; height: ' + size + 'px; border-radius: ' + Math.round(size / 2) + 'px; background-color: #3a3a3a;');
                b.set_child(this._icon('avatar-default-symbolic', Math.round(size * 0.6), true));
            }
        } catch (e) { global.logError(e); }
    }

    // Ritaglia al centro in quadrato, riduce a 256px e salva nella cartella dell'applet
    _importImage(src) {
        try {
            let pb = GdkPixbuf.Pixbuf.new_from_file_at_size(src, 1024, 1024);
            try { pb = pb.apply_embedded_orientation() || pb; } catch (e) {}
            let w = pb.get_width(), h = pb.get_height(), m = Math.min(w, h);
            let sq = pb.new_subpixbuf(Math.floor((w - m) / 2), Math.floor((h - m) / 2), m, m);
            let out = sq.scale_simple(256, 256, GdkPixbuf.InterpType.BILINEAR);
            this._imgCount = (this._imgCount || 0) + 1;
            let dest = GLib.build_filenamev([this._avatarDir(), Date.now() + '-' + this._imgCount + '.png']);
            out.savev(dest, 'png', [], []);
            return dest;
        } catch (e) { global.logError(e); return null; }
    }

    _toggleAvatarPanel() {
        if (!this.avatarItem) return;
        let show = !this.avatarItem.actor.visible;
        this.avatarItem.actor.visible = show;
        if (show) this._fillAvatarPanel();
    }

    _fillAvatarPanel() {
        let p = this.avatarPanel;
        if (!p) return;
        p.destroy_all_children();
        p.add_child(this._subLabel(_('Avatar')));
        let list = (this.avatarList || []).filter((f) => GLib.file_test(f, GLib.FileTest.EXISTS));
        const PER_ROW = 7, T = 40;
        for (let i = 0; i < list.length; i += PER_ROW) {
            let row = new St.BoxLayout({ style: 'spacing: 6px; padding: 4px 8px;' });
            for (let f of list.slice(i, i + PER_ROW)) {
                let sel = f === this.avatarCurrent;
                let t = new St.Button({ reactive: true, can_focus: true });
                t.set_style(this._imgStyle(f, T, sel ? this.colorOn : 'transparent'));
                t.connect('clicked', () => {
                    this.avatarCurrent = f;
                    this._updateAvatar();
                    this._fillAvatarPanel();
                });
                row.add_child(t);
            }
            p.add_child(row);
        }
        if (!list.length) p.add_child(this._subLabel(_('Nessuna immagine personalizzata')));
        p.add_child(this._subItem(_('＋  Aggiungi immagini…'), false, () => this._addImages()));
        if (this.avatarCurrent && list.indexOf(this.avatarCurrent) >= 0)
            p.add_child(this._subItem(_('Rimuovi immagine selezionata'), false, () => this._removeCurrent()));
        if (this.avatarCurrent)
            p.add_child(this._subItem(_('Usa foto di sistema'), false, () => {
                this.avatarCurrent = '';
                this._updateAvatar();
                this._fillAvatarPanel();
            }));
    }

    _addImages() {
        this.menu.close();
        let filt = IMG_EXT.map((e) => '*.' + e + ' *.' + e.toUpperCase()).join(' ');
        execLong('zenity --file-selection --multiple --separator="|" --title=' + q(_("Scegli le immagini per l'avatar")) +
                 ' --filename="$HOME/Pictures/" --file-filter=' + q(_('Immagini') + ' | ' + filt), (out, status) => {
            if (status !== 0 || !out) return;
            let added = [];
            for (let f of out.split('|')) {
                let d = f ? this._importImage(f) : null;
                if (d) added.push(d);
            }
            if (!added.length) { bg('notify-send ' + q(_('Impostazioni rapide')) + ' ' + q(_('Impossibile caricare le immagini selezionate'))); return; }
            this.avatarList = (this.avatarList || []).concat(added);
            this.avatarCurrent = added[added.length - 1];
            this._updateAvatar();
        });
    }

    _removeCurrent() {
        let cur = this.avatarCurrent;
        let list = (this.avatarList || []).slice();
        let i = list.indexOf(cur);
        if (i < 0) return;
        list.splice(i, 1);
        try { Gio.File.new_for_path(cur).delete(null); } catch (e) {}
        this.avatarList = list;
        this.avatarCurrent = list.length ? list[Math.min(i, list.length - 1)] : '';
        this._updateAvatar();
        this._fillAvatarPanel();
    }

    // ---------------------------------------------------------- Dispositivi audio
    _parseDevices(text, kind) {
        let res = [];
        let blocks = text.split(new RegExp('^' + kind + ' #\\d+\\s*$', 'm')).slice(1);
        for (let b of blocks) {
            let name = (b.match(/^\tName: (.+)$/m) || [])[1];
            if (!name) continue;
            let desc = (b.match(/^\tDescription: (.+)$/m) || [])[1] || name;
            let active = (b.match(/^\tActive Port: (.+)$/m) || [])[1] || '';
            let mon = (b.match(/^\tMonitor of Sink: (.+)$/m) || [])[1];
            if (kind === 'Source' && ((mon && mon.trim() !== 'n/a') || /\.monitor$/.test(name))) continue;
            let ports = [];
            let pm = b.match(/^\tPorts:\n((?:\t\t.*\n?)*)/m);
            if (pm) for (let l of pm[1].split('\n')) {
                let m = l.match(/^\t\t(\S+): (.*?) \(type: /);
                if (m && !/not available\)\s*$/.test(l)) ports.push({ name: m[1], desc: m[2] });
            }
            res.push({ name: name.trim(), desc: desc.trim(), active: active.trim(), ports: ports });
        }
        return res;
    }

    _fillAudioPanel() {
        let box = this.audioPanel;
        if (!box) return;
        this._renderAudio(box, () => box === this.audioPanel && this.audioItem && this.audioItem.actor.visible);
    }

    // Stile Material: il pannello dei dispositivi audio si apre sotto il riquadro "uscita"
    _audioPanelInto(box, redo) {
        this._audioRedo = () => { if (box.visible) redo(); };
        this._renderAudio(box, () => box.visible);
    }

    _renderAudio(box, alive) {
        box.destroy_all_children();
        box.add_child(this._subLabel(_('Caricamento…')));
        exec(AUDIO_SCRIPT, (out) => {
            try {
                if (!alive()) return;
                box.destroy_all_children();
                let sec = {}, cur = null;
                for (let l of out.split('\n')) {
                    let m = l.match(/^@@(\w+)$/);
                    if (m) { cur = m[1]; sec[cur] = []; } else if (cur) sec[cur].push(l);
                }
                let defs = (sec.DEFS || []).join('\n');
                let defSink = (defs.match(/^Default Sink: (.+)$/m) || [])[1] || '';
                let defSrc = (defs.match(/^Default Source: (.+)$/m) || [])[1] || '';

                for (let [title, kind, def, text] of [
                    [_('Uscita'), 'Sink', defSink, (sec.SINKS || []).join('\n')],
                    [_('Ingresso'), 'Source', defSrc, (sec.SOURCES || []).join('\n')]]) {
                    let devs = this._parseDevices(text, kind);
                    box.add_child(this._subLabel(title));
                    if (!devs.length) box.add_child(this._subLabel(_('Nessun dispositivo trovato')));
                    let n = 0;
                    for (let d of devs) {
                        let multi = d.ports.length > 1;
                        let entries = multi ? d.ports.map((pt) => ({ label: d.desc + ' — ' + pt.desc, port: pt.name, on: d.name === def && d.active === pt.name }))
                                            : [{ label: d.desc, port: d.ports.length === 1 ? d.ports[0].name : '', on: d.name === def }];
                        for (let e of entries) {
                            if (n++ >= 8) break;
                            box.add_child(this._subItem(e.label, e.on, () => this._setAudioDevice(kind, d.name, e.port)));
                        }
                    }
                }
                box.add_child(this._subItem(_('Impostazioni audio…'), false, () => { this.menu.close(); bg('cinnamon-settings sound'); }));
            } catch (e) { global.logError(e); }
        });
    }

    _setAudioDevice(kind, name, port) {
        let k = kind.toLowerCase();                       // sink | source
        let streams = k === 'sink' ? 'sink-inputs' : 'source-outputs';
        let N = q(name);
        let cmd = 'pactl set-default-' + k + ' ' + N;
        if (port) cmd += '; pactl set-' + k + '-port ' + N + ' ' + q(port);
        cmd += '; for i in $(pactl list short ' + streams + " | cut -f1); do pactl move-" + (k === 'sink' ? 'sink-input' : 'source-output') + ' "$i" ' + N + '; done';
        bg(cmd);
        this._later(600, () => {
            if (this.audioItem && this.audioItem.actor.visible) this._fillAudioPanel();
            else if (this._audioRedo) { try { this._audioRedo(); } catch (e) { logOnce(e); } }
            this._refresh();
        });
    }

    _build() {
        this.menu.removeAll();
        this.pills = [];
        this.openPill = null;
        this._audioRedo = null;
        this._root = new St.BoxLayout({ vertical: true, clip_to_allocation: true });
        this._root.set_width(this._mw());
        this._buildMaterial();
        let rootItem = new PopupMenu.PopupBaseMenuItem({ reactive: false, activate: false });
        this.menu.addMenuItem(rootItem);
        try { rootItem.actor.set_style('padding: 0px; margin: 0px; border-width: 0px; min-height: 0px;'); } catch (e) { logOnce(e); }
        rootItem.addActor(this._root, { span: -1, expand: true });
        this._applyTransitions(this._root);
        this._applyTheme();
    }

    // =====================================================================
    //  Stile Material
    // =====================================================================
    _alpha(c, a) {
        c = String(c || '');
        let h = c.match(/^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})/i);
        if (h) return 'rgba(' + parseInt(h[1], 16) + ',' + parseInt(h[2], 16) + ',' + parseInt(h[3], 16) + ',' + a + ')';
        let m = c.match(/(\d+)\D+(\d+)\D+(\d+)/);
        return m ? 'rgba(' + m[1] + ',' + m[2] + ',' + m[3] + ',' + a + ')' : c;
    }

    _scrollDir(event) {
        let dir = event.get_scroll_direction();
        if (dir === Clutter.ScrollDirection.UP) return 1;
        if (dir === Clutter.ScrollDirection.DOWN) return -1;
        if (dir === Clutter.ScrollDirection.SMOOTH) {
            let [, dy] = event.get_scroll_delta();
            return dy < 0 ? 1 : (dy > 0 ? -1 : 0);
        }
        return 0;
    }

    _batRead() {
        for (let n of ['BAT0', 'BAT1', 'BAT2']) {
            let base = '/sys/class/power_supply/' + n + '/';
            let cap = parseInt(readFile(base + 'capacity'));
            if (!isNaN(cap)) return { cap: cap, status: readFile(base + 'status') };
        }
        return null;
    }

    // ---- slider affiancati (luminosità / volume)
    _matSlider(iconName, cb, scale, color, isVol) {
        let icon = this._icon(iconName, 16);
        let btn = new St.Button({ style_class: 'qsm-sl-btn', reactive: !!isVol, can_focus: !!isVol });
        btn.set_child(icon);
        if (isVol) btn.connect('clicked', () => { bg('pactl set-sink-mute @DEFAULT_SINK@ toggle'); this._later(300, () => this._refresh()); });
        let slider = new PopupMenu.PopupSliderMenuItem(0.5);
        slider.connect('value-changed', (s, v) => {
            this._slideLock = Date.now() + 2000;
            cb(v * (isVol ? this._maxVol : scale));   // il limite del volume puo' cambiare a menu gia' costruito
        });
        slider.actor.x_expand = true;
        slider.actor.y_align = Clutter.ActorAlign.CENTER;
        try { slider.actor.set_style('padding: 0px; min-height: 0px; min-width: 0px;'); } catch (e) { logOnce(e); }
        try {
            let track = this._alpha(color, 0.3);
            let da = slider._slider || slider.actor;
            da.set_style('min-width: 0px; height: 26px; -slider-height: 14px; -slider-border-width: 0px; ' +
                         '-slider-background-color: ' + track + '; -slider-border-color: ' + track + '; ' +
                         '-slider-active-background-color: ' + color + '; -slider-active-border-color: ' + color + '; ' +
                         '-slider-handle-radius: 10px;');
            da.queue_repaint();
        } catch (e) { global.logError(e); }
        let group = new St.BoxLayout({ x_expand: true, style_class: 'qsm-sl-group' });
        let bw = new St.BoxLayout({ y_align: Clutter.ActorAlign.CENTER });
        bw.add_child(btn);
        group.add_child(bw);
        group.add_child(slider.actor);
        slider._icon = icon;
        slider._group = group;
        slider._color = color;
        slider._warnKey = 0;
        return slider;
    }

    // Slider del volume: barra arancione da 120%, rossa a 150% (come l'icona del pannello)
    _styleVolSlider() {
        try {
            let sl = this.volSlider;
            if (!sl) return;
            let key = this._volWarn || 0;
            if (sl._warnKey === key) return;
            sl._warnKey = key;
            let color = key === 2 ? VOL_RED : (key === 1 ? VOL_ORANGE : sl._color);
            let track = this._alpha(color, 0.3);
            let da = sl._slider || sl.actor;
            da.set_style('min-width: 0px; height: 26px; -slider-height: 14px; -slider-border-width: 0px; ' +
                         '-slider-background-color: ' + track + '; -slider-border-color: ' + track + '; ' +
                         '-slider-active-background-color: ' + color + '; -slider-active-border-color: ' + color + '; ' +
                         '-slider-handle-radius: 10px;');
            da.queue_repaint();
        } catch (e) { global.logError(e); }
    }

    _roundBtn(ic, cls, cb, color) {
        let b = new St.Button({ style_class: cls, reactive: true, can_focus: true });
        let i = this._icon(ic, 13);
        if (color) i.set_style('color: ' + color + ';');
        b.set_child(i);
        if (cb) b.connect('clicked', cb);
        b._ico = i;
        return b;
    }

    // ---- riquadro Material (icona in "badge" + titolo + sottotitolo; oppure pillola solo icona)
    _tile(t, width) {
        let compact = !!t.compact;
        let nameOf = typeof t.name === 'function' ? t.name : () => t.name;
        let iconOf = typeof t.icon === 'function' ? t.icon : () => t.icon;
        let color = t.color || this.colorOn;
        let hasChev = !!(t.panel || t.arrow);

        let box = new St.BoxLayout({ style_class: compact ? 'qsm-tile qsm-pill' : 'qsm-tile' });
        box.set_width(width);
        let main = new St.Button({ style_class: 'qsm-main', x_expand: true, x_fill: true, y_expand: true, y_fill: true, reactive: true, can_focus: true });
        let inner = new St.BoxLayout({ y_align: Clutter.ActorAlign.CENTER });
        let curIcon = iconOf();
        let icon = this._icon(curIcon, compact ? 20 : 20);
        icon.style_class = 'qsm-icon';
        let badge = null, nameL = null, subL = null;

        if (compact) {
            inner.x_expand = true;
            inner.x_align = Clutter.ActorAlign.CENTER;
            icon.y_align = Clutter.ActorAlign.CENTER;
            inner.add_child(icon);
        } else {
            badge = new St.BoxLayout({ style_class: 'qsm-badge' });
            icon.x_expand = true; icon.y_expand = true;
            icon.x_align = Clutter.ActorAlign.CENTER; icon.y_align = Clutter.ActorAlign.CENTER;
            badge.add_child(icon);
            let bw = new St.BoxLayout({ y_align: Clutter.ActorAlign.CENTER });
            bw.add_child(badge);
            inner.add_child(bw);
            let texts = new St.BoxLayout({ vertical: true, y_align: Clutter.ActorAlign.CENTER, x_expand: true });
            let tw = Math.max(20, width - 8 - 42 - 4 - (hasChev ? 36 : 6));
            nameL = new St.Label({ text: '', style_class: 'qsm-name', style: 'max-width: ' + tw + 'px;' });
            subL = new St.Label({ text: '', style_class: 'qsm-sub', visible: false, style: 'max-width: ' + tw + 'px;' });
            nameL.clutter_text.ellipsize = Pango.EllipsizeMode.END;
            subL.clutter_text.ellipsize = Pango.EllipsizeMode.END;
            texts.add_child(nameL);
            texts.add_child(subL);
            inner.add_child(texts);
        }
        main.set_child(inner);
        box.add_child(main);

        let refresh = () => {
            let on = t.state ? !!t.state() : true;
            let ic = iconOf();
            if (ic && ic !== curIcon) {
                curIcon = ic;
                if (ic[0] === '/') { try { icon.gicon = new Gio.FileIcon({ file: Gio.File.new_for_path(ic) }); } catch (e) { logOnce(e); } }
                else icon.icon_name = ic;
            }
            if (compact) {
                box.set_style((on ? 'background-color: ' + color + ';' : this._offBg()) + this._trStyle());
                icon.set_style('color: ' + (on ? '#ffffff' : color) + ';');
            } else {
                nameL.text = String(nameOf() || '');
                let s = t.sub ? t.sub() : '';
                subL.text = s || '';
                subL.visible = !!s;
                badge.set_style(on ? 'background-color: ' + color + ';' : '');
                icon.set_style(on ? 'color: #ffffff;' : '');
                // stile tonale: la tessera attiva prende una tinta morbida dell'accento
                try { box.set_style((on ? 'background-color: ' + this._alpha(color, 0.26) + ';' : this._offBg()) + this._trStyle()); } catch (e) { logOnce(e); }
            }
        };

        let rec = { refresh: refresh, sub: null };
        if (compact) { try { rec.tt = new Tooltips.Tooltip(main, String(nameOf())); } catch (e) { logOnce(e); } }

        if (hasChev) {
            // il bottone e' un cerchio fisso; il contenitore verticale lo centra nel riquadro
            let arrowWrap = new St.BoxLayout({ vertical: true, y_expand: true, y_align: Clutter.ActorAlign.CENTER });
            let arrow = new St.Button({ style_class: 'qsm-chev', reactive: true, can_focus: true });
            let ai = this._icon('go-next-symbolic', 16);
            ai.style_class = 'qsm-icon';
            arrow.set_child(ai);
            arrowWrap.add_child(arrow);
            box.add_child(arrowWrap);
            if (t.panel) {
                let panel = new St.BoxLayout({ vertical: true, style_class: 'qs-sub', x_expand: true, visible: false });
                let fill = () => { panel.destroy_all_children(); t.panel(panel, fill); };
                rec.sub = panel;
                rec.close = () => {
                    panel.visible = false;
                    ai.icon_name = 'go-next-symbolic';
                    if (this.openPill === rec) this.openPill = null;
                };
                rec.toggle = () => {
                    if (panel.visible) { rec.close(); return; }
                    if (this.openPill) this.openPill.close();
                    this.openPill = rec;
                    panel.visible = true;
                    ai.icon_name = 'go-down-symbolic';
                    fill();
                };
                arrow.connect('clicked', () => rec.toggle());
            } else {
                arrow.connect('clicked', () => { this.menu.close(); bg(t.arrow); });
            }
        }

        main.connect('clicked', () => {
            if (t.panelOnClick && rec.toggle) rec.toggle();
            else if (t.click) t.click();
            else if (t.set) t.set(!t.state());
            refresh();
            this._later(1200, () => this._refresh());
        });
        if (t.scroll) {
            main.connect('scroll-event', (a, ev) => {
                let d = this._scrollDir(ev);
                if (!d) return Clutter.EVENT_PROPAGATE;
                t.scroll(d);
                refresh();
                return Clutter.EVENT_STOP;
            });
        }
        let setWidth = (w) => {
            box.set_width(w);
            if (nameL) {
                let tw = Math.max(20, w - 8 - 42 - 4 - (hasChev ? 26 : 6));
                nameL.set_style('max-width: ' + tw + 'px;');
                subL.set_style('max-width: ' + tw + 'px;');
            }
        };
        refresh();
        this.pills.push(rec);
        return { actor: box, sub: rec.sub, setWidth: setWidth };
    }

    // ---- elenco ordinato dei riquadri (riusa i pulsanti esistenti + i nuovi)
    _matSpecs() {
        const st = () => this.st;
        const ic = (n) => GLib.build_filenamev([this.appletDir, 'icons', n + '-symbolic.svg']);
        const pctOf = volPct;
        let by = {};
        for (let t of this._toggles()) by[t.id] = t;

        if (by.wifi) {
            let w = by.wifi;
            const on = () => st().wifi === 'enabled';
            w.name = () => (on() && st().ssid) ? st().ssid : _('Wi-Fi');
            w.sub = () => !on() ? _('Disattivato') : (st().ssid ? (st().sig ? st().sig + '%' : _('Connesso')) : _('Non connesso'));
            w.icon = () => {
                if (!on() || !st().ssid) return ic('qs-wifi-0');
                let sg = +st().sig;
                return ic('qs-wifi-' + (!sg ? 3 : sg >= 60 ? 3 : sg >= 30 ? 2 : 1));
            };
        }
        if (by.bluetooth) {
            let b = by.bluetooth;
            const on = () => +st().bton > 0;
            b.sub = () => {
                if (!on()) return _('Disattivato');
                let c = +st().btn || 0;
                return c ? (c === 1 ? _('1 dispositivo connesso') : _f('%d dispositivi connessi', c)) : _('Nessun dispositivo');
            };
            b.icon = () => on() ? 'bluetooth-active-symbolic' : this._pick('bluetooth-disabled-symbolic', 'bluetooth-active-symbolic');
        }
        if (by.dnd) { by.dnd.compact = true; by.dnd.icon = ic('dnd'); }
        if (by.dark) { by.dark.compact = true; by.dark.icon = ic('contrast'); }
        if (by.night) { by.night.compact = true; by.night.icon = 'weather-clear-night-symbolic'; }

        if (this.hasMic) {
            const muted = () => /yes/.test(st().micmute || '');
            by.mic = {
                id: 'mic', color: this._c(this.colorMic),
                name: () => st().srcdesc || _('Microfono'),
                icon: () => muted() ? this._pick('microphone-disabled-symbolic', 'microphone-sensitivity-muted-symbolic', 'audio-input-microphone-symbolic') : 'audio-input-microphone-symbolic',
                state: () => !muted(),
                sub: () => muted() ? _('Disattivato') : (pctOf(st().mic) !== null ? pctOf(st().mic) + '%' : ''),
                click: () => { st().micmute = muted() ? 'Mute: no' : 'Mute: yes'; bg('pactl set-source-mute @DEFAULT_SOURCE@ toggle'); },
                scroll: (d) => {
                    let cur = pctOf(st().mic);
                    if (cur === null) return;
                    let v = Math.max(0, Math.min(100, cur + d * 5));
                    st().mic = 'Volume: ' + v + '%'; st().micmute = 'Mute: no';
                    bg('pactl set-source-mute @DEFAULT_SOURCE@ 0; ' + volSetCmd('source', v));
                }
            };
        }
        {
            const muted = () => /yes/.test(st().mute || '');
            by.out = {
                id: 'out', color: this._c(this.colorOutput),
                name: () => st().sinkdesc || _('Uscita audio'),
                icon: () => muted() ? 'audio-volume-muted-symbolic' : 'audio-volume-high-symbolic',
                state: () => !muted(),
                sub: () => { if (muted()) return _('Muto'); let p = pctOf(st().vol); return p === null ? '' : p + '%'; },
                panel: (b, r) => this._audioPanelInto(b, r), panelOnClick: true,
                scroll: (d) => { this._scrollIn(d); this._later(700, () => this._refresh()); }
            };
        }
        if (this.showCaffeine) {
            by.caf = {
                id: 'caf', compact: true, color: this._c(this.colorCaffeine),
                name: _('Caffeina (tieni lo schermo acceso)'), icon: ic('coffee'),
                state: () => st().caf === '1',
                set: (on) => { st().caf = on ? '1' : ''; bg(on ? CAF_ON : CAF_OFF); }
            };
        }
        let bat = null;
        if (this.showBattery && this._batRead()) {
            bat = {
                id: 'bat', color: this.colorOn, name: _('Batteria'),
                icon: () => {
                    let b = this._batRead();
                    if (!b) return 'battery-missing-symbolic';
                    return 'battery-level-' + (Math.round(b.cap / 10) * 10) + (b.status === 'Charging' ? '-charging' : '') + '-symbolic';
                },
                state: () => true,
                sub: () => {
                    let b = this._batRead();
                    if (!b) return '';
                    let s = b.status === 'Charging' ? _('In carica') : (b.status === 'Discharging' ? _('In scarica') : _('Collegata alla corrente'));
                    return b.cap + '% • ' + s;
                },
                click: () => { this.menu.close(); bg('cinnamon-settings power'); }
            };
        }

        let seq = [];
        const push = (id) => { if (by[id]) { seq.push(by[id]); delete by[id]; } };
        ['wifi', 'bluetooth', 'mic', 'out', 'dnd', 'caf', 'dark', 'night', 'ethernet', 'airplane', 'kbd', 'power', 'sess-x11', 'sess-wayland']
            .forEach(push);
        for (let k in by) seq.push(by[k]);
        return { list: seq, bat: bat };
    }

    // Adatta i riquadri alla larghezza reale del pannello (che può essere maggiore di MW)
    _mw() { return Math.max(MW_MIN, Math.min(720, Math.round((+this.panelWidth || 300) * MW_SCALE))); }

    _fitTiles() {
        try {
            let ref = this._matRef;
            if (!ref) return;
            let avail = Math.floor(ref.get_width());
            if (avail < 200 || avail === this._fitW) return;
            this._fitW = avail;
            for (let f of (this._matFit || [])) f.set(Math.floor(f.s * (avail + MW_GAP) / 12 - MW_GAP));
        } catch (e) { logOnce(e); }
    }

    _buildMaterial() {
        this._matFit = [];
        this._matRef = null;
        this._fitW = 0;
        const accent = this.colorOn;
        const W = (sp) => Math.floor(sp * (this._mw() + MW_GAP) / 12 - MW_GAP);

        // ---------- intestazione
        let top = new St.BoxLayout({ style_class: 'qsm-top', x_expand: true });
        this.avatarBtn = null;
        this.avatarItem = null;
        this.avatarPanel = null;
        if (this.showAvatar) {
            this.avatarBtn = new St.Button({ style_class: 'qs-avatar', reactive: true, can_focus: true });
            this.avatarBtn.connect('clicked', () => this._toggleAvatarPanel());
            let avWrap = new St.BoxLayout({ y_align: Clutter.ActorAlign.CENTER });
            avWrap.add_child(this.avatarBtn);
            top.add_child(avWrap);
            this._updateAvatar();
        }
        let info = new St.BoxLayout({ vertical: true, y_align: Clutter.ActorAlign.CENTER, x_expand: true, style: 'min-width: 0px;' });
        top.add_child(info);
        let acts = new St.BoxLayout({ y_align: Clutter.ActorAlign.CENTER, style: 'margin-right: 8px;' });
        let photo = this._roundBtn('camera-photo-symbolic', 'qsm-round', () => {}, accent);
        // clic sinistro = area, centrale = finestra, destro = schermo intero
        photo.set_button_mask(St.ButtonMask.ONE | St.ButtonMask.TWO | St.ButtonMask.THREE);
        photo.connect('clicked', (b, button) => {
            this.menu.close();
            bg(this._photoCmd(button === 3 ? '' : button === 2 ? '-w' : '-a'));
        });
        this.recBtn = this._roundBtn('camera-video-symbolic', 'qsm-round', () => this._toggleRecord());
        this.recIcon = this.recBtn._ico;
        acts.add_child(photo);
        acts.add_child(this.recBtn);
        if (this.showEdit) {
            acts.add_child(this._roundBtn(this._pick('document-edit-symbolic', 'edit-symbolic', 'preferences-other-symbolic'), 'qsm-round', () => {
                this.menu.close();
                try { this.configureApplet(); }
                catch (e) { bg('xlet-settings applet ' + q(this._metaUuid) + ' -i ' + this.instance_id); }
            }, accent));
        }
        top.add_child(acts);
        let btns = new St.BoxLayout({ y_align: Clutter.ActorAlign.CENTER });
        btns.add_child(this._roundBtn('preferences-system-symbolic', 'qsm-round', () => { this.menu.close(); bg('cinnamon-settings'); }, accent));
        btns.add_child(this._roundBtn('system-lock-screen-symbolic', 'qsm-round', () => { this.menu.close(); bg('cinnamon-screensaver-command -l'); }, accent));
        btns.add_child(this._roundBtn('system-shutdown-symbolic', 'qsm-round', () => { this.menu.close(); bg('cinnamon-session-quit --power-off'); }, 'rgb(224,110,110)'));
        top.add_child(btns);
        this._row(top);
        if (this.showAvatar) {
            this.avatarPanel = new St.BoxLayout({ vertical: true, style_class: 'qs-sub', x_expand: true });
            this.avatarItem = this._row(this.avatarPanel);
            this.avatarItem.actor.visible = false;
        }

        // ---------- slider: luminosità + volume affiancati
        this.audioItem = null;
        this.audioPanel = null;
        this.volArrowIcon = null;
        let srow = new St.BoxLayout({ style_class: 'qsm-sliders', x_expand: true });
        this.briSlider = this._matSlider('display-brightness-symbolic', (v) => this._debounce('bri', () => {
            let p = Math.max(1, Math.round(v * 100));
            bg(this.briBackend === 'ctl' ? 'brightnessctl set ' + p + '%' : BRI + 'SetPercentage ' + p);
        }), 1, this.colorBrightness || accent, false);
        this.volSlider = this._matSlider('audio-volume-medium-symbolic', (v) => this._debounce('vol', () => {
            let p = Math.round(v * 100);
            bg('pactl set-sink-mute @DEFAULT_SINK@ 0; ' + volSetCmd('sink', p) + '; ' + VOL_SOUND);
            this.st.vol = 'Volume: ' + p + '%'; this.st.mute = 'Mute: no';
            this._pst = Object.assign({}, this._pst, { vol: 'Volume: ' + p + '%', mute: 'Mute: no' });
            this._panelStatusApply();
            this.pills.forEach((x) => x.refresh());
        }), this._maxVol, this.colorVolume || accent, true);
        this._styleVolSlider();
        srow.add_child(this.briSlider._group);
        srow.add_child(this.volSlider._group);
        this._row(srow);
        this._matRef = srow;
        try { srow.set_style('min-width: ' + this._mw() + 'px;'); } catch (e) { logOnce(e); }
        srow.connect('notify::allocation', () => this._later(1, () => this._fitTiles()));

        // ---------- riquadri
        let spec = this._matSpecs();
        let rows = [], cur = [], used = 0;
        for (let t of spec.list) {
            let sp = t.compact ? 3 : 6;
            if (used + sp > 12) { rows.push(cur); cur = []; used = 0; }
            cur.push({ t: t, s: sp });
            used += sp;
        }
        if (cur.length) rows.push(cur);
        let grid = new St.BoxLayout({ vertical: true, style_class: 'qsm-grid', x_expand: true });
        for (let r of rows) {
            if (r.every((x) => x.t.compact)) r.forEach((x) => { x.s = 12 / r.length; });
            let row = new St.BoxLayout({ style_class: 'qsm-row', x_expand: true });
            let ps = r.map((x) => {
                let p = this._tile(x.t, W(x.s));
                this._matFit.push({ s: x.s, set: p.setWidth });
                return p;
            });
            for (let p of ps) row.add_child(p.actor);
            grid.add_child(row);
            for (let p of ps) if (p.sub) grid.add_child(p.sub);
        }
        this._row(grid);

        // ---------- riga in basso: batteria + azioni (foto, registrazione, matita)
        // (batteria "classica" nascosta: qui il dato è nel riquadro)
        this.batBox = new St.BoxLayout({ visible: false });
        this.batIcon = this._icon('battery-level-100-symbolic');
        this.batLabel = new St.Label({ text: '' });
        let bottom = new St.BoxLayout({ style_class: 'qsm-bottom qsm-row', x_expand: true });
        if (spec.bat) {
            let bt = this._tile(spec.bat, W(12));
            this._matFit.push({ s: 12, set: bt.setWidth });
            bottom.add_child(bt.actor);
        }
        if (spec.bat) this._row(bottom);

        this._updateRecBtn();
    }

    _updateRecBtn() {
        if (!this.recBtn) return;
        let on = this.st.rec === '1';
        this.recBtn.set_style((on ? 'background-color: #e01b24;' : '') + this._trStyle());
        this.recIcon.icon_name = on ? 'media-playback-stop-symbolic' : 'camera-video-symbolic';
    }

    // Cartella scelta nelle impostazioni (percorso o URI); se vuota, quella predefinita dell'utente
    _dir(v, special, fallback) {
        let d = '';
        try { if (v) d = v.indexOf('file://') === 0 ? Gio.File.new_for_uri(v).get_path() : v; } catch (e) {}
        if (!d) d = GLib.get_user_special_dir(special) || GLib.build_filenamev([GLib.get_home_dir(), fallback]);
        return d;
    }

    // Comando screenshot: prova nell'ordine lo strumento nativo di Cinnamon 6.8+ (cinnamon-screenshot),
    // poi gnome-screenshot (Mint 21/22), poi altri strumenti comuni. Se non ne trova nessuno avvisa con una notifica.
    _photoCmd(mode) {
        let d = this._dir(this.photoFolder, GLib.UserDirectory.DIRECTORY_PICTURES, 'Pictures');
        let msg = q('Nessuno strumento per gli screenshot trovato. Installa gnome-screenshot oppure aggiorna Cinnamon.');
        return [
            'D=' + q(d),
            'mkdir -p "$D"',
            'F="$D/Screenshot_$(date +%Y-%m-%d_%H-%M-%S).png"',
            'sleep 0.8',   // il menu dell'applet ha il tempo di chiudersi
            'if command -v cinnamon-screenshot >/dev/null 2>&1; then',
            '  cinnamon-screenshot ' + mode + ' -f "$F" && notify-send -i camera-photo-symbolic "Screenshot" "$F"',
            'elif command -v gnome-screenshot >/dev/null 2>&1; then',
            '  gnome-screenshot ' + mode + ' -f "$F" && notify-send -i camera-photo-symbolic "Screenshot" "$F"',
            'elif command -v xfce4-screenshooter >/dev/null 2>&1; then exec xfce4-screenshooter',
            'elif command -v flameshot >/dev/null 2>&1; then exec flameshot gui -p "$D"',
            'elif command -v spectacle >/dev/null 2>&1; then exec spectacle',
            'else notify-send -i camera-photo-symbolic "Screenshot" ' + msg + ' 2>/dev/null; fi'
        ].join('\n');
    }

    _toggleRecord() {
        let on = this.st.rec === '1';
        this.menu.close();
        if (on) {
            this.st.rec = '';
            bg(recStop());
        } else {
            let w = Math.floor(global.stage.get_width() / 2) * 2, h = Math.floor(global.stage.get_height() / 2) * 2;
            this.st.rec = '1';
            bg(recStart(w, h, this._dir(this.videoFolder, GLib.UserDirectory.DIRECTORY_VIDEOS, 'Videos'), this.recAudio));
        }
        this._updateRecBtn();
        this._later(2500, () => this._refresh());
    }

    _refreshBattery() {
        let b = this._batRead();
        if (!b) { this.batBox.visible = false; return; }
        let chg = b.status === 'Charging';
        this.batBox.visible = false;
        this.batLabel.text = b.cap + ' %';
        this.batIcon.icon_name = 'battery-level-' + (Math.round(b.cap / 10) * 10) + (chg ? '-charging' : '') + '-symbolic';
    }

    _refresh() {
        if (this._busy) return;
        this._busy = true;
        exec(STATE_SCRIPT, (out) => {
            this._busy = false;
            try {
                let st = {};
                for (let l of out.split('\n')) {
                    let i = l.indexOf('=');
                    if (i > 0) st[l.slice(0, i)] = l.slice(i + 1).trim();
                }
                this.st = st;
                let kb = (st.kbd || '') !== '';
                let eh = (st.eth || '') !== '';
                let mc = (st.mic || '') !== '';
                if (kb !== this.hasKbd || eh !== this.hasEth || mc !== this.hasMic) { this.hasKbd = kb; this.hasEth = eh; this.hasMic = mc; this._build(); }
                this._wifiSig = (st.wifi === 'enabled' && st.ssid) ? (parseInt(st.sig, 10) || 0) : 0;
                this._ethUp = /:ethernet:(connected:|connecting)/.test(st.eth || '');
                this._wifiDown = +st.wifidev > 0 && (st.wifi === 'disabled' || (st.wifi === 'enabled' && !st.ssid && !(parseInt(st.sig, 10) > 0) && !/:ethernet:(connected:|connecting)/.test(st.eth || '')));
                this._updateWifiWarn();

                this._refreshBattery();
                this._updateRecBtn();
                let v = volPct(st.vol);
                if (v !== null && !this.volSlider._dragging && Date.now() > (this._slideLock || 0)) this.volSlider.setValue(Math.min(1, v / 100 / this._maxVol));
                this._panelMerge(st);
                if (v !== null) {
                    let lv = v / 100;
                    this.volSlider._icon.icon_name = (/yes/.test(st.mute || '') || lv === 0) ? 'audio-volume-muted-symbolic'
                        : lv < 0.34 ? 'audio-volume-low-symbolic' : lv < 0.67 ? 'audio-volume-medium-symbolic' : 'audio-volume-high-symbolic';
                }
                let b = (st.bri || '').match(/\d+/), pct = null;
                if (b) { this.briBackend = 'dbus'; pct = +b[0]; }
                else if ((b = (st.bctl || '').match(/,(\d+)%/))) { this.briBackend = 'ctl'; pct = +b[1]; }
                if (pct !== null && !this.briSlider._dragging && Date.now() > (this._slideLock || 0)) this.briSlider.setValue(Math.min(1, pct / 100));
                this.pills.forEach((p) => p.refresh());
            } catch (e) { global.logError(e); }
        });
    }
}

function main(metadata, orientation, panel_height, instance_id) {
    return new QuickSettings(metadata, orientation, panel_height, instance_id);
}
