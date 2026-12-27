/*
 * Control Center - aplet Cinnamon (Linux Mint)
 *
 * Autor: Iwona Czyżewska
 *
 * Przełączanie motywu jasny / ciemny: kod z apletu Dark Mode
 * (darkMode@linuxedo.com, autor: Gobinath Loganathan, GPL-3.0).
 */

const Applet = imports.ui.applet;
const PopupMenu = imports.ui.popupMenu;
const Gio = imports.gi.Gio;
const Gettext = imports.gettext;
const GLib = imports.gi.GLib;
const St = imports.gi.St;
const Clutter = imports.gi.Clutter;
const Cinnamon = imports.gi.Cinnamon;
const Gtk = imports.gi.Gtk;
const Tooltips = imports.ui.tooltips;
const ByteArray = imports.byteArray;
const Main = imports.ui.main;
const Settings = imports.ui.settings;
const FileUtils = imports.misc.fileUtils;
const Util = imports.misc.util;

// libnm (NetworkManager) - tak jak w wbudowanym aplecie
// network@cinnamon.org. Import w try/catch: gdy biblioteki brak,
// aplet używa zapasowej metody (nmcli).

// Cvc (libcvc) - biblioteka dźwięku Cinnamona, z której korzysta
// aplet sound@cinnamon.org i Ustawienia systemowe -> Dźwięk.

let Cvc = null;

try {
    Cvc = imports.gi.Cvc;
} catch (e) {
    global.logError(
        "Brak biblioteki Cvc: " + e.message
    );
}

let NM = null;

try {
    NM = imports.gi.NM;
} catch (e) {
    global.logError(
        "Brak biblioteki libnm (NM): " + e.message
    );
}

// Typy połączeń pomijane przy wyborze aktywnego interfejsu

const NM_IGNORED_TYPES = [
    "loopback", "bridge", "veth", "tun", "tap",
    "wireguard", "vpn", "dummy"
];

// =============================================================
// ROZMIAR ZALEŻNY OD CZCIONKI
// Wszystkie wymiary apletu (szerokości, odstępy, zaokrąglenia,
// rozmiary ikon) są liczone w jednostkach em, czyli względem wielkości
// czcionki, jaka jest używana w ustawionym stylu pulpitu Cinnamona
// (rozmiar czcionki z motywu pulpitu i z ustawień czcionek systemu).
// Gdy zmieni się czcionka lub motyw, Cinnamon sam przelicza style i
// aplet zmienia swój rozmiar - bez ponownego uruchamiania.
// Liczby w kodzie podano w pikselach dla czcionki 10 pt (13,33 px).
// =============================================================

const BASE_FONT_PX = 13.333;

function em(px) {
    return (Math.round(px / BASE_FONT_PX * 1000) / 1000) + "em";
}

// Dopisuje deklaracje do stylu elementu, zachowując istniejące

// Deklaracja "width" dla podpanelu o podanej szerokości zewnętrznej (px)

function panelWidth(outerPx) {
    return "width: " +
        em(outerPx - 2 * PANEL_PAD_X - 2 * PANEL_BORDER) + ";";
}

function addStyle(actor, css) {
    actor.set_style((actor.get_style() || "") + css);
}

// Ustawia kolor (deklaracja "color: ...;") zachowując resztę stylu

function setColorStyle(actor, colorCss) {
    let style = (actor.get_style() || "")
        .replace(/(^|;)\s*color\s*:[^;]*;?/g, "$1");

    actor.set_style(style + colorCss);
}

// Układ poziomy menu: wszystkie podpanele mieszczą się w obszarze
// zawartości (szerokość menu minus równe marginesy po lewej i prawej
// stronie), więc nie wychodzą poza krawędź i mają identyczny odstęp
// od krawędzi. Podpanele pełnej szerokości zajmują całą zawartość,
// a pary podpaneli dzielą ją po równo (z odstępem ROW_GAP).

// Uwaga: w stylach Cinnamona (St) właściwość "width" określa szerokość
// ZAWARTOŚCI - wypełnienie (padding) i ramka są dodawane na zewnątrz.
// Dlatego szerokość całkowita (zewnętrzna) podpanelu to width plus
// 2 * PANEL_PAD_X plus 2 * PANEL_BORDER, a funkcja panelWidth()
// zamienia szerokość zewnętrzną na wartość "width", dzięki czemu podpanele
// mieszczą się dokładnie w obszarze zawartości menu.

const MENU_WIDTH = 428;
const EDGE_MARGIN = 12;
const ROW_GAP = 8;
const CONTENT_WIDTH = MENU_WIDTH - 2 * EDGE_MARGIN;
const HALF_WIDTH = (CONTENT_WIDTH - ROW_GAP) / 2;

const PANEL_PAD_X = 12;
const PANEL_BORDER = 1;

const SUBPANEL_WIDTH = HALF_WIDTH;
const VOLUME_PANEL_WIDTH = CONTENT_WIDTH;
const VOLUME_SLIDER_WIDTH = Math.round(CONTENT_WIDTH * 0.7);

// Minimalna wysokość menu. Wysokość nie jest ograniczona
// z góry: okno rośnie samo wraz z liczbą dodanych wierszy.

const MENU_MIN_HEIGHT = 280;

// Zakres suwaka głośności: 0% - 150%. Czerwona kreska oznacza 100%.

const VOLUME_MAX = 150;
const VOLUME_MARK = 100;

// Ikona ustawień systemowych w kółku: średnica kółka jest
// 2 razy większa od ikony.
// Tło kółka: dodatkowe 20% przyciemnienia względem tła
// podpaneli (1 - 0.8 * 0.8 = 0.36).

const SETTINGS_ICON_SIZE = 16;
const SETTINGS_CIRCLE_SIZE =
    SETTINGS_ICON_SIZE * 2;
const SETTINGS_CIRCLE_BG = "rgba(0, 0, 0, 0.36)";

// Odstęp między kółkami w wierszu ikon

const CIRCLES_SPACING = 20;

// Rozmiar ikony zalogowanego użytkownika

const USER_ICON_SIZE = Math.round(64 * 1.2);

// Wspólny styl wszystkich podpaneli (zaokrąglonych prostokątów):
// tło przyciemnione o 20%, a potem o kolejne 20%
// (1 - 0.8 * 0.8 = 0.36 czarnej nakładki), zaokrąglone rogi
// oraz efekt szkła (jasna ramka i miękka poświata).

// Przełączanie motywu jasny / ciemny: kod z apletu Dark Mode
// (darkMode@linuxedo.com, autor: Gobinath Loganathan, GPL-3.0).

const HOME_DIR = GLib.get_home_dir();
const LOCAL_THEMES_DIR = HOME_DIR + "/.themes";
const SYSTEM_THEMES_DIR = "/usr/share/themes";
const LOCAL_ICONS_DIR = HOME_DIR + "/.local/share/icons";
const SYSTEM_ICONS_DIR = "/usr/share/icons";

// Kolor czcionki w całym aplecie

const TEXT_COLOR = "#ffffff";

const PANEL_BG = "rgba(0, 0, 0, 0.36)";

const PANEL_GLASS_STYLE =
    "background-color: " + PANEL_BG + ";" +
    "color: " + TEXT_COLOR + ";" +
    ("border-radius: " + em(12) + ";") +
    "border: 1px solid rgba(255, 255, 255, 0.08);" +
    ("box-shadow: 0 0 " + em(14) + " rgba(0, 0, 0, 0.35);");

// Podpanele zasilania i nocnego światła: tło przyciemnione o 40%

const PANEL_STRONG_BG = "rgba(0, 0, 0, 0.4)";

const PANEL_GLASS_STRONG_STYLE =
    "background-color: " + PANEL_STRONG_BG + ";" +
    "color: " + TEXT_COLOR + ";" +
    ("border-radius: " + em(12) + ";") +
    "border: 1px solid rgba(255, 255, 255, 0.08);" +
    ("box-shadow: 0 0 " + em(14) + " rgba(0, 0, 0, 0.35);");

// Mała czerwona kropka (podłączone urządzenia bluetooth)

const BLUETOOTH_DOT_COLOR = "#ff2d2d";
const BLUETOOTH_DOT_SIZE = 8;

// Kolor temperatur CPU / GPU

const TEMP_COLOR = "#ff3030";

// =============================================================
// WIELOJĘZYCZNOŚĆ
// Napisy w kodzie są po angielsku i angielski jest domyślnym językiem
// apletu. Tłumaczenia działają przez gettext (domena = uuid apletu)
// dla języków ZAINSTALOWANYCH: pliki .mo w
// ~/.local/share/locale/<język>/LC_MESSAGES/<uuid>.mo.
// Instalacja: prawy przycisk myszy na ikonie apletu -> "Przetłumacz"
// (installTranslations). Dane tłumaczeń: translations.json (te same
// co w katalogu po/). Okno ustawień apletu tłumaczy się wtedy samo.
// =============================================================

const UUID = "control-center@iwona";
const SOURCE_LANGUAGE = "en";
const LOCALE_DIR = GLib.get_home_dir() + "/.local/share/locale";

// Języki instalowane przy "Przetłumacz" (oraz język systemu).
// Portugalski: wersje europejska (pt) i brazylijska (pt_BR).

const INSTALL_LANGUAGES = ["pl", "en", "fr", "de", "es", "pt", "pt_BR"];

const LANGUAGE_NAMES = {
    "ar": "العربية", "bg": "Български", "ca": "Català", "cs": "Čeština",
    "da": "Dansk", "de": "Deutsch", "el": "Ελληνικά", "en": "English",
    "es": "Español", "et": "Eesti", "eu": "Euskara", "fa": "فارسی",
    "fi": "Suomi", "fr": "Français", "gl": "Galego", "he": "עברית",
    "hi": "हिन्दी", "hr": "Hrvatski", "hu": "Magyar", "id": "Indonesia",
    "it": "Italiano", "ja": "日本語", "ko": "한국어", "lt": "Lietuvių",
    "lv": "Latviešu", "nb": "Norsk bokmål", "nl": "Nederlands",
    "pl": "Polski", "pt": "Português", "pt_BR": "Português (Brasil)",
    "ro": "Română", "ru": "Русский", "sk": "Slovenčina",
    "sl": "Slovenščina", "sr": "Српски", "sr@latin": "Srpski",
    "sv": "Svenska", "th": "ไทย", "tr": "Türkçe", "uk": "Українська",
    "vi": "Tiếng Việt", "zh_CN": "简体中文", "zh_HK": "繁體中文 (香港)",
    "zh_TW": "繁體中文"
};

Gettext.bindtextdomain(UUID, LOCALE_DIR);

function _(text) {
    return Gettext.dgettext(UUID, text);
}

// Podstawia kolejne argumenty w miejsce %s

function _f(template) {
    let args = Array.prototype.slice.call(arguments, 1);

    let index = 0;

    return template.replace(/%s/g, () => String(args[index++]));
}

function readJsonFile(path) {
    try {
        let result = GLib.file_get_contents(path);

        if (!result[0])
            return null;

        return JSON.parse(ByteArray.toString(result[1]));
    } catch (e) {
        return null;
    }
}

// Język z ustawień systemowych: pierwszy z listy preferowanych języków
// sesji (LANGUAGE, LC_ALL, LC_MESSAGES, LANG), który jest źródłowym albo
// ma tłumaczenie. Rozpoznawane są też odmiany (pt_BR, zh_TW, sr@latin).

function detectLanguage(supported) {
    let names = [];

    try {
        names = GLib.get_language_names();
    } catch (e) {}

    for (let i = 0; i < names.length; i++) {
        let match = names[i].match(
            /^([A-Za-z]+)(?:_([A-Za-z]+))?(?:\.[^@]*)?(?:@(.+))?$/
        );

        if (!match)
            continue;

        let language = match[1].toLowerCase();
        let region = match[2] ? match[2].toUpperCase() : null;
        let modifier = match[3] || null;

        if (language === "c" || language === "posix")
            continue;

        if (language === SOURCE_LANGUAGE)
            return SOURCE_LANGUAGE;

        let candidates = [];

        if (region && modifier)
            candidates.push(language + "_" + region + "@" + modifier);

        if (region)
            candidates.push(language + "_" + region);

        if (modifier)
            candidates.push(language + "@" + modifier);

        candidates.push(language);

        for (let j = 0; j < candidates.length; j++) {
            if (supported.indexOf(candidates[j]) !== -1)
                return candidates[j];
        }
    }

    return SOURCE_LANGUAGE;
}

// Binarny katalog tłumaczeń .mo (format GNU gettext, little-endian)
// zbudowany z słownika { "napis angielski": "tłumaczenie" }.

function buildMo(translations) {
    let map = {};

    Object.keys(translations).forEach((key) => {
        if (translations[key])
            map[key] = translations[key];
    });

    map[""] = "Content-Type: text/plain; charset=UTF-8\n" +
        "Content-Transfer-Encoding: 8bit\n" +
        "Plural-Forms: nplurals=2; plural=(n != 1);\n";

    let encode = (text) => typeof TextEncoder !== "undefined" ?
        new TextEncoder().encode(text) : ByteArray.fromString(text);

    let keys = Object.keys(map).sort();

    let ids = keys.map((k) => encode(k));
    let values = keys.map((k) => encode(map[k]));

    let count = keys.length;

    let position = 28 + 16 * count;

    let idOffsets = ids.map((bytes) => {
        let offset = position;

        position += bytes.length + 1;

        return offset;
    });

    let valueOffsets = values.map((bytes) => {
        let offset = position;

        position += bytes.length + 1;

        return offset;
    });

    let output = new Uint8Array(position);

    let view = new DataView(output.buffer);

    view.setUint32(0, 0x950412de, true);
    view.setUint32(4, 0, true);
    view.setUint32(8, count, true);
    view.setUint32(12, 28, true);
    view.setUint32(16, 28 + 8 * count, true);
    view.setUint32(20, 0, true);
    view.setUint32(24, 0, true);

    for (let i = 0; i < count; i++) {
        view.setUint32(28 + 8 * i, ids[i].length, true);
        view.setUint32(32 + 8 * i, idOffsets[i], true);

        view.setUint32(28 + 8 * count + 8 * i, values[i].length, true);
        view.setUint32(32 + 8 * count + 8 * i, valueOffsets[i], true);

        output.set(ids[i], idOffsets[i]);
        output.set(values[i], valueOffsets[i]);
    }

    return output;
}

// Tłumaczenie napisu z katalogu translations.json dla wskazanego języka
// (do komunikatów wyświetlanych jeszcze przed instalacją języka)

function catalogText(catalog, language, text) {
    return (catalog[language] && catalog[language][text]) || text;
}

// Instaluje tłumaczenia (pliki .mo) dla języków z INSTALL_LANGUAGES oraz
// dla języka ustawionego w systemie. Zwraca listę zainstalowanych języków.

function installTranslations(appletPath) {
    let catalog = readJsonFile(appletPath + "/translations.json") || {};

    let system = detectLanguage(Object.keys(catalog));

    let wanted = INSTALL_LANGUAGES.slice();

    if (wanted.indexOf(system) === -1)
        wanted.push(system);

    let installed = [];

    wanted.forEach((language) => {
        // Angielski to język źródłowy: nie wymaga pliku .mo

        if (language === SOURCE_LANGUAGE) {
            installed.push(language);

            return;
        }

        if (!catalog[language])
            return;

        try {
            let directory = LOCALE_DIR + "/" + language + "/LC_MESSAGES";

            GLib.mkdir_with_parents(directory, 0o755);

            GLib.file_set_contents(
                directory + "/" + UUID + ".mo",
                buildMo(catalog[language])
            );

            installed.push(language);
        } catch (e) {
            global.logError(
                "Nie można zainstalować języka " + language + ": " + e.message
            );
        }
    });

    // Ponowne powiązanie domeny: gettext odczyta nowe katalogi

    Gettext.bindtextdomain(UUID, LOCALE_DIR);

    return { installed: installed, system: system, catalog: catalog };
}

// Wspólny wygląd wszystkich okien popup w aplecie (podpowiedzi oraz
// okno "Configuration"): ciemne półprzezroczyste tło, jasna ramka,
// zaokrąglone rogi.

const POPUP_STYLE =
    "background-color: rgba(20, 20, 20, 0.95);" +
    "border: 1px solid rgba(255, 255, 255, 0.15);" +
    ("border-radius: " + em(6) + ";") +
    ("padding: " + em(6) + " " + em(10) + ";");

const POPUP_HOVER_STYLE =
    "background-color: rgba(60, 60, 60, 1);" +
    "border: 1px solid rgba(255, 255, 255, 0.25);" +
    ("border-radius: " + em(6) + ";") +
    ("padding: " + em(6) + " " + em(10) + ";");

// Ustawia okno popup przy elemencie: domyślnie pod nim, wyrównane do jego
// lewej krawędzi; gdy by się nie zmieściło (dół, prawa lub lewa krawędź
// ekranu), jest przesuwane lub trafia nad element, tak aby było w całości
// widoczne.

function placeNearActor(popup, anchor) {
    let margin = 8;
    let gap = 6;

    let monitor = null;

    try {
        monitor = Main.layoutManager.findMonitorForActor(anchor);
    } catch (e) {}

    if (!monitor)
        monitor = Main.layoutManager.primaryMonitor;

    let natW = popup.get_preferred_width(-1)[1];
    let natH = popup.get_preferred_height(natW)[1];

    let pos = anchor.get_transformed_position();
    let size = anchor.get_transformed_size();

    let x = pos[0];
    let y = pos[1] + size[1] + gap;

    x = Math.min(x, monitor.x + monitor.width - natW - margin);
    x = Math.max(x, monitor.x + margin);

    if (y + natH > monitor.y + monitor.height - margin)
        y = pos[1] - natH - gap;

    y = Math.max(y, monitor.y + margin);
    y = Math.min(y, monitor.y + monitor.height - natH - margin);

    popup.set_position(Math.round(x), Math.round(y));
}

// Podpowiedź wykrywająca krawędzie ekranu (tekst, bez klikania)

class EdgeAwareTooltip {
    constructor(actor, text) {
        this.actor = actor;
        this.text = text;
        this._label = null;

        this._enterId = actor.connect("enter-event", () => {
            this.show();

            return Clutter.EVENT_PROPAGATE;
        });

        this._leaveId = actor.connect("leave-event", () => {
            this.hide();

            return Clutter.EVENT_PROPAGATE;
        });

        this._destroyId = actor.connect("destroy", () => {
            this._enterId = this._leaveId = this._destroyId = 0;

            this.destroy();
        });
    }

    set_text(text) {
        this.text = text;

        if (this._label) {
            this._label.set_text(text);

            placeNearActor(this._label, this.actor);
        }
    }

    show() {
        if (this._label || !this.text)
            return;

        this._label = new St.Label({
            text: this.text,
            style: POPUP_STYLE +
                "color: #ffffff;" +
                ("max-width: " + em(320) + ";")
        });

        this._label.clutter_text.set_line_wrap(true);

        Main.uiGroup.add_actor(this._label);

        placeNearActor(this._label, this.actor);
    }

    hide() {
        if (this._label) {
            Main.uiGroup.remove_actor(this._label);

            this._label.destroy();

            this._label = null;
        }
    }

    destroy() {
        this.hide();

        try {
            if (this._enterId)
                this.actor.disconnect(this._enterId);

            if (this._leaveId)
                this.actor.disconnect(this._leaveId);

            if (this._destroyId)
                this.actor.disconnect(this._destroyId);
        } catch (e) {}

        this._enterId = this._leaveId = this._destroyId = 0;
    }
}

// Okno popup z listą wybieralną (urządzenia wyjściowe audio, sieci Wi-Fi,
// okno "Configuration" przy ikonie motywu), w tym samym stylu co podpowiedzi:
// otwiera się obok elementu, mieści się na ekranie, a gdy jest widoczne,
// menu apletu przepuszcza zdarzenia myszy (passEvents). Znika po wybraniu
// pozycji, po zjechaniu z niego myszą, po 5 s bez użycia i po zamknięciu
// menu apletu.

class EdgeAwareListPopup {
    constructor(owner, anchor) {
        this.owner = owner;
        this.anchor = anchor;
        this._box = null;
        this._timer = 0;
        this._leaveTimer = 0;
        this._entered = false;
    }

    get visible() {
        return this._box !== null;
    }

    _cancelLeave() {
        if (this._leaveTimer) {
            GLib.source_remove(this._leaveTimer);

            this._leaveTimer = 0;
        }
    }

    // Okno znika dopiero, gdy mysz naprawdę z niego wyjdzie i nie wróci
    // w ciągu krótkiej chwili. Samo przejście z tła okna na pozycję listy
    // (lub między pozycjami) wysyła zdarzenie leave do okna, ale nie jest
    // wyjściem poza okno.

    _scheduleLeave() {
        this._cancelLeave();

        this._leaveTimer = GLib.timeout_add(
            GLib.PRIORITY_DEFAULT,
            450,
            () => {
                this._leaveTimer = 0;

                this.hide();

                return GLib.SOURCE_REMOVE;
            }
        );
    }

    // items: [{label, active, onSelect}]

    show(items, emptyText) {
        this.hide();

        this._entered = false;

        let box = new St.BoxLayout({
            vertical: true,
            reactive: true,
            track_hover: true,
            style: POPUP_STYLE +
                ("spacing: " + em(4) + ";") +
                ("min-width: " + em(200) + ";")
        });

        if (items.length === 0) {
            box.add_actor(new St.Label({
                text: emptyText || "",
                style: "color: #ffffff;"
            }));
        }

        // Znaczniki "✓" tylko na listach z pozycją aktywną

        let marks = items.some((item) => item.active);

        items.forEach((item) => {
            let rowStyle = (extra) =>
                ("padding: " + em(4) + " " + em(8) + ";") +
                ("border-radius: " + em(6) + ";") +
                extra;

            let normal = rowStyle(
                item.active ? "background-color: rgba(255, 255, 255, 0.18);" : ""
            );

            let hover = rowStyle("background-color: rgba(255, 255, 255, 0.28);");

            let button = new St.Button({
                child: new St.Label({
                    text: (marks ? (item.active ? "✓ " : "   ") : "") +
                        item.label,
                    style: "color: #ffffff;" +
                        ("max-width: " + em(320) + ";")
                }),
                reactive: true,
                can_focus: true,
                x_align: St.Align.START,
                style: normal
            });

            // Najechanie na pozycję: podświetlenie i anulowanie zamykania

            button.connect("enter-event", () => {
                this._entered = true;

                this._cancelLeave();

                button.set_style(hover);

                return Clutter.EVENT_PROPAGATE;
            });

            button.connect("leave-event", () => {
                button.set_style(normal);

                return Clutter.EVENT_PROPAGATE;
            });

            // Kliknięcie lewym przyciskiem: wybranie urządzenia

            button.connect("clicked", () => {
                this.hide();

                item.onSelect();
            });

            this.owner._hookPointerCursor(button);

            box.add_actor(button);
        });

        box.connect("enter-event", () => {
            this._entered = true;

            this._cancelLeave();

            return Clutter.EVENT_PROPAGATE;
        });

        box.connect("leave-event", (actor, event) => {
            // Przejście na element wewnątrz okna to nie wyjście z okna

            let related = null;

            try {
                related = event.get_related();
            } catch (e) {}

            if (related && (related === box || box.contains(related)))
                return Clutter.EVENT_PROPAGATE;

            if (this._entered)
                this._scheduleLeave();

            return Clutter.EVENT_PROPAGATE;
        });

        Main.uiGroup.add_actor(box);

        placeNearActor(box, this.anchor);

        this._box = box;

        this.owner.menu.passEvents = true;

        // Gdy mysz w ogóle nie wejdzie do okna: zamknięcie po 5 s

        this._timer = GLib.timeout_add_seconds(
            GLib.PRIORITY_DEFAULT,
            5,
            () => {
                this._timer = 0;

                if (!this._entered)
                    this.hide();

                return GLib.SOURCE_REMOVE;
            }
        );
    }

    hide() {
        if (this._timer) {
            GLib.source_remove(this._timer);

            this._timer = 0;
        }

        this._cancelLeave();

        this._entered = false;

        if (this._box) {
            let box = this._box;

            this._box = null;

            Main.uiGroup.remove_actor(box);

            box.destroy();

            this.owner.menu.passEvents = false;

            this.owner._setHandCursor(false);
        }
    }
}

class DarkModeTime {
    constructor(hour, minute) {
        this.hour = hour;
        this.minute = minute;
        this.epoch = hour * 60 * 60 + minute * 60;
    }

    is_after(time) {
        return time.epoch < this.epoch;
    }

    is_equal_or_after(time) {
        return time.epoch <= this.epoch;
    }

    get_next_schedule() {
        let today = new Date();
        let now = today.getHours() * 60 * 60 + today.getMinutes() * 60;
        if (this.epoch == 0) {
            // Next day
            return 24 * 60 * 60 - now;
        } else if (now < this.epoch) {
            // Next epoch
            return this.epoch - now;
        } else {
            // Next day epoch
            return this.epoch + 24 * 60 * 60 - now;
        }
    }
}

class ControlCenterApplet extends Applet.IconApplet {
    constructor(metadata, orientation, panelHeight, instanceId) {
        super(orientation, panelHeight, instanceId);

        this._removed = false;

        this._metadata = metadata;
        this._instanceId = instanceId;

        // --- Stan i ustawienia przełączania motywu (Dark Mode) ---

        this.gtk_themes = {};
        this.cinnamon_themes = {};
        this.window_border_themes = {};
        this.icons = {};
        this.dm_timer = 0;
        this.light_start_time = new DarkModeTime(6, 0);
        this.dark_start_time = new DarkModeTime(18, 0);
        this.next_schedule = 0;
        this.is_current_mode_dark = false;
        this.enable_dark_mode = false;
        this._themeReady = false;
        this._loginManager = null;
        this._prepareForSleepId = 0;

        this._bindThemeSettings(metadata, instanceId);
        this._updating = false;
        this._tooltips = [];

        this._brightness = 50;
        this._brightnessAvailable = false;
        this._updatingBrightness = false;

        this._volume = 50;
        this._muted = false;
        this._volumeDirty = false;
        this._powerProxy = null;
        this._powerProxySignal = 0;
        this._powerProxyPending = false;
        this._networkPollId = 0;
        this._tempTimerId = 0;
        this._outputRefreshA = 0;
        this._outputRefreshB = 0;
        this._hwmonCache = null;
        this._nvidiaPaths = null;
        this._intelGpuPresent = null;
        this._mixer = null;
        this._mixerReady = false;
        this._mixerStarting = false;
        this._mixerOutputs = {};
        this._mixerActiveId = null;
        this._mixerSignals = [];
        this._mixerWaiters = [];
        this._mixerTimeoutId = 0;
        this._mixerRefreshId = 0;
        this._outputLoading = false;
        this._nvidiaRetryAt = 0;
        this._brightnessProxy = null;
        this._brightnessProxySignal = 0;
        this._brightnessApplyId = 0;
        this._brightnessLastUserChange = 0;
        this._appliedTextColor = null;
        this._cssColorCache = {};
        this._batteryProxy = null;
        this._batterySignal = 0;
        this._networkConnecting = false;
        this._networkChosen = null;
        this._networkInfoLabel = null;
        this._wifiPopup = null;
        this._wifiSsid = null;
        this._networkToggleTime = 0;
        this._nmClient = null;
        this._nmClientSignals = [];
        this._networkCommandPending = false;
        this._restoreSourceId = 0;
        this._stateDir =
            GLib.get_user_config_dir() + "/" + metadata.uuid;
        this._networkEnabled = true;
        this._networkType = "none";
        this._bluetoothConnected = false;
        this._bluetoothDevices = [];
        this._bluetoothList = null;
        this._bluetoothRendered = null;
        this._bluetoothSignalId = 0;
        this._bluetoothSignalAdded = 0;
        this._bluetoothDebounceId = 0;
        this._bluetoothToggleTime = 0;
        this._bluetoothSignalOwner = 0;
        this._bluetoothEnabled = true;

        // Ikona na panelu

        // Trzy poziome kreski (ikona menu), o ile istnieje
        // w aktualnym motywie ikon; w przeciwnym razie ikona
        // głośnika zmieniająca się wraz z poziomem głośności.

        this._panelIconName = this._findMenuIconName();

        this.set_applet_icon_symbolic_name(
            this._panelIconName ||
            "audio-volume-high-symbolic"
        );

        this.set_applet_tooltip("Control Center");

        // Menu

        this.menuManager =
            new PopupMenu.PopupMenuManager(this);

        this.menu = new Applet.AppletPopupMenu(
            this,
            orientation
        );

        this.menuManager.addMenu(this.menu);

        this._buildMenu();

        this._applyPointerCursor();

        this.menu.connect(
            "open-state-changed",
            (menu, open) => {
                if (open) {
                    this._startTemperatureUpdates();
                    this._positionVolumeMark();
                    this._applyThemeIconColor();
                    this._refresh();
                } else {
                    this._stopTemperatureUpdates();

                    if (this._batteryTooltip)
                        this._batteryTooltip.hide();

                    this._hideThemeConfigBubble();

                    this._hideOutputList();

                    if (this._wifiPopup)
                        this._wifiPopup.hide();

                    if (this._brightnessTooltip)
                        this._brightnessTooltip.hide();

                    this._setHandCursor(false);

                    this._saveState();
                }
            }
        );

        this._refresh();

        this._restoreVolumeState();

        this._startNetworkClient();

        this._initThemeMode();

        this._startBatteryWatch();

        this._watchBluetooth();
    }

    // =========================================
    // BUDOWANIE MENU
    // =========================================

    _buildMenu() {
        // Szerokość stała (MENU_WIDTH), wysokość dopasowuje się do zawartości.

        this.menu.box.set_style(
            "width: " + em(CONTENT_WIDTH) + ";" +
            "min-width: " + em(CONTENT_WIDTH) + ";" +
            "min-height: " + em(MENU_MIN_HEIGHT) + ";" +
            "padding: " + em(12) + " " + em(EDGE_MARGIN) + " " +
                em(16) + " " + em(EDGE_MARGIN) + ";" +
            "color: " + TEXT_COLOR + ";" +
            "spacing: " + em(8) + ";"
        );

        this._buildHeader();
        this._buildVolumePanel();
        this._buildBrightnessPanel();
        this._buildNetworkBluetoothRow();
        this._buildPowerRow();
        this._buildCirclesRow();
    }

    // Element menu bez własnych odstępów: jego szerokość to cała zawartość
    // menu, więc podpanele mają jednakowy odstęp od lewej i prawej krawędzi.

    _createPlainItem() {
        let item = new PopupMenu.PopupBaseMenuItem({
            reactive: false,
            activate: false,
            hover: false
        });

        item.actor.set_style("padding: 0; margin: 0;");

        return item;
    }

    _buildHeader() {
        // =====================================
        // NAGŁÓWEK: IKONA ZALOGOWANEGO UŻYTKOWNIKA
        // (po lewej stronie)
        // =====================================

        this._headerItem =
            this._createPlainItem();

        this._userIcon = new St.Icon({
            gicon: this._getUserIcon(),
            style: "icon-size: " + em(USER_ICON_SIZE) + ";",
            y_align: Clutter.ActorAlign.CENTER
        });

        // Nazwa zalogowanego użytkownika po prawej stronie ikony

        this._userName = new St.Label({
            text: this._getUserName(),
            y_align: Clutter.ActorAlign.CENTER,
            style:
                "color: " + TEXT_COLOR + ";" +
                "font-size: 11pt;" +
                "max-width: " + em(190) + ";" +
                "font-weight: bold;" +
                ("padding-left: " + em(14) + ";")
        });

        this._headerBox = new St.BoxLayout({
            vertical: false,
            x_expand: true,
            style: "width: " + em(CONTENT_WIDTH) + ";"
        });

        // Kliknięcie ikony użytkownika otwiera szczegóły konta

        this._userButton = new St.Button({
            child: this._userIcon,
            reactive: true,
            can_focus: true
        });

        this._userButton.connect(
            "clicked",
            () => {
                this._openAccountSettings();
            }
        );

        this._headerBox.add_actor(this._userButton);
        this._headerBox.add_actor(this._userName);
        this._headerBox.add_actor(this._buildBatteryWidget());

        this._headerItem.addActor(
            this._headerBox,
            { expand: true, span: -1 }
        );

        this.menu.addMenuItem(this._headerItem);
    }

    _buildVolumePanel() {
        // =====================================
        // PODPANEL GŁOŚNOŚCI (90% szerokości)
        // [ikona głośnika = wyciszenie] [suwak]
        // =====================================

        this._volumePanelItem =
            this._createPlainItem();

        this._volumePanel = new St.BoxLayout({
            vertical: false,
            reactive: true,
            style:
                PANEL_GLASS_STYLE +
                ("padding: " + em(6) + " " + em(12) + ";") +
                ("spacing: " + em(8) + ";")
        });

        addStyle(this._volumePanel, panelWidth(VOLUME_PANEL_WIDTH));

        // Ikona głośnika (kliknięcie = wyciszenie)

        this._speakerIcon = new St.Icon({
            icon_name: "audio-volume-high-symbolic",
            icon_type: St.IconType.SYMBOLIC,
            style_class: "popup-menu-icon"
        });

        this._speakerButton = new St.Button({
            child: this._speakerIcon,
            reactive: true,
            can_focus: true,
            button_mask: St.ButtonMask.ONE | St.ButtonMask.THREE,
            y_align: St.Align.MIDDLE
        });

        this._speakerButton.connect(
            "clicked",
            (actor, button) => {
                // Prawy przycisk: lista urządzeń wyjściowych audio,
                // lewy: wyciszenie

                if (button === 3) {
                    this._toggleOutputList();

                    return;
                }

                this._toggleMute();
            }
        );

        // Suwak głośności (systemowy, wstawiony do podpanelu)

        this._volumeSlider =
            new PopupMenu.PopupSliderMenuItem(0.5);

        this._volumeSlider.connect(
            "value-changed",
            (item, value) => {
                if (this._updating || this._removed)
                    return;

                this._volume = Math.round(value * VOLUME_MAX);

                this._volumeDirty = true;

                this._volumePercent.set_text(
                    this._volume + "%"
                );

                this._updateIcon();

                this._setVolume(this._volume);
            }
        );

        // Suwak nie jest osobnym elementem menu, więc usuwamy
        // jego standardowe odstępy i podświetlanie.

        this._volumeSlider.actor.set_style_class_name("");
        this._volumeSlider.actor.set_style("padding: 0;");
        this._volumeSlider.actor.set_x_expand(false);
        addStyle(
            this._volumeSlider.actor,
            "width: " + em(VOLUME_SLIDER_WIDTH) + ";"
        );
        this._volumeSlider.actor.set_y_align(
            Clutter.ActorAlign.CENTER
        );

        // Procent głośności na końcu suwaka

        this._volumePercent = new St.Label({
            text: "50%",
            y_align: Clutter.ActorAlign.CENTER,
            style: ("min-width: " + em(40) + "; text-align: right; color: ") + TEXT_COLOR + ";"
        });

        this._volumePanel.add_actor(
            this._speakerButton
        );

        // Suwak z czerwoną pionową kreską przy 100% (nakładka na suwaku)

        let sliderActor = this._volumeSlider.actor;

        try {
            let holder = new St.Widget({
                layout_manager: new Clutter.BinLayout(),
                y_align: Clutter.ActorAlign.CENTER
            });

            this._volumeMark = new St.Widget({
                style:
                    "background-color: #ff0000;" +
                    "width: 2px;" +
                    ("height: " + em(16) + ";"),
                x_align: Clutter.ActorAlign.START,
                y_align: Clutter.ActorAlign.CENTER,
                x_expand: true,
                y_expand: true,
                reactive: false
            });

            holder.add_actor(this._volumeSlider.actor);
            holder.add_actor(this._volumeMark);

            sliderActor = holder;
        } catch (e) {
            global.logError(
                "Nie można utworzyć znacznika 100%: " + e.message
            );

            this._volumeMark = null;
            sliderActor = this._volumeSlider.actor;
        }

        this._volumePanel.add_actor(sliderActor);

        this._volumePanel.add_actor(
            this._volumePercent
        );

        // Prawy przycisk myszy na ikonie głośnika: okno popup z listą
        // urządzeń wyjściowych audio (domyślnie ukryte).

        this._outputPopup = new EdgeAwareListPopup(
            this,
            this._speakerButton
        );

        this._volumePanelItem.addActor(
            this._volumePanel,
            { expand: false, align: St.Align.START }
        );

        this.menu.addMenuItem(
            this._volumePanelItem
        );
    }

    _buildBrightnessPanel() {
        // =====================================
        // PODPANEL JASNOŚCI EKRANU (90% szerokości)
        // [ikona jasności] [suwak] [procent]
        // Aktywny tylko, gdy wykryto wbudowany ekran.
        // =====================================

        let brightnessPanel = this._buildSliderPanel(
            "display-brightness-symbolic",
            _("Configuration"),
            () => this._openDisplaySettings(),
            (item, value) => {
                if (this._updatingBrightness || this._removed)
                    return;

                // Jak w ustawieniach zasilania Cinnamona: zakres 1-100%
                // (0% wyłączyłoby podświetlenie ekranu)

                this._brightness = Math.max(1, Math.round(value * 100));

                this._brightnessPercent.set_text(
                    this._brightness + "%"
                );

                this._setBrightness(this._brightness);
            }
        );

        this._brightnessIcon = brightnessPanel.icon;
        this._brightnessSlider = brightnessPanel.slider;
        this._brightnessPercent = brightnessPanel.percent;

        // Do czasu wykrycia wbudowanego ekranu suwak jest wyszarzony

        this._setBrightnessAvailable(false);
    }

    _buildNetworkBluetoothRow() {
        // =====================================
        // WIERSZ PODPANELI: SIEĆ | BLUETOOTH
        // Każdy podpanel: prostokąt z zaokrąglonymi
        // rogami, tło ciemniejsze o 20%, szerokość
        // 45% okna apletu.
        // =====================================

        this._subPanelsItem =
            this._createPlainItem();

        this._subPanelsRow = new St.BoxLayout({
            vertical: false,
            style: ("spacing: " + em(8) + ";")
        });

        // Podpanel sieci (po lewej)

        let network = this._buildSubPanel(
            "network-wired-symbolic",
            _("Network settings"),
            _("Network"),
            () => this._openNetworkSettings(),
            () => this._toggleNetwork(),
            false
        );

        this._networkIcon = network.icon;
        this._networkSwitch = network.toggle;

        // Dodatkowy wiersz: rodzaj i parametry aktywnego połączenia

        this._buildNetworkInfoRow(network.panel);

        this._subPanelsRow.add_actor(network.panel);

        // Podpanel bluetooth (po prawej)

        let bluetooth = this._buildSubPanel(
            "bluetooth-active-symbolic",
            _("Bluetooth configuration"),
            "Bluetooth",
            () => this._openBluetoothSettings(),
            () => this._toggleBluetooth(),
            true
        );

        this._bluetoothIcon = bluetooth.icon;
        this._bluetoothDot = bluetooth.dot;
        this._bluetoothSwitch = bluetooth.toggle;

        // Wiersze pod ikoną: nazwy podłączonych urządzeń Bluetooth

        this._buildBluetoothList(bluetooth.panel);

        this._subPanelsRow.add_actor(bluetooth.panel);

        this._subPanelsItem.addActor(
            this._subPanelsRow,
            { expand: false, align: St.Align.START }
        );

        this.menu.addMenuItem(
            this._subPanelsItem
        );
    }

    _buildPowerRow() {
        // =====================================
        // WIERSZ PODPANELI: ZASILANIE | NOCNE ŚWIATŁO
        // Prostokąty z zaokrąglonymi rogami, 45%
        // szerokości, tło przyciemnione o 40%.
        // =====================================

        this._powerRowItem =
            this._createPlainItem();

        this._powerRow = new St.BoxLayout({
            vertical: false,
            style: ("spacing: " + em(8) + ";")
        });

        // Profil zasilania (po lewej)

        let power = this._buildInfoPanel(
            this._pickIcon(
                ["power-profile-balanced-symbolic"],
                "battery-symbolic"
            ),
            _("Power settings"),
            _("No data"),
            () => this._openPowerSettings()
        );

        this._powerIcon = power.icon;
        this._powerLabel = power.label;

        // Dwa dodatkowe wiersze: temperatura CPU i GPU

        let cpuRow = this._buildTemperatureRow("CPU", "MEM");

        this._cpuTemp = cpuRow.value;
        this._memTemp = cpuRow.value2;

        power.panel.add_actor(cpuRow.row);

        let gpuRow = this._buildTemperatureRow("GPU", "NVME");

        this._gpuTemp = gpuRow.value;
        this._nvmeTemp = gpuRow.value2;

        power.panel.add_actor(gpuRow.row);

        this._powerRow.add_actor(power.panel);

        // Panel zasilania ma wysokość zawartości (nie rozciąga się
        // do wysokości kwadratu obok)

        power.panel.set_y_align(Clutter.ActorAlign.START);

        // Nocne światło i motyw (po prawej): kwadrat z dwoma wierszami

        let nightSquare = this._buildNightLightSquare();

        this._powerRow.add_actor(nightSquare);

        this._powerRowItem.addActor(
            this._powerRow,
            { expand: false, align: St.Align.START }
        );

        this.menu.addMenuItem(
            this._powerRowItem
        );
    }

    _buildCirclesRow() {
        // =====================================
        // IKONA USTAWIEŃ SYSTEMOWYCH W KÓŁKU
        // Kółko 2x większe od ikony, tło ciemniejsze
        // o 20% względem tła apletu.
        // =====================================

        this._settingsItem =
            this._createPlainItem();

        // Kółka z ikonami: ustawienia systemowe i blokada ekranu

        let settings = this._buildCircleButton(
            "preferences-system-symbolic",
            _("System settings"),
            () => this._openSystemSettings()
        );

        this._settingsIcon = settings.icon;
        this._settingsButton = settings.circle;

        let lock = this._buildCircleButton(
            "system-lock-screen-symbolic",
            _("Lock screen"),
            () => this._lockScreen()
        );

        this._lockIcon = lock.icon;
        this._lockButton = lock.circle;

        let switchUser = this._buildCircleButton(
            "system-switch-user-symbolic",
            _("Switch user"),
            () => this._switchUser()
        );

        this._switchUserIcon = switchUser.icon;
        this._switchUserButton = switchUser.circle;

        let logout = this._buildCircleButton(
            "system-log-out-symbolic",
            _("Log out"),
            () => this._logout()
        );

        this._logoutIcon = logout.icon;
        this._logoutButton = logout.circle;

        let poweroff = this._buildCircleButton(
            "system-shutdown-symbolic",
            _("Power off"),
            () => this._powerOff()
        );

        this._powerOffIcon = poweroff.icon;
        this._powerOffButton = poweroff.circle;

        // Wiersz kółek wyśrodkowany w poziomie

        this._circlesRow = new St.BoxLayout({
            vertical: false,
            x_expand: true,
            x_align: Clutter.ActorAlign.CENTER,
            style: "spacing: " + em(CIRCLES_SPACING) + ";"
        });

        this._circlesBox = new St.BoxLayout({
            vertical: false,
            x_expand: true
        });

        this._circlesRow.add_actor(this._settingsButton);
        this._circlesRow.add_actor(this._lockButton);
        this._circlesRow.add_actor(this._switchUserButton);
        this._circlesRow.add_actor(this._logoutButton);
        this._circlesRow.add_actor(this._powerOffButton);

        this._circlesBox.add_actor(this._circlesRow);

        this._settingsItem.addActor(
            this._circlesBox,
            { expand: true, span: -1 }
        );

        this.menu.addMenuItem(
            this._settingsItem
        );
    }

    // =========================================
    // ZAPAMIĘTYWANIE POŁOŻENIA SUWAKA GŁOŚNOŚCI
    // Plik: ~/.config/<uuid apletu>/state.json
    // Po uruchomieniu apletu suwak wraca do ostatnio
    // ustawionego położenia, a głośność jest ustawiana
    // w systemie (z opóźnieniem, aż usługa dźwięku
    // będzie gotowa).
    // =========================================

    _readState() {
        try {
            let path = this._stateDir + "/state.json";

            if (!GLib.file_test(path, GLib.FileTest.EXISTS))
                return null;

            let result = GLib.file_get_contents(path);

            if (!result[0])
                return null;

            return JSON.parse(ByteArray.toString(result[1]));
        } catch (e) {
            global.logError(
                "Nie można odczytać zapisanego stanu: " +
                e.message
            );

            return null;
        }
    }

    _saveState() {
        // Zapis tylko wtedy, gdy suwak był ruszany

        if (!this._volumeDirty)
            return;

        try {
            GLib.mkdir_with_parents(this._stateDir, 0o755);

            GLib.file_set_contents(
                this._stateDir + "/state.json",
                JSON.stringify({ volume: this._volume })
            );

            this._volumeDirty = false;
        } catch (e) {
            global.logError(
                "Nie można zapisać stanu: " +
                e.message
            );
        }
    }

    // Położenie czerwonej kreski 100% na suwaku: początek toru suwaka
    // przesunięty o promień uchwytu, a dalej proporcjonalnie do zakresu.

    _positionVolumeMark() {
        if (!this._volumeMark)
            return;

        let radius = 0;

        try {
            radius = this._volumeSlider._slider
                .get_theme_node()
                .get_length("-slider-handle-radius");
        } catch (e) {}

        let sliderWidth =
            this._volumeSlider.actor.get_width() || VOLUME_SLIDER_WIDTH;

        let track = sliderWidth - 2 * radius;

        let x = Math.round(
            radius + track * (VOLUME_MARK / VOLUME_MAX) - 1
        );

        this._volumeMark.set_style(
            "background-color: #ff0000;" +
            "width: 2px;" +
            ("height: " + em(16) + ";") +
            "margin-left: " + x + "px;"
        );
    }

    _applyVolumeToUi(value) {
        this._volume = value;

        this._updating = true;

        this._volumeSlider.setValue(value / VOLUME_MAX);

        this._volumePercent.set_text(value + "%");

        this._updating = false;

        this._updateIcon();
    }

    _restoreVolumeState() {
        let state = this._readState();

        if (!state || typeof state.volume !== "number")
            return;

        let saved = Math.max(
            0,
            Math.min(VOLUME_MAX, Math.round(state.volume))
        );

        this._applyVolumeToUi(saved);

        this._restoreSourceId = GLib.timeout_add_seconds(
            GLib.PRIORITY_DEFAULT,
            3,
            () => {
                this._restoreSourceId = 0;

                if (!this._removed) {
                    this._applyVolumeToUi(saved);

                    this._setVolume(saved);
                }

                return GLib.SOURCE_REMOVE;
            }
        );
    }

    // =========================================
    // IKONA APLETU NA PANELU
    // Zwraca nazwę ikony z trzema poziomymi kreskami,
    // jeśli istnieje w motywie ikon, albo null.
    // =========================================

    _findMenuIconName() {
        let names = [
            "open-menu-symbolic",
            "application-menu-symbolic",
            "view-list-symbolic"
        ];

        try {
            let theme = Gtk.IconTheme.get_default();

            for (let i = 0; i < names.length; i++) {
                if (theme.has_icon(names[i]))
                    return names[i];
            }
        } catch (e) {
            global.logError(
                "Nie można sprawdzić ikon systemowych: " +
                e.message
            );
        }

        return null;
    }

    // =========================================
    // SZCZEGÓŁY KONTA (ustawienia systemowe Cinnamon)
    // Polecenie: cinnamon-settings user
    // =========================================

    _openAccountSettings() {
        this._launch(
            ["cinnamon-settings", "user"],
            "Nie można uruchomić szczegółów konta: "
        );
    }

    // =========================================
    // NAZWA ZALOGOWANEGO UŻYTKOWNIKA
    // Imię i nazwisko z konta, a gdy go brak - login.
    // =========================================

    _getUserName() {
        let realName = GLib.get_real_name();

        if (realName && realName !== "Unknown")
            return realName;

        return GLib.get_user_name();
    }

    // =========================================
    // IKONA ZALOGOWANEGO UŻYTKOWNIKA
    // Kolejność: zdjęcie z AccountsService,
    // plik ~/.face, ikona systemowa.
    // =========================================

    _getUserIcon() {
        let candidates = [
            "/var/lib/AccountsService/icons/" +
                GLib.get_user_name(),
            GLib.get_home_dir() + "/.face"
        ];

        for (let i = 0; i < candidates.length; i++) {
            if (GLib.file_test(
                candidates[i],
                GLib.FileTest.EXISTS
            )) {
                return new Gio.FileIcon({
                    file: Gio.File.new_for_path(candidates[i])
                });
            }
        }

        return new Gio.ThemedIcon({
            names: [
                "avatar-default",
                "user-info",
                "system-users-symbolic"
            ]
        });
    }

    // =========================================
    // PODPANEL Z SUWAKIEM
    // [ikona] [suwak] [procent] - styl jak podpanel
    // głośności (90% szerokości, to samo tło).
    // =========================================

    _buildSliderPanel(iconName, tooltipText, onIconClick, onValueChanged) {
        let item =
            this._createPlainItem();

        let panel = new St.BoxLayout({
            vertical: false,
            reactive: true,
            style:
                PANEL_GLASS_STYLE +
                ("padding: " + em(6) + " " + em(12) + ";") +
                ("spacing: " + em(8) + ";")
        });

        addStyle(panel, panelWidth(VOLUME_PANEL_WIDTH));

        let icon = new St.Icon({
            icon_name: iconName,
            icon_type: St.IconType.SYMBOLIC,
            style_class: "popup-menu-icon",
            y_align: Clutter.ActorAlign.CENTER
        });

        // Ikona jest przyciskiem: podpowiedź po najechaniu, kliknięcie
        // lewym przyciskiem myszy otwiera ustawienia.

        let iconButton = new St.Button({
            child: icon,
            reactive: true,
            can_focus: true
        });

        iconButton.connect("clicked", onIconClick);

        this._brightnessTooltip = new EdgeAwareTooltip(
            iconButton,
            tooltipText
        );

        this._tooltips.push(this._brightnessTooltip);

        let slider = new PopupMenu.PopupSliderMenuItem(0);

        slider.connect("value-changed", onValueChanged);

        slider.actor.set_style_class_name("");
        slider.actor.set_style("padding: 0;");
        slider.actor.set_x_expand(false);
        addStyle(slider.actor, "width: " + em(VOLUME_SLIDER_WIDTH) + ";");
        slider.actor.set_y_align(Clutter.ActorAlign.CENTER);

        let percent = new St.Label({
            text: "0%",
            y_align: Clutter.ActorAlign.CENTER,
            style: ("min-width: " + em(40) + "; text-align: right; color: ") + TEXT_COLOR + ";"
        });

        panel.add_actor(iconButton);
        panel.add_actor(slider.actor);
        panel.add_actor(percent);

        item.addActor(
            panel,
            { expand: false, align: St.Align.START }
        );

        this.menu.addMenuItem(item);

        return {
            item: item,
            icon: icon,
            slider: slider,
            percent: percent
        };
    }

    // =========================================
    // JASNOŚĆ EKRANU LAPTOPA
    // Tak jak w Zarządzaniu energią w ustawieniach systemowych
    // Cinnamona (cs_power.py, BrightnessSlider) i aplecie zasilania:
    //  - usługa D-Bus: sesja, org.cinnamon.SettingsDaemon.Power,
    //    /org/cinnamon/SettingsDaemon/Power,
    //    interfejs org.cinnamon.SettingsDaemon.Power.Screen,
    //  - odczyt: GetPercentage(), zapis: SetPercentage(u) z opóźnieniem
    //    300 ms (suwak nie wysyła każdej pośredniej wartości),
    //  - zakres suwaka 1-100%,
    //  - sygnały usługi odświeżają suwak (zmiany klawiszami jasności),
    //  - brak odpowiedzi GetPercentage (brak podświetlenia ekranu,
    //    np. komputer stacjonarny): suwak wyszarzony.
    // =========================================

    _setBrightnessAvailable(available) {
        this._brightnessAvailable = available;

        this._brightnessSlider.setSensitive(available);

        this._brightnessSlider.actor.set_opacity(
            available ? 255 : 90
        );

        this._brightnessPercent.set_opacity(
            available ? 255 : 90
        );

        if (!available)
            this._brightnessPercent.set_text("--");
    }

    _startBrightnessProxy() {
        try {
            Gio.DBusProxy.new_for_bus(
                Gio.BusType.SESSION,
                Gio.DBusProxyFlags.NONE,
                null,
                "org.cinnamon.SettingsDaemon.Power",
                "/org/cinnamon/SettingsDaemon/Power",
                "org.cinnamon.SettingsDaemon.Power.Screen",
                null,
                (source, result) => {
                    if (this._removed)
                        return;

                    try {
                        this._brightnessProxy =
                            Gio.DBusProxy.new_for_bus_finish(result);
                    } catch (e) {
                        global.logError(
                            "Brak usługi jasności ekranu: " + e.message
                        );

                        this._setBrightnessAvailable(false);

                        return;
                    }

                    // Zmiany jasności w systemie (np. klawisze jasności)

                    this._brightnessProxySignal =
                        this._brightnessProxy.connect(
                            "g-signal",
                            () => this._onBrightnessSignal()
                        );

                    this._refreshBrightness();
                }
            );
        } catch (e) {
            global.logError(
                "Nie można uruchomić odczytu jasności: " + e.message
            );
        }
    }

    _onBrightnessSignal() {
        // Podczas przesuwania suwaka własne zmiany nie odświeżają suwaka

        let sinceChange =
            (GLib.get_monotonic_time() - this._brightnessLastUserChange) /
            1000000;

        if (this._brightnessApplyId || sinceChange < 1)
            return;

        this._refreshBrightness();
    }

    _refreshBrightness() {
        if (this._removed)
            return;

        if (!this._brightnessProxy) {
            this._startBrightnessProxy();

            return;
        }

        this._brightnessProxy.call(
            "GetPercentage",
            null,
            Gio.DBusCallFlags.NONE,
            -1,
            null,
            (proxy, result) => {
                if (this._removed)
                    return;

                let percent = null;

                try {
                    percent = Number(
                        proxy.call_finish(result).deep_unpack()[0]
                    );
                } catch (e) {
                    // Brak wbudowanego ekranu z regulacją jasności

                    this._setBrightnessAvailable(false);

                    return;
                }

                if (isNaN(percent)) {
                    this._setBrightnessAvailable(false);

                    return;
                }

                this._brightness = Math.max(1, Math.min(100, percent));

                this._setBrightnessAvailable(true);

                this._updatingBrightness = true;

                this._brightnessSlider.setValue(
                    this._brightness / 100
                );

                this._brightnessPercent.set_text(
                    this._brightness + "%"
                );

                this._updatingBrightness = false;
            }
        );
    }

    // Zapis jasności z opóźnieniem 300 ms (jak w ustawieniach systemu)

    _setBrightness(value) {
        if (!this._brightnessAvailable || !this._brightnessProxy)
            return;

        this._brightnessLastUserChange = GLib.get_monotonic_time();

        if (this._brightnessApplyId)
            GLib.source_remove(this._brightnessApplyId);

        this._brightnessApplyId = GLib.timeout_add(
            GLib.PRIORITY_DEFAULT,
            300,
            () => {
                this._brightnessApplyId = 0;

                if (this._removed || !this._brightnessProxy)
                    return GLib.SOURCE_REMOVE;

                this._brightnessProxy.call(
                    "SetPercentage",
                    new GLib.Variant("(u)", [this._brightness]),
                    Gio.DBusCallFlags.NONE,
                    -1,
                    null,
                    (proxy, result) => {
                        try {
                            proxy.call_finish(result);
                        } catch (e) {
                            global.logError(
                                "Nie można zmienić jasności: " + e.message
                            );
                        }
                    }
                );

                return GLib.SOURCE_REMOVE;
            }
        );
    }

    // Ekran z ustawień systemowych Cinnamona

    _openDisplaySettings() {
        this._launch(
            ["cinnamon-settings", "display"],
            "Nie można otworzyć ustawień ekranu: "
        );
    }

    // =========================================
    // BUDOWANIE PODPANELU
    // [ikona] Napis [przełącznik]
    // =========================================

    _buildSubPanel(iconName, tooltipText, text, onSettings, onToggle, withDot) {
        // Panel pionowy: pierwszy wiersz (ikona, napis, przełącznik),
        // pod nim można dodawać kolejne wiersze.

        let panel = new St.BoxLayout({
            vertical: true,
            reactive: true,
            style:
                PANEL_GLASS_STYLE +
                ("padding: " + em(6) + " " + em(12) + ";") +
                ("spacing: " + em(4) + ";")
        });

        let row = new St.BoxLayout({
            vertical: false,
            style: ("spacing: " + em(6) + ";")
        });

        addStyle(panel, panelWidth(SUBPANEL_WIDTH));

        // Ikona dostępu do ustawień

        let icon = new St.Icon({
            icon_name: iconName,
            icon_type: St.IconType.SYMBOLIC,
            style_class: "popup-menu-icon"
        });

        // Opcjonalna mała czerwona kropka w prawym dolnym rogu ikony

        let iconChild = icon;
        let dot = null;

        if (withDot) {
            try {
                let holder = new St.Widget({
                    layout_manager: new Clutter.BinLayout()
                });

                dot = new St.Widget({
                    style:
                        "background-color: " + BLUETOOTH_DOT_COLOR + ";" +
                        "border-radius: " + em(BLUETOOTH_DOT_SIZE) + ";" +
                        "width: " + em(BLUETOOTH_DOT_SIZE) + ";" +
                        "height: " + em(BLUETOOTH_DOT_SIZE) + ";",
                    x_expand: true,
                    y_expand: true,
                    x_align: Clutter.ActorAlign.END,
                    y_align: Clutter.ActorAlign.END
                });

                dot.hide();

                holder.add_actor(icon);
                holder.add_actor(dot);

                iconChild = holder;
            } catch (e) {
                global.logError(
                    "Nie można utworzyć kropki przy ikonie: " +
                    e.message
                );

                dot = null;
                iconChild = icon;
            }
        }

        let iconButton = new St.Button({
            child: iconChild,
            reactive: true,
            can_focus: true,
            y_align: St.Align.MIDDLE
        });

        iconButton.connect("clicked", onSettings);

        // Podpowiedź po najechaniu na ikonę

        this._tooltips.push(
            new Tooltips.Tooltip(iconButton, tooltipText)
        );

        // Napis (kliknięcie włącza/wyłącza)

        let label = new St.Label({
            text: text,
            y_align: St.Align.MIDDLE,
            style: "color: " + TEXT_COLOR + ";"
        });

        let labelButton = new St.Button({
            child: label,
            reactive: true,
            can_focus: true,
            x_expand: true,
            x_align: St.Align.START,
            y_align: St.Align.MIDDLE
        });

        labelButton.connect("clicked", onToggle);

        // Przełącznik

        let toggle = new PopupMenu.Switch(true);

        let toggleButton = new St.Button({
            child: toggle.actor,
            reactive: true,
            can_focus: true,
            y_align: St.Align.MIDDLE
        });

        toggleButton.connect("clicked", onToggle);

        row.add_actor(iconButton);
        row.add_actor(labelButton);
        row.add_actor(toggleButton);

        panel.add_actor(row);

        return {
            panel: panel,
            icon: icon,
            toggle: toggle,
            dot: dot
        };
    }

    // =========================================
    // PODPANEL INFORMACYJNY
    // [ikona] Opis - bez przełącznika, tło
    // przyciemnione o 40%, szerokość 45%.
    // =========================================

    _buildInfoPanel(iconName, tooltipText, text, onClick) {
        // Panel pionowy: pierwszy wiersz to ikona z opisem,
        // kolejne wiersze można dodawać pod nim.

        let panel = new St.BoxLayout({
            vertical: true,
            reactive: true,
            style:
                PANEL_GLASS_STRONG_STYLE +
                ("padding: " + em(16) + " " + em(12) + ";") +
                ("spacing: " + em(14) + ";")
        });

        addStyle(panel, panelWidth(SUBPANEL_WIDTH));

        let firstRow = new St.BoxLayout({
            vertical: false,
            style: ("spacing: " + em(6) + ";")
        });

        let icon = new St.Icon({
            icon_name: iconName,
            icon_type: St.IconType.SYMBOLIC,
            style_class: "popup-menu-icon"
        });

        let iconButton = new St.Button({
            child: icon,
            reactive: true,
            can_focus: true,
            y_align: St.Align.MIDDLE
        });

        iconButton.connect("clicked", onClick);

        this._tooltips.push(
            new Tooltips.Tooltip(iconButton, tooltipText)
        );

        let label = new St.Label({
            text: text,
            y_align: St.Align.MIDDLE,
            style: "color: " + TEXT_COLOR + ";"
        });

        // Opis jest linkiem do tego samego miejsca co ikona

        let labelButton = new St.Button({
            child: label,
            reactive: true,
            can_focus: true,
            y_align: St.Align.MIDDLE
        });

        labelButton.connect("clicked", onClick);

        this._tooltips.push(
            new Tooltips.Tooltip(labelButton, tooltipText)
        );

        firstRow.add_actor(iconButton);
        firstRow.add_actor(labelButton);

        panel.add_actor(firstRow);

        return {
            panel: panel,
            icon: icon,
            label: label
        };
    }

    // =========================================
    // KWADRAT: NOCNE ŚWIATŁO + MOTYW JASNY/CIEMNY
    // Kwadrat z zaokrąglonymi rogami, bok = 45% szerokości
    // apletu, tło przyciemnione o 40%. Dwa wiersze:
    //  1. [ikona nocnego światła] Nocne światło
    //  2. [ikona motywu] Ciemny motyw / Jasny motyw [przełącznik]
    // =========================================

    _buildNightLightSquare() {
        // Prostokąt z zaokrąglonymi rogami; szerokość taka sama jak panelu
        // zasilania obok (połowa zawartości), wysokość dopasowana do wierszy.

        let square = new St.BoxLayout({
            vertical: true,
            reactive: true,
            x_align: Clutter.ActorAlign.START,
            y_align: Clutter.ActorAlign.START,
            style:
                PANEL_GLASS_STRONG_STYLE +
                ("padding: " + em(18) + " " + em(12) + ";") +
                ("spacing: " + em(18) + ";") +
                panelWidth(HALF_WIDTH)
        });

        // ---- Wiersz 1: nocne światło

        let row1 = new St.BoxLayout({
            vertical: false,
            style: ("spacing: " + em(6) + ";")
        });

        this._nightIcon = new St.Icon({
            icon_name: this._pickIcon(
                [
                    "night-light-symbolic",
                    "weather-clear-night-symbolic"
                ],
                "preferences-system-symbolic"
            ),
            icon_type: St.IconType.SYMBOLIC,
            style_class: "popup-menu-icon"
        });

        let nightButton = new St.Button({
            child: this._nightIcon,
            reactive: true,
            can_focus: true,
            y_align: St.Align.MIDDLE
        });

        nightButton.connect(
            "clicked",
            () => this._openNightLightSettings()
        );

        this._tooltips.push(
            new Tooltips.Tooltip(nightButton, _("Configuration"))
        );

        // Napis jest linkiem do tego samego miejsca co ikona
        // (Ustawienia systemowe -> Nocne światło)

        let nightLabelButton = new St.Button({
            child: new St.Label({
                text: _("Night light"),
                style: "color: " + TEXT_COLOR + ";"
            }),
            reactive: true,
            can_focus: true,
            y_align: St.Align.MIDDLE
        });

        nightLabelButton.connect(
            "clicked",
            () => this._openNightLightSettings()
        );

        this._tooltips.push(
            new Tooltips.Tooltip(nightLabelButton, _("Configuration"))
        );

        row1.add_actor(nightButton);
        row1.add_actor(nightLabelButton);

        // ---- Wiersz 2: [ikona] Jasny motyw / Ciemny motyw
        // Lewy przycisk myszy: przełączenie motywu (kod apletu Dark Mode).
        // Prawy przycisk myszy: okno z konfiguracją motywu.

        let row2 = new St.BoxLayout({
            vertical: false,
            style: ("spacing: " + em(6) + ";")
        });

        // Ikona w rozmiarze pozostałych ikon apletu

        this._themeIcon = new St.Icon({
            icon_name: "preferences-desktop-theme-symbolic",
            icon_type: St.IconType.SYMBOLIC,
            style_class: "popup-menu-icon",
            y_align: Clutter.ActorAlign.CENTER
        });

        // Napis po prawej stronie ikony

        this._themeLabel = new St.Label({
            text: _("Light theme"),
            y_align: Clutter.ActorAlign.CENTER,
            style: "color: " + TEXT_COLOR + ";"
        });

        let themeContent = new St.BoxLayout({
            vertical: false,
            style: ("spacing: " + em(6) + ";")
        });

        themeContent.add_actor(this._themeIcon);
        themeContent.add_actor(this._themeLabel);

        let themeButton = new St.Button({
            child: themeContent,
            reactive: true,
            can_focus: true,
            button_mask: St.ButtonMask.ONE | St.ButtonMask.THREE
        });

        themeButton.connect(
            "clicked",
            (actor, button) => {
                if (button === 3)
                    this._toggleThemeConfigBubble();
                else
                    this._toggleThemeMode();
            }
        );

        // (bez podpowiedzi po najechaniu na ikonę motywu)

        row2.add_actor(themeButton);

        // Okno popup "Configuration" (prawy przycisk myszy na ikonie lub
        // opisie motywu): otwiera się obok elementu w tym samym stylu co
        // podpowiedzi. Kliknięcie go lewym przyciskiem myszy otwiera
        // konfigurację motywu jasnego / ciemnego (strona bieżącego trybu:
        // 1 - jasny, 2 - ciemny).

        this._themeConfigPopup = new EdgeAwareListPopup(this, themeButton);

        square.add_actor(row1);
        square.add_actor(row2);

        return square;
    }

    // =========================================
    // PRZEŁĄCZANIE MOTYWU JASNY / CIEMNY
    // Kod z apletu Dark Mode (darkMode@linuxedo.com,
    // autor: Gobinath Loganathan, GPL-3.0), wbudowany
    // w ten aplet. Ustawienia: settings-schema.json.
    // =========================================

    _bindThemeSettings(metadata, instanceId) {
        try {
            this.settings = new Settings.AppletSettings(
                this,
                metadata.uuid,
                instanceId
            );

            let changed = () => this.on_settings_changed();

            this.settings.bindProperty(
                Settings.BindingDirection.BIDIRECTIONAL,
                "enable_dark_mode", "enable_dark_mode", changed, null
            );

            [
                "light_gtk_theme", "dark_gtk_theme",
                "light_win_border_theme", "dark_win_border_theme",
                "light_cinnamon_theme", "dark_cinnamon_theme",
                "light_icon_theme", "dark_icon_theme",
                "enable_light_background_switch",
                "enable_dark_background_switch",
                "light_background_dir", "dark_background_dir",
                "enable_auto_mode_switch"
            ].forEach((key) => {
                this.settings.bindProperty(
                    Settings.BindingDirection.IN,
                    key, key, changed, null
                );
            });

            this.settings.bind("light_mode_start", "_light_mode_start",
                (value) => {
                    // Wywoływane przy każdej zmianie ustawień, stąd porównanie

                    if (this.light_start_time.hour != value.h ||
                        this.light_start_time.minute != value.m) {
                        this.light_start_time =
                            new DarkModeTime(value.h, value.m);

                        this.allow_auto_mode_change();
                        this.change_mode_automatically();
                    }
                });

            this.settings.bind("dark_mode_start", "_dark_mode_start",
                (value) => {
                    if (this.dark_start_time.hour != value.h ||
                        this.dark_start_time.minute != value.m) {
                        this.dark_start_time =
                            new DarkModeTime(value.h, value.m);

                        this.allow_auto_mode_change();
                        this.change_mode_automatically();
                    }
                });

            this.settings.bindProperty(
                Settings.BindingDirection.BIDIRECTIONAL,
                "postpone_auto_mode_until", "postpone_auto_mode_until",
                null, null
            );

            // Godziny harmonogramu z zapisanych ustawień

            if (this._light_mode_start)
                this.light_start_time = new DarkModeTime(
                    this._light_mode_start.h,
                    this._light_mode_start.m
                );

            if (this._dark_mode_start)
                this.dark_start_time = new DarkModeTime(
                    this._dark_mode_start.h,
                    this._dark_mode_start.m
                );

            this._themeReady = true;
        } catch (e) {
            global.logError(
                "Nie można wczytać ustawień motywu " +
                "(brak settings-schema.json?): " + e.message
            );

            this.settings = null;
            this._themeReady = false;
        }
    }

    _initThemeMode() {
        if (!this._themeReady) {
            this._updateThemeUi();

            return;
        }

        // Jak w apletu Dark Mode: zastosowanie trybu przy starcie

        this.set_dark_mode(this.enable_dark_mode);

        this.refresh_themes();

        if (this.enable_auto_mode_switch)
            this.change_mode_automatically();

        // Ponowne sprawdzenie motywu po wznowieniu z uśpienia

        try {
            this._loginManager = Gio.DBusProxy.new_for_bus_sync(
                Gio.BusType.SYSTEM,
                Gio.DBusProxyFlags.NONE,
                null,
                "org.freedesktop.login1",
                "/org/freedesktop/login1",
                "org.freedesktop.login1.Manager",
                null
            );

            this._prepareForSleepId = this._loginManager.connect(
                "g-signal",
                (proxy, sender, signalName, params) => {
                    if (signalName === "PrepareForSleep") {
                        let sleeping =
                            params.get_child_value(0).get_boolean();

                        if (!sleeping) {
                            this.allow_auto_mode_change();
                            this.change_mode_automatically();
                        }
                    }
                }
            );
        } catch (e) {
            global.logError(
                "Nie można nasłuchiwać wznowienia z uśpienia: " +
                e.message
            );
        }
    }

    _cleanupThemeMode() {
        this._clearSource("dm_timer");

        if (this._loginManager && this._prepareForSleepId) {
            try {
                this._loginManager.disconnect(this._prepareForSleepId);
            } catch (e) {}

            this._prepareForSleepId = 0;
        }

        if (this.settings) {
            try {
                this.settings.finalize();
            } catch (e) {}
        }
    }

    on_settings_changed() {
        if (!this._themeReady || this._removed)
            return;

        let original_mode = this.is_current_mode_dark;
        let new_mode = this.enable_dark_mode;

        this.allow_auto_mode_change();

        if (this.enable_auto_mode_switch)
            this.change_mode_automatically();

        if (original_mode != new_mode)
            this.block_auto_mode_change();

        this.set_dark_mode(new_mode);
    }

    on_change_theme(dark_mode) {
        // Wyłączenie trybu automatycznego do najbliższego harmonogramu

        this.block_auto_mode_change();

        this.set_dark_mode(dark_mode);
    }

    set_dark_mode(dark_mode) {
        let prefer_scheme = "default";
        let win_border_theme = null;
        let gtk_theme = null;
        let cinnamon_theme = null;
        let icon_theme = null;

        // Zapamiętanie trybu do porównania w on_settings_changed
        this.is_current_mode_dark = dark_mode;

        // Ustawienie odzwierciedlające stan w interfejsie
        this.enable_dark_mode = dark_mode;

        if (dark_mode) {
            win_border_theme = this.dark_win_border_theme;
            gtk_theme = this.dark_gtk_theme;
            cinnamon_theme = this.dark_cinnamon_theme;
            icon_theme = this.dark_icon_theme;
            prefer_scheme = "prefer-dark";
        } else {
            win_border_theme = this.light_win_border_theme;
            gtk_theme = this.light_gtk_theme;
            cinnamon_theme = this.light_cinnamon_theme;
            icon_theme = this.light_icon_theme;
        }

        this._updateThemeUi();

        if (!this._themeReady)
            return;

        this.set_gsettings(
            "org.x.apps.portal", "color-scheme", prefer_scheme
        );

        if (this.is_valid_theme_name(win_border_theme))
            this.set_gsettings(
                "org.cinnamon.desktop.wm.preferences",
                "theme", win_border_theme
            );

        if (this.is_valid_theme_name(gtk_theme))
            this.set_gsettings(
                "org.cinnamon.desktop.interface",
                "gtk-theme", gtk_theme
            );

        if (this.is_valid_theme_name(cinnamon_theme))
            this.set_gsettings(
                "org.cinnamon.theme", "name", cinnamon_theme
            );

        if (this.is_valid_theme_name(icon_theme))
            this.set_gsettings(
                "org.cinnamon.desktop.interface",
                "icon-theme", icon_theme
            );

        // Tapeta na końcu

        if (dark_mode && this.enable_dark_background_switch)
            this.set_random_dark_wallpaper();
        else if (!dark_mode && this.enable_light_background_switch)
            this.set_random_light_wallpaper();
    }

    is_valid_theme_name(theme) {
        return theme != "" && theme != null && theme != "none";
    }

    // Ustawianie wartości w GSettings, tylko gdy schemat istnieje
    // (utworzenie Gio.Settings dla brakującego schematu przerywa proces).

    set_gsettings(schema, key, value) {
        try {
            let source = Gio.SettingsSchemaSource.get_default();

            if (!source.lookup(schema, true))
                return;

            let gSetting = new Gio.Settings({ schema: schema });

            gSetting.set_string(key, value);
        } catch (error) {
            global.logError(error);
        }
    }

    // --- Listy motywów w ustawieniach ---

    refresh_themes() {
        this.gtk_themes = {};
        this.icons = {};
        this.cinnamon_themes = {};
        this.window_border_themes = {};

        let local_themes_dir = Gio.File.new_for_path(LOCAL_THEMES_DIR);
        let system_themes_dir = Gio.File.new_for_path(SYSTEM_THEMES_DIR);
        let local_icons_dir = Gio.File.new_for_path(LOCAL_ICONS_DIR);
        let system_icons_dir = Gio.File.new_for_path(SYSTEM_ICONS_DIR);

        if (local_themes_dir.query_exists(null))
            FileUtils.listDirAsync(
                local_themes_dir,
                (entries) => this.collect_themes(LOCAL_THEMES_DIR, entries)
            );

        FileUtils.listDirAsync(
            system_themes_dir,
            (entries) => this.collect_themes(SYSTEM_THEMES_DIR, entries)
        );

        if (local_icons_dir.query_exists(null))
            FileUtils.listDirAsync(
                local_icons_dir,
                (entries) => this.collect_icons(LOCAL_ICONS_DIR, entries)
            );

        FileUtils.listDirAsync(
            system_icons_dir,
            (entries) => this.collect_icons(SYSTEM_ICONS_DIR, entries)
        );
    }

    collect_themes(parent, dir_entry) {
        if (this._removed || !this.settings)
            return;

        let gtk_theme_names = [];
        let cinnamon_theme_names = [];
        let win_border_theme_names = [];

        for (let i in dir_entry) {
            let theme_name = dir_entry[i].get_name();
            let theme_path = parent + "/" + theme_name;

            if (this.is_dir(theme_path)) {
                if (this.is_gtk_theme(theme_path))
                    gtk_theme_names.push(theme_name);

                if (this.is_cinnamon_theme(theme_path))
                    cinnamon_theme_names.push(theme_name);

                if (this.is_win_border_theme(theme_path))
                    win_border_theme_names.push(theme_name);
            }
        }

        this.add_to_map(gtk_theme_names, this.gtk_themes);
        this.add_to_map(cinnamon_theme_names, this.cinnamon_themes);
        this.add_to_map(win_border_theme_names, this.window_border_themes);

        this.settings.setOptions("light_win_border_theme",
            Object.assign({}, this.window_border_themes));
        this.settings.setOptions("dark_win_border_theme",
            Object.assign({}, this.window_border_themes));

        this.settings.setOptions("light_gtk_theme",
            Object.assign({}, this.gtk_themes));
        this.settings.setOptions("dark_gtk_theme",
            Object.assign({}, this.gtk_themes));

        this.settings.setOptions("light_cinnamon_theme",
            Object.assign({}, this.cinnamon_themes));
        this.settings.setOptions("dark_cinnamon_theme",
            Object.assign({}, this.cinnamon_themes));
    }

    collect_icons(parent, dir_entry) {
        if (this._removed || !this.settings)
            return;

        let icon_names = [];

        for (let i in dir_entry) {
            let icon_name = dir_entry[i].get_name();
            let icon_path = parent + "/" + icon_name;

            if (this.is_dir(icon_path))
                icon_names.push(icon_name);
        }

        this.add_to_map(icon_names, this.icons);

        this.settings.setOptions("light_icon_theme",
            Object.assign({}, this.icons));
        this.settings.setOptions("dark_icon_theme",
            Object.assign({}, this.icons));
    }

    // --- Tapeta ---

    set_random_light_wallpaper() {
        this._random_wallpaper(this.light_background_dir);
    }

    set_random_dark_wallpaper() {
        this._random_wallpaper(this.dark_background_dir);
    }

    _random_wallpaper(directory) {
        if (directory == null || directory == "")
            return;

        let absolute_path =
            decodeURIComponent(directory.replace("file://", ""));

        if (absolute_path == "")
            return;

        FileUtils.listDirAsync(
            Gio.File.new_for_path(absolute_path),
            (files) => this.set_random_wallpaper(directory, files)
        );
    }

    set_random_wallpaper(parent, files) {
        let pictures = [];

        for (let i in files) {
            let file = files[i].get_name();
            let file_name = file.toLowerCase();

            if (file_name.endsWith(".jpg") ||
                file_name.endsWith(".jpeg") ||
                file_name.endsWith(".png"))
                pictures.push(file);
        }

        if (pictures.length > 0) {
            let random_picture =
                pictures[Math.floor(Math.random() * pictures.length)];

            if (parent.length > 1 && !parent.endsWith("/"))
                parent = parent + "/";

            let wallpaper = parent + random_picture;

            Util.spawnCommandLine(
                'gsettings set org.cinnamon.desktop.background ' +
                'picture-uri "' + wallpaper + '"'
            );
        }
    }

    add_to_map(list, map) {
        list.sort().forEach((name) => {
            map[name] = name;
        });

        return map;
    }

    is_gtk_theme(dir) {
        return this.file_exists(dir + "/index.theme");
    }

    is_cinnamon_theme(dir) {
        return this.file_exists(dir + "/cinnamon");
    }

    is_win_border_theme(dir) {
        return this.file_exists(dir + "/metacity-1");
    }

    file_exists(path) {
        return GLib.file_test(path, GLib.FileTest.EXISTS);
    }

    is_dir(path) {
        return GLib.file_test(path, GLib.FileTest.IS_DIR);
    }

    // --- Tryb automatyczny (harmonogram jasny/ciemny) ---

    now() {
        let today = new Date();

        return new DarkModeTime(today.getHours(), today.getMinutes());
    }

    is_auto_mode_change_allowed() {
        let now_epoch = new Date().valueOf();

        return this.postpone_auto_mode_until == null ||
            this.postpone_auto_mode_until <= now_epoch;
    }

    change_mode_automatically() {
        this._clearSource("dm_timer");

        if (!this._themeReady || this._removed ||
            !this.enable_auto_mode_switch)
            return;

        let now = this.now();
        let is_dark_mode = true;

        if (this.dark_start_time.is_after(this.light_start_time)) {
            // Najpierw tryb jasny
            is_dark_mode = !(
                now.is_equal_or_after(this.light_start_time) &&
                this.dark_start_time.is_after(now)
            );
        } else {
            // Najpierw tryb ciemny
            is_dark_mode = (
                now.is_equal_or_after(this.dark_start_time) &&
                this.light_start_time.is_after(now)
            );
        }

        if (is_dark_mode)
            this.next_schedule = this.light_start_time.get_next_schedule();
        else
            this.next_schedule = this.dark_start_time.get_next_schedule();

        if (this.is_auto_mode_change_allowed()) {
            // Bez zmiany, gdy tryb automatyczny wstrzymano do
            // następnego harmonogramu
            this.allow_auto_mode_change();
            this.set_dark_mode(is_dark_mode);
        }

        this.dm_timer = GLib.timeout_add_seconds(
            GLib.PRIORITY_DEFAULT,
            Math.max(1, this.next_schedule),
            () => {
                this.dm_timer = 0;

                this.change_mode_automatically();

                return GLib.SOURCE_REMOVE;
            }
        );
    }

    block_auto_mode_change() {
        if (this.enable_auto_mode_switch) {
            let now = this.now();
            let next_schedule_epoch = 0;

            if (this.dark_start_time.is_after(this.light_start_time)) {
                // Najpierw tryb jasny
                if (this.light_start_time.is_after(now))
                    next_schedule_epoch =
                        this.light_start_time.get_next_schedule();
                else if (this.dark_start_time.is_after(now))
                    next_schedule_epoch =
                        this.dark_start_time.get_next_schedule();
                else
                    next_schedule_epoch =
                        this.light_start_time.get_next_schedule();
            } else {
                // Najpierw tryb ciemny
                if (this.dark_start_time.is_after(now))
                    next_schedule_epoch =
                        this.dark_start_time.get_next_schedule();
                else if (this.light_start_time.is_after(now))
                    next_schedule_epoch =
                        this.light_start_time.get_next_schedule();
                else
                    next_schedule_epoch =
                        this.dark_start_time.get_next_schedule();
            }

            let postponed_time = new Date();

            postponed_time.setSeconds(
                postponed_time.getSeconds() + next_schedule_epoch - 60
            );

            this.postpone_auto_mode_until = postponed_time.valueOf();
        } else {
            this.postpone_auto_mode_until = null;
        }
    }

    allow_auto_mode_change() {
        this.postpone_auto_mode_until = -1;
    }

    // =========================================
    // IKONA MOTYWU W KWADRACIE (słońce / księżyc z apletu Dark Mode)
    // =========================================

    _themeIconPath(dark) {
        return this._metadata.path + "/icons/" +
            (dark ? "moon" : "sun") + "-symbolic.svg";
    }

    _updateThemeUi() {
        if (!this._themeIcon)
            return;

        let dark = this.enable_dark_mode === true;
        let path = this._themeIconPath(dark);

        try {
            if (GLib.file_test(path, GLib.FileTest.EXISTS)) {
                this._themeIcon.set_gicon(
                    new Gio.FileIcon({
                        file: Gio.File.new_for_path(path)
                    })
                );
            } else {
                this._themeIcon.set_icon_name(
                    this._pickIcon(
                        dark ?
                            ["weather-clear-night-symbolic"] :
                            ["weather-clear-symbolic"],
                        "preferences-desktop-theme-symbolic"
                    )
                );
            }
        } catch (e) {}

        this._themeIcon.set_opacity(this._themeReady ? 255 : 90);

        if (this._themeLabel)
            this._themeLabel.set_text(
                dark ? _("Dark theme") : _("Light theme")
            );

        // Jasny motyw: czarna czcionka we wszystkich napisach

        this._applyTextColor();
    }

    _toggleThemeMode() {
        if (!this._themeReady || this._removed)
            return;

        this.on_change_theme(!this.enable_dark_mode);
    }

    // Kolor czcionki wszystkich napisów zależy od wybranego trybu
    // (jasny / ciemny) i jest pobierany z motywu pulpitu ustawionego
    // dla tego trybu w konfiguracji ("Motyw jasny" / "Motyw ciemny" ->
    // "Motyw pulpitu"): z arkusza stylów cinnamon.css tego motywu
    // (kolor elementów menu). Czerwone temperatury i inne kolory
    // pozostają bez zmian.

    _escapeRegExp(text) {
        return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    }

    _readTextFile(path) {
        try {
            let result = GLib.file_get_contents(path);

            if (!result[0])
                return null;

            return ByteArray.toString(result[1]);
        } catch (e) {
            return null;
        }
    }

    // Treść arkusza cinnamon.css motywu pulpitu (z jednym poziomem @import)

    _cinnamonThemeCss(themeName) {
        let dirs = [
            LOCAL_THEMES_DIR + "/" + themeName + "/cinnamon",
            SYSTEM_THEMES_DIR + "/" + themeName + "/cinnamon"
        ];

        for (let i = 0; i < dirs.length; i++) {
            let css = this._readTextFile(dirs[i] + "/cinnamon.css");

            if (css === null)
                continue;

            css = css.replace(/\/\*[\s\S]*?\*\//g, "");

            css = css.replace(
                /@import\s+url\(\s*["']?([^"')]+)["']?\s*\)\s*;?/g,
                (match, file) => {
                    let imported = this._readTextFile(dirs[i] + "/" + file);

                    return imported === null ? "" :
                        imported.replace(/\/\*[\s\S]*?\*\//g, "");
                }
            );

            return css;
        }

        return null;
    }

    // Kolor tekstu menu z arkusza stylów: kolejno selektory
    // .popup-menu-item, .popup-menu-content, .popup-menu, .menu

    _colorFromCss(css) {
        let wanted = [
            ".popup-menu-item",
            ".popup-menu-content",
            ".popup-menu",
            ".menu"
        ];

        let blocks = {};

        let blockPattern = /([^{}]+)\{([^{}]*)\}/g;

        let match;

        while ((match = blockPattern.exec(css)) !== null) {
            let selectors = match[1].split(",").map((x) => x.trim());

            let colorMatch =
                match[2].match(/(?:^|[;\s])color\s*:\s*([^;!}]+)/);

            if (!colorMatch)
                continue;

            let value = colorMatch[1].trim();

            if (!/^(#[0-9a-fA-F]{3,8}|rgba?\([^)]*\)|[a-zA-Z]+)$/
                    .test(value) ||
                /^(inherit|transparent|initial)$/i.test(value))
                continue;

            selectors.forEach((selector) => {
                if (wanted.indexOf(selector) !== -1 && !blocks[selector])
                    blocks[selector] = value;
            });
        }

        for (let i = 0; i < wanted.length; i++) {
            if (blocks[wanted[i]])
                return blocks[wanted[i]];
        }

        return null;
    }

    // Nazwa motywu pulpitu dla wybranego trybu (z konfiguracji apletu),
    // a gdy nie ustawiono - aktualnie używany motyw pulpitu

    _desktopThemeNameForMode() {
        let name = this._themeReady ?
            (this.enable_dark_mode ?
                this.dark_cinnamon_theme :
                this.light_cinnamon_theme) :
            null;

        if (this.is_valid_theme_name(name))
            return name;

        try {
            let source = Gio.SettingsSchemaSource.get_default();

            if (source.lookup("org.cinnamon.theme", true))
                return new Gio.Settings({
                    schema_id: "org.cinnamon.theme"
                }).get_string("name");
        } catch (e) {}

        return null;
    }

    _themeTextColor() {
        let dark = !(this._themeReady && this.enable_dark_mode === false);

        let fallback = dark ? "#ffffff" : "#000000";

        let name = this._desktopThemeNameForMode();

        if (!name)
            return fallback;

        if (this._cssColorCache[name] === undefined) {
            let css = this._cinnamonThemeCss(name);

            this._cssColorCache[name] =
                css === null ? null : this._colorFromCss(css);
        }

        return this._cssColorCache[name] || fallback;
    }

    _applyTextColor() {
        if (!this.menu || !this.menu.box)
            return;

        let color = this._themeTextColor();

        let from = this._appliedTextColor || TEXT_COLOR;

        if (color === from)
            return;

        let pattern = new RegExp(
            "(^|;)(\\s*)color:\\s*" +
            this._escapeRegExp(from) + "\\s*;"
        );

        let walk = (actor) => {
            try {
                let style = actor.get_style();

                if (style && pattern.test(style))
                    actor.set_style(
                        style.replace(pattern, "$1$2color: " + color + ";")
                    );
            } catch (e) {}

            try {
                actor.get_children().forEach(walk);
            } catch (e) {}
        };

        walk(this.menu.box);

        this._appliedTextColor = color;
    }

    // Okno popup "Configuration" pod prawym przyciskiem myszy

    _toggleThemeConfigBubble() {
        let popup = this._themeConfigPopup;

        if (!popup)
            return;

        if (popup.visible) {
            popup.hide();

            return;
        }

        popup.show([{
            label: _("Configuration"),
            active: false,
            onSelect: () => this._openThemeConfig(this.enable_dark_mode ? 2 : 1)
        }]);
    }

    _hideThemeConfigBubble() {
        if (this._themeConfigPopup)
            this._themeConfigPopup.hide();
    }

    // Okno z konfiguracją motywu (ustawienia tego apletu) na wskazanej
    // stronie:
    // 0 - ogólne, 1 - motyw jasny, 2 - motyw ciemny

    _openThemeConfig(tab) {
        this._launch(
            ["xlet-settings", "applet", this._metadata.uuid, "-i", String(this._instanceId), "-t", String(tab)],
            "Nie można otworzyć konfiguracji motywu: "
        );
    }

    // =========================================
    // TEMPERATURY CPU / GPU
    // Źródło: czujniki systemu (jądro Linux, /sys/class/hwmon),
    // te same, z których korzysta program "sensors" (lm-sensors).
    // CPU: średnia z rdzeni (coretemp) lub z czujników k10temp.
    // GPU: czujnik amdgpu/nouveau/radeon, a dla kart NVIDIA
    // polecenie nvidia-smi.
    // =========================================

    // Wiersz: Napis temperatura  Napis2 temperatura2 (obie czerwone)

    _buildTemperatureRow(name, name2) {
        let row = new St.BoxLayout({
            vertical: false,
            style: ("spacing: " + em(8) + ";")
        });

        let makeLabel = (text, color, extra) => new St.Label({
            text: text,
            y_align: Clutter.ActorAlign.CENTER,
            style: "color: " + color + ";" + (extra || "")
        });

        let value = makeLabel("--", TEMP_COLOR);
        let value2 = makeLabel("--", TEMP_COLOR);

        row.add_actor(makeLabel(name, TEXT_COLOR));
        row.add_actor(value);
        row.add_actor(makeLabel(name2, TEXT_COLOR, ("margin-left: " + em(10) + ";")));
        row.add_actor(value2);

        return {
            row: row,
            value: value,
            value2: value2
        };
    }

    _readSysfsText(path) {
        let text = this._readTextFile(path);

        return text === null ? null : text.trim();
    }

    _hwmonDevices() {
        // Lista czujników jest odczytywana raz (przy otwarciu menu),
        // a w kolejnych odświeżeniach czytane są tylko same temperatury.

        if (this._hwmonCache)
            return this._hwmonCache;

        let devices = [];

        try {
            let dir = Gio.File.new_for_path("/sys/class/hwmon");

            let children = dir.enumerate_children(
                "standard::name",
                Gio.FileQueryInfoFlags.NONE,
                null
            );

            let info;

            for (let guard = 0; guard < 512 &&
            (info = children.next_file(null)) !== null; guard++) {
                let base = "/sys/class/hwmon/" + info.get_name();

                let inputs = [];

                for (let i = 1; i <= 16; i++) {
                    let file = base + "/temp" + i + "_input";

                    if (!GLib.file_test(file, GLib.FileTest.EXISTS))
                        continue;

                    inputs.push({
                        file: file,
                        label: this._readSysfsText(
                            base + "/temp" + i + "_label"
                        ) || ""
                    });
                }

                devices.push({
                    path: base,
                    name: this._readSysfsText(base + "/name") || "",
                    inputs: inputs
                });
            }

            children.close(null);
        } catch (e) {}

        this._hwmonCache = devices;

        return devices;
    }

    // Odczyty temperatury urządzenia (w stopniach Celsjusza)

    _hwmonTemperatures(base) {
        let device = this._hwmonDevices().find((d) => d.path === base);

        let temps = [];

        (device ? device.inputs : []).forEach((input) => {
            let raw = this._readSysfsText(input.file);

            if (raw === null)
                return;

            let value = parseInt(raw) / 1000;

            if (isNaN(value) || value <= 0 || value > 150)
                return;

            temps.push({
                label: input.label,
                value: value
            });
        });

        return temps;
    }

    _cpuTemperature() {
        let cpuNames = [
            "coretemp", "k10temp", "zenpower", "cpu_thermal"
        ];

        let values = [];

        this._hwmonDevices().forEach((device) => {
            if (cpuNames.indexOf(device.name) === -1)
                return;

            let temps = this._hwmonTemperatures(device.path);

            // Intel: średnia z rdzeni (bez pakietu); AMD: wszystkie czujniki

            let cores = temps.filter((t) => /^core/i.test(t.label));

            (cores.length > 0 ? cores : temps).forEach((t) => {
                values.push(t.value);
            });
        });

        // Zapas: strefy termiczne jądra

        if (values.length === 0) {
            for (let i = 0; i < 16; i++) {
                let zone = "/sys/class/thermal/thermal_zone" + i;

                let type = this._readSysfsText(zone + "/type");

                if (type !== "x86_pkg_temp" && type !== "cpu-thermal")
                    continue;

                let raw = parseInt(this._readSysfsText(zone + "/temp"));

                if (!isNaN(raw))
                    values.push(raw / 1000);
            }
        }

        if (values.length === 0)
            return null;

        return values.reduce((a, b) => a + b, 0) / values.length;
    }

    // Czujniki kart graficznych w /sys/class/hwmon (AMD: amdgpu/radeon,
    // NVIDIA: nouveau/nvidia, Intel Arc: i915/xe). Zwraca listę
    // temperatur - po jednej na kartę.

    _gpuHwmonTemperatures() {
        let gpuNames = [
            "amdgpu", "radeon", "nouveau", "nvidia", "i915", "xe"
        ];

        let values = [];

        this._hwmonDevices().forEach((device) => {
            if (gpuNames.indexOf(device.name) === -1)
                return;

            let temps = this._hwmonTemperatures(device.path);

            if (temps.length === 0)
                return;

            // Preferowany czujnik: "edge" (AMD), "GPU"/"core", pakiet,
            // w przeciwnym razie pierwszy

            let preferred =
                temps.find((t) => /edge/i.test(t.label)) ||
                temps.find((t) => /^(gpu|core)/i.test(t.label)) ||
                temps.find((t) => /pkg|package/i.test(t.label)) ||
                temps[0];

            values.push(preferred.value);
        });

        return values;
    }

    // Karty graficzne na magistrali PCI danego producenta
    // (0x10de - NVIDIA, 0x8086 - Intel) wraz ze stanem zasilania.

    _pciDisplayDevices(vendor) {
        let result = [];

        try {
            let dir = Gio.File.new_for_path("/sys/bus/pci/devices");

            let children = dir.enumerate_children(
                "standard::name",
                Gio.FileQueryInfoFlags.NONE,
                null
            );

            let info;

            for (let guard = 0; guard < 512 &&
            (info = children.next_file(null)) !== null; guard++) {
                let base = "/sys/bus/pci/devices/" + info.get_name();

                if (this._readSysfsText(base + "/vendor") !== vendor)
                    continue;

                let cls = this._readSysfsText(base + "/class") || "";

                // Klasa 0x03xxxx: kontroler grafiki (VGA / 3D)

                if (cls.indexOf("0x03") !== 0)
                    continue;

                result.push({
                    path: base,
                    runtime: this._readSysfsText(
                        base + "/power/runtime_status"
                    )
                });
            }

            children.close(null);
        } catch (e) {}

        return result;
    }

    // NVIDIA: czy jest karta i czy nie jest uśpiona. Zapytanie
    // nvidia-smi budzi uśpioną kartę (laptopy hybrydowe), więc w takim
    // przypadku go nie wysyłamy.

    _nvidiaActive() {
        if (!this._nvidiaPaths)
            this._nvidiaPaths = this._pciDisplayDevices("0x10de")
                .map((d) => d.path);

        return this._nvidiaPaths.some(
            (base) => this._readSysfsText(
                base + "/power/runtime_status"
            ) !== "suspended"
        );
    }

    _queryNvidia(callback) {
        let result = { gpu: [], mem: [] };

        if (!this._nvidiaActive() ||
            GLib.get_monotonic_time() < this._nvidiaRetryAt) {
            callback(result);

            return;
        }

        this._runCommand(
            [
                "nvidia-smi",
                "--query-gpu=temperature.gpu,temperature.memory",
                "--format=csv,noheader,nounits"
            ],
            (success, stdout) => {
                if (!success) {
                    // Brak sterownika lub polecenia: ponowna próba za minutę

                    this._nvidiaRetryAt =
                        GLib.get_monotonic_time() + 60 * 1000000;

                    callback(result);

                    return;
                }

                stdout.split("\n").forEach((line) => {
                    let parts = line.split(",");

                    let gpu = parseInt(parts[0]);

                    if (!isNaN(gpu))
                        result.gpu.push(gpu);

                    // Temperatura pamięci jest dostępna tylko w części kart

                    let mem = parseInt(parts[1]);

                    if (!isNaN(mem))
                        result.mem.push(mem);
                });

                callback(result);
            }
        );
    }

    // Intel (grafika zintegrowana): nie ma osobnego czujnika, układ
    // graficzny znajduje się w obudowie procesora - używana jest
    // temperatura pakietu CPU (coretemp "Package id").

    _intelIntegratedGpuTemperature() {
        if (this._intelGpuPresent === null)
            this._intelGpuPresent = this._hasIntelGpu();

        if (!this._intelGpuPresent)
            return null;

        let temps = [];

        this._hwmonDevices().forEach((device) => {
            if (device.name !== "coretemp")
                return;

            this._hwmonTemperatures(device.path).forEach((t) => {
                temps.push(t);
            });
        });

        let pkg = temps.find((t) => /package/i.test(t.label));

        return pkg ? pkg.value : this._cpuTemperature();
    }

    // Czy w komputerze jest karta graficzna Intel (producent 0x8086)

    _hasIntelGpu() {
        let present = false;

        try {
            let dir = Gio.File.new_for_path("/sys/class/drm");

            let children = dir.enumerate_children(
                "standard::name",
                Gio.FileQueryInfoFlags.NONE,
                null
            );

            let info;

            for (let guard = 0; guard < 512 &&
            (info = children.next_file(null)) !== null; guard++) {
                let name = info.get_name();

                if (!/^card\d+$/.test(name))
                    continue;

                let vendor = this._readSysfsText(
                    "/sys/class/drm/" + name + "/device/vendor"
                );

                if (vendor === "0x8086")
                    present = true;
            }

            children.close(null);
        } catch (e) {}

        return present;
    }

    // MEM: czujnik "mem" z listy czujników systemu (w "sensors" np.
    // "mem: +46.0°C" karty AMD) - temperatura pamięci karty graficznej.
    // Zapas: czujniki SPD modułów pamięci DDR (spd5118, jc42).

    // MEM: temperatura pamięci.
    // 1. Moduły RAM: czujniki temperatury w układzie SPD modułu, zgodne
    //    ze standardem JEDEC, więc działają dla różnych producentów.
    //    DDR5 (także SO-DIMM): sterownik spd5118; DDR4: sterownik jc42
    //    (m.in. układy Microchip MCP98xx, NXP SE97/SE98, ST STTS, IDT TS300x,
    //    ON CAT34TS, Atmel/Adesto AT30TS00). Wynik: najgorętszy moduł.
    // 2. LPDDR5 (pamięć wlutowana w laptopach): nie ma układu SPD, więc
    //    używane są czujniki udostępnione przez platformę: czujniki hwmon
    //    z nazwą lub opisem DDR/LPDDR/DRAM oraz strefy termiczne jądra
    //    (/sys/class/thermal) o takich typach.
    // 3. Czujnik "mem" karty graficznej (np. amdgpu).
    // 4. Karty NVIDIA: temperatura pamięci z nvidia-smi (osobno).

    _memTemperature() {
        let devices = this._hwmonDevices();

        let dimmNames = new RegExp(
            "^(spd5118|jc42|ts30\\d\\d.*|tse2\\d+.*|stts\\d+.*|" +
            "mcp9[0-9]{3}.*|at30ts\\d+.*|adt7408|se9[78]|" +
            "cat34ts\\d+.*|max6604|mcp9824\\d)$",
            "i"
        );

        let memoryWords = /dimm|ddr|lpddr|dram|sodimm/i;

        // 1. Moduły DDR4 / DDR5 (SPD)

        let dimmValues = [];

        devices.forEach((device) => {
            if (!dimmNames.test(device.name) &&
                !memoryWords.test(device.name))
                return;

            this._hwmonTemperatures(device.path).forEach((t) => {
                dimmValues.push(t.value);
            });
        });

        if (dimmValues.length > 0)
            return Math.max.apply(null, dimmValues);

        // 2. LPDDR5 / pamięć wlutowana: opisy czujników i strefy termiczne

        let platformValues = [];

        devices.forEach((device) => {
            this._hwmonTemperatures(device.path).forEach((t) => {
                if (memoryWords.test(t.label))
                    platformValues.push(t.value);
            });
        });

        for (let i = 0; i < 32; i++) {
            let zone = "/sys/class/thermal/thermal_zone" + i;

            let type = this._readSysfsText(zone + "/type");

            if (type === null)
                continue;

            if (!memoryWords.test(type) && !/^mem(ory)?($|[-_])/i.test(type))
                continue;

            let raw = parseInt(this._readSysfsText(zone + "/temp"));

            if (!isNaN(raw) && raw > 0)
                platformValues.push(raw / 1000);
        }

        if (platformValues.length > 0)
            return Math.max.apply(null, platformValues);

        // 3. Czujnik o nazwie "mem" (np. pamięć karty graficznej)

        for (let i = 0; i < devices.length; i++) {
            let mem = this._hwmonTemperatures(devices[i].path).find(
                (t) => /^mem/i.test(t.label)
            );

            if (mem)
                return mem.value;
        }

        return null;
    }

    // Dysk NVMe: czujnik "Composite" pierwszego dysku nvme

    _nvmeTemperature() {
        let devices = this._hwmonDevices().filter(
            (d) => d.name === "nvme"
        );

        for (let i = 0; i < devices.length; i++) {
            let temps = this._hwmonTemperatures(devices[i].path);

            if (temps.length === 0)
                continue;

            let composite = temps.find((t) => /composite/i.test(t.label));

            return (composite || temps[0]).value;
        }

        return null;
    }

    _formatTemperature(value) {
        return Math.round(value) + "°C";
    }

    _updateTemperatures() {
        if (this._removed || !this._cpuTemp || !this._gpuTemp ||
            !this._memTemp || !this._nvmeTemp)
            return;

        let cpu = this._cpuTemperature();

        this._cpuTemp.set_text(
            cpu === null ? "--" : this._formatTemperature(cpu)
        );

        let nvme = this._nvmeTemperature();

        this._nvmeTemp.set_text(
            nvme === null ? "--" : this._formatTemperature(nvme)
        );

        let mem = this._memTemperature();

        this._memTemp.set_text(
            mem === null ? "--" : this._formatTemperature(mem)
        );

        // GPU: AMD, NVIDIA (nouveau lub nvidia-smi), Intel (Arc oraz
        // zintegrowana). Przy kilku kartach (laptop hybrydowy)
        // pokazywana jest najcieplejsza.

        let values = this._gpuHwmonTemperatures();

        this._queryNvidia((nvidia) => {
            if (this._removed)
                return;

            nvidia.gpu.forEach((v) => values.push(v));

            if (values.length === 0) {
                let intel = this._intelIntegratedGpuTemperature();

                if (intel !== null)
                    values.push(intel);
            }

            this._gpuTemp.set_text(
                values.length === 0 ?
                    "--" :
                    this._formatTemperature(Math.max.apply(null, values))
            );

            // MEM: temperatura pamięci karty NVIDIA, gdy nic innego nie ma

            if (mem === null && nvidia.mem.length > 0)
                this._memTemp.set_text(
                    this._formatTemperature(
                        Math.max.apply(null, nvidia.mem)
                    )
                );
        });
    }

    _startTemperatureUpdates() {
        // Czujniki i karty są wykrywane od nowa przy każdym otwarciu menu

        this._hwmonCache = null;
        this._nvidiaPaths = null;
        this._intelGpuPresent = null;

        this._updateTemperatures();
        this._updateNetworkInfo();

        if (this._tempTimerId)
            return;

        // Odświeżanie co 3 s, tylko gdy menu jest otwarte

        this._tempTimerId = GLib.timeout_add_seconds(
            GLib.PRIORITY_DEFAULT,
            3,
            () => {
                if (this._removed) {
                    this._tempTimerId = 0;

                    return GLib.SOURCE_REMOVE;
                }

                this._updateTemperatures();
                this._updateNetworkInfo();

                return GLib.SOURCE_CONTINUE;
            }
        );
    }

    _stopTemperatureUpdates() {
        this._clearSource("_tempTimerId");
    }

    // =========================================
    // BATERIA
    // Źródło: UPower (D-Bus), urządzenie DisplayDevice - to samo,
    // z którego korzysta aplet zasilania Cinnamona. Pokazuje
    // ikonę zależną od poziomu naładowania i stanu (ładowanie),
    // procent oraz w podpowiedzi szacowany czas ładowania do 100%.
    // Bez baterii: pełna bateria i napis "Power ON".
    // =========================================

    _buildBatteryWidget() {
        this._batteryIcon = new St.Icon({
            icon_name: "battery-level-100-charged-symbolic",
            icon_type: St.IconType.SYMBOLIC,
            style_class: "popup-menu-icon",
            y_align: Clutter.ActorAlign.CENTER
        });

        this._batteryLabel = new St.Label({
            text: "Power ON",
            y_align: Clutter.ActorAlign.CENTER,
            style: "color: " + TEXT_COLOR + ";"
        });

        let box = new St.BoxLayout({
            vertical: false,
            reactive: true,
            track_hover: true,
            y_align: Clutter.ActorAlign.CENTER,
            style: ("spacing: " + em(6) + "; margin-left: " + em(18) + ";")
        });

        box.add_actor(this._batteryIcon);
        box.add_actor(this._batteryLabel);

        // Podpowiedź po najechaniu na ikonę lub procent

        this._batteryTooltip = new EdgeAwareTooltip(
            box,
            _("No battery — mains power")
        );

        this._tooltips.push(this._batteryTooltip);

        return box;
    }

    _startBatteryWatch() {
        try {
            Gio.DBusProxy.new_for_bus(
                Gio.BusType.SYSTEM,
                Gio.DBusProxyFlags.NONE,
                null,
                "org.freedesktop.UPower",
                "/org/freedesktop/UPower/devices/DisplayDevice",
                "org.freedesktop.UPower.Device",
                null,
                (source, result) => {
                    if (this._removed)
                        return;

                    try {
                        this._batteryProxy =
                            Gio.DBusProxy.new_for_bus_finish(result);
                    } catch (e) {
                        global.logError(
                            "Brak połączenia z UPower: " + e.message
                        );

                        this._batteryProxy = null;

                        this._updateBatteryUi();

                        return;
                    }

                    this._batterySignal = this._batteryProxy.connect(
                        "g-properties-changed",
                        () => this._updateBatteryUi()
                    );

                    this._updateBatteryUi();
                }
            );
        } catch (e) {
            global.logError(
                "Nie można uruchomić odczytu baterii: " + e.message
            );
        }

        this._updateBatteryUi();
    }

    _batteryProperty(name) {
        if (!this._batteryProxy)
            return null;

        let value = this._batteryProxy.get_cached_property(name);

        return value ? value.unpack() : null;
    }

    // Czas w sekundach -> "1 h 05 min"

    _formatDuration(seconds) {
        let total = Math.round(Number(seconds) / 60);

        let hours = Math.floor(total / 60);

        let minutes = total % 60;

        if (hours > 0)
            return _f(
                _("%s h %s min"),
                hours,
                (minutes < 10 ? "0" : "") + minutes
            );

        return _f(_("%s min"), minutes);
    }

    // Nazwa ikony zależna od poziomu i stanu naładowania

    _batteryIconName(percent, state) {
        let level = Math.max(0, Math.min(100,
            Math.round(percent / 10) * 10));

        let charging = (state === 1 || state === 5);

        let full = (state === 4 || percent >= 100);

        let bucket = percent < 5 ? "empty" :
            percent < 20 ? "caution" :
            percent < 40 ? "low" :
            percent < 80 ? "good" : "full";

        let names = [];

        if (full) {
            names.push("battery-level-100-charged-symbolic");
            names.push("battery-full-charged-symbolic");
        } else if (charging) {
            names.push("battery-level-" + level + "-charging-symbolic");
            names.push("battery-" + bucket + "-charging-symbolic");
        } else {
            names.push("battery-level-" + level + "-symbolic");
            names.push("battery-" + bucket + "-symbolic");
        }

        return this._pickIcon(names, "battery-symbolic");
    }

    _updateBatteryUi() {
        if (!this._batteryIcon || this._removed)
            return;

        let present = this._batteryProperty("IsPresent");

        // Brak baterii: pełna bateria i napis Power ON

        if (present !== true) {
            this._batteryIcon.set_icon_name(
                this._pickIcon(
                    [
                        "battery-level-100-charged-symbolic",
                        "battery-full-charged-symbolic",
                        "battery-full-symbolic"
                    ],
                    "battery-symbolic"
                )
            );

            this._batteryLabel.set_text("Power ON");

            this._batteryTooltip.set_text(
                _("No battery — mains power")
            );

            return;
        }

        let percent = Number(this._batteryProperty("Percentage"));

        let state = Number(this._batteryProperty("State"));

        if (isNaN(percent))
            percent = 0;

        this._batteryIcon.set_icon_name(
            this._batteryIconName(percent, state)
        );

        this._batteryLabel.set_text(Math.round(percent) + "%");

        // Podpowiedź: szacowany czas ładowania do 100%

        let timeToFull = Number(this._batteryProperty("TimeToFull"));
        let timeToEmpty = Number(this._batteryProperty("TimeToEmpty"));

        let text;

        if (state === 1) {
            text = timeToFull > 0 ?
                _f(
                    _("Estimated charging time to 100%: %s"),
                    this._formatDuration(timeToFull)
                ) :
                _("Estimated charging time to 100%: calculating…");
        } else if (state === 4 || percent >= 100) {
            text = _("Battery charged to 100%");
        } else if (state === 5) {
            text = _("Charging pending");
        } else if (timeToEmpty > 0) {
            text = _f(
                _("Battery is not charging (about %s remaining)"),
                this._formatDuration(timeToEmpty)
            );
        } else {
            text = _("Battery is not charging");
        }

        this._batteryTooltip.set_text(text);
    }

    // =========================================
    // KURSOR "ŁAPKA" NAD KLIKALNYMI ELEMENTAMI
    // Tak jak nad linkami: po najechaniu na przycisk kursor zmienia się
    // na łapkę z aktualnie wybranego w systemie schematu kursorów
    // (Cinnamon.Cursor.POINTING_HAND), a po zjechaniu wraca do domyślnego.
    // =========================================

    _setHandCursor(on) {
        try {
            if (on)
                global.set_cursor(Cinnamon.Cursor.POINTING_HAND);
            else
                global.unset_cursor();
        } catch (e) {
            if (!this._cursorErrorLogged) {
                this._cursorErrorLogged = true;

                global.logError(
                    "Nie można zmienić kursora na łapkę: " + e.message
                );
            }
        }
    }

    _hookPointerCursor(actor) {
        if (actor._pointerHooked)
            return;

        actor._pointerHooked = true;

        actor.connect("enter-event", () => {
            this._setHandCursor(true);

            return Clutter.EVENT_PROPAGATE;
        });

        actor.connect("leave-event", () => {
            this._setHandCursor(false);

            return Clutter.EVENT_PROPAGATE;
        });

        actor.connect("destroy", () => this._setHandCursor(false));
    }

    // Przechodzi po wszystkich elementach menu i podpina łapkę
    // do klikalnych: przycisków (St.Button) oraz kółek z ikonami.

    _applyPointerCursor() {
        let walk = (actor) => {
            try {
                if (actor instanceof St.Button || actor._clickable)
                    this._hookPointerCursor(actor);
            } catch (e) {}

            try {
                actor.get_children().forEach(walk);
            } catch (e) {}
        };

        walk(this.menu.box);
    }

    // =========================================
    // URZĄDZENIA WYJŚCIOWE AUDIO
    // Lista jak w Ustawieniach systemowych -> Dźwięk -> Wyjście:
    // dostępne urządzenia (z portami, np. głośniki / słuchawki).
    // Wybranie urządzenia ustawia je jako domyślne, przenosi na nie
    // odtwarzane strumienie, a suwak i wyciszenie przełączają się na
    // ustawienia głośności tego urządzenia.
    // =========================================

    _toggleOutputList() {
        if (!this._outputPopup)
            return;

        if (this._outputPopup.visible) {
            this._hideOutputList();

            return;
        }

        this._refreshOutputList();
    }

    _hideOutputList() {
        if (this._outputPopup)
            this._outputPopup.hide();
    }

    // Wpisy listy: jeden na urządzenie, a przy urządzeniach z kilkoma
    // dostępnymi portami - jeden na port ("Słuchawki - Wbudowane audio")

    _parseOutputs(json, defaultSink) {
        let sinks;

        try {
            sinks = JSON.parse(json);
        } catch (e) {
            return [];
        }

        let entries = [];

        sinks.forEach((sink) => {
            let ports = (sink.ports || []).filter(
                (port) => !/not available|^no$/i.test(
                    String(port.availability || "")
                )
            );

            let description = sink.description || sink.name;

            if (ports.length > 1) {
                ports.forEach((port) => {
                    entries.push({
                        sink: sink.name,
                        port: port.name,
                        label: (port.description || port.name) +
                            " - " + description,
                        active: sink.name === defaultSink &&
                            sink.active_port === port.name
                    });
                });
            } else {
                entries.push({
                    sink: sink.name,
                    port: ports.length === 1 ? ports[0].name : null,
                    label: description,
                    active: sink.name === defaultSink
                });
            }
        });

        return entries;
    }

    // Lista urządzeń: najpierw z libcvc (to samo źródło co aplet
    // sound@cinnamon.org i Ustawienia -> Dźwięk), a gdy biblioteka
    // nie odpowie - z pactl.

    _refreshOutputList() {
        if (this._outputLoading)
            return;

        this._outputLoading = true;

        let done = (entries) => {
            this._outputLoading = false;

            if (this._removed)
                return;

            this._showOutputList(entries);
        };

        if (!Cvc) {
            this._pactlOutputEntries(done);

            return;
        }

        this._ensureMixer((ok) => {
            let entries = ok ? this._mixerEntries() : [];

            if (entries.length > 0)
                done(entries);
            else
                this._pactlOutputEntries(done);
        });
    }

    // --- libcvc: tak jak sound@cinnamon.org ---
    // MixerControl("Cinnamon Volume Control"), sygnały output-added /
    // output-removed / active-output-update / default-sink-changed,
    // lookup_output_id(id) -> urządzenie z opisem (description) i
    // pochodzeniem (origin, np. nazwa karty), zmiana: change_output().
    // Sterowanie jest otwierane przy pierwszym użyciu listy, aby nie
    // wydłużać startu apletu.

    _flushMixerWaiters(ok) {
        this._clearSource("_mixerTimeoutId");

        let waiters = this._mixerWaiters;

        this._mixerWaiters = [];

        waiters.forEach((waiter) => waiter(ok));
    }

    _ensureMixer(callback) {
        if (this._mixerReady) {
            callback(true);

            return;
        }

        this._mixerWaiters.push(callback);

        if (this._mixerStarting)
            return;

        this._mixerStarting = true;

        try {
            this._mixer = new Cvc.MixerControl({
                name: "Cinnamon Volume Control"
            });

            let connect = (name, handler) => {
                this._mixerSignals.push(
                    this._mixer.connect(name, handler)
                );
            };

            connect("output-added", (control, id) => {
                try {
                    let device = control.lookup_output_id(id);

                    if (device)
                        this._mixerOutputs[id] = device;
                } catch (e) {}
            });

            connect("output-removed", (control, id) => {
                delete this._mixerOutputs[id];
            });

            connect("active-output-update", (control, id) => {
                this._mixerActiveId = id;
            });

            // Zmiana urządzenia domyślnego: suwak i wyciszenie
            // pokazują ustawienia nowego urządzenia

            connect("default-sink-changed", () => {
                if (this._mixerRefreshId)
                    GLib.source_remove(this._mixerRefreshId);

                this._mixerRefreshId = GLib.timeout_add(
                    GLib.PRIORITY_DEFAULT,
                    250,
                    () => {
                        this._mixerRefreshId = 0;

                        if (!this._removed) {
                            this._readVolume();
                            this._readMute();
                        }

                        return GLib.SOURCE_REMOVE;
                    }
                );
            });

            connect("state-changed", () => {
                let state = this._mixer.get_state();

                if (state === Cvc.MixerControlState.READY) {
                    this._mixerReady = true;

                    // Aktywne urządzenie wyjściowe

                    try {
                        let device = this._mixer.lookup_device_from_stream(
                            this._mixer.get_default_sink()
                        );

                        if (device)
                            this._mixerActiveId = device.get_id();
                    } catch (e) {}

                    this._flushMixerWaiters(true);
                } else if (state === Cvc.MixerControlState.FAILED) {
                    this._flushMixerWaiters(false);
                }
            });

            this._mixer.open();
        } catch (e) {
            global.logError(
                "Nie można otworzyć sterowania dźwiękiem (Cvc): " +
                e.message
            );

            this._flushMixerWaiters(false);

            return;
        }

        // Gdy sterowanie nie odpowie w 4 s - zapasowo pactl

        this._mixerTimeoutId = GLib.timeout_add_seconds(
            GLib.PRIORITY_DEFAULT,
            4,
            () => {
                this._mixerTimeoutId = 0;

                this._flushMixerWaiters(false);

                return GLib.SOURCE_REMOVE;
            }
        );
    }

    _mixerEntries() {
        let entries = [];

        Object.keys(this._mixerOutputs)
            .sort((a, b) => Number(a) - Number(b))
            .forEach((id) => {
                let device = this._mixerOutputs[id];

                try {
                    // Porty niedostępne (np. niepodłączone słuchawki)

                    if (device.port_available === false)
                        return;

                    let description = device.get_description() || "";
                    let origin = device.get_origin() || "";

                    let label = description;

                    if (origin && origin !== description)
                        label += " - " + origin;

                    if (!label)
                        label = _f(_("Device %s"), id);

                    entries.push({
                        device: device,
                        id: Number(id),
                        label: label,
                        active: Number(id) === Number(this._mixerActiveId)
                    });
                } catch (e) {}
            });

        return entries;
    }

    // --- pactl: zapas, gdy libcvc nie jest dostępna ---

    _pactlOutputEntries(callback) {
        this._runCommand(
            ["pactl", "get-default-sink"],
            (ok, defaultOut) => {
                let defaultSink = ok ? defaultOut.trim() : "";

                this._runCommand(
                    ["pactl", "--format=json", "list", "sinks"],
                    (success, stdout) => {
                        callback(
                            success ?
                                this._parseOutputs(stdout, defaultSink) :
                                []
                        );
                    }
                );
            }
        );
    }

    _showOutputList(entries) {
        if (!this._outputPopup)
            return;

        this._outputPopup.show(
            entries.map((entry) => ({
                label: entry.label,
                active: entry.active,
                onSelect: () => this._selectOutput(entry)
            })),
            _("No audio output devices detected")
        );
    }

    // Ustawia urządzenie jako domyślne (z portem), przenosi strumienie
    // i odczytuje głośność oraz wyciszenie nowego urządzenia.

    // Po zmianie urządzenia wyjściowego suwak głośności i wyciszenie
    // sterują nowym urządzeniem domyślnym (@DEFAULT_SINK@), więc ich
    // stan jest odczytywany ponownie, gdy zmiana urządzenia się ustali.

    _scheduleVolumeRefresh() {
        this._clearSource("_outputRefreshA");
        this._clearSource("_outputRefreshB");

        let make = (property, delay) => {
            this[property] = GLib.timeout_add(
                GLib.PRIORITY_DEFAULT,
                delay,
                () => {
                    this[property] = 0;

                    if (!this._removed) {
                        this._readVolume();
                        this._readMute();
                    }

                    return GLib.SOURCE_REMOVE;
                }
            );
        };

        make("_outputRefreshA", 300);
        make("_outputRefreshB", 1000);
    }

    _selectOutput(entry) {
        this._hideOutputList();

        // Urządzenie z libcvc: change_output() ustawia je jako domyślne
        // (razem z portem) i przenosi na nie odtwarzane strumienie.

        if (entry.device && this._mixer) {
            try {
                this._mixer.change_output(entry.device);

                this._mixerActiveId = entry.id;

                // Suwak i wyciszenie: ustawienia nowego urządzenia
                // (zmiana urządzenia domyślnego trwa chwilę, więc
                // odczyt jest powtarzany po 0,3 s i po 1 s)

                this._readVolume();
                this._readMute();

                this._scheduleVolumeRefresh();
            } catch (e) {
                global.logError(
                    "Nie można zmienić urządzenia wyjściowego: " +
                    e.message
                );
            }

            return;
        }

        let steps = [["pactl", "set-default-sink", entry.sink]];

        if (entry.port)
            steps.push(["pactl", "set-sink-port", entry.sink, entry.port]);

        let run = (index) => {
            if (this._removed)
                return;

            if (index < steps.length) {
                this._runCommand(steps[index], () => run(index + 1));

                return;
            }

            // Przeniesienie odtwarzanych strumieni na wybrane urządzenie

            this._runCommand(
                ["pactl", "list", "short", "sink-inputs"],
                (ok, stdout) => {
                    let moves = ok ?
                        stdout.split("\n")
                            .map((line) => line.split("\t")[0])
                            .filter((id) => /^\d+$/.test(id)) : [];

                    let move = (i) => {
                        if (this._removed)
                            return;

                        if (i >= moves.length) {
                            // Suwak i wyciszenie: ustawienia nowego urządzenia

                            this._readVolume();
                            this._readMute();

                            this._scheduleVolumeRefresh();

                            return;
                        }

                        this._runCommand(
                            [
                                "pactl", "move-sink-input",
                                moves[i], entry.sink
                            ],
                            () => move(i + 1)
                        );
                    };

                    move(0);
                }
            );
        };

        run(0);
    }

    // Zatrzymuje timer GLib zapisany w polu obiektu i zeruje to pole

    _clearSource(property) {
        if (this[property]) {
            GLib.source_remove(this[property]);

            this[property] = 0;
        }
    }

    // =========================================
    // PRAWY PRZYCISK MYSZY NA IKONIE APLETU: "Przetłumacz"
    // Zamiast okna ustawień (pozycja "Konfiguruj...") menu zawiera
    // pozycję instalującą języki. Etykieta jest pobierana z katalogu
    // dla języka systemu, więc jest czytelna jeszcze przed instalacją.
    // =========================================

    finalizeContextMenu() {
        if (typeof super.finalizeContextMenu === "function")
            super.finalizeContextMenu();

        try {
            let catalog =
                readJsonFile(this._metadata.path + "/translations.json") || {};

            let system = detectLanguage(Object.keys(catalog));

            let label = catalogText(catalog, system, "Translate");

            if (this.context_menu_item_configure) {
                // Istniejąca pozycja "Konfiguruj..." działa teraz jako
                // "Przetłumacz" (patrz configureApplet poniżej)

                this.context_menu_item_configure.label.set_text(label);
            } else {
                let item = new PopupMenu.PopupMenuItem(label);

                item.connect("activate", () => this.configureApplet());

                this._applet_context_menu.addMenuItem(item);
            }
        } catch (e) {
            global.logError(
                "Nie można zmienić menu kontekstowego: " + e.message
            );
        }
    }

    // Wywoływane przez pozycję menu kontekstowego (domyślnie otwiera
    // okno ustawień apletu)

    configureApplet() {
        this._installLanguages();
    }

    _installLanguages() {
        let result = installTranslations(this._metadata.path);

        let names = result.installed
            .map((language) => LANGUAGE_NAMES[language] || language)
            .join(", ");

        // Komunikat w języku systemu (z katalogu), bo język apletu
        // zmieni się dopiero po ponownym uruchomieniu Cinnamona

        let text = _f(
            catalogText(
                result.catalog,
                result.system,
                "Languages installed: %s. Restart Cinnamon (Ctrl+Alt+Esc) to apply."
            ),
            names
        );

        try {
            Main.notify("Control Center", text);
        } catch (e) {
            global.logError(text);
        }
    }

    // Uruchamia zewnętrzny program i zamyka okno apletu
    // (wspólne dla wszystkich ikon z odnośnikami do innych aplikacji).

    _launch(args, errorMessage) {
        if (this._removed)
            return;

        this.menu.close();

        try {
            Gio.Subprocess.new(args, Gio.SubprocessFlags.NONE);
        } catch (e) {
            global.logError(errorMessage + e.message);
        }
    }

    // =========================================
    // WYBÓR IKONY: pierwsza istniejąca w motywie
    // =========================================

    _pickIcon(names, fallback) {
        try {
            let theme = Gtk.IconTheme.get_default();

            for (let i = 0; i < names.length; i++) {
                if (theme.has_icon(names[i]))
                    return names[i];
            }
        } catch (e) {}

        return fallback;
    }

    // =========================================
    // PROFIL ZASILANIA
    // Odczyt: właściwość ActiveProfile usługi power-profiles-daemon (D-Bus)
    // Ustawienia: cinnamon-settings power
    // =========================================

    // =========================================
    // WYKRYWANIE TRYBU ZASILANIA (proxy D-Bus)
    // Aplet sam łączy się z usługą power-profiles-daemon
    // (tak jak panel Zasilanie w ustawieniach systemowych),
    // odczytuje właściwość ActiveProfile i reaguje na jej
    // zmiany na bieżąco, bez uruchamiania poleceń.
    // =========================================

    _readPowerProfile() {
        if (this._powerProxy) {
            this._updatePowerFromProxy();

            return;
        }

        if (this._powerProxyPending)
            return;

        this._powerProxyPending = true;

        let services = [
            [
                "net.hadess.PowerProfiles",
                "/net/hadess/PowerProfiles",
                "net.hadess.PowerProfiles"
            ],
            [
                "org.freedesktop.UPower.PowerProfiles",
                "/org/freedesktop/UPower/PowerProfiles",
                "org.freedesktop.UPower.PowerProfiles"
            ]
        ];

        let tryService = (index) => {
            if (this._removed)
                return;

            if (index >= services.length) {
                // Brak usługi pod znanymi nazwami: polecenia

                // Brak usługi power-profiles-daemon (ta sama, której używa
                // powerprofilesctl): nie ma skąd odczytać trybu zasilania

                this._powerProxyPending = false;

                this._powerLabel.set_text(_("No data"));

                return;
            }

            Gio.DBusProxy.new_for_bus(
                Gio.BusType.SYSTEM,
                Gio.DBusProxyFlags.NONE,
                null,
                services[index][0],
                services[index][1],
                services[index][2],
                null,
                (source, result) => {
                    if (this._removed)
                        return;

                    let proxy;

                    try {
                        proxy = Gio.DBusProxy.new_for_bus_finish(result);
                    } catch (e) {
                        tryService(index + 1);

                        return;
                    }

                    if (!proxy.get_name_owner() ||
                        !proxy.get_cached_property("ActiveProfile")) {
                        tryService(index + 1);

                        return;
                    }

                    this._powerProxy = proxy;

                    this._powerProxySignal = proxy.connect(
                        "g-properties-changed",
                        () => this._updatePowerFromProxy()
                    );

                    this._powerProxyPending = false;

                    this._updatePowerFromProxy();
                }
            );
        };

        tryService(0);
    }

    _updatePowerFromProxy() {
        if (!this._powerProxy)
            return;

        let value = this._powerProxy.get_cached_property(
            "ActiveProfile"
        );

        if (!value)
            return;

        let mode = value.unpack();

        if (["performance", "balanced", "power-saver"]
                .indexOf(mode) !== -1)
            this._showPowerProfile(mode);
    }

    _showPowerProfile(mode) {
        let labels = {
            "performance": _("Performance"),
            "balanced": _("Balanced"),
            "power-saver": _("Power saver")
        };

        this._powerLabel.set_text(labels[mode]);

        this._powerIcon.set_icon_name(
            this._pickIcon(
                ["power-profile-" + mode + "-symbolic"],
                "battery-symbolic"
            )
        );
    }

    _openPowerSettings() {
        this._launch(
            ["cinnamon-settings", "power"],
            "Nie można uruchomić ustawień zasilania: "
        );
    }

    // =========================================
    // NOCNE ŚWIATŁO
    // Ustawienia: cinnamon-settings nightlight
    // =========================================

    _openNightLightSettings() {
        this._launch(
            ["cinnamon-settings", "nightlight"],
            "Nie można uruchomić ustawień nocnego światła: "
        );
    }

    // =========================================
    // PODŁĄCZONE URZĄDZENIA BLUETOOTH
    // Czerwona kropka przy ikonie, gdy jest
    // podłączone przynajmniej jedno urządzenie.
    // =========================================

    // Podłączone urządzenia: polecenie "bluetoothctl devices Connected"
    // zwraca wiersze "Device <adres MAC> <nazwa>". Odświeżane przy otwarciu
    // menu, po zmianie stanu Bluetootha oraz na bieżąco przez sygnały BlueZ
    // (patrz _watchBluetooth).

    _detectBluetoothDevices() {
        this._runCommand(
            ["bluetoothctl", "devices", "Connected"],
            (success, stdout) => {
                let devices = [];

                if (success) {
                    stdout.split("\n").forEach((line) => {
                        let match = line.match(
                            /^Device\s+([0-9A-Fa-f:]{17})\s*(.*)$/
                        );

                        if (!match)
                            return;

                        let name = match[2].trim();

                        // Urządzenie bez nazwy: adres MAC

                        devices.push(name || match[1]);
                    });
                }

                this._bluetoothDevices = devices;
                this._bluetoothConnected = devices.length > 0;

                this._updateBluetoothIcon();
                this._renderBluetoothDevices();
            }
        );
    }

    _buildBluetoothList(panel) {
        this._bluetoothList = new St.BoxLayout({
            vertical: true,
            x_expand: true,
            style: "spacing: " + em(4) + ";"
        });

        panel.add_actor(this._bluetoothList);

        this._renderBluetoothDevices();
    }

    // Jeden wiersz na podłączone urządzenie (tekst wyrównany do lewej).
    // Brak urządzeń (lub wyłączony Bluetooth): jeden wiersz z tekstem
    // "No connected devices". Nadmiarowe wiersze są usuwane, a panel
    // rozszerza się lub zwęża razem z listą.

    _renderBluetoothDevices() {
        if (!this._bluetoothList || this._removed)
            return;

        let names = this._bluetoothEnabled ? this._bluetoothDevices : [];

        let color = this._appliedTextColor || TEXT_COLOR;

        let key = names.join("\n") + "|" + color;

        if (key === this._bluetoothRendered)
            return;

        this._bluetoothRendered = key;

        this._bluetoothList.get_children().forEach(
            (child) => child.destroy()
        );

        let width = HALF_WIDTH - 2 * PANEL_PAD_X - 2 * PANEL_BORDER;

        (names.length > 0 ? names : [_("No connected devices")])
            .forEach((text) => {
                this._bluetoothList.add_actor(new St.Label({
                    text: text,
                    x_expand: true,
                    x_align: Clutter.ActorAlign.START,
                    style:
                        "color: " + color + ";" +
                        "text-align: left;" +
                        ("max-width: " + em(width) + ";")
                }));
            });
    }

    // Wykrywanie urządzeń Bluetooth w czasie rzeczywistym.
    // Źródło: BlueZ (usługa org.bluez na magistrali systemowej D-Bus) -
    // to samo, z czego korzysta Blueman (blueman-manager i blueman-applet).
    // Blueman nie udostępnia własnego interfejsu z listą urządzeń, bo sam
    // czyta BlueZ, więc aplet odpytuje BlueZ bezpośrednio:
    //  - GetManagedObjects (ObjectManager): adaptery (Powered) i urządzenia
    //    (Connected, Alias/Name),
    //  - sygnały PropertiesChanged / InterfacesAdded / InterfacesRemoved
    //    oraz NameOwnerChanged (restart bluetoothd) uruchamiają odświeżenie
    //    po 150 ms, więc zmiany są widoczne od razu, także przy zamkniętym menu.
    // Gdy BlueZ nie odpowiada - zapasowo polecenia bluetoothctl.

    _watchBluetooth() {
        try {
            let schedule = () => {
                this._clearSource("_bluetoothDebounceId");

                this._bluetoothDebounceId = GLib.timeout_add(
                    GLib.PRIORITY_DEFAULT,
                    150,
                    () => {
                        this._bluetoothDebounceId = 0;

                        if (!this._removed)
                            this._syncBluetooth();

                        return GLib.SOURCE_REMOVE;
                    }
                );
            };

            let bus = Gio.DBus.system;

            this._bluetoothSignalId = bus.signal_subscribe(
                "org.bluez",
                "org.freedesktop.DBus.Properties",
                "PropertiesChanged",
                null,
                null,
                Gio.DBusSignalFlags.NONE,
                () => schedule()
            );

            this._bluetoothSignalAdded = bus.signal_subscribe(
                "org.bluez",
                "org.freedesktop.DBus.ObjectManager",
                null,
                null,
                null,
                Gio.DBusSignalFlags.NONE,
                () => schedule()
            );

            this._bluetoothSignalOwner = bus.signal_subscribe(
                "org.freedesktop.DBus",
                "org.freedesktop.DBus",
                "NameOwnerChanged",
                "/org/freedesktop/DBus",
                "org.bluez",
                Gio.DBusSignalFlags.NONE,
                () => schedule()
            );
        } catch (e) {
            global.logError(
                "Nie można nasłuchiwać zmian Bluetooth: " + e.message
            );
        }
    }

    // Wartość z odpowiedzi D-Bus: GLib.Variant lub zwykła wartość

    _bluezValue(value) {
        if (value && typeof value.unpack === "function") {
            try {
                return this._bluezValue(value.unpack());
            } catch (e) {
                return value;
            }
        }

        return value;
    }

    // Odczyt stanu z BlueZ: adaptery i podłączone urządzenia

    _syncBluetooth() {
        if (this._removed)
            return;

        try {
            Gio.DBus.system.call(
                "org.bluez",
                "/",
                "org.freedesktop.DBus.ObjectManager",
                "GetManagedObjects",
                null,
                null,
                Gio.DBusCallFlags.NONE,
                3000,
                null,
                (connection, result) => {
                    if (this._removed)
                        return;

                    let objects = null;

                    try {
                        let reply = connection.call_finish(result);

                        objects = reply.recursiveUnpack ?
                            reply.recursiveUnpack()[0] :
                            reply.deep_unpack()[0];
                    } catch (e) {
                        // BlueZ nie odpowiada: zapasowo bluetoothctl

                        this._readBluetooth();

                        return;
                    }

                    this._applyBluezObjects(objects || {});
                }
            );
        } catch (e) {
            this._readBluetooth();
        }
    }

    _applyBluezObjects(objects) {
        let powered = false;
        let names = [];

        for (let path in objects) {
            let interfaces = objects[path] || {};

            let adapter = interfaces["org.bluez.Adapter1"];

            if (adapter && this._bluezValue(adapter.Powered) === true)
                powered = true;

            let device = interfaces["org.bluez.Device1"];

            if (device && this._bluezValue(device.Connected) === true) {
                let name =
                    this._bluezValue(device.Alias) ||
                    this._bluezValue(device.Name) ||
                    this._bluezValue(device.Address) || "";

                if (name)
                    names.push(String(name));
            }
        }

        names.sort((a, b) => a.localeCompare(b));

        // Tuż po przełączeniu przez użytkownika nie nadpisujemy stanu
        // przełącznika (BlueZ zmienia Powered z krótkim opóźnieniem)

        let sinceToggle =
            (GLib.get_monotonic_time() - this._bluetoothToggleTime) /
            1000000;

        if (sinceToggle > 2 && powered !== this._bluetoothEnabled) {
            this._bluetoothEnabled = powered;

            this._updating = true;

            this._bluetoothSwitch.setToggleState(powered);

            this._updating = false;
        }

        this._bluetoothDevices = names;
        this._bluetoothConnected = names.length > 0;

        this._updateBluetoothIcon();
        this._renderBluetoothDevices();
    }

    _updateBluetoothDot() {
        if (!this._bluetoothDot)
            return;

        if (this._bluetoothConnected && this._bluetoothEnabled)
            this._bluetoothDot.show();
        else
            this._bluetoothDot.hide();
    }

    // =========================================
    // KOLOR IKON Z #panel (color:)
    // Kolor tekstu panelu Cinnamon, w którym
    // znajduje się aplet, z aktualnego motywu.
    // =========================================

    _getThemeAccentColor() {
        let panelActor =
            (this.panel && this.panel.actor) ?
                this.panel.actor :
                this.actor;

        return panelActor
            .get_theme_node()
            .get_foreground_color();
    }

    _applyThemeIconColor() {
        if (this._removed)
            return;

        try {
            let c = this._getThemeAccentColor();

            let css =
                "color: rgba(" +
                c.red + ", " +
                c.green + ", " +
                c.blue + ", " +
                (c.alpha / 255).toFixed(3) +
                ");";

            let icons = [
                this._speakerIcon,
                this._batteryIcon,
                this._powerIcon,
                this._nightIcon,
                this._themeIcon,
                this._brightnessIcon,
                this._networkIcon,
                this._bluetoothIcon,
                this._settingsIcon,
                this._lockIcon,
                this._switchUserIcon,
                this._logoutIcon,
                this._powerOffIcon
            ];

            icons.forEach((icon) => {
                if (icon)
                    setColorStyle(icon, css);
            });
        } catch (e) {
            global.logError(
                "Nie można pobrać koloru ikon z motywu: " +
                e.message
            );
        }
    }

    // =========================================
    // KÓŁKO Z IKONĄ
    // Ikona wyśrodkowana w pionie i poziomie,
    // tło kółka jak w stałej SETTINGS_CIRCLE_BG.
    // =========================================

    _buildCircleButton(iconName, tooltipText, onClick) {
        let icon = new St.Icon({
            icon_name: iconName,
            icon_type: St.IconType.SYMBOLIC,
            style: "icon-size: " + em(SETTINGS_ICON_SIZE) + ";",
            x_expand: true,
            y_expand: true,
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER
        });

        let circle = new St.BoxLayout({
            vertical: false,
            reactive: true,
            track_hover: true,
            x_align: Clutter.ActorAlign.START,
            y_align: Clutter.ActorAlign.CENTER,
            style:
                "background-color: " + SETTINGS_CIRCLE_BG + ";" +
                "border-radius: " + em(SETTINGS_CIRCLE_SIZE) + ";" +
                "padding: 0;"
        });

        addStyle(
            circle,
            "width: " + em(SETTINGS_CIRCLE_SIZE) + ";" +
            "height: " + em(SETTINGS_CIRCLE_SIZE) + ";"
        );

        circle._clickable = true;

        circle.add_actor(icon);

        // Podpowiedź po najechaniu myszką

        this._tooltips.push(
            new Tooltips.Tooltip(circle, tooltipText)
        );

        circle.connect(
            "button-release-event",
            () => {
                onClick();

                return Clutter.EVENT_STOP;
            }
        );

        return {
            circle: circle,
            icon: icon
        };
    }

    // =========================================
    // BLOKADA EKRANU (Cinnamon 6.6.9)
    // =========================================

    _lockScreen() {
        this._launch(
            ["cinnamon-screensaver-command", "--lock"],
            "Nie można zablokować ekranu: "
        );
    }

    // =========================================
    // PRZEŁĄCZANIE UŻYTKOWNIKA
    // Linux Mint (LightDM): dm-tool switch-to-greeter
    // =========================================

    _switchUser() {
        this._launch(
            ["dm-tool", "switch-to-greeter"],
            "Nie można przełączyć użytkownika: "
        );
    }

    // =========================================
    // WYLOGOWANIE (Z POTWIERDZENIEM)
    // Polecenie bez --no-prompt wyświetla okno
    // potwierdzenia sesji Cinnamon.
    // =========================================

    _logout() {
        this._launch(
            ["cinnamon-session-quit", "--logout"],
            "Nie można wylogować użytkownika: "
        );
    }

    // =========================================
    // WYŁĄCZENIE KOMPUTERA (Z POTWIERDZENIEM)
    // Polecenie bez --no-prompt wyświetla okno
    // potwierdzenia sesji Cinnamon.
    // =========================================

    _powerOff() {
        this._launch(
            ["cinnamon-session-quit", "--power-off"],
            "Nie można wyłączyć komputera: "
        );
    }

    // =========================================
    // URUCHAMIANIE USTAWIEŃ SYSTEMOWYCH
    // =========================================

    _openSystemSettings() {
        this._launch(
            ["cinnamon-settings"],
            "Nie można uruchomić ustawień systemowych: "
        );
    }

    // =========================================
    // URUCHAMIANIE KONFIGURACJI SIECI
    // =========================================

    _openNetworkSettings() {
        this._launch(
            ["cinnamon-settings", "network"],
            "Nie można uruchomić konfiguracji sieci: "
        );
    }

    // =========================================
    // PRZEŁĄCZANIE SIECI
    // =========================================

    _toggleNetwork() {
        if (this._updating || this._removed)
            return;

        this._networkEnabled = !this._networkEnabled;

        this._networkToggleTime = GLib.get_monotonic_time();

        if (!this._networkEnabled)
            this._networkType = "none";

        this._networkSwitch.setToggleState(
            this._networkEnabled
        );

        this._updateNetworkIcon();

        this._setNetwork(this._networkEnabled);
    }

    // =========================================
    // WŁĄCZANIE / WYŁĄCZANIE SIECI
    // =========================================

    _setNetwork(enabled) {
        // W trakcie zmiany nie synchronizujemy stanu z NetworkManagerem

        this._networkCommandPending = true;

        this._runCommand(
            [
                "nmcli",
                "networking",
                enabled ? "on" : "off"
            ],
            (success, stdout, stderr) => {
                this._networkCommandPending = false;

                if (!success) {
                    global.logError(
                        "Nie można zmienić stanu sieci: " +
                        stderr
                    );

                    // Przywrócenie rzeczywistego stanu

                    this._readNetwork();
                } else {
                    this._detectNetworkType();
                }
            }
        );
    }

    // =========================================
    // ODCZYT STANU SIECI
    // =========================================

    _readNetwork() {
        this._runCommand(
            [
                "nmcli",
                "networking"
            ],
            (success, stdout) => {
                if (!success)
                    return;

                this._networkEnabled =
                    stdout.trim() === "enabled";

                this._updating = true;

                this._networkSwitch.setToggleState(
                    this._networkEnabled
                );

                this._updating = false;

                this._updateNetworkIcon();

                this._detectNetworkType();
            }
        );
    }

    // =========================================
    // AKTUALIZACJA IKONY SIECI
    // =========================================

    _updateNetworkIcon() {
        let name;

        if (!this._networkEnabled) {
            name = "network-offline-symbolic";
        } else if (this._networkConnecting &&
                   this._networkType === "ethernet") {
            name = this._pickIcon(
                ["network-wired-acquiring-symbolic"],
                "network-idle-symbolic"
            );
        } else if (this._networkConnecting &&
                   this._networkType === "wifi") {
            name = this._pickIcon(
                ["network-wireless-acquiring-symbolic"],
                "network-idle-symbolic"
            );
        } else if (this._networkType === "ethernet") {
            name = "network-wired-symbolic";
        } else if (this._networkType === "wifi") {
            name = "network-wireless-symbolic";
        } else if (this._networkType === "other") {
            name = "network-workgroup-symbolic";
        } else {
            // Sieć włączona, ale bez aktywnego połączenia: ikona
            // inna niż przy wyłączonej sieci.

            name = this._pickIcon(
                ["network-idle-symbolic"],
                "network-wired-symbolic"
            );
        }

        this._networkIcon.set_icon_name(name);

        this._updateNetworkPolling();
    }

    // =========================================
    // Dopóki sieć jest włączona, ale nie ma jeszcze połączenia,
    // aplet co 2 s sprawdza, czy połączenie zostało przywrócone.
    // Po jego odzyskaniu ikona zmienia się na domyślną ikonę
    // typu połączenia (np. network-wired-symbolic), a sprawdzanie
    // kończy się samo. Działa niezależnie od D-Bus.
    // =========================================

    _updateNetworkPolling() {
        if (this._networkPollId || this._removed || this._nmClient)
            return;

        if (!this._networkEnabled || this._networkType !== "none")
            return;

        this._networkPollId = GLib.timeout_add_seconds(
            GLib.PRIORITY_DEFAULT,
            2,
            () => {
                if (this._removed ||
                    !this._networkEnabled ||
                    this._networkType !== "none") {
                    this._networkPollId = 0;

                    return GLib.SOURCE_REMOVE;
                }

                this._detectNetworkType();

                return GLib.SOURCE_CONTINUE;
            }
        );
    }

    // =========================================
    // WYKRYWANIE AKTYWNEGO INTERFEJSU SIECIOWEGO
    // Typ połączonego interfejsu: ethernet (kabel),
    // wifi albo inny. Gdy połączonych jest kilka,
    // wybierany jest ten z domyślną trasą (ip route).
    // =========================================

    _detectNetworkType() {
        // Z klientem libnm stan jest liczony z NetworkManagera

        if (this._nmClient) {
            this._syncNetworkFromClient();

            return;
        }

        this._runCommand(
            [
                "nmcli",
                "-t",
                "-f",
                "DEVICE,TYPE,STATE",
                "device"
            ],
            (success, stdout) => {
                if (!success)
                    return;

                let ignored = [
                    "loopback", "bridge", "veth",
                    "tun", "tap", "wireguard", "vpn", "dummy"
                ];

                let connected = [];

                stdout.split("\n").forEach((line) => {
                    let parts = line.split(":");

                    if (parts.length < 3)
                        return;

                    let device = parts[0];
                    let type = parts[1];
                    let state = parts.slice(2).join(":");

                    if (ignored.indexOf(type) !== -1)
                        return;

                    // "connected" i "connected (externally)",
                    // ale nie "disconnected"

                    if (state.indexOf("connected") !== 0)
                        return;

                    connected.push({
                        device: device,
                        type: type
                    });
                });

                if (connected.length === 0) {
                    this._setNetworkType("none");

                    return;
                }

                if (connected.length === 1) {
                    this._setNetworkType(connected[0].type);

                    return;
                }

                // Kilka połączonych interfejsów: domyślna trasa

                this._runCommand(
                    ["ip", "route", "show", "default"],
                    (ok, routes) => {
                        let chosen = connected[0];

                        if (ok) {
                            let lines = routes.split("\n");

                            for (let i = 0; i < lines.length; i++) {
                                let m = lines[i].match(/\bdev\s+(\S+)/);

                                if (!m)
                                    continue;

                                let found = connected.find(
                                    (c) => c.device === m[1]
                                );

                                if (found) {
                                    chosen = found;

                                    break;
                                }
                            }
                        }

                        this._setNetworkType(chosen.type);
                    }
                );
            }
        );
    }

    // =========================================
    // KLIENT libnm (jak w network@cinnamon.org)
    // Wbudowany aplet sieci Cinnamona nie uruchamia poleceń,
    // tylko trzyma w pamięci obiekt NM.Client i reaguje na jego
    // sygnały. Ikonę wyznacza z: networking_enabled, aktywnych
    // połączeń (ACTIVATING / ACTIVATED) i ich typu. Tak samo
    // robi ten aplet.
    // =========================================

    _startNetworkClient() {
        if (!NM) {
            return;
        }

        try {
            NM.Client.new_async(null, (source, result) => {
                if (this._removed)
                    return;

                try {
                    this._nmClient = NM.Client.new_finish(result);
                } catch (e) {
                    global.logError(
                        "Nie można utworzyć klienta NM: " + e.message
                    );

                    this._nmClient = null;

                    return;
                }

                let sync = () => this._syncNetworkFromClient();

                [
                    "notify::state",
                    "notify::networking-enabled",
                    "notify::primary-connection",
                    "notify::activating-connection",
                    "active-connection-added",
                    "active-connection-removed",
                    "device-added",
                    "device-removed"
                ].forEach((name) => {
                    this._nmClientSignals.push(
                        this._nmClient.connect(name, sync)
                    );
                });

                // Zmiana stanu samych połączeń (ACTIVATING -> ACTIVATED)

                this._nmClientSignals.push(
                    this._nmClient.connect(
                        "active-connection-added",
                        (client, active) => {
                            try {
                                active.connect("notify::state", sync);
                            } catch (e) {}
                        }
                    )
                );

                (this._nmClient.get_active_connections() || [])
                    .forEach((active) => {
                        try {
                            active.connect("notify::state", sync);
                        } catch (e) {}
                    });

                this._syncNetworkFromClient();
            });
        } catch (e) {
            global.logError(
                "Nie można uruchomić klienta NM: " + e.message
            );
        }
    }

    // =========================================
    // WIERSZ INFORMACJI O POŁĄCZENIU W PODPANELU SIECI
    // Dane z NetworkManagera (te same, co w Ustawieniach systemowych ->
    // Sieć), tekst wyrównany do lewego marginesu:
    //  - sieć przewodowa (LAN): "Connected 1000 Mb/s" (przepustowość
    //    łącza z urządzenia),
    //  - Wi-Fi: nazwa sieci (SSID, jak w Ustawienia systemowe -> Sieć ->
    //    Wi-Fi) i siła sygnału w %.
    // =========================================

    _buildNetworkInfoRow(panel) {
        let row = new St.BoxLayout({
            vertical: false,
            x_expand: true
        });

        // Tekst (bez podkreślenia), wyrównany do lewego marginesu

        this._networkInfoLabel = new St.Label({
            text: "\u00a0",
            style:
                "color: " + TEXT_COLOR + ";" +
                "text-align: left;"
        });

        // Prawy przycisk myszy na ID sieci Wi-Fi: okno popup z listą
        // wykrytych sieci Wi-Fi (pod ikoną sieci)

        let infoButton = new St.Button({
            child: this._networkInfoLabel,
            reactive: true,
            can_focus: true,
            x_expand: true,
            x_align: St.Align.START,
            button_mask: St.ButtonMask.ONE | St.ButtonMask.THREE
        });

        infoButton.connect("clicked", (actor, button) => {
            if (button === 3)
                this._toggleWifiList();
        });

        this._wifiPopup = new EdgeAwareListPopup(this, this._networkIcon);

        row.add_actor(infoButton);

        panel.add_actor(row);
    }

    _networkInfoText() {
        let active = this._networkEnabled ? this._networkChosen : null;

        if (!active)
            return "";

        let type = this._networkTypeOfConnection(active);

        let device = null;

        try {
            device = (active.get_devices() || [])[0] || null;
        } catch (e) {}

        if (type === "ethernet") {
            let speed = 0;

            try {
                if (device && typeof device.get_speed === "function")
                    speed = Number(device.get_speed());
            } catch (e) {}

            return _("Connected") +
                (speed > 0 ? " " + speed + " Mb/s" : "");
        }

        if (type === "wifi") {
            let ap = null;

            try {
                if (device &&
                    typeof device.get_active_access_point === "function")
                    ap = device.get_active_access_point();
            } catch (e) {}

            // Nazwa sieci Wi-Fi tak, jak na liście w Ustawieniach
            // systemowych -> Sieć -> Wi-Fi: SSID punktu dostępowego;
            // gdy go nie ma - ID profilu połączenia.

            let id = "";

            try {
                if (ap && ap.get_ssid())
                    id = NM.utils_ssid_to_utf8(ap.get_ssid().get_data()) ||
                        "";

                if (!id)
                    id = active.get_id() || "";
            } catch (e) {}

            let strength = null;

            try {
                if (ap)
                    strength = Number(ap.get_strength());
            } catch (e) {}

            this._wifiSsid = id || null;

            return id +
                (strength !== null && !isNaN(strength) ?
                    (id ? "  " : "") + strength + "%" : "");
        }

        return "";
    }

    _updateNetworkInfo() {
        if (!this._networkInfoLabel || this._removed)
            return;

        // Pusty wiersz zachowuje wysokość podpanelu

        this._networkInfoLabel.set_text(
            this._networkInfoText() || "\u00a0"
        );
    }

    // =========================================
    // LISTA SIECI Wi-Fi (prawy przycisk myszy na ID sieci)
    // Źródło: NetworkManager - te same sieci, co na liście w Ustawieniach
    // systemowych -> Sieć -> Wi-Fi. Okno popup pod ikoną sieci, zawartość
    // wyrównana do lewej. Kliknięcie sieci lewym przyciskiem myszy otwiera
    // okno konfiguracji połączenia tej sieci (nm-connection-editor).
    // =========================================

    _wifiDevices() {
        if (!this._nmClient || !NM)
            return [];

        try {
            return (this._nmClient.get_devices() || []).filter(
                (device) => device.get_device_type() === NM.DeviceType.WIFI
            );
        } catch (e) {
            return [];
        }
    }

    // Wykryte sieci: bez powtórzeń (po nazwie), od najsilniejszego sygnału

    _wifiNetworks() {
        let byName = {};

        this._wifiDevices().forEach((device) => {
            let points = [];

            try {
                points = device.get_access_points() || [];
            } catch (e) {}

            points.forEach((ap) => {
                let ssid = "";

                try {
                    if (ap.get_ssid())
                        ssid = NM.utils_ssid_to_utf8(
                            ap.get_ssid().get_data()
                        ) || "";
                } catch (e) {}

                // Sieci ukryte (bez nazwy) pomijamy

                if (!ssid)
                    return;

                let strength = 0;

                try {
                    strength = Number(ap.get_strength()) || 0;
                } catch (e) {}

                if (!byName[ssid] || byName[ssid].strength < strength)
                    byName[ssid] = { ssid: ssid, strength: strength };
            });
        });

        return Object.keys(byName)
            .map((name) => byName[name])
            .sort((a, b) => b.strength - a.strength);
    }

    _toggleWifiList() {
        if (!this._wifiPopup)
            return;

        if (this._wifiPopup.visible) {
            this._wifiPopup.hide();

            return;
        }

        // Lista dotyczy połączenia Wi-Fi: reaguje tylko, gdy aktywne
        // połączenie jest bezprzewodowe

        if (this._networkType !== "wifi" || this._networkConnecting)
            return;

        // Odświeżenie listy sieci (skanowanie); nie czekamy na wynik

        this._wifiDevices().forEach((device) => {
            try {
                device.request_scan_async(null, () => {});
            } catch (e) {}
        });

        let networks = this._wifiNetworks();

        this._wifiPopup.show(
            networks.map((network) => ({
                label: network.ssid + "  " + network.strength + "%",
                active: network.ssid === this._wifiSsid,
                onSelect: () => this._configureWifi(network.ssid)
            })),
            _("No Wi-Fi networks found")
        );
    }

    // Wybrana sieć Wi-Fi:
    //  - ma zapisany profil: okno konfiguracji tego połączenia
    //    (nm-connection-editor --edit),
    //  - nie ma profilu: logowanie do sieci (okno hasła systemu), a profil
    //    jest tworzony dopiero po udanym zalogowaniu.

    _configureWifi(ssid) {
        let uuid = null;

        try {
            (this._nmClient.get_connections() || []).forEach((connection) => {
                if (uuid ||
                    connection.get_connection_type() !== "802-11-wireless")
                    return;

                let setting = connection.get_setting_wireless();

                let name = setting && setting.get_ssid() ?
                    NM.utils_ssid_to_utf8(setting.get_ssid().get_data()) :
                    "";

                if (name === ssid)
                    uuid = connection.get_uuid();
            });
        } catch (e) {}

        if (uuid) {
            this._launch(
                ["nm-connection-editor", "--edit", uuid],
                "Nie można otworzyć konfiguracji połączenia: "
            );

            return;
        }

        this._connectNewWifi(ssid);
    }

    // Punkt dostępowy o podanej nazwie (najsilniejszy) wraz z urządzeniem

    _findAccessPoint(ssid) {
        let best = null;

        this._wifiDevices().forEach((device) => {
            let points = [];

            try {
                points = device.get_access_points() || [];
            } catch (e) {}

            points.forEach((ap) => {
                try {
                    if (!ap.get_ssid() ||
                        NM.utils_ssid_to_utf8(ap.get_ssid().get_data()) !==
                            ssid)
                        return;

                    let strength = Number(ap.get_strength()) || 0;

                    if (!best || best.strength < strength)
                        best = { device: device, ap: ap, strength: strength };
                } catch (e) {}
            });
        });

        return best;
    }

    // Logowanie do sieci bez zapisanego profilu. Połączenie jest dodawane
    // tylko w pamięci (persist: memory) i aktywowane; jeśli sieć wymaga
    // hasła, system wyświetla własne okno logowania (agent haseł Cinnamona).
    // Profil zapisuje się na dysku dopiero po udanym zalogowaniu (stan
    // ACTIVATED). Gdy logowanie się nie powiedzie (błędne hasło, anulowanie,
    // brak odpowiedzi), tymczasowe połączenie jest usuwane - profil nie
    // powstaje.

    _connectNewWifi(ssid) {
        let target = this._findAccessPoint(ssid);

        let secure = false;
        let keyMgmt = null;
        let supported = !!target;

        if (target) {
            let flags = 0;
            let wpa = 0;
            let rsn = 0;

            try {
                flags = Number(target.ap.get_flags()) || 0;
                wpa = Number(target.ap.get_wpa_flags()) || 0;
                rsn = Number(target.ap.get_rsn_flags()) || 0;
            } catch (e) {}

            // Flagi NM_802_11_AP_SEC_KEY_MGMT_*: PSK 0x100, 802.1X 0x200,
            // SAE 0x400, OWE 0x800; NM_802_11_AP_FLAGS_PRIVACY: 0x1

            let all = wpa | rsn;

            secure = !!((flags & 0x1) || all);

            if (all & 0x200 || all & 0x800) {
                supported = false;
            } else if (all & 0x100) {
                keyMgmt = "wpa-psk";
            } else if (all & 0x400) {
                keyMgmt = "sae";
            } else if (secure) {
                supported = false;
            }
        }

        if (!supported ||
            typeof this._nmClient.add_and_activate_connection2 !== "function") {
            // Sieci, których tu nie obsługujemy (np. 802.1X): ustawienia sieci

            this._launch(
                ["cinnamon-settings", "network"],
                "Nie można otworzyć ustawień sieci: "
            );

            return;
        }

        this.menu.close();

        let connection;

        try {
            connection = NM.SimpleConnection.new();

            connection.add_setting(new NM.SettingConnection({
                id: ssid,
                type: "802-11-wireless",
                uuid: NM.utils_uuid_generate()
            }));

            connection.add_setting(new NM.SettingWireless({
                ssid: new GLib.Bytes(new TextEncoder().encode(ssid)),
                mode: "infrastructure"
            }));

            if (secure)
                connection.add_setting(new NM.SettingWirelessSecurity({
                    key_mgmt: keyMgmt
                }));
        } catch (e) {
            global.logError("Nie można przygotować połączenia Wi-Fi: " + e.message);

            return;
        }

        let options = new GLib.Variant("a{sv}", {
            persist: new GLib.Variant("s", "memory")
        });

        this._nmClient.add_and_activate_connection2(
            connection,
            target.device,
            target.ap.get_path(),
            options,
            null,
            (client, result) => {
                let active = null;

                try {
                    let response =
                        client.add_and_activate_connection2_finish(result);

                    active = Array.isArray(response) ? response[0] : response;
                } catch (e) {
                    global.logError(
                        "Nie można rozpocząć logowania do sieci: " + e.message
                    );

                    return;
                }

                this._watchNewWifi(active);
            }
        );
    }

    // Czeka na wynik logowania: ACTIVATED - zapis profilu na dysku,
    // DEACTIVATED (porażka) lub brak wyniku po 3 min - usunięcie tymczasowego
    // połączenia.

    _watchNewWifi(active) {
        let remote = active.get_connection();

        let done = false;
        let watchdog = 0;
        let signalId = 0;

        let finish = (success) => {
            if (done)
                return;

            done = true;

            if (watchdog) {
                GLib.source_remove(watchdog);

                watchdog = 0;
            }

            try {
                active.disconnect(signalId);
            } catch (e) {}

            if (success) {
                remote.commit_changes_async(true, null, (source, result) => {
                    try {
                        source.commit_changes_finish(result);
                    } catch (e) {
                        global.logError(
                            "Nie można zapisać profilu sieci Wi-Fi: " + e.message
                        );
                    }
                });
            } else {
                remote.delete_async(null, (source, result) => {
                    try {
                        source.delete_finish(result);
                    } catch (e) {}
                });
            }
        };

        signalId = active.connect("state-changed", (connection, state) => {
            if (state === NM.ActiveConnectionState.ACTIVATED)
                finish(true);
            else if (state === NM.ActiveConnectionState.DEACTIVATED)
                finish(false);
        });

        watchdog = GLib.timeout_add_seconds(
            GLib.PRIORITY_DEFAULT,
            180,
            () => {
                watchdog = 0;

                try {
                    this._nmClient.deactivate_connection_async(
                        active, null, () => {}
                    );
                } catch (e) {}

                finish(false);

                return GLib.SOURCE_REMOVE;
            }
        );
    }

    _networkTypeOfConnection(active) {
        let type = active.get_connection_type();

        if (type === "802-3-ethernet")
            return "ethernet";

        if (type === "802-11-wireless")
            return "wifi";

        return "other";
    }

    _syncNetworkFromClient() {
        let client = this._nmClient;

        if (!client || this._removed)
            return;

        // Włączenie/wyłączenie sieci (poza zmianą wywołaną z apletu;
        // po przełączeniu czekamy 3 s, aż klient libnm odświeży stan)

        let sinceToggle =
            (GLib.get_monotonic_time() - this._networkToggleTime) /
            1000000;

        if (!this._networkCommandPending && sinceToggle > 3) {
            let enabled = client.networking_enabled;

            if (enabled !== this._networkEnabled) {
                this._networkEnabled = enabled;

                this._updating = true;

                this._networkSwitch.setToggleState(enabled);

                this._updating = false;
            }
        }

        let type = "none";
        let connecting = false;

        this._networkChosen = null;

        if (this._networkEnabled) {
            let usable = (client.get_active_connections() || [])
                .filter((a) =>
                    NM_IGNORED_TYPES.indexOf(
                        a.get_connection_type()
                    ) === -1
                );

            let activated = NM.ActiveConnectionState.ACTIVATED;
            let activating = NM.ActiveConnectionState.ACTIVATING;

            let primary = client.get_primary_connection();

            let chosen = null;

            if (primary &&
                primary.get_state() === activated &&
                NM_IGNORED_TYPES.indexOf(
                    primary.get_connection_type()
                ) === -1)
                chosen = primary;

            if (!chosen)
                chosen = usable.find(
                    (a) => a.get_state() === activated
                ) || null;

            if (chosen) {
                type = this._networkTypeOfConnection(chosen);

                this._networkChosen = chosen;
            } else {
                let trying = usable.find(
                    (a) => a.get_state() === activating
                );

                if (trying) {
                    type = this._networkTypeOfConnection(trying);

                    connecting = true;
                }
            }
        }

        this._networkType = type;
        this._networkConnecting = connecting;
        this._updateNetworkIcon();
        this._updateNetworkInfo();
    }

    _setNetworkType(nmType) {
        this._networkConnecting = false;

        if (nmType === "ethernet")
            this._networkType = "ethernet";
        else if (nmType === "wifi")
            this._networkType = "wifi";
        else if (nmType === "none")
            this._networkType = "none";
        else
            this._networkType = "other";

        this._updateNetworkIcon();
    }

    // =========================================
    // BLUETOOTH
    // =========================================

    // Linux Mint 22.x: domyślnym programem do konfiguracji
    // bluetooth jest Blueman (polecenie: blueman-manager).

    _openBluetoothSettings() {
        this._launch(
            ["blueman-manager"],
            "Nie można uruchomić ustawień bluetooth: "
        );
    }

    _toggleBluetooth() {
        if (this._updating || this._removed)
            return;

        this._bluetoothEnabled = !this._bluetoothEnabled;

        this._bluetoothToggleTime = GLib.get_monotonic_time();

        this._bluetoothSwitch.setToggleState(
            this._bluetoothEnabled
        );

        this._updateBluetoothIcon();

        this._setBluetooth(this._bluetoothEnabled);
    }

    _setBluetooth(enabled) {
        this._runCommand(
            [
                "bluetoothctl",
                "power",
                enabled ? "on" : "off"
            ],
            (success, stdout, stderr) => {
                if (!success) {
                    global.logError(
                        "Nie można zmienić stanu bluetooth: " +
                        stderr
                    );

                    // Przywrócenie rzeczywistego stanu

                    this._bluetoothToggleTime = 0;

                    this._syncBluetooth();
                } else {
                    this._syncBluetooth();
                }
            }
        );
    }

    _readBluetooth() {
        this._runCommand(
            [
                "bluetoothctl",
                "show"
            ],
            (success, stdout) => {
                if (!success)
                    return;

                let match = stdout.match(/Powered:\s*(yes|no)/);

                if (!match)
                    return;

                this._bluetoothEnabled = match[1] === "yes";

                this._updating = true;

                this._bluetoothSwitch.setToggleState(
                    this._bluetoothEnabled
                );

                this._updating = false;

                this._updateBluetoothIcon();

                this._detectBluetoothDevices();
            }
        );
    }

    _updateBluetoothIcon() {
        this._updateBluetoothDot();
        this._renderBluetoothDevices();

        // Trzy stany ikony (ikony systemowe motywu):
        // - wyłączony: ikona wyłączonego bluetooth,
        // - włączony bez urządzeń: standardowa ikona włączonego
        //   bluetooth,
        // - podłączone urządzenie: ikona z kropkami.

        let names;

        if (!this._bluetoothEnabled) {
            names = [
                "bluetooth-disabled-symbolic",
                "bluetooth-hardware-disabled-symbolic"
            ];
        } else if (this._bluetoothConnected) {
            names = [
                "bluetooth-acquiring-symbolic",
                "bluetooth-active-symbolic"
            ];
        } else {
            names = [
                "bluetooth-active-symbolic",
                "bluetooth-symbolic"
            ];
        }

        this._bluetoothIcon.set_icon_name(
            this._pickIcon(
                names,
                this._bluetoothEnabled ?
                    "bluetooth-active-symbolic" :
                    "bluetooth-disabled-symbolic"
            )
        );
    }

    // =========================================
    // URUCHAMIANIE POLECEŃ
    // =========================================

    _runCommand(args, callback) {
        if (this._removed)
            return;

        let process;

        try {
            process = Gio.Subprocess.new(
                args,
                Gio.SubprocessFlags.STDOUT_PIPE |
                Gio.SubprocessFlags.STDERR_PIPE
            );
        } catch (e) {
            if (callback)
                callback(false, "", e.message);

            return;
        }

        process.communicate_utf8_async(
            null,
            null,
            (source, result) => {
                if (this._removed)
                    return;

                try {
                    let output =
                        source.communicate_utf8_finish(result);

                    let success = source.get_successful();

                    let stdout = output[0] || "";
                    let stderr = output[1] || "";

                    if (callback)
                        callback(success, stdout, stderr);
                } catch (e) {
                    if (callback)
                        callback(false, "", e.message);
                }
            }
        );
    }

    // =========================================
    // ODŚWIEŻANIE
    // =========================================

    _refresh() {
        this._readVolume();
        this._readMute();
        if (!this._nmClient)
            this._readNetwork();

        this._syncBluetooth();
        this._refreshBrightness();
        this._readPowerProfile();
    }

    // =========================================
    // ODCZYT GŁOŚNOŚCI
    // =========================================

    _readVolume() {
        this._runCommand(
            [
                "pactl",
                "get-sink-volume",
                "@DEFAULT_SINK@"
            ],
            (success, stdout) => {
                if (!success)
                    return;

                let match = stdout.match(/(\d+)%/);

                if (!match)
                    return;

                this._volume = Math.min(
                    VOLUME_MAX,
                    parseInt(match[1])
                );

                this._updating = true;

                this._volumeSlider.setValue(
                    this._volume / VOLUME_MAX
                );

                this._volumePercent.set_text(
                    this._volume + "%"
                );

                this._updating = false;

                this._updateIcon();
            }
        );
    }

    // =========================================
    // ODCZYT WYCISZENIA
    // =========================================

    _readMute() {
        this._runCommand(
            [
                "pactl",
                "get-sink-mute",
                "@DEFAULT_SINK@"
            ],
            (success, stdout) => {
                if (!success)
                    return;

                this._muted =
                    stdout.indexOf("yes") !== -1;

                this._updateIcon();
            }
        );
    }

    // =========================================
    // ZMIANA GŁOŚNOŚCI
    // =========================================

    _setVolume(value) {
        this._runCommand(
            [
                "pactl",
                "set-sink-volume",
                "@DEFAULT_SINK@",
                value + "%"
            ],
            null
        );
    }

    // =========================================
    // WYCISZENIE (KLIKNIĘCIE IKONY GŁOŚNIKA)
    // =========================================

    _toggleMute() {
        if (this._removed)
            return;

        this._muted = !this._muted;

        this._updateIcon();

        this._runCommand(
            [
                "pactl",
                "set-sink-mute",
                "@DEFAULT_SINK@",
                this._muted ? "1" : "0"
            ],
            null
        );
    }

    // =========================================
    // AKTUALIZACJA IKONY APLETU I GŁOŚNIKA
    // =========================================

    _updateIcon() {
        let name;

        if (this._muted || this._volume === 0)
            name = "audio-volume-muted-symbolic";
        else if (this._volume < 35)
            name = "audio-volume-low-symbolic";
        else if (this._volume < 70)
            name = "audio-volume-medium-symbolic";
        else
            name = "audio-volume-high-symbolic";

        // Ikona na panelu zmienia się tylko, gdy nie ma ikony menu

        if (!this._panelIconName)
            this.set_applet_icon_symbolic_name(name);

        if (this._speakerIcon)
            this._speakerIcon.set_icon_name(name);
    }

    // =========================================
    // KLIKNIĘCIE APLETU
    // =========================================

    on_applet_clicked(event) {
        this.menu.toggle();
    }

    // =========================================
    // USUWANIE APLETU
    // =========================================

    on_applet_removed_from_panel() {
        this._removed = true;

        this._saveState();

        this._cleanupThemeMode();

        this._stopTemperatureUpdates();

        // Timery GLib

        [
            "_mixerTimeoutId", "_mixerRefreshId", "_brightnessApplyId",
            "_bluetoothDebounceId", "_outputRefreshA", "_outputRefreshB",
            "_networkPollId", "_restoreSourceId"
        ].forEach((property) => this._clearSource(property));

        // Obiekty z sygnałami: [pole z obiektem, pole(a) z identyfikatorami]

        [
            ["_powerProxy", "_powerProxySignal"],
            ["_brightnessProxy", "_brightnessProxySignal"],
            ["_batteryProxy", "_batterySignal"],
            ["_nmClient", "_nmClientSignals"],
            ["_mixer", "_mixerSignals"]
        ].forEach(([object, signals]) => {
            if (!this[object])
                return;

            [].concat(this[signals]).forEach((id) => {
                try {
                    this[object].disconnect(id);
                } catch (e) {}
            });

            if (object === "_mixer") {
                try {
                    this._mixer.close();
                } catch (e) {}
            }

            this[object] = null;
        });

        this._nmClientSignals = [];
        this._mixerSignals = [];

        // Subskrypcje sygnałów BlueZ na magistrali systemowej

        [
            this._bluetoothSignalId,
            this._bluetoothSignalAdded,
            this._bluetoothSignalOwner
        ].forEach((id) => {
            try {
                if (id)
                    Gio.DBus.system.signal_unsubscribe(id);
            } catch (e) {}
        });

        this._bluetoothSignalId = 0;
        this._bluetoothSignalAdded = 0;
        this._bluetoothSignalOwner = 0;

        // Okna popup i podpowiedzi

        this._hideThemeConfigBubble();
        this._hideOutputList();

        if (this._wifiPopup)
            this._wifiPopup.hide();

        this._tooltips.forEach((tooltip) => {
            try {
                tooltip.destroy();
            } catch (e) {}
        });

        this._tooltips = [];

        if (this.menu)
            this.menu.destroy();
    }
}

// =============================================
// URUCHOMIENIE APLETU
// =============================================

function main(metadata, orientation, panelHeight, instanceId) {
    return new ControlCenterApplet(
        metadata,
        orientation,
        panelHeight,
        instanceId
    );
}
