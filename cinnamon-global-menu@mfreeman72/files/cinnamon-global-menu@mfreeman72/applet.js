// -*- mode: js; js-indent-level: 4; indent-tabs-mode: nil -*-
//
// Global Menu — a macOS-style global menu bar for the Cinnamon panel.
//
// The focused window's application menu is read over D-Bus (com.canonical.dbusmenu,
// the protocol Unity and vala-panel-appmenu use) and rendered in the panel: the
// application name in bold on the left, then the application's top level menus.
//
// The application pushes changes over D-Bus, so items that are added, removed,
// greyed out, toggled or relabelled update in the panel without reopening.

const Applet = imports.ui.applet;
const ByteArray = imports.byteArray;
const Cinnamon = imports.gi.Cinnamon;
const Clutter = imports.gi.Clutter;
const Gdk = imports.gi.Gdk;
const GLib = imports.gi.GLib;
const Gio = imports.gi.Gio;
const Gtk = imports.gi.Gtk;
const Main = imports.ui.main;
const MessageTray = imports.ui.messageTray;
const Meta = imports.gi.Meta;
const PopupMenu = imports.ui.popupMenu;
const Settings = imports.ui.settings;
const DocInfo = imports.misc.docInfo;
const GnomeSession = imports.misc.gnomeSession;
const ScreenSaver = imports.misc.screenSaver;
const Extension = imports.ui.extension;
const SignalManager = imports.misc.signalManager;
const St = imports.gi.St;
const Util = imports.misc.util;

const UUID = 'cinnamon-global-menu@mfreeman72';
const Gettext = imports.gettext;

Gettext.bindtextdomain(UUID, GLib.get_home_dir() + '/.local/share/locale');

function _(text) {
    return Gettext.dgettext(UUID, text);
}

// Cinnamon 6.8 loads xlet modules through getCurrentExtension().imports.
// Older Cinnamon versions load them through the xlet loader's old module
// function; keep both paths so the applet works on each supported release.
const currentExtension = typeof Extension.getCurrentExtension === 'function'
    ? Extension.getCurrentExtension() : null;
const legacyLoader = typeof require === 'function' ? require : null;

function localModule(path) {
    if (currentExtension && currentExtension.imports)
        return currentExtension.imports[path.replace(/^\.\//, '')];
    if (!legacyLoader)
        throw new Error(`Global Menu: cannot load ${path}`);
    return legacyLoader(path);
}

const { MenuClient } = localModule('./dbusmenu');
const { GtkMenuClient, themeIconName } = localModule('./gtkmenu');
const { Registrar, makeDirectoryAsync, writeTextFile } = localModule('./registrar');

// How long to coalesce menu tree changes before touching the panel.
const UPDATE_DELAY_MS = 30;

// How long to wait before rebuilding the rows of a menu that is already open.
// Rebuilding them tears the actors out from under the pointer while the menu is
// being painted and hovered, which is what the GJS "paint(), a vfunc" storm
// came from while sweeping through a large menu bar.  The wait is reset by each
// change, so the rows are rebuilt once the application has stopped changing
// them, rather than between every two submenus.  It is short: the rows of a
// menu are built before it opens, so a rebuild here only puts in what the
// application answered while the menu was already on the screen.
const OPEN_MENU_REFILL_DELAY_MS = 120;

// How long to wait before building the next menu of the bar ahead of time, and
// between asking the application for a menu and building its rows (see
// _warmStep).  A menu that is built in one step of its own is never built in
// the step that opens it, which is what made a large menu look like it was
// being made after the click.
const PREWARM_GAP_MS = 60;

// How long a menu must stay open before the application is asked for it
// (AboutToShow).  Sweeping the pointer across the menu bar opens each menu for
// a moment; asking for every one of them sends a burst of requests to the
// application and can hold it up (DaVinci Resolve's window goes black).  A
// menu that the pointer rests on is asked as usual.
const ABOUT_TO_SHOW_DELAY_MS = 50;

// How long to wait before trying again for the menu's modal grab, and how
// many times to try.  Another program can hold the pointer or the keyboard for
// a moment, which makes Cinnamon's grab fail and leaves the menu open without
// the event handling that closes it and keeps a click from opening the next
// menu.  Retrying gets the grab back instead of leaving the menu bar in the
// wrong click mode until Cinnamon is restarted.
const GRAB_RETRY_MS = 50;
const GRAB_RETRY_MAX = 12;
const HOVER_DELAY_DEFAULT_MS = 200;
const TYPE_AHEAD_TIMEOUT_MS = 900;
const HELP_SEARCH_RESULT_LIMIT = 40;

// How long a focused window may take to show menus before the panel falls back
// to the most recent window with a menu that is still running.
const MENU_FALLBACK_DELAY_MS = 150;

// How many recently focused menu windows the panel remembers for that fallback.
const MENU_HISTORY_MAX = 12;

// How long to look for a window an activated menu entry opens, and how often.
// The panel activates the entry over D-Bus, so the application has no user
// event of its own: the window it opens carries an old _NET_WM_USER_TIME and
// Muffin's focus stealing prevention leaves it behind the window the menu came
// from.  Raising it with the panel's own timestamp gives it the place the
// application's own menu would have given it.
const ACTION_WINDOW_WATCH_MS = 2000;
const ACTION_WINDOW_POLL_MS = 50;

// How many applications' menus are remembered on disk (see _saveMenuMemory).
const MEMORY_APPS_MAX = 8;

// How long to keep looking for the desktop window after login.  Cinnamon starts
// its applets before Nemo has drawn the desktop, and once the session is up
// nothing changes the focus any more, so without this the panel stayed empty
// until the desktop was clicked.
const STARTUP_RETRY_MS = 1000;
const STARTUP_RETRIES = 60;

// How long to wait before asking a window for its menus again.
const RETRY_MS = 400;

// An entry that opens the application's settings.  macOS keeps it in the
// application menu ("Settings…"), under "About".
const PREFERENCE_LABEL = /^(preferences?|settings|options|application settings)$/i;

// A hamburger menu holds every command of the application in one menu.  A menu
// bar keeps them in File, Edit and View instead, sorted by what they do.
const HAMBURGER_MENUS = [
    { label: 'File', words: /\b(open|save|import|export|new|print|recent|close|load|download|upload|rename|share|attach|properties)\b/i },
    { label: 'Edit', words: /\b(undo|redo|copy|paste|move|select|cut|search|find|delete|repeat|insert|duplicate|overwrite|write|remove|history|clear|replace|comment)\b/i },
    { label: 'View', words: /\b(view|reload|refresh|full|screen|fullscreen|zoom|style|page|show|normal|layout|sidebar|toolbar|status|sort|columns|grid)\b/i },
];

// The names of menus a menu bar usually has, in the order they appear.
// These stay before the application's own menus, and Help is always last
// (see _orderMenus).
const COMMON_MENU_NAMES = [
    'file', 'edit', 'view', 'options', 'search', 'tools', 'window', 'playback',
];

// The parts of a path that name no program (see _nameFromArgv).
const GENERIC_PATH_WORDS = new Set(['usr', 'lib', 'lib64', 'libexec', 'bin', 'sbin',
    'share', 'opt', 'snap', 'local', 'python', 'python3', 'python2',
    'main', 'app', 'run', 'env', 'flatpak', 'application',
    'applications', 'source', 'src']);

// The entries that belong in Help.  These match the whole label rather than a
// word in it: "Report a Problem" is help, "Show Report" is not, and a row
// merely mentioning a release or a version usually opens the application's own
// About window, which macOS keeps in the application menu.
const HELP_LABELS = new RegExp('^(' + [
    'help( contents?)?',
    'keyboard shortcuts?', 'shortcuts', 'documentation', 'manual', 'handbook',
    'user guide', 'getting started',
    'online help', 'support', 'get help', 'help (on|with) .*',
    'report (a |an )?(problem|bug|issue)',
    'send (feedback|us feedback)', 'give feedback', 'feedback',
    'suggest (a )?feature', 'troubleshooting',
    'release notes', 'what(’|\')?s new', 'check for updates?',
    'search( the)? (help|documentation)', 'visit (the )?(website|home ?page)',
    'about this (app|application|program)',
].join('|') + ')$', 'i');

// The entries a Help menu links to: the application's community, its forums and
// its donation page.  These are matched as words anywhere in the label, because
// applications name them after themselves ("Lutris forums", "Join our
// Discord", "Make a donation") rather than using one fixed wording.  Only a
// hamburger menu is searched for them: a menu bar's History menu lists the pages
// the user has visited, so "Facebook" there is a place they went and not a link
// the application offers.
const HELP_LINK_WORDS = new RegExp('\\b(' + [
    'forums?',
    'donat(e|es|ed|ing|ion|ions)',
    'discord', 'reddit', 'mastodon', 'bluesky', 'twitter', 'facebook',
    'youtube', 'instagram', 'telegram', 'patreon', 'ko-fi',
    'website', 'wiki', 'blogs?', 'newsletter', 'mailing list', 'community',
    'gitter', 'irc',
].join('|') + ')\\b', 'i');

// How many recently used applications the system menu keeps, and how many recent
// documents and network locations it lists.
const RECENT_APPS_MAX = 6;
const RECENT_DOCUMENTS_MAX = 10;
const RECENT_LOCATIONS_MAX = 6;

// The history of recently used applications is written after this pause.
const RECENT_APPS_SAVE_DELAY_MS = 2000;

// Recently used URIs of these schemes are network locations, not documents.
const NETWORK_SCHEMES = ['smb', 'sftp', 'ftp', 'ftps', 'nfs', 'dav', 'davs',
    'mtp', 'afp', 'ssh'];

/**
 * cleanLabel:
 * Menu labels mark their mnemonic character with an underscore (dbusmenu) or
 * an ampersand (Qt); the panel shows plain text, like macOS.  An escaped pair
 * stands for the character itself, and an ampersand followed by a space is a
 * plain "and", as in "Save & Close".
 */
function cleanLabel(label) {
    if (typeof label !== 'string')
        return '';
    if (label.indexOf('_') === -1 && label.indexOf('&') === -1)
        return label;

    return label
        .replace(/__/g, '\u0001')
        .replace(/_/g, '')
        .replace(/\u0001/g, '_')
        .replace(/&&/g, '\u0002')
        .replace(/&(?=\S)/g, '')
        .replace(/\u0002/g, '&');
}

/**
 * menuText:
 * A menu label without the ellipsis that marks an entry asking for something
 * ("Open…"), for matching against the words the applet knows.
 */
function menuText(label) {
    return cleanLabel(label).replace(/\s*(…|\.\.\.)\s*$/, '').trim();
}

/**
 * menuTitle / menuKey:
 * The panel builds File, Edit, View, Help and Options menus itself from a
 * hamburger menu.  They show in the user's language, while the English name
 * stays the key the panel orders and matches its menus by.
 */
function menuTitle(label) {
    switch ((label || '').toLowerCase()) {
    case 'file': return _('File');
    case 'edit': return _('Edit');
    case 'view': return _('View');
    case 'help': return _('Help');
    case 'options': return _('Options');
    default: return label;
    }
}

function menuKey(item) {
    if (!item)
        return '';
    if (item.__menuKey)
        return item.__menuKey;
    return cleanLabel(item.label || '').trim().toLowerCase();
}

// Keys GTK names in full get the short name a menu uses, so a row stays narrow:
// "Shift+Esc" fits where "Shift+Escape" does not.  The mark a key carries is
// used where GTK names it in full - "Ctrl+\", not "Ctrl+Backslash" - because
// that is what the key says.
const SHORT_KEY_NAMES = new Map([
    [Gdk.KEY_Escape, 'Esc'],
    [Gdk.KEY_Return, 'Ent'],
    [Gdk.KEY_KP_Enter, 'Ent'],
    [Gdk.KEY_BackSpace, 'Back'],
    [Gdk.KEY_Delete, 'Del'],
    [Gdk.KEY_backslash, '\\'],
]);

/**
 * formatAccel:
 * Turn a GTK accelerator ("<Primary>q") into the text shown on the right of a
 * menu item ("Ctrl+Q").
 *
 * A few keys get their short name, so a shortcut with several modifiers does
 * not push the text of the row to the left.
 */
function formatAccel(accel) {
    if (!accel)
        return '';
    try {
        const [key, modifiers] = Gtk.accelerator_parse(accel);
        if (!key)
            return plainAccel(accel);

        const label = Gtk.accelerator_get_label(key, modifiers);
        if (!label)
            return plainAccel(accel);

        const short = SHORT_KEY_NAMES.get(key);
        if (!short)
            return label;

        // Only the name of the key is replaced: the modifiers keep the names
        // of the user's language.
        const plus = label.lastIndexOf('+');
        return plus === -1 ? short : label.slice(0, plus + 1) + short;
    } catch (e) {
        return plainAccel(accel);
    }
}

// How the modifier keys are written when GTK cannot read an accelerator.
const ACCEL_MODIFIERS = {
    primary: 'Ctrl', control: 'Ctrl', ctrl: 'Ctrl',
    shift: 'Shift',
    alt: 'Alt', mod1: 'Alt',
    super: 'Super', win: 'Super', mod4: 'Super', meta: 'Super',
};

// The keys a program can name, and the mark each one carries.
const ACCEL_KEYS = {
    escape: 'Esc', esc: 'Esc', return: 'Ent', enter: 'Ent', kp_enter: 'Ent',
    backspace: 'Back', delete: 'Del', del: 'Del', tab: 'Tab', space: 'Space',
    comma: ',', period: '.', semicolon: ';', slash: '/', backslash: '\\',
    bracketleft: '[', bracketright: ']', grave: '`', equal: '=',
    apostrophe: "'", plus: '+', minus: '-',
};

/**
 * plainKey:
 * The text of a key a program names ("backslash", "BackSpace", "q").
 */
function plainKey(name) {
    const named = ACCEL_KEYS[name.toLowerCase()];
    return named || (name.length === 1 ? name.toUpperCase() : name);
}

/**
 * plainAccel:
 * The readable text of an accelerator GTK cannot read.
 *
 * GTK wants the name of a key, not the mark on it ("comma", not ","), and a
 * program may send something it does not know.  Both forms are named here, the
 * one GTK writes ("<Primary><Shift>backslash") and the text a program prints in
 * its own menu ("Ctrl+Backslash"), so no row shows a name like "<Primary>" -
 * that is GTK's name for the Ctrl key of the desktop, and it says nothing to
 * the person reading the menu.
 */
function plainAccel(accel) {
    if (typeof accel !== 'string')
        return '';

    const text = accel.trim();
    if (!text)
        return '';

    // The text form: the modifiers and the key, joined by plus signs.  The key
    // comes last, and "Ctrl++" keeps its own plus sign as the key.
    if (text.indexOf('<') === -1 && text.indexOf('+') !== -1) {
        const parts = text.split('+');
        const key = parts.pop() || '+';
        const names = parts.filter(part => part.trim())
            .map(part => ACCEL_MODIFIERS[part.trim().toLowerCase()] || part.trim());
        return names.concat([plainKey(key)]).join('+');
    }

    let prefix = '';
    const rest = text.replace(/<([^>]+)>/g, (all, name) => {
        const modifier = ACCEL_MODIFIERS[name.trim().toLowerCase()];
        if (modifier)
            prefix += modifier + '+';
        return '';
    }).trim();

    if (!rest)
        return prefix.replace(/\+$/, '');

    return prefix + plainKey(rest);
}

/**
 * isLeafItem:
 * An entry that runs something, rather than a separator or a menu.
 *
 * dbusmenu leaves the type property out for an ordinary item (Qt does), so the
 * shape of the tree decides, not the type alone.
 */
function isLeafItem(item) {
    return !!item
        && item.type !== 'separator'
        && item.childrenDisplay !== 'submenu'
        && !(item.children && item.children.length);
}

/**
 * isSubmenuItem:
 * An entry that opens a submenu.  dbusmenu leaves the type property out on
 * some applications' submenus (Chrome does), so the tree shape counts too.
 */
function isSubmenuItem(item) {
    return !!item
        && (item.type === 'submenu' || item.childrenDisplay === 'submenu');
}

/**
 * isBlankItem:
 * A row that would show nothing: no text and no picture of its own.
 *
 * Applications keep such placeholders in their menu trees (the first row of
 * DaVinci Resolve's Help menu, and the ones its menus leave behind when an
 * entry is switched off), and drawing them puts an empty row in the menu.
 */
function isBlankItem(item) {
    if (!item || item.type === 'separator' || item.type === 'buttonRow')
        return false;

    if (item.children && item.children.length)
        return false;

    return cleanLabel(item.label || '').trim() === ''
        && !iconGIcon(item) && !item.iconName;
}

/**
 * setClient:
 * Record which application's tree an entry belongs to.
 *
 * The record is kept off the entry's own properties: the client holds the
 * entry's tree, so an entry that held the client would close a circle, and
 * describing the tree then failed (JSON.stringify throws on a cycle).  That
 * error stopped every update of the panel, so the shortcuts of a large menu
 * never came in.
 */
function setClient(item, client) {
    if (item.__client === client)
        return;
    Object.defineProperty(item, '__client',
        { value: client, writable: true, configurable: true });
}

/**
 * copyMenuItem:
 * A copy of @item with @children, keeping what the item is.
 *
 * A dbusmenu item is a class instance: its label, type, visibility, shortcut
 * and icon are getters on the prototype, filled from the properties the
 * application published.  Object.assign copies the data but not those getters,
 * so a menu rebuilt that way lost its label and was drawn as a blank button
 * (Chrome's History and Help were).  Copying the property descriptors keeps
 * the getters and the item's own data.
 */
function copyMenuItem(item, children) {
    const copy = Object.create(Object.getPrototypeOf(item));
    Object.defineProperties(copy, Object.getOwnPropertyDescriptors(item));
    copy.children = children;
    return copy;
}

/**
 * iconGIcon:
 * The image an item sends instead of the name of a theme icon.
 *
 * GTK applications name an icon the theme provides.  Qt applications whose
 * icons come from their own resources - MuseScore's menus, for one - send the
 * image itself in "icon-data": a small PNG.
 */
function iconGIcon(item) {
    const data = item.iconData;
    if (!data || data.length < 8)
        return null;
    if (data[0] !== 0x89 || data[1] !== 0x50 || data[2] !== 0x4e || data[3] !== 0x47)
        return null;

    try {
        return new Gio.BytesIcon({ bytes: new GLib.Bytes(data) });
    } catch (e) {
        return null;
    }
}

// Entries that only name an action, for applications that publish no icons at
// all.  MuseScore draws the icons of its menus from its own icon font, and the
// menu it exports over D-Bus carries nothing but labels and shortcuts, so
// without this every row of its menus would be blank.
//
// An application rarely names an action in one word - "Undo delete", "Copy
// link", "Zoom to fit" - so these names are only the start: a label that is
// none of them is matched on the actions it mentions, in FALLBACK_ACTIONS.
// The exact names are tried first because they choose the more precise picture
// ("Open Recent" gets the clock, not the folder).
const FALLBACK_ICONS = {
    'new': 'document-new',
    'new window': 'window-new',
    'new tab': 'tab-new',
    'new folder': 'folder-new',
    'open': 'document-open',
    'open recent': 'document-open-recent',
    'close': 'window-close',
    'save': 'document-save',
    'save as': 'document-save-as',
    'save a copy': 'document-save-as',
    'save to cloud': 'document-save',
    'export': ['document-send', 'document-export'],
    'import': 'document-open',
    'print': 'document-print',
    'print preview': 'document-print-preview',
    'project properties': 'document-properties',
    'properties': 'document-properties',
    'undo': 'edit-undo',
    'redo': 'edit-redo',
    'cut': 'edit-cut',
    'copy': 'edit-copy',
    'paste': 'edit-paste',
    'find': 'edit-find',
    'preferences': 'preferences-system',
    'settings': 'preferences-system',
    'fullscreen': 'view-fullscreen',
    'full screen': 'view-fullscreen',
    'keyboard shortcuts': 'preferences-desktop-keyboard-shortcuts',
};

// The actions an entry can name as part of a longer label, with the icons the
// theme draws for them.  They are tried in order, and the first one a label
// mentions wins, so "Undo delete" is an undo and not a delete: the action that
// says what the entry does comes before the ones that only name what it works
// on.  The words are matched whole, so "Rename" does not name "name" and
// "Copyright" does not name "copy".
const FALLBACK_ACTIONS = [
    [/\bundo\b/, 'edit-undo'],
    [/\bredo\b/, 'edit-redo'],
    [/\bselect all\b/, 'edit-select-all'],
    [/\bcut\b/, 'edit-cut'],
    [/\bcopy\b/, 'edit-copy'],
    [/\bduplicate\b/, 'edit-copy'],
    [/\bpaste\b/, 'edit-paste'],
    [/\b(delete|trash)\b/, 'edit-delete'],
    [/\bremove\b/, 'list-remove'],
    [/\bclear\b/, 'edit-clear'],
    [/\breplace\b/, 'edit-find-replace'],
    [/\b(find|search)\b/, 'edit-find'],
    [/\b(exit|leave) full ?screen\b/, 'view-restore'],
    [/\b(full ?screen|maximi[sz]e)\b/, 'view-fullscreen'],
    [/\bzoom in\b/, 'zoom-in'],
    [/\bzoom out\b/, 'zoom-out'],
    [/\b(zoom to fit|fit to (window|page|screen))\b/, 'zoom-fit-best'],
    [/\b(actual size|reset zoom|actual zoom)\b/, 'zoom-original'],
    [/\b(refresh|reload)\b/, 'view-refresh'],
    [/\bsave (as|a copy)\b/, 'document-save-as'],
    [/\bsave\b/, 'document-save'],
    [/\bprint preview\b/, 'document-print-preview'],
    [/\bprint\b/, 'document-print'],
    [/\bexport\b/, ['document-send', 'document-export']],
    [/\b(import|upload)\b/, 'document-open'],
    [/\bdownloads?\b/, 'folder-download'],
    [/\bsend\b/, 'document-send'],
    [/\bshare\b/, 'emblem-shared'],
    [/\bnew folder\b/, 'folder-new'],
    [/\b(open recent|recent|history)\b/, 'document-open-recent'],
    [/\bopen\b/, 'document-open'],
    [/\bnew\b/, 'document-new'],
    [/\bclose\b/, 'window-close'],
    [/\b(quit|exit)\b/, 'application-exit'],
    [/\bkeyboard shortcuts\b/, 'preferences-desktop-keyboard-shortcuts'],
    [/\b(preferences|settings|options)\b/, 'preferences-system'],
    [/\bproperties\b/, 'document-properties'],
    [/\babout\b/, 'help-about'],
    [/\bhelp\b/, 'help-browser'],
    [/\bbold\b/, 'format-text-bold'],
    [/\bitalic\b/, 'format-text-italic'],
    [/\bunderline\b/, 'format-text-underline'],
    [/\bstrikethrough\b/, 'format-text-strikethrough'],
    [/\blink\b/, 'insert-link'],
    [/\b(image|picture|photo)\b/, 'insert-image'],
    [/\bpage (setup|settings)\b/, 'document-page-setup'],
    [/\b(bulleted list|bullet list|unordered list)\b/, 'view-list'],
    [/\b(indent more|increase indent)\b/, 'format-indent-more'],
    [/\b(indent less|decrease indent)\b/, 'format-indent-less'],
    [/\b(check spelling|spell ?check|spelling)\b/, 'tools-check-spelling'],
    [/\brename\b/, 'document-edit'],
    [/\b(appearance|theme)\b/, 'preferences-desktop-theme'],
    [/\b(check for updates|updates?)\b/, 'software-update-available'],
    [/\bbookmarks\b/, 'user-bookmarks'],
    [/\bbookmark\b/, 'bookmark-new'],
    [/\bz to a\b/, 'view-sort-descending'],
    [/\ba to z\b/, 'view-sort-ascending'],
    [/\bsort descending\b/, 'view-sort-descending'],
    [/\bsort\b/, 'view-sort-ascending'],
    [/\bgo back\b/, 'go-previous'],
    [/\bgo forward\b/, 'go-next'],
    [/\bprevious\b/, 'go-previous'],
    [/\bnext\b/, 'go-next'],
    [/\b(move up|bring to front)\b/, 'go-up'],
    [/\b(move down|send to back)\b/, 'go-down'],
    [/\bhome\b/, 'go-home'],
    [/\badd\b/, 'list-add'],
];

const fallbackIconResult = new Map();

/**
 * fallbackIconName:
 * The icon theme's picture of an action an entry only names.
 */
function fallbackIconName(label) {
    const key = cleanLabel(label || '')
        .replace(/\u2026$|\.\.\.$/, '')
        .trim()
        .toLowerCase();

    if (fallbackIconResult.has(key))
        return fallbackIconResult.get(key);

    // The whole label names an action exactly, or - for the long labels
    // applications write - one of the actions it mentions.
    let names = FALLBACK_ICONS[key];
    if (!names) {
        const action = FALLBACK_ACTIONS.find(([pattern]) => pattern.test(key));
        names = action ? action[1] : '';
    }

    // An action may have more than one icon name: not every theme carries all
    // of them (Mint-Y has document-send but not document-export).  The
    // symbolic variant wins, so the icon is drawn in the menu's text colour
    // like the theme's own menu icons instead of in its own palette.
    const candidates = [];
    for (const base of [].concat(names || []))
        candidates.push(base + '-symbolic', base);

    const found = themeIconName(candidates) || '';
    fallbackIconResult.set(key, found);
    return found;
}

// Symbolic icons for the rows the applet adds to its own menus.  Each row
// lists preferred names first; the first icon the theme carries is used, so
// an entry never shows a missing-image placeholder.
const APPLET_ICONS = {
    about: ['help-about-symbolic', 'help-browser-symbolic', 'computer-symbolic'],
    settings: ['preferences-system-symbolic', 'emblem-system-symbolic'],
    preferences: ['preferences-system-symbolic', 'emblem-system-symbolic'],
    software: ['system-software-install-symbolic', 'system-software-install', 'applications-system-symbolic'],
    recent: ['document-open-recent-symbolic', 'document-open-recent'],
    recentApp: ['application-x-executable-symbolic', 'application-x-executable', 'system-run-symbolic'],
    recentFile: ['text-x-generic-symbolic', 'text-x-generic', 'document-open-recent-symbolic'],
    recentLocation: ['folder-remote-symbolic', 'folder-remote', 'network-workgroup-symbolic'],
    clearRecent: ['edit-clear-all-symbolic', 'edit-clear-symbolic', 'user-trash-symbolic'],
    forceQuit: ['process-stop-symbolic', 'window-close-symbolic'],
    sleep: ['system-suspend-symbolic', 'weather-clear-night-symbolic', 'night-light-symbolic'],
    restart: ['system-reboot-symbolic', 'view-refresh-symbolic'],
    shutdown: ['system-shutdown-symbolic', 'system-shutdown'],
    lock: ['system-lock-screen-symbolic', 'changes-prevent-symbolic'],
    logout: ['system-log-out-symbolic', 'application-exit-symbolic'],
    minimize: ['window-minimize-symbolic', 'window-restore-symbolic'],
    showAll: ['view-restore-symbolic', 'window-restore-symbolic'],
    quit: ['application-exit-symbolic', 'window-close-symbolic'],
};

function appletIcon(key) {
    return themeIconName(APPLET_ICONS[key] || []) || '';
}

/**
 * isAboutItem:
 * An entry that opens the application's "About" window.
 */
function isAboutItem(item) {
    return /\babout\b/i.test(cleanLabel(item.label || ''));
}

/**
 * isQuitItem:
 * A menu entry that ends the application: "Quit" and "Exit".  The menu
 * clients do not keep action names in the tree they build, so the label is
 * what we have to go by.
 *
 * "Close" is mostly not one of them.  It closes a window or a document, which
 * is not the same thing: LibreOffice's File → Close closes the document and
 * goes back to the Start Center, while its Quit ends the whole program.  A
 * Close entry with the shortcut of a Quit is the exception (see
 * quitsWithCtrlQ).
 */
function isQuitItem(item) {
    if (!isLeafItem(item))
        return false;
    const label = cleanLabel(item.label || '').trim();
    if (!/\b(quit|exit)\b/i.test(label))
        return false;
    // A file name can contain the word ("quit-notes.txt"); a Quit command
    // starts with it without a file extension, or carries Ctrl+Q.
    return (/^(quit|exit)\b/i.test(label)
            && !/\.[a-z0-9]{1,8}$/i.test(label))
        || isQuitAccel(item.accel);
}

/**
 * isQuitAccel:
 * Whether @accel is Ctrl+Q, the shortcut programs usually give Quit.
 *
 * Applications send an accelerator in GTK's notation ("<Primary>q") or as the
 * text Qt puts on screen ("Ctrl+Q"); gtk_accelerator_parse() reads both.
 */
function isQuitAccel(accel) {
    if (!accel)
        return false;
    try {
        // The same shortcut can be written in more than one way ("<Primary>q",
        // "Ctrl+Q"), and the key of the text form comes out in another case,
        // so the two are compared as the label a user reads.
        const [key, mods] = Gtk.accelerator_parse(accel);
        const [quitKey, quitMods] = Gtk.accelerator_parse('<Primary>q');

        if (key && quitKey)
            return Gtk.accelerator_get_label(key, mods)
                === Gtk.accelerator_get_label(quitKey, quitMods);

        // A shortcut GTK cannot read is the text Qt shows, "Ctrl+Q"; it is
        // compared as text.
        return /^(ctrl|control|primary)\s*\+\s*q$/i.test(accel.trim());
    } catch (e) {
        return false;
    }
}

/**
 * quitsWithCtrlQ:
 * A Close entry that ends the whole program.
 *
 * A program can name its Quit row after what it does to its windows:
 * Document Viewer's "Close all windows" closes every window and ends the
 * program, and it carries Ctrl+Q.  The shortcut is what tells: a Close row
 * with another shortcut closes one window (Ctrl+W in most programs), and the
 * file manager's "Close all windows" is left alone, because the desktop it
 * draws has to keep running (see _leavesQuitRowOut).
 */
function quitsWithCtrlQ(item) {
    return isLeafItem(item)
        && /\bclose\b/i.test(cleanLabel(item.label || ''))
        && isQuitAccel(item.accel);
}

/**
 * isQuitLikeItem:
 * A row the panel treats as the application's Quit.
 */
function isQuitLikeItem(item) {
    return isQuitItem(item) || quitsWithCtrlQ(item);
}

/**
 * isPreferenceItem:
 * An entry that opens the application's settings, in the forms applications
 * label it: "Preferences", "Settings", "Options" or "Application Settings".
 * A menu with the same name is not one: it only groups other entries.
 */
function isPreferenceItem(item) {
    if (!isLeafItem(item))
        return false;

    const label = menuText(item.label);
    return PREFERENCE_LABEL.test(label);
}

/**
 * isTitleMenuLabel:
 * Whether @label names the application @name, which is what the menu an
 * application exports for itself is called.
 *
 * The panel's name for a window can carry more than the program: a window the
 * window tracker could not match to a desktop file is named after its title,
 * so "DaVinci Resolve - New Project 1" stands for the "DaVinci Resolve" menu.
 * The menu's own name has to be a prefix of it, ending at a word boundary.
 */
function isTitleMenuLabel(label, name) {
    const clean = cleanLabel(label || '').trim().toLowerCase();
    if (!clean || clean.length < 3 || !name)
        return false;

    if (clean === name)
        return true;

    if (name.indexOf(clean) !== 0)
        return false;

    return !/[a-z0-9]/.test(name.charAt(clean.length));
}

/**
 * isHelpItem:
 * The entry that opens the application's help.  It is not a menu of its own,
 * so an application without a Help menu (a header bar menu, among them) gets
 * one built around it.
 */
function isHelpItem(item) {
    if (!isLeafItem(item))
        return false;

    const label = menuText(item.label);
    return /^help$/i.test(label);
}

/**
 * isHelpContentItem:
 * An entry that belongs in Help rather than among the application's commands:
 * the list of keyboard shortcuts, the program's documentation and the other
 * entries a Help menu holds, which header bar applications keep in their
 * hamburger menu.  macOS keeps them in Help.
 *
 * @links also matches the community links of HELP_LINK_WORDS.  Only a
 * hamburger menu is searched for those: its rows are the application's own
 * commands, while a menu bar's History menu holds whatever the user visited.
 */
function isHelpContentItem(item, links) {
    if (!isLeafItem(item) || isAboutItem(item) || isPreferenceItem(item))
        return false;

    const label = menuText(item.label);
    return HELP_LABELS.test(label) || (!!links && HELP_LINK_WORDS.test(label));
}

/**
 * hamburgerMenuLabel:
 * The menu of a menu bar a row of a hamburger menu belongs in, or an empty
 * string when its label names none of them.
 */
function hamburgerMenuLabel(item) {
    if (!item || !item.label)
        return '';

    const label = cleanLabel(item.label);
    for (const menu of HAMBURGER_MENUS) {
        if (menu.words.test(label))
            return menu.label;
    }

    return '';
}

/**
 * wmClassTokens:
 * The words of a window class that can name a program: "Free" and "desktop"
 * say nothing, "freebuff" names the desktop file.
 */
const GENERIC_WM_CLASS_WORDS = new Set(['desktop', 'server', 'client', 'application',
    'app', 'default', 'window', 'gtk', 'gtk2', 'gtk3', 'gtk4', 'qt', 'qt5', 'qt6',
    'python', 'python2', 'python3', 'x11', 'xorg', 'electron', 'chromium']);

function wmClassTokens(wmClass) {
    return (wmClass || '').toLowerCase().split(/[-_.]+/)
        .filter(token => token.length >= 4 && !GENERIC_WM_CLASS_WORDS.has(token));
}

/**
 * MenuClickManager:
 * A PopupMenuManager that follows the "Menu clicking" setting.
 *
 * The stock manager moves the open menu to whichever button the pointer enters,
 * which a panel applet never does: each applet has its own manager, and the
 * grab of the open menu keeps the buttons of the other applets out of it, so a
 * click is what opens the next menu.  This menu bar has one manager for all of
 * its buttons, so that stock rule would move the menu as the pointer passes
 * along the bar, and a single click would look like it moved the menu by
 * itself.  "Mac-like" is the mode that asks for that.  Panel extensions work
 * on the same events and the same registered menus, so nothing here has to
 * know about them.
 */
var MenuClickManager = class MenuClickManager extends PopupMenu.PopupMenuManager {
    _init(owner) {
        super._init(owner);
        this._grabRetryId = 0;
        this._grabRetryCount = 0;
        this._hoverSwitchId = 0;
        this._hoverMenu = null;
        this._typeAheadBuffer = '';
        this._typeAheadTimeoutId = 0;
    }

    addMenu(menu, position) {
        super.addMenu(menu, position);
        if (menu.sourceActor) {
            this._signals.connect(menu.sourceActor, 'leave-event',
                () => this._onMenuSourceLeave(menu));
        }
    }

    _hoverDelay() {
        const value = Number(this._owner && this._owner.hoverDelay);
        if (!Number.isFinite(value))
            return HOVER_DELAY_DEFAULT_MS;
        return Math.max(0, Math.min(1000, value));
    }

    _cancelHoverSwitch() {
        if (this._hoverSwitchId) {
            GLib.source_remove(this._hoverSwitchId);
            this._hoverSwitchId = 0;
        }
        this._hoverMenu = null;
    }

    _onMenuSourceLeave(menu) {
        if (this._hoverMenu === menu)
            this._cancelHoverSwitch();
    }

    _switchToSource(menu) {
        return super._onMenuSourceEnter(menu);
    }

    _resetTypeAhead() {
        if (this._typeAheadTimeoutId) {
            GLib.source_remove(this._typeAheadTimeoutId);
            this._typeAheadTimeoutId = 0;
        }
        this._typeAheadBuffer = '';
    }

    _resetTypeAheadTimeout() {
        if (this._typeAheadTimeoutId) {
            GLib.source_remove(this._typeAheadTimeoutId);
            this._typeAheadTimeoutId = 0;
        }
        this._typeAheadTimeoutId = GLib.timeout_add(GLib.PRIORITY_DEFAULT,
            TYPE_AHEAD_TIMEOUT_MS, () => {
                this._typeAheadTimeoutId = 0;
                this._typeAheadBuffer = '';
                return GLib.SOURCE_REMOVE;
            });
    }

    _onTypeAheadKey(event) {
        if (!this.grabbed || !this._activeMenu)
            return null;
        const focus = global.stage.key_focus;
        if (focus && (focus instanceof St.Entry || focus._globalmenuSearchEntry))
            return null;

        const mods = event.get_state();
        const blocking = Clutter.ModifierType.CONTROL_MASK
            | Clutter.ModifierType.MOD1_MASK
            | Clutter.ModifierType.SUPER_MASK;
        if (mods & blocking)
            return null;

        const symbol = event.get_key_symbol();
        if (symbol === Clutter.KEY_BackSpace) {
            if (!this._typeAheadBuffer)
                return null;
            this._typeAheadBuffer = '';
            this._resetTypeAheadTimeout();
            return Clutter.EVENT_STOP;
        }

        let unicode = 0;
        try {
            unicode = Gdk.keyval_to_unicode(symbol);
        } catch (e) {
            unicode = 0;
        }
        if (!unicode || unicode < 32 || unicode === 127)
            return null;

        const char = String.fromCharCode(unicode);
        if (char === ' ' && !this._typeAheadBuffer)
            return null;

        const items = this._typeAheadItems(this._activeMenu);
        if (!items.length)
            return null;

        const next = this._typeAheadBuffer + char;
        let match = items.find(entry =>
            entry.label.toLowerCase().startsWith(next.toLowerCase()));
        let buffer = next;
        if (!match && this._typeAheadBuffer) {
            buffer = char;
            match = items.find(entry =>
                entry.label.toLowerCase().startsWith(char.toLowerCase()));
        }

        this._typeAheadBuffer = buffer;
        this._resetTypeAheadTimeout();
        if (match && match.item.actor && !match.item.actor.is_finalized())
            match.item.actor.grab_key_focus();
        return Clutter.EVENT_STOP;
    }

    _typeAheadItems(menu) {
        const items = [];
        const add = item => {
            if (!item || !item.actor || item.actor.is_finalized())
                return;
            if (item instanceof PopupMenu.PopupMenuSection) {
                for (const child of item._getMenuItems ? item._getMenuItems() : [])
                    add(child);
                return;
            }
            if (!(item instanceof PopupMenu.PopupBaseMenuItem))
                return;
            if (!item.actor.visible || item.sensitive === false)
                return;
            if (item.actor._globalmenuSearchRow)
                return;
            const label = item.label && typeof item.label.get_text === 'function'
                ? item.label.get_text() : '';
            if (label)
                items.push({ item, label });
        };
        if (menu._getMenuItems) {
            for (const item of menu._getMenuItems())
                add(item);
        }
        if (menu._section && menu._section._getMenuItems) {
            for (const item of menu._section._getMenuItems())
                add(item);
        }
        return items;
    }

    _onMenuOpenState(menu, open) {
        if (open) {
            this._cancelHoverSwitch();
            this._resetTypeAhead();
        }
        super._onMenuOpenState(menu, open);
    }

    _changeMenu(newMenu) {
        this._cancelHoverSwitch();
        this._resetTypeAhead();
        super._changeMenu(newMenu);
    }

    /**
     * _grab:
     * Take the modal grab a menu needs, with fallbacks for a failed grab.
     *
     * A program can hold the X keyboard, or the pointer for a moment.  DaVinci
     * Resolve keeps the keyboard after some menu requests, and Cinnamon's
     * full modal grab then fails.  A menu still works from the pointer without
     * the keyboard, so try a pointer-only grab at once; an application holding
     * the pointer is usually done in a moment, so retry the normal grab for a
     * short time.  If no grab can be had, close the menu rather than leave it
     * on screen without its event handling: that made every later click look
     * like it switched menus on a single click.
     */
    _grab() {
        if (this.grabbed)
            return;

        this._cancelGrabRetry();
        if (!this._retryGrab())
            this._scheduleGrabRetry();
    }

    _retryGrab() {
        super._grab();
        if (this.grabbed)
            return true;

        return this._grabPointerOnly();
    }

    _grabPointerOnly() {
        const options = Meta.ModalOptions ? Meta.ModalOptions.KEYBOARD_ALREADY_GRABBED : 0;
        if (!options || Meta.is_wayland_compositor())
            return false;

        if (!Main.pushModal(this._owner.actor, global.get_current_time(), options))
            return false;

        // The same connections PopupMenuManager._grab makes after its grab.
        this._signals.connect(global.stage, 'captured-event', this._onEventCapture, this);
        this._signals.connect(global.stage, 'enter-event', this._onEventCapture, this);
        this._signals.connect(global.stage, 'leave-event', this._onEventCapture, this);
        this._signals.connect(global.stage, 'notify::key-focus', this._onKeyFocusChanged, this);
        this.grabbed = true;
        return true;
    }

    _scheduleGrabRetry() {
        if (this._grabRetryId)
            return;

        this._grabRetryId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, GRAB_RETRY_MS, () => {
            this._grabRetryId = 0;
            if (this.grabbed)
                return GLib.SOURCE_REMOVE;

            const menu = this._activeMenu;
            if (!menu || !menu.isOpen || !menu.actor || menu.actor.is_finalized()) {
                this._grabRetryCount = 0;
                return GLib.SOURCE_REMOVE;
            }

            this._grabRetryCount++;
            if (this._retryGrab()) {
                this._grabRetryCount = 0;
                menu.actor.grab_key_focus();
                return GLib.SOURCE_REMOVE;
            }

            if (this._grabRetryCount >= GRAB_RETRY_MAX) {
                this._grabRetryCount = 0;
                this._closeMenu();
                return GLib.SOURCE_REMOVE;
            }

            this._scheduleGrabRetry();
            return GLib.SOURCE_REMOVE;
        });
    }

    _cancelGrabRetry() {
        if (this._grabRetryId) {
            GLib.source_remove(this._grabRetryId);
            this._grabRetryId = 0;
        }
        this._grabRetryCount = 0;
    }

    /**
     * _onMenuSourceEnter:
     * The pointer moved onto another button while a menu is open.
     *
     * Only "Mac-like" moves the menu there without a click.
     */
    _onMenuSourceEnter(menu, actor, event) {
        const owner = this._owner;
        const hover = owner && typeof owner._hoverSwitchesMenus === 'function'
            && owner._hoverSwitchesMenus();
        if (!hover) {
            this._cancelHoverSwitch();
            return false;
        }
        if (!this.grabbed || !menu || menu === this._activeMenu
                || !menu.actor || menu.actor.is_finalized()) {
            this._cancelHoverSwitch();
            return false;
        }

        // key-focus-in has no pointer event: an arrow key moves at once.
        if (!event) {
            this._cancelHoverSwitch();
            return this._switchToSource(menu);
        }

        const delay = this._hoverDelay();
        if (delay <= 0) {
            this._cancelHoverSwitch();
            return this._switchToSource(menu);
        }

        if (this._hoverMenu === menu && this._hoverSwitchId)
            return false;

        this._cancelHoverSwitch();
        this._hoverMenu = menu;
        this._hoverSwitchId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, delay, () => {
            this._hoverSwitchId = 0;
            const pending = this._hoverMenu;
            this._hoverMenu = null;
            if (!pending || !this.grabbed || pending === this._activeMenu
                    || !pending.actor || pending.actor.is_finalized())
                return GLib.SOURCE_REMOVE;
            const current = this._owner;
            const stillHover = current && typeof current._hoverSwitchesMenus === 'function'
                && current._hoverSwitchesMenus();
            if (!stillHover)
                return GLib.SOURCE_REMOVE;
            this._switchToSource(pending);
            return GLib.SOURCE_REMOVE;
        });
        return false;
    }

    /**
     * _onEventCapture:
     * A click on another of the applet's buttons while a menu is open.
     *
     * "Mac-like" closes the menu, gives the pointer back its hover state and
     * lets the press through, so that button opens its own menu right away.
     * Panel default leaves every event to the stock manager and to whatever
     * the panel and its extensions do with it: a press outside the menu closes
     * it, and no button of ours takes the event.
     */
    _onEventCapture(actor, event) {
        if (!this.grabbed)
            return super._onEventCapture(actor, event);

        const eventType = event.type();
        if (eventType === Clutter.EventType.KEY_PRESS) {
            const handled = this._onTypeAheadKey(event);
            if (handled !== null)
                return handled;
        }

        const owner = this._owner;
        const switchOnClick = owner && typeof owner._clickSwitchesMenus === 'function'
            && owner._clickSwitchesMenus();

        if (switchOnClick && this._isButtonPressOutsideMenu(event)) {
            this._closeMenu();
            if (owner && owner._syncButtonHover)
                owner._syncButtonHover();
            return Clutter.EVENT_PROPAGATE;
        }

        return super._onEventCapture(actor, event);
    }

    /**
     * _ungrab:
     * Give up the grab, and forget a pop that belonged to the menu that closed.
     *
     * When a submenu closes, the stock manager keeps a flag that swallows the
     * next event, so that the click closing the submenu does not reach the
     * item under it.  If the top level menu closes at the same moment - an
     * extension closing the menu tree to open another one does that - the flag
     * would swallow the first event of the next menu instead, and the click
     * that opened it would be lost.  A grab only starts with no menu open, so
     * nothing is left to swallow here.
     */
    _ungrab() {
        this._cancelGrabRetry();
        this._cancelHoverSwitch();
        this._resetTypeAhead();
        super._ungrab();
        this._didPop = false;
    }

    destroy() {
        this._cancelGrabRetry();
        this._cancelHoverSwitch();
        this._resetTypeAhead();
        super.destroy();
    }

    _isButtonPressOutsideMenu(event) {
        if (!this.grabbed || this._didPop || !this._activeMenu
                || this._activeMenu.passEvents)
            return false;

        if (event.type() !== Clutter.EventType.BUTTON_PRESS
                || event.get_button() !== Clutter.BUTTON_PRIMARY)
            return false;

        const source = event.get_source();
        if (!source || this._activeMenuContains(source))
            return false;

        return this._isOwnerButton(source);
    }

    _isOwnerButton(source) {
        const owner = this._owner;
        return !!owner && typeof owner._isMenuButton === 'function'
            && owner._isMenuButton(source);
    }
};

function windowXid(win) {
    if (!win)
        return 0;
    try {
        return win.get_xwindow ? (win.get_xwindow() >>> 0) : 0;
    } catch (e) {
        return 0;
    }
}

/**
 * ignoreKey:
 * A program name as the list of ignored applications compares it: letters and
 * digits only, in lowercase.  "Theme Roller" and "theme-roller" both become
 * "themeroller".
 */
function ignoreKey(text) {
    return (text || '').toLowerCase().replace(/[^a-z0-9\u0080-\uffff]+/g, '');
}

/**
 * ignoreKeys:
 * The programs in the "Applications to leave alone" setting, one name per
 * comma or line.
 */
function ignoreKeys(setting) {
    const keys = new Set();
    for (const entry of String(setting || '').split(/[,\n]/)) {
        const key = ignoreKey(entry);
        if (key)
            keys.add(key);
    }
    return keys;
}

function isAppWindow(win) {
    if (!win)
        return false;

    const type = win.get_window_type();
    return type === Meta.WindowType.NORMAL
        || type === Meta.WindowType.DIALOG
        || type === Meta.WindowType.MODAL_DIALOG;
}

/**
 * isPopupWindow:
 * Whether @win is a temporary popup window, such as a dropdown menu.
 *
 * Such a window can take the focus while it is open, but it is not a window
 * of its own in the panel: it must not change the menus or their greyed state.
 */
function isPopupWindow(win) {
    if (!win)
        return false;

    try {
        if (win.is_override_redirect && win.is_override_redirect())
            return true;
    } catch (e) {
        // Not an X11 window, or the window is already gone.
    }

    const type = win.get_window_type();
    return type === Meta.WindowType.MENU
        || type === Meta.WindowType.DROPDOWN_MENU
        || type === Meta.WindowType.POPUP_MENU
        || type === Meta.WindowType.TOOLTIP
        || type === Meta.WindowType.NOTIFICATION
        || type === Meta.WindowType.COMBO
        || type === Meta.WindowType.DND
        || type === Meta.WindowType.OVERRIDE_OTHER;
}

/**
 * appmenuGtkModuleInstalled:
 * Whether the appmenu-gtk3-module package is installed.
 *
 * The package puts libappmenu-gtk-module.so in the GTK 3 module directory,
 * which is under /usr/lib/<triplet>/ on Debian and Ubuntu and under
 * /usr/lib64/ on Fedora.  The installer checks the same files.
 */
function appmenuGtkModuleInstalled(callback) {
    const bases = ['/usr/lib', '/usr/lib64', '/usr/local/lib'];
    const filename = 'libappmenu-gtk-module.so';

    const exists = (path, done) => {
        Gio.File.new_for_path(path).query_info_async(
            Gio.FILE_ATTRIBUTE_STANDARD_TYPE, Gio.FileQueryInfoFlags.NONE,
            GLib.PRIORITY_DEFAULT, null, (file, res) => {
                let found = false;
                try {
                    found = !!file.query_info_finish(res);
                } catch (e) {
                    // The file is absent.
                }
                done(found);
            });
    };

    const close = enumerator => {
        try {
            enumerator.close_async(GLib.PRIORITY_DEFAULT, null, () => {});
        } catch (e) {
            // Already closed.
        }
    };

    const modulePath = (base, octet) => GLib.build_filenamev(
        octet ? [base, octet, 'gtk-3.0', 'modules', filename]
            : [base, 'gtk-3.0', 'modules', filename]);

    const scanBase = (index, done) => {
        if (index >= bases.length) {
            done(false);
            return;
        }
        const base = bases[index];
        exists(modulePath(base), found => {
            if (found) {
                done(true);
                return;
            }
            Gio.File.new_for_path(base).enumerate_children_async(
                'standard::name,standard::type',
                Gio.FileQueryInfoFlags.NONE, GLib.PRIORITY_DEFAULT, null,
                (file, res) => {
                    let enumerator = null;
                    try {
                        enumerator = file.enumerate_children_finish(res);
                    } catch (e) {
                        // The directory is absent, or cannot be read.
                    }
                    if (!enumerator) {
                        scanBase(index + 1, done);
                        return;
                    }
                    const nextBatch = () => {
                        enumerator.next_files_async(32, GLib.PRIORITY_DEFAULT,
                            null, (source, res2) => {
                                let files = [];
                                try {
                                    files = source.next_files_finish(res2);
                                } catch (e) {
                                    // The directory cannot be read.
                                }
                                if (!files.length) {
                                    close(source);
                                    scanBase(index + 1, done);
                                    return;
                                }
                                const scanNext = i => {
                                    if (i >= files.length) {
                                        nextBatch();
                                        return;
                                    }
                                    const info = files[i];
                                    if (info.get_file_type() !== Gio.FileType.DIRECTORY) {
                                        scanNext(i + 1);
                                        return;
                                    }
                                    exists(modulePath(base, info.get_name()), result => {
                                        if (result) {
                                            close(source);
                                            done(true);
                                        } else {
                                            scanNext(i + 1);
                                        }
                                    });
                                };
                                scanNext(0);
                            });
                    };
                    nextBatch();
                });
        });
    };

    scanBase(0, callback);
}

/**
 * GlobalMenuWarningSource:
 * The notification source for warnings the applet sends.
 *
 * Clicking the banner does not open anything, so the warning stays on
 * screen until the user closes it with its own close button.
 */
var GlobalMenuWarningSource = class GlobalMenuWarningSource extends MessageTray.Source {
    constructor() {
        super(_('Cinnamon Global Menu'));
        this._globalMenuModuleWarning = true;
    }

    createNotificationIcon() {
        return new St.Icon({
            icon_name: 'xsi-dialog-warning-symbolic',
            icon_type: St.IconType.SYMBOLIC,
            icon_size: this.ICON_SIZE,
        });
    }

    open() {
        // Keep the warning on screen; only its close button dismisses it.
    }
};

/**
 * GlobalSubMenuMenuItem:
 * A submenu row that prepares its menu before the menu starts to open.
 */
var GlobalSubMenuMenuItem = class GlobalSubMenuMenuItem extends PopupMenu.PopupSubMenuMenuItem {
    _init(text, beforeOpen) {
        super._init(text);
        this._beforeOpen = beforeOpen;
    }

    _openMenu(animate) {
        if (!this.menu.isOpen)
            this._beforeOpen(animate);
        this.menu.open(animate);
    }

    activate(event) {
        this._openMenu(true);
    }

    _onButtonReleaseEvent(actor) {
        if (!this.menu.isOpen)
            this._beforeOpen(true);
        super._onButtonReleaseEvent(actor);
    }

    _onKeyPressEvent(actor, event) {
        const symbol = event.get_key_symbol();
        const rtl = this.actor.get_direction() === St.TextDirection.RTL;
        const shouldOpen = (symbol === Clutter.KEY_Right && !rtl)
            || (symbol === Clutter.KEY_Left && rtl);

        if (shouldOpen) {
            this._openMenu(true);
            this.menu.actor.navigate_focus(null, Gtk.DirectionType.DOWN, false);
            return true;
        }
        return super._onKeyPressEvent(actor, event);
    }
};

/**
 * findProgramInPath:
 * Find an executable on PATH without blocking the panel.
 *
 * Cinnamon 6.8 has Cinnamon.find_program_in_path(); older versions check PATH
 * with asynchronous Gio file queries.
 */
function findProgramInPath(program, callback) {
    if (typeof Cinnamon.find_program_in_path === 'function') {
        Cinnamon.find_program_in_path(program, path => callback(path || null));
        return;
    }

    const dirs = (GLib.getenv('PATH') || '').split(':');
    let index = 0;

    const next = () => {
        if (index >= dirs.length) {
            callback(null);
            return;
        }

        const candidate = GLib.build_filenamev([dirs[index++] || '.', program]);
        Gio.File.new_for_path(candidate).query_info_async(
            Gio.FILE_ATTRIBUTE_STANDARD_TYPE + ',' + Gio.FILE_ATTRIBUTE_ACCESS_CAN_EXECUTE,
            Gio.FileQueryInfoFlags.NONE, GLib.PRIORITY_DEFAULT, null,
            (file, res) => {
                let usable = false;
                try {
                    const info = file.query_info_finish(res);
                    usable = info.get_file_type() !== Gio.FileType.DIRECTORY
                        && info.get_attribute_boolean(Gio.FILE_ATTRIBUTE_ACCESS_CAN_EXECUTE);
                } catch (e) {
                    usable = false;
                }
                if (usable)
                    callback(candidate);
                else
                    next();
            });
    };
    next();
}

/**
 * GlobalMenuPopup:
 * A menu of the menu bar.
 *
 * It is an Applet.AppletPopupMenu rather than a plain PopupMenu, so that it is
 * exactly the kind of menu the other panel applets show: extensions that style
 * or decorate applet menus treat it the same way (BlurCinnamon, for one, blurs
 * AppletPopupMenu instances, so the application's menus get the same blurred
 * background as every other panel menu).  A stand-in launcher is passed so the
 * menu opens from its own button and does not put the whole applet into the
 * "checked" state.
 *
 * A menu bar can hold more entries than the monitor has room for: a long File
 * menu, a hamburger menu with every command in it.  Cinnamon makes a submenu
 * scroll but only caps the height of a top level menu, which leaves the rows
 * past the bottom of the screen out of reach.  The rows therefore live in a
 * PopupMenuSection inside an St.ScrollView that is a child of the menu's own
 * box, the way the Unified Tray applet does it: the box keeps drawing the
 * menu's background, border and rounding (so themes and the blur extension
 * see the menu they know), the scroll view is capped at the height the monitor
 * leaves, and a menu that fits shows no scroll bar at all.
 */
var GlobalMenuPopup = class GlobalMenuPopup extends Applet.AppletPopupMenu {
    _init(sourceActor, orientation) {
        super._init({ actor: sourceActor }, orientation);

        // The stock menu puts the box of rows straight into the menu actor, and
        // caps only the actor: the rows past that cap are laid out past the
        // menu's own edge.  The rows go into a section inside an St.ScrollView
        // that is a child of the menu's box instead, the way the Unified Tray
        // applet does it.  The box keeps drawing the menu's background, border
        // and rounding, so themes and the blur extension see the menu they
        // know, and the scroll bar is drawn inside it.
        this._section = new PopupMenu.PopupMenuSection();
        this._scrollView = new St.ScrollView({
            style_class: 'globalmenu-menu-scroll vfade',
            x_fill: true,
            y_fill: false,
            y_align: St.Align.START,
        });

        // The bar is turned on only while the rows do not fit (see
        // _syncScrollbar): an automatic bar always reserves its width.
        this._scrollView.set_policy(St.PolicyType.NEVER, St.PolicyType.NEVER);
        this._scrollView.add_actor(this._section.actor);
        this.addActor(this._scrollView);

        // A row of the section closes the menu it is in, as a row of the stock
        // menu does; the section only knows about its own rows.
        this._signals.connect(this._section, 'activate', () => {
            if (this.isOpen)
                this.close(true);
        });

        // What fills the menu before it opens, or null when its rows are
        // already there (see _queuePopulate).  _prepareEachOpen runs on every
        // open, for the Recent Items of the System menu.
        this._prepareOpen = null;
        this._prepareEachOpen = null;
        this._rowRecords = null;  // the rows of the menu, by item id
        this._rowRoot = null;     // the item whose rows they are
        this._structureSignature = ''; // shape of the rows that were built
        this._rowShape = '';      // shape of the rows, without submenu contents
        this._rowsLimit = 0;      // height the rows may take, in device pixels
        this._scrollSyncId = 0;

        // StScrollbar turns motion events off while its handle is dragged, which
        // the menu manager mistakes for the pointer leaving the menu; the
        // submenus let the menu's event handling through for the duration, and
        // so does this one.
        const vscroll = this._scrollView.get_vscroll_bar();
        this._signals.connect(vscroll, 'scroll-start', () => {
            this.passEvents = true;
        });
        this._signals.connect(vscroll, 'scroll-stop', () => {
            this.passEvents = false;
        });
    }

    /**
     * setCompressed:
     * Turn the "Compress menu size" setting on or off for this menu.
     *
     * With it on, the menu box carries the class that makes the rows closer
     * together than the theme's own; with it off the box has no extra class
     * and the theme's spacing is left untouched.
     */
    setCompressed(compressed) {
        if (!this.box || !this.actor || this.actor.is_finalized())
            return;

        if (compressed)
            this.box.add_style_class_name('globalmenu-compressed');
        else
            this.box.remove_style_class_name('globalmenu-compressed');
    }

    /**
     * open:
     * Fill the menu with the application's rows, then cap how tall they may be.
     *
     * An application's menu bar can hold well over a thousand rows (DaVinci
     * Resolve's does), and building them all whenever the application reports a
     * change would hold the panel up for seconds.  Each menu is built when it is
     * opened instead, and only when what it shows has changed.
     */
    open(animate) {
        if (!this.isOpen) {
            const prepare = this._prepareOpen;
            this._prepareOpen = null;
            // A row that cannot be built must not keep the whole menu shut: an
            // error here used to leave the panel's menu buttons doing nothing.
            try {
                if (prepare)
                    prepare();
                if (this._prepareEachOpen)
                    this._prepareEachOpen();
            } catch (e) {
                logError(e, 'Global Menu: could not build the menu');
            }
        }

        this._rowsLimit = this._rowsLimitForMonitor();
        this._scrollView.style = 'max-height: '
            + Math.floor(this._rowsLimit / global.ui_scale) + 'px;';
        this._syncScrollbar();

        super.open(animate);
        if (this._syncColumns)
            this._syncColumns();
    }

    /**
     * close:
     * Close the menu and reset every submenu to its closed state first.
     *
     * The stock close leaves an open submenu for the menu actor to unmap,
     * which can happen after the menu is opened again.  Closing the submenus
     * here hides them without an animation, before the menu starts to close.
     */
    close(animate) {
        if (this.isOpen) {
            this._closeSubmenusNow(this._section);
            this._closeSubmenusNow(this);
        }
        super.close(animate);
    }

    /**
     * _closeSubmenusNow:
     * Close every submenu of @menu at once, without animation.  Closed
     * submenus are walked too, so a child that was left open is reset as well.
     */
    _closeSubmenusNow(menu) {
        if (!menu)
            return;

        for (const item of menu._getMenuItems()) {
            if (item instanceof PopupMenu.PopupMenuSection) {
                this._closeSubmenusNow(item);
            } else if (item instanceof PopupMenu.PopupSubMenuMenuItem
                    && item.menu) {
                this._closeSubmenusNow(item.menu);
                if (item.menu.isOpen)
                    item.menu.close(false);
            }
        }
    }

    /**
     * _rowsLimitForMonitor:
     * How tall the rows of the menu may be where the applet is.
     *
     * The scroll view is capped rather than the menu: the menu is then as tall
     * as its rows up to this limit, and Cinnamon places it inside the monitor,
     * instead of giving it the height of every row and hanging its top above
     * the screen.
     */
    _rowsLimitForMonitor() {
        if (!this.sourceActor || this.sourceActor.is_finalized())
            return 0;

        const monitor = Main.layoutManager.findMonitorForActor(this.sourceActor);
        let height = monitor.height;

        for (const panel of Main.panelManager.getPanelsInMonitor(monitor.index)) {
            if (panel.panelPosition === PopupMenu.PanelLoc.top
                    || panel.panelPosition === PopupMenu.PanelLoc.bottom)
                height -= panel.actor.height;
        }

        // The menu draws its border, padding and rounding around the rows, and
        // its shadow below them.
        const node = this.box.get_theme_node();
        for (const side of [St.Side.TOP, St.Side.BOTTOM])
            height -= node.get_border_width(side) + node.get_padding(side);

        height -= 32 * global.ui_scale;
        return Math.max(0, Math.floor(height));
    }

    /**
     * _syncScrollbar:
     * Show the bar while the rows are taller than the menu may be.
     */
    _syncScrollbar() {
        if (!this._scrollView || this.actor.is_finalized())
            return;

        const [, natural] = this._section.actor.get_preferred_height(-1);
        const policy = this._rowsLimit > 0 && natural > this._rowsLimit
            ? St.PolicyType.AUTOMATIC
            : St.PolicyType.NEVER;

        if (this._scrollView.vscrollbar_policy !== policy)
            this._scrollView.set_policy(St.PolicyType.NEVER, policy);
    }

    /**
     * scheduleScrollbarSync:
     * Look at the height of the rows again once the next layout has happened.
     *
     * Opening or closing a submenu changes it, so the menu may need its bar
     * then, or not any more.
     */
    scheduleScrollbarSync() {
        if (this._scrollSyncId)
            return;

        this._scrollSyncId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._scrollSyncId = 0;
            if (!this.actor.is_finalized())
                this._syncScrollbar();
            return GLib.SOURCE_REMOVE;
        });
    }

    destroy() {
        if (this._scrollSyncId) {
            GLib.source_remove(this._scrollSyncId);
            this._scrollSyncId = 0;
        }
        if (this._refillId) {
            GLib.source_remove(this._refillId);
            this._refillId = 0;
        }
        this._prepareOpen = null;
        this._prepareEachOpen = null;
        this._rowRecords = null;
        this._rowRoot = null;
        this._structureSignature = '';
        this._rowShape = '';
        // The rows live in a section inside the scroll view, not directly in
        // the menu box, so PopupMenu.destroy() cannot reach them.  Destroy the
        // section first to disconnect its signals and those of its submenus;
        // otherwise their JS wrappers are finalized with signals still
        // connected when the actor tree is collected.
        if (this._section) {
            this._section.destroy();
            this._section = null;
        }
        super.destroy();
    }
};

var GlobalMenuApplet = class GlobalMenuApplet extends Applet.Applet {
    constructor(metadata, orientation, panelHeight, instanceId) {
        super(orientation, panelHeight, instanceId);

        this.metadata = metadata;
        this._panelOrientation = orientation;
        // The size that matches the panel, which the setting falls back to.
        this._panelIconSize = Math.max(12, Math.round(panelHeight * 0.55));
        this._iconSize = this._panelIconSize;
        this._slotSize = 0;          // leading icon column of the menus

        this._appSignals = new SignalManager.SignalManager(null);
        this._menusManager = null;  // manager for every menu of the applet
        this._menus = [];           // PopupMenus of the current application
        this._menuMemory = new Map(); // what each app published for each menu
        this._memorySaveId = 0;     // timer writing that memory to disk
        this._menusClient = null;   // the client those menus were built from
        this._buttons = [];         // matching panel buttons
        this._menuSignatures = [];  // what each menu's rows were last built from
        this._client = null;        // MenuClient of the focused window
        this._menuSignature = '';   // what the panel currently shows
        this._startupId = 0;         // timer looking for the desktop at login
        this._startupAttempts = 0;
        this._gtkRetryId = 0;        // retry timers: menus that appear late
        this._menuRetryId = 0;
        this._optionsRetryId = 0;
        this._optionsLoadId = 0;
        this._optionsFallback = null;  // used when a menu bar turns out empty
        this._window = null;        // window whose menus the panel shows
        this._focusWindow = null;   // window that has the focus right now
        this._probeWindow = null;   // focused window whose menus are checked
        this._probeClient = null;   // client of the focused window before shown
        this._probeIsOptions = false;
        this._probeIsFallback = false;
        this._probeDesktop = false;
        this._probeOptionsFallback = null;
        this._fallbackId = 0;        // timer that shows a fallback menu
        this._fallbackTried = new Set(); // fallback windows tried this time
        this._menuHistory = [];      // recently focused windows that had menus
        this._unmanagedId = 0;       // watch for the displayed window closing
        this._unmanagedWindow = null;
        this._removed = false;      // the applet has left the panel
        this._app = null;
        this._appNameText = '';
        this._appMenuHasQuit = false;
        this._quitAccel = '';         // keybinding of the entry the panel's Quit replaces
        this._quitItem = null;        // the application's own Quit entry
        this._resubscribed = false;   // menu model came back empty once
        this._menuOwnerWindow = null; // window the panel's menus come from
        this._menuOwnerAppName = '';  // and the application it belongs to
        this._inactive = false;       // menus greyed out (a dialog has focus)
        this._menuIsOptions = false;  // the menus came from a hamburger button
        this._aboutItems = [];        // "About ..." entries, shown in the app menu
        this._aboutLabels = '';
        this._preferenceItems = [];   // settings entries, shown in the app menu
        this._preferenceLabels = '';
        this._titleHost = null;       // the title menu the application exports
        this._titleHostSignature = '';
        this._systemMenu = null;           // the system menu at the far left
        this._systemRecentItems = null;    // its Recent Items submenu
        this._systemForceQuitItem = null;  // its Force Quit row
        this._systemForceQuitMenu = null;  // its Force Quit app list
        this._systemForceQuitMode = '';    // row, app list, or disabled
        this._systemForceQuitSignature = '';
        this._forceQuitTargetWindows = null; // app of the single Force Quit row
        this._systemButton = null;
        this._recentApps = [];        // applications used recently
        this._recentAppsLoaded = false; // the history has been read back
        this._recentAppsDirty = false;  // recorded before it was read
        this._recentAppsSaveId = 0;
        this._recentManager = null;
        this._privacySettings = null;
        this._programPaths = new Map(); // program name -> path found on PATH
        this._appNames = new Map();   // window id -> application name
        this._desktopNames = new Map(); // window class -> name from its desktop file
        this._updateId = 0;
        this._warmId = 0;           // timer building menus ahead of time
        this._warmIndex = 0;        // the menu that build is at
        this._warmSeen = 0;         // menus looked at in this pass
        this._aboutToShowTimers = new Map(); // item -> delayed AboutToShow timer
        this._lookupToken = 0;
        this._actionWatchId = 0;     // timer raising a window a menu entry opened
        this._fileManagerIdValue = null; // cached file manager desktop file id
        this._desktopFallback = false; // the desktop's menus stand in for a window
        this._appMenuEmpty = true;

        this.settings = new Settings.AppletSettings(this, metadata.uuid, instanceId);
        this.settings.bind('show-app-name', 'showAppName', () => this._onAppMenuSettingChanged());
        this.settings.bind('bold-app-name', 'boldAppName', () => this._syncAppearance());
        this.settings.bind('show-app-icon', 'showAppIcon', () => this._onAppMenuSettingChanged());
        this.settings.bind('app-icon-in-system-menu', 'appIconInSystemMenu',
            () => this._syncAppearance());
        this.settings.bind('icon-size', 'iconSize', () => this._syncIconSize());
        this.settings.bind('show-system-menu', 'showSystemMenu', () => this._syncAppearance());
        this.settings.bind('system-menu-icon', 'systemMenuIcon', () => this._syncAppearance());
        this.settings.bind('software-manager-command', 'softwareManagerCommand', () => {});
        this.settings.bind('ignored-apps', 'ignoredApps', () => {
            this._ignoredKeys = ignoreKeys(this.ignoredApps);
            this._writeIgnoredApps();
            this._onFocusChanged();
        });
        this.settings.bind('menu-click-mode', 'menuClickMode', () => {});
        this.settings.bind('hover-delay', 'hoverDelay', () => {});
        this.settings.bind('compress-menu-sizing', 'compressMenuSizing',
            () => this._syncMenuCompression());
        this._ignoredKeys = ignoreKeys(this.ignoredApps);

        // The GTK modules read the list from a file next to themselves; write
        // the current one now as well, so a stale list never survives a reload.
        this._writeIgnoredApps();

        this._loadRecentApps();

        this._registrar = new Registrar();
        this._registrar.start();

        this._warnIfAppmenuModuleMissing();

        // The size the icons get before the panel lays them out.
        this._editing = global.settings.get_boolean('panel-edit-mode');
        this._syncIconSize();

        this._buildUI();
        this._syncMenuCompression();
        this._syncButtonsReactive();
        this._warmProgramPaths();

        this._appSignals.connect(global.display, 'notify::focus-window',
            () => this._onFocusChanged());
        this._appSignals.connect(global.settings, 'changed::panel-edit-mode',
            () => this._onEditModeChanged());

        // The menus are built once the memory is read, so the first menu
        // already has the shortcuts and the greyed rows of the last time.
        this._loadMenuMemory(() => {
            if (!this._removed)
                this._onFocusChanged();
        });
    }

    /**
     * _warnIfAppmenuModuleMissing:
     * Show a warning that does not go away on its own when the package that
     * exports GTK3 menus is not installed.
     */
    _warnIfAppmenuModuleMissing() {
        appmenuGtkModuleInstalled(installed => {
            if (!installed && !this._removed)
                this._showAppmenuModuleWarning();
        });
    }

    _showAppmenuModuleWarning() {
        // A reload must not stack another copy on the warning already shown.
        const shown = Main.messageTray._notification;
        const pending = Main.messageTray._notificationQueue || [];
        const warnings = shown ? pending.concat([shown]) : pending;
        if (warnings.some(notification => notification.source
                && notification.source._globalMenuModuleWarning))
            return;

        const source = new GlobalMenuWarningSource();
        Main.messageTray.add(source);
        const notification = new MessageTray.Notification(
            source,
            _('Cinnamon Global Menu'),
            _("You do not have the appmenu-gtk3-module package installed. Please run 'sudo apt install appmenu-gtk3-module' from the terminal."));
        notification.setUrgency(MessageTray.Urgency.CRITICAL);
        notification.setResident(true);
        source.notify(notification);
    }

    // ---------------------------------------------------------------------
    // Panel UI
    // ---------------------------------------------------------------------

    _buildUI() {
        this.actor.add_style_class_name('globalmenu');

        // The panel draws its applet highlight from the "applet-box" class, and
        // it covers the whole applet.  Only the menu under the pointer should
        // be highlighted, so the class is taken off the applet and put on the
        // menu buttons instead (see stylesheet.css).
        this.actor.remove_style_class_name('applet-box');

        // The system menu comes first, ahead of the application name, where
        // macOS keeps it.
        this._systemButton = new St.Button({
            style_class: 'globalmenu-system-button applet-box',
            reactive: true,
            can_focus: true,
            track_hover: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._systemIcon = new St.Icon(Object.assign({
            style_class: 'globalmenu-system-icon',
            icon_size: this._iconSize,
        }, this._systemIconValue()));
        this._systemButton.set_child(this._systemIcon);
        this._systemButton.set_alignment(St.Align.MIDDLE, St.Align.MIDDLE);
        this._openMenuOnPress(this._systemButton, () => this._toggleSystemMenu());
        this.actor.add(this._systemButton, { y_fill: true });

        this._appButton = new St.Button({
            // The theme's "applet-box" class gives the button the panel's own
            // hover highlight; that is why the applet itself no longer needs one.
            style_class: 'globalmenu-app-button applet-box',
            reactive: true,
            can_focus: true,
            track_hover: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._openMenuOnPress(this._appButton, () => this._toggleAppMenu());

        this._appBox = new St.BoxLayout({
            style_class: 'globalmenu-app',
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._appIcon = new St.Icon({
            style_class: 'globalmenu-app-icon',
            icon_size: this._iconSize,
            visible: false,
        });
        // The icon of the application in focus, or null.  St keeps the last
        // gicon when it is set to null again, so the icon the panel should show
        // is remembered here and the actor is hidden when there is none.
        this._appIconGIcon = null;
        this._appLabel = new St.Label({
            style_class: 'globalmenu-app-name',
            y_align: Clutter.ActorAlign.CENTER,
            text: '',
        });
        this._appBox.add(this._appIcon, { y_fill: false, y_align: St.Align.MIDDLE });
        this._appBox.add(this._appLabel, { y_fill: false, y_align: St.Align.MIDDLE });
        this._appButton.set_child(this._appBox);
        // The buttons fill the applet's height and get their padding from the
        // theme, the way an applet box does; the highlighted area is then the
        // same size and shape as the highlight of every other panel applet.
        // St.Button is a St.Bin, and a Bin centres its child through its own
        // alignment, not through the child's: without this the text sits on the
        // bottom edge of the panel.
        this._appButton.set_alignment(St.Align.MIDDLE, St.Align.MIDDLE);
        this.actor.add(this._appButton, { y_fill: true });

        // No y_align here: the box fills the applet's height so its buttons can
        // span the panel, like an applet box does, and their theme highlight is
        // the full panel height instead of a small strip around the text.
        this._menubar = new St.BoxLayout({
            style_class: 'globalmenu-menubar',
        });
        this.actor.add(this._menubar, { y_fill: true });

        // One manager for every menu of the applet: the system menu, the
        // application menu and the window's menus.  A manager takes the applet's
        // modal grab while a menu is open, so two of them would fight over it.
        this._menusManager = new MenuClickManager(this);

        this._systemMenu = new GlobalMenuPopup(this._systemButton, this._panelOrientation);
        this._systemMenu._prepareEachOpen = () => {
            this._refreshRecentItems();
            this._updateSystemForceQuit();
        };
        this._menusManager.addMenu(this._systemMenu);
        this._trackMenuButton(this._systemButton, this._systemMenu);
        this._buildSystemMenu();

        // The application name has a small menu of its own, like the application
        // menu on the left of the macOS menu bar.
        this._appMenu = new GlobalMenuPopup(this._appButton, this._panelOrientation);
        this._menusManager.addMenu(this._appMenu);
        this._trackMenuButton(this._appButton, this._appMenu);

        this._buildAppMenu();
        this._syncAppearance();
    }

    /**
     * _syncMenuCompression:
     * Apply the "Compress menu size" setting to every menu of the applet.
     */
    _syncMenuCompression() {
        const compressed = this.compressMenuSizing !== false;
        const menus = [this._systemMenu, this._appMenu].concat(this._menus || []);
        for (const menu of menus) {
            if (menu && typeof menu.setCompressed === 'function')
                menu.setCompressed(compressed);
        }
    }

    /**
     * _appMenuShown:
     * Whether the Title menu can be opened at all.
     *
     * It opens from the application button, which the panel hides when neither
     * the application name nor its icon is shown, and when there is no name to
     * show.  The entries the Title menu holds (About, the preferences and Quit)
     * are only taken out of the application's own menus while it is there to
     * hold them; otherwise they stay where the application put them, so they
     * can still be reached.
     */
    _appMenuShown() {
        return this._appNameText !== ''
            && !!(this.showAppName || this.showAppIcon);
    }

    /**
     * _liftsAppEntries:
     * Whether the entries the Title menu holds are lifted out of the menus the
     * application put them in.
     *
     * They are only lifted into a Title menu the panel builds itself.  An
     * application that exports a title menu of its own already keeps them
     * together, so they stay where it put them.
     */
    _liftsAppEntries() {
        return this._appMenuShown() && !this._titleHost;
    }

    /**
     * _leavesQuitRowOut:
     * Whether @item is left out of its menu here.
     *
     * A Quit or Exit row is moved to the Title menu, which holds it while the
     * panel shows an application.  The file manager is left out of that: it
     * draws the desktop, which has to stay, so its Quit row is dropped instead
     * of moved.  A Close row that only counts as a Quit because of its
     * shortcut stays in the file manager's menu: the row belongs to the file
     * manager, and nothing stands in for it.  A Close that is not a Quit stays
     * where the application put it.
     */
    _leavesQuitRowOut(item) {
        if (!isQuitLikeItem(item))
            return false;
        if (this._isFileManager())
            return isQuitItem(item);

        return this._appMenuHasQuit;
    }

    /**
     * _isFileManager:
     * Whether the panel is showing the system's file manager.
     *
     * The file manager draws the desktop, and the desktop has to stay, so the
     * panel never offers to quit it; its own Close entries close its windows.
     * The program is the one the system opens folders with, and the desktop
     * window names it, so no file manager is named here.
     *
     * Only the file manager's own program matches: no other program is
     * mistaken for it, or every program would lose its Quit.
     */
    _isFileManager() {
        // The desktop is drawn by the file manager.
        if (this._desktopFallback)
            return true;

        // The file manager is the program the system opens folders with.
        const id = this._fileManagerId();
        const info = this._app && this._app.get_app_info ? this._app.get_app_info() : null;
        const appId = info && info.get_id ? (info.get_id() || '') : '';
        if (id && appId && id.toLowerCase() === appId.toLowerCase())
            return true;

        // A window the tracker cannot name still belongs to the program that
        // draws the desktop: its window class is the desktop window's class
        // without the "-desktop" part ("nemo" for "Nemo-desktop").
        const stem = this._desktopClassStem();
        if (!stem)
            return false;

        return this._appWindows().some(win => (win.get_wm_class
            ? (win.get_wm_class() || '') : '').toLowerCase() === stem);
    }

    /**
     * _desktopClassStem:
     * The window class of the program that draws the desktop, without the
     * "-desktop" part.
     *
     * The desktop window carries it, not the focused window: every program's
     * own window has the class of its program, so the focused window's class
     * would make every program look like the file manager.
     */
    _desktopClassStem() {
        const win = this._desktopWindow();
        const wmClass = win && win.get_wm_class ? (win.get_wm_class() || '') : '';
        return wmClass.replace(/-desktop$/i, '').toLowerCase();
    }

    /**
     * _fileManagerId:
     * The desktop file id of the program the system opens folders with.
     */
    _fileManagerId() {
        if (this._fileManagerIdValue !== null)
            return this._fileManagerIdValue;
        try {
            const info = Gio.AppInfo.get_default_for_type('inode/directory', false);
            this._fileManagerIdValue = info && info.get_id ? (info.get_id() || '') : '';
        } catch (e) {
            this._fileManagerIdValue = '';
        }
        return this._fileManagerIdValue;
    }

    /**
     * _findTitleHost:
     * The menu the application exports as its own title menu, or null.
     *
     * Applications that follow the macOS menu order - DaVinci Resolve, and Qt
     * and KDE programs like it - put a menu named after themselves at the left
     * end of their menu bar, holding About, the settings and Quit.  That is the
     * Title menu, so the panel shows it there rather than building a second one
     * next to it.
     */
    _findTitleHost(items) {
        if (!this._appMenuShown() || this._desktopFallback || !this._appNameText)
            return null;

        const name = cleanLabel(this._appNameText).trim().toLowerCase();
        if (!name)
            return null;

        // dbusmenu leaves the type out for a submenu, so the shape of the entry
        // decides what it is: only separators carry a type of their own.
        const host = items.find(item => item.type !== 'separator' && item.children
            && item.children.length > 0 && isTitleMenuLabel(item.label, name));

        // A menu named after the application is only its title menu when it
        // holds what a title menu holds.  Anything else of that name (a menu of
        // the program's own windows, say) stays in the menu bar.
        if (!host || !(host.children || []).some(child => child.visible
                && (isAboutItem(child) || isPreferenceItem(child) || isQuitItem(child))))
            return null;

        return host;
    }

    /**
     * _applyTitleHostName:
     * Show the application by the name of the title menu it exports.
     *
     * A window the window tracker could not match to a desktop file is named
     * after its title, which carries the document or project as well
     * ("DaVinci Resolve - New Project 1").  The menu the application exports
     * for itself carries its name alone, and that is the name the panel shows.
     */
    _applyTitleHostName() {
        if (!this._titleHost)
            return;

        const label = cleanLabel(this._titleHost.label || '').trim();
        if (!label || label === this._appNameText)
            return;

        this._appNameText = label;
        this._appLabel.set_text(label);
        this.set_applet_tooltip(label);
        this._buildAppMenu();
        this._updateSystemForceQuit();
    }

    /**
     * _onAppMenuSettingChanged:
     * The name or the icon of the application was turned on or off.
     *
     * That decides whether the Title menu is there, and with it whether the
     * entries it holds are lifted out of the application's menus.  The menus
     * are filtered by that, which the tree signature does not cover, so they
     * are built again.
     */
    _onAppMenuSettingChanged() {
        this._syncAppearance();
        this._buildAppMenu();
        this._menuSignature = '';
        this._scheduleUpdate();
    }

    _buildAppMenu() {
        this._appMenu.removeAll();

        // Quit closes the application's windows; for the desktop menus there is
        // no application to quit, so that entry is left out.  Without a Title
        // menu to hold it, the entry stays in the menu the application put it
        // in (File, usually).
        this._appMenuHasQuit = this._window != null && !this._isFileManager()
            && this._appMenuShown() && !this._titleHost;
        this._appMenuEmpty = true;

        if (!this._window)
            return;

        // The application brings its own title menu: it already holds About,
        // the settings and Quit, so the panel's own entries are added to it
        // instead of to a second menu of the same name.
        if (this._titleHost) {
            this._buildAppMenuFromTitleHost(this._titleHost);
            return;
        }

        // The menu is built in groups - About, the settings, the window
        // controls and Quit - with a separator between each pair, as macOS
        // separates them.
        let any = false;
        let pendingSeparator = false;

        const add = item => {
            if (pendingSeparator && any)
                this._appMenu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
            pendingSeparator = false;
            any = true;
            this._appMenu.addMenuItem(item);
        };
        const groupStart = () => {
            pendingSeparator = any;
        };
        const addEntry = (label, activate, accel, iconKey, stayActive) => {
            const item = this._createAppEntry(label, activate, true, accel,
                appletIcon(iconKey));
            if (this._inactive && !stayActive)
                item.setSensitive(false);
            add(item);
        };

        // "About ..." entries are lifted out of the menus they live in
        // (usually Help, or the hamburger menu) to the top of the application
        // menu.
        for (const item of this._aboutItems) {
            setClient(item, this._client);
            addEntry(this._aboutLabel(item.label), () => this._activateItem(item),
                item.accel, 'about');
        }

        // The preferences follow it, as macOS keeps "Settings…" under "About".
        groupStart();
        for (const item of this._preferenceItems) {
            setClient(item, this._client);
            addEntry(cleanLabel(item.label), () => this._activateItem(item),
                item.accel, 'preferences');
        }

        // Window controls come next, under the settings, as in macOS.  The
        // three rows are always there, greyed out when they have nothing to
        // act on, so the menu keeps its shape on the desktop as well.
        groupStart();
        add(this._minimizeAppEntry(true));
        add(this._minimizeOthersEntry(true));
        add(this._showAllEntry(true));

        if (this._appMenuHasQuit) {
            groupStart();
            addEntry(this._appNameText ? _('Quit %s').format(this._appNameText)
                    : _('Quit Application'),
                () => this._quitApplication(), this._quitAccel, 'quit', true);
        }

        this._appMenuEmpty = !any;
    }

    /**
     * _buildAppMenuFromTitleHost:
     * The Title menu, taken from the title menu the application exports.
     *
     * Its rows are the application's own, so About, the settings and Quit stay
     * as the application serves them; the window controls the panel adds go
     * between them and Quit, where macOS puts them.
     */
    _buildAppMenuFromTitleHost(host) {
        const visible = (host.children || []).filter(child => child.visible
            && !isBlankItem(child));
        const quitAt = this._lastQuitIndex(visible);
        const rows = this._trimSeparators(visible.slice(0, quitAt));
        const quitRows = this._trimSeparators(visible.slice(quitAt));
        // The window controls below carry icons, so the Title menu always has
        // a leading icon column.
        const iconColumn = true;

        let any = false;
        const addRow = (child, stayActive) => {
            setClient(child, this._client);
            const item = this._createShellItem(child, false, iconColumn,
                undefined, undefined, undefined, undefined, this._appMenu);
            if (!item)
                return;
            // While the menu bar is greyed out, only Quit stays usable in the
            // Application menu; About, settings and the application's own rows
            // are greyed out with the menus they came from.
            if (this._inactive && !stayActive
                    && typeof item.setSensitive === 'function')
                item.setSensitive(false);
            // PopupIndicatorMenuItem has no setLabel; its text is its own
            // St.Label.
            if (isAboutItem(child) && item.label && item.label.set_text)
                item.label.set_text(this._aboutLabel(child.label));
            this._appMenu.addMenuItem(item);
            any = true;
        };
        const addEntry = (label, activate, sensitive, iconKey) => {
            const item = this._createAppEntry(label, activate, iconColumn, undefined,
                appletIcon(iconKey));
            item.setSensitive(sensitive !== false);
            this._appMenu.addMenuItem(item);
            any = true;
        };
        const groupStart = () => {
            if (any)
                this._appMenu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
        };

        for (const child of rows)
            addRow(child);

        // As in a Title menu the panel builds, the three window controls are
        // there on the desktop too, greyed out when they have nothing to act
        // on.
        groupStart();
        addEntry(this._minimizeAppLabel(), () => this._minimizeApplication(),
            this._hasMinimizableAppWindows(), 'minimize');
        addEntry(_('Minimize Others'), () => this._minimizeOtherApplications(),
            this._hasOtherWindows(), 'minimize');
        this._appMenu.addMenuItem(this._showAllEntry(iconColumn));
        any = true;

        if (quitRows.length) {
            groupStart();
            for (const child of quitRows)
                addRow(child, true);
        } else if (this._window && !this._desktopFallback) {
            // The application's title menu has no Quit of its own: the panel's
            // own ends the menu, where the application would keep it.
            groupStart();
            addEntry(this._appNameText ? _('Quit %s').format(this._appNameText)
                    : _('Quit Application'),
                () => this._quitApplication(), true, 'quit');
        }

        this._appMenuEmpty = !any;
    }

    /**
     * _aboutLabel:
     * The label of an About entry, named after the application.
     *
     * Applications that label the entry just "About" leave the first row of
     * the Title menu without the name the menu stands for.  The name is added
     * after the word, as macOS does ("About Hydrogen"); an entry that already
     * names something of its own ("About DaVinci Resolve", "About Qt") is left
     * alone.
     */
    _aboutLabel(label) {
        const text = cleanLabel(label || '').trim();
        const word = text.replace(/\s*(…|\.\.\.)\s*$/, '');
        if (!this._appNameText || word.toLowerCase() !== 'about')
            return text;

        // The application's own punctuation stays: "About…" becomes "About
        // Hydrogen…", the way the entry opens a dialog either way.
        return _('About %s').format(this._appNameText + text.slice(word.length));
    }

    /**
     * _placeAccel:
     * Put the shortcut of a row at its right edge, as an application's own
     * menu does.
     *
     * A menu row is not a plain box: Cinnamon gives every actor of a row a
     * column of its own, and the column of the shortcut is as wide as the
     * shortcut's text.  That leaves the shortcut right after the label, not at
     * the end of the row.  Added again with a span of -1, the column of the
     * shortcut takes the rest of the row, and its text is drawn at the end of
     * that column - the right edge, as in the application's own menu.
     */
    _placeAccel(item) {
        item.removeActor(item._accel);
        item.addActor(item._accel, { span: -1, align: St.Align.END });
    }

    /**
     * _syncColumnWidths:
     * Give every row of @container the same label and shortcut columns.
     *
     * A row is a small column layout of its own: leading icon, label and
     * shortcut.  Without shared widths a long label can reach into the space
     * where the shortcuts sit.  The widest label and the widest shortcut set
     * the two columns for the whole menu.
     */
    _syncColumnWidths(container) {
        if (!container || !container.box || container.box.is_finalized()
                || !container.actor || container.actor.is_finalized())
            return;
        // Rows of a menu that is not on the stage have no theme sizes yet.
        if (typeof container.actor.get_stage === 'function'
                && !container.actor.get_stage())
            return;
        const rows = [];
        const widths = [];
        const collect = box => {
            for (const actor of box.get_children()) {
                if (!actor.visible || actor._globalmenuSearchRow)
                    continue;
                const delegate = actor._delegate;
                if (delegate instanceof PopupMenu.PopupMenuSection) {
                    collect(actor);
                    continue;
                }
                // Submenus live in the same box, but their rows form their
                // own columns.  Stock setColumnWidths() would copy the
                // parent's widths into them.
                if (!(delegate instanceof PopupMenu.PopupBaseMenuItem))
                    continue;
                const itemWidths = delegate.getColumnWidths();
                if (!itemWidths || !itemWidths.length)
                    continue;
                rows.push(delegate);
                for (let j = 0; j < itemWidths.length; j++) {
                    if (widths[j] === undefined || itemWidths[j] > widths[j])
                        widths[j] = itemWidths[j];
                }
            }
        };
        try {
            collect(container.box);
            if (rows.length === 0 || widths.length === 0)
                return;
            for (const row of rows)
                row.setColumnWidths(widths);
        } catch (e) {
            // A container with no rows has no columns to set.
        }
    }

    _columnContainer(actor) {
        let parent = actor && !actor.is_finalized() ? actor.get_parent() : null;
        let section = null;
        while (parent) {
            const delegate = parent._delegate;
            if (delegate instanceof PopupMenu.PopupMenuSection)
                section = delegate;
            else if (delegate instanceof PopupMenu.PopupSubMenu)
                return delegate;
            else if (delegate instanceof PopupMenu.PopupMenu)
                return section || delegate;
            parent = parent.get_parent();
        }
        return section;
    }

    /**
     * _createAppEntry:
     * A row the panel adds to the Title menu, laid out like the application's
     * own rows.
     *
     * The window controls sit among the application's entries, so they are
     * built the way those are: with the leading column before the text, filled
     * with the theme's icon slot when the menu has one and taken out altogether
     * when it has not.  PopupMenuItem adds its ornament after the label, so its
     * text cannot take that column at all.
     */
    _createAppEntry(label, activate, iconColumn, accel, iconName, gicon) {
        const item = new PopupMenu.PopupIndicatorMenuItem(label);
        item.__activate = activate;
        item._signals.connect(item, 'activate', activate);

        const text = formatAccel(accel);
        if (text) {
            item.setAccel(text);
            item._accel.add_style_class_name('globalmenu-accel');
            this._placeAccel(item);
        }

        if (iconColumn || iconName || gicon) {
            if (gicon) {
                item._icon.gicon = gicon;
                item._icon.icon_type = St.IconType.FULLCOLOR;
            } else if (iconName) {
                item._icon.icon_name = iconName;
                item._icon.icon_type = St.IconType.SYMBOLIC;
            } else {
                this._useIconSlot(item._icon);
            }
            item._ornament.set_width(this._menuSlotSize());
        } else {
            item.removeActor(item._ornament);
        }

        return item;
    }

    /**
     * _lastQuitIndex:
     * Where the Quit entry of a title menu starts, or the length of @entries
     * when it has none.
     *
     * Only the last entry counts: an application may have a "Close" entry of
     * its own further up, which is a command like any other.  Quit belongs at
     * the end of the menu, so it is taken from there.
     */
    _lastQuitIndex(entries) {
        for (let i = entries.length - 1; i >= 0; i--) {
            if (entries[i].type === 'separator')
                continue;
            return isQuitItem(entries[i]) ? i : entries.length;
        }

        return entries.length;
    }

    _toggleAppMenu() {
        if (this._appMenu.isOpen) {
            this._appMenu.close(true);
            return;
        }

        // Windows open and close while the applet runs, and at the moment focus
        // leaves the last one it may still be in the window list: build the
        // menu again, so the Show All row is greyed or not by what is open when
        // the menu is opened.
        this._buildAppMenu();
        if (this._appMenuEmpty)
            return;
        this._closeAllMenus();
        this._appMenu.open(true);
    }

    _closeOpenMenus() {
        for (const menu of this._menus) {
            if (menu.isOpen)
                menu.close(true);
        }
    }

    _closeAllMenus() {
        // Every menu closes the way the menu bar's buttons close theirs, so the
        // system menu and the Title menu are not the two that pop shut.
        if (this._appMenu && this._appMenu.isOpen)
            this._appMenu.close(true);
        if (this._systemMenu && this._systemMenu.isOpen)
            this._systemMenu.close(true);
        this._closeOpenMenus();
    }

    // ---------------------------------------------------------------------
    // Menu clicking
    // ---------------------------------------------------------------------

    /**
     * _clickSwitchesMenus:
     * Whether the click that closes an open menu also reaches its button.
     *
     * The panel keeps that click for the open menu, so it only closes and a
     * second click opens the next menu.  "Mac-like" gives the click to the
     * button it landed on instead, so one click moves the menu.
     */
    _clickSwitchesMenus() {
        return this._hoverSwitchesMenus();
    }

    /**
     * _hoverSwitchesMenus:
     * Whether an open menu follows the pointer onto another button.
     *
     * Panel applets do not do this, and an extension that changes how panel
     * menus answer the mouse works on its own events, so only "Mac-like" asks
     * for it.
     */
    _hoverSwitchesMenus() {
        return this.menuClickMode === 'mac';
    }

    // ---------------------------------------------------------------------
    // System menu
    // ---------------------------------------------------------------------

    _toggleSystemMenu() {
        if (this._systemMenu.isOpen) {
            this._systemMenu.close(true);
            return;
        }

        this._closeAllMenus();
        this._systemMenu.open(true);
    }

    /**
     * _buildSystemMenu:
     * Fill the system menu in the order macOS uses it.
     *
     * Built once, when the applet starts.  The changing rows are updated
     * separately: Force Quit by _updateSystemForceQuit and Recent Items by
     * _refreshRecentItems.
     */
    _buildSystemMenu() {
        this._systemMenu.removeAll();

        let any = false;
        let pendingSeparator = false;

        const add = item => {
            if (pendingSeparator && any)
                this._systemMenu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
            pendingSeparator = false;
            any = true;
            this._systemMenu.addMenuItem(item);
        };
        const addSeparator = () => {
            pendingSeparator = any;
        };
        const addEntry = (label, activate, sensitive, iconKey) => {
            const item = this._createAppEntry(label, activate, true, undefined,
                appletIcon(iconKey));
            item.setSensitive(sensitive !== false);
            add(item);
            return item;
        };

        const systemInformation = this._systemInformationAction();
        if (systemInformation)
            addEntry(_('About This Computer'), systemInformation, true, 'about');
        addSeparator();

        addEntry(_('System Settings'), () => this._launchSystemSettings(), true, 'settings');
        addEntry(_('Software Manager'), () => this._launchSoftwareManager(), true, 'software');
        addSeparator();

        this._systemRecentItems = this._recentItemsMenu();
        add(this._systemRecentItems);
        addSeparator();

        this._systemForceQuitItem = addEntry(_('Force Quit'),
            () => this._forceQuitSingle(), false, 'forceQuit');
        this._systemForceQuitMenu = new PopupMenu.PopupSubMenuMenuItem(_('Force Quit'));
        this._addSubMenuIcon(this._systemForceQuitMenu,
            { iconName: appletIcon('forceQuit'), symbolic: true }, true);
        this._systemForceQuitMenu.actor.visible = false;
        add(this._systemForceQuitMenu);
        addSeparator();

        addEntry(_('Sleep'), () => this._sleep(), true, 'sleep');
        addEntry(_('Restart'), () => this._sessionQuit('restart'), true, 'restart');
        addEntry(_('Shut Down'), () => this._sessionQuit('shutdown'), true, 'shutdown');
        addSeparator();

        addEntry(_('Lock Screen'), () => this._lockScreen(), true, 'lock');
        addEntry(_('Log Out %s').format(this._userName()),
            () => this._sessionQuit('logout'), true, 'logout');

        this._refreshRecentItems();
        this._updateSystemForceQuit();
    }

    _updateSystemForceQuit() {
        const item = this._systemForceQuitItem;
        const list = this._systemForceQuitMenu;
        if (!item || !list)
            return;

        const groups = this._forceQuitApplications();
        if (groups.length > 1) {
            item.actor.visible = false;
            list.actor.visible = true;
            if (this._systemForceQuitMode !== 'list') {
                list.menu.removeAll();
                this._systemForceQuitSignature = '';
                this._systemForceQuitMode = 'list';
            }
            const signature = groups.map(group => [
                group.key,
                cleanLabel(group.name),
                group.windows.map(win => windowXid(win)).sort((a, b) => a - b).join(','),
            ].join('\u0001')).join('\u0002');
            if (signature !== this._systemForceQuitSignature) {
                list.menu.removeAll();
                for (const group of groups) {
                    const entry = this._createAppEntry(group.name,
                        () => this._forceQuitWindows(group.windows), true, undefined,
                        appletIcon('recentApp'), group.gicon);
                    list.menu.addMenuItem(entry);
                }
                this._systemForceQuitSignature = signature;
            }
            this._forceQuitTargetWindows = null;
            return;
        }

        if (this._systemForceQuitMode === 'list') {
            list.menu.removeAll();
            this._systemForceQuitSignature = '';
        }
        this._systemForceQuitMode = groups.length === 1 ? 'single' : 'empty';
        list.actor.visible = false;
        item.actor.visible = true;

        if (groups.length === 1) {
            const group = groups[0];
            const label = _('Force Quit %s').format(group.name);
            if (!item.label || item.label.get_text() !== label)
                item.setLabel(label);
            item.setSensitive(true);
            this._forceQuitTargetWindows = group.windows;
        } else {
            if (!item.label || item.label.get_text() !== _('Force Quit'))
                item.setLabel(_('Force Quit'));
            item.setSensitive(false);
            this._forceQuitTargetWindows = null;
        }
    }

    /**
     * _forceQuitApplications:
     * Applications that have an open window, one group for each application.
     */
    _forceQuitApplications() {
        const groups = new Map();
        for (const actor of global.get_window_actors()) {
            const win = actor.meta_window;
            if (!win || win.skip_taskbar || !isAppWindow(win))
                continue;

            const app = this._appOf(win);
            const wmClass = win.get_wm_class ? (win.get_wm_class() || '') : '';
            const pid = win.get_pid ? (win.get_pid() || 0) : 0;
            const appId = app && app.get_id ? (app.get_id() || '') : '';
            let key = appId ? `app:${appId}` : '';
            if (!key && wmClass)
                key = `class:${wmClass.toLowerCase()}`;
            if (!key && pid > 1)
                key = `pid:${pid}`;
            if (!key)
                key = `win:${windowXid(win)}`;

            let group = groups.get(key);
            if (!group) {
                let name = app && app.get_name ? (app.get_name() || '') : '';
                if (name.toLowerCase() === wmClass.toLowerCase()) {
                    const desktopName = this._desktopAppName(wmClass);
                    if (desktopName)
                        name = desktopName;
                }
                if (!name && wmClass)
                    name = this._desktopAppName(wmClass) || '';
                if (!name)
                    name = this._appNameOf(win) || '';
                if (!name)
                    name = (win.get_title ? (win.get_title() || '') : '').trim()
                        || _('Application');

                let gicon = null;
                try {
                    const info = app && app.get_app_info ? app.get_app_info() : null;
                    gicon = info && info.get_icon ? info.get_icon() : null;
                } catch (e) {
                    gicon = null;
                }
                group = { key, name, gicon, windows: [] };
                groups.set(key, group);
            }
            group.windows.push(win);
        }

        const result = Array.from(groups.values());
        for (const group of result) {
            group.windows.sort((a, b) => windowXid(a) - windowXid(b));
            if (this._window && group.windows.indexOf(this._window) !== -1
                    && this._appNameText)
                group.name = this._appNameText;
        }
        result.sort((a, b) => a.name.localeCompare(b.name));
        return result;
    }

    _forceQuitSingle() {
        const windows = this._forceQuitTargetWindows;
        if (windows && windows.length) {
            this._forceQuitWindows(windows);
            return;
        }
        this._forceQuitApplication();
    }

    _forceQuitWindows(windows) {
        for (const win of windows || []) {
            if (!win)
                continue;
            try {
                win.kill();
            } catch (e) {
                global.logError(`Global Menu: could not force quit: ${e.message}`);
            }
        }
    }

    _refreshRecentItems() {
        if (this._systemRecentItems && this._systemRecentItems.menu)
            this._fillRecentItems(this._systemRecentItems.menu);
    }

    _forceQuitApplication() {
        const win = this._window;
        if (!win || this._desktopFallback)
            return;

        // Meta drops the window's connection, which is what Force Quit does to
        // an application that no longer answers its own close requests.
        this._forceQuitWindows([win]);
    }

    _recentItemsMenu() {
        const submenu = new PopupMenu.PopupSubMenuMenuItem(_('Recent Items'));
        this._addSubMenuIcon(submenu,
            { iconName: appletIcon('recent'), symbolic: true }, true);
        return submenu;
    }

    /**
     * _clearRecentItems:
     * Empty both halves of Recent Items: the applet's own history of recent
     * applications and the recent files GTK keeps for the whole desktop.
     */
    _clearRecentItems() {
        if (this._recentAppsSaveId) {
            GLib.source_remove(this._recentAppsSaveId);
            this._recentAppsSaveId = 0;
        }
        this._recentApps = [];
        this._saveRecentApps();

        try {
            Gtk.RecentManager.get_default().purge_items();
        } catch (e) {
            global.logError(`Global Menu: could not clear recent files: ${e.message}`);
        }

        GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            if (!this._removed)
                this._refreshRecentItems();
            return GLib.SOURCE_REMOVE;
        });
    }

    /**
     * _fillRecentItems:
     * Recently used programs, documents and network locations.
     *
     * Documents and locations come from GTK's recent files, which Cinnamon's
     * privacy setting can switch off.  Programs are the applications the panel
     * has shown; Cinnamon keeps no such history, so the applet keeps its own.
     *
     * Each group carries a label, and a label is only added when its group has
     * entries, so an empty section leaves no heading behind.
     */
    _fillRecentItems(menu) {
        menu.removeAll();

        let added = 0;

        const add = (label, activate, gicon, iconKey) => {
            const item = this._createAppEntry(label, activate, true, undefined,
                appletIcon(iconKey), gicon);
            menu.addMenuItem(item);
            added++;
        };
        const header = label => {
            if (added > 0)
                menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
            const item = this._createAppEntry(label, () => {}, true, undefined, '');
            item.setSensitive(false);
            item.actor.add_style_class_name('globalmenu-recent-header');
            menu.addMenuItem(item);
        };

        const apps = [];
        for (const recent of this._recentApps) {
            const info = this._desktopInfo(recent.id);
            if (info)
                apps.push([recent.name || info.get_name(), info]);
        }

        if (apps.length) {
            header(_('Recent Apps'));
            for (const [label, info] of apps) {
                let gicon = null;
                try {
                    const appInfo = info.get_app_info ? info.get_app_info() : null;
                    gicon = appInfo && appInfo.get_icon ? appInfo.get_icon() : null;
                } catch (e) {
                    gicon = null;
                }
                add(label, () => this._launchAppInfo(info), gicon, 'recentApp');
            }
        }

        const recent = this._recentDocuments();
        if (recent.documents.length) {
            header(_('Recent Files'));
            for (const info of recent.documents)
                add(this._recentLabel(info), () => this._openUri(info.uri),
                    info.gicon, 'recentFile');
        }

        if (recent.locations.length) {
            header(_('Recent Network Locations'));
            for (const info of recent.locations)
                add(this._recentLabel(info), () => this._openUri(info.uri),
                    info.gicon, 'recentLocation');
        }

        if (added === 0) {
            const empty = this._createAppEntry(_('No Recent Items'), () => {},
                true, undefined, appletIcon('recent'));
            empty.setSensitive(false);
            menu.addMenuItem(empty);
        }

        if (added > 0)
            menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
        const clear = this._createAppEntry(_('Clear Recent Items'),
            () => this._clearRecentItems(), true, undefined,
            appletIcon('clearRecent'));
        menu.addMenuItem(clear);
    }

    _recentDocuments() {
        const documents = [];
        const locations = [];
        if (!this._rememberRecents())
            return { documents, locations };

        for (const info of this._recentInfos()) {
            const uri = info.uri || '';
            const scheme = uri.split(':', 1)[0].toLowerCase();

            if (scheme === 'file') {
                if (documents.length < RECENT_DOCUMENTS_MAX)
                    documents.push(info);
            } else if (NETWORK_SCHEMES.indexOf(scheme) !== -1) {
                if (locations.length < RECENT_LOCATIONS_MAX)
                    locations.push(info);
            }
        }

        return { documents, locations };
    }

    _recentInfos() {
        try {
            if (!this._recentManager)
                this._recentManager = DocInfo.getDocManager();

            return (this._recentManager._infosByTimestamp || []).slice();
        } catch (e) {
            return [];
        }
    }

    _recentLabel(info) {
        return info.name || info.uri || '';
    }

    _rememberRecents() {
        try {
            if (!this._privacySettings) {
                this._privacySettings = new Gio.Settings({
                    schema_id: 'org.cinnamon.desktop.privacy',
                });
            }
            return this._privacySettings.get_boolean('remember-recent-files');
        } catch (e) {
            return true;
        }
    }

    _openUri(uri) {
        try {
            Gio.app_info_launch_default_for_uri(uri, global.create_app_launch_context());
        } catch (e) {
            global.logError(`Global Menu: could not open ${uri}: ${e.message}`);
        }
    }

    // ---------------------------------------------------------------------
    // System menu actions
    // ---------------------------------------------------------------------

    _systemInformationAction() {
        const info = this._firstDesktopInfo([
            'mintreport.desktop',                // Linux Mint: System Information
            'hardinfo.desktop',
            'org.gnome.SystemMonitor.desktop',
            'gnome-system-monitor.desktop',
            'mate-system-monitor.desktop',
        ]);
        if (info)
            return () => this._launchAppInfo(info);

        // Ubuntu's Settings has the same page behind "About".
        const controlCenter = this._programPaths.get('gnome-control-center');
        if (controlCenter) {
            return () => Util.spawn([controlCenter, 'info-overview']);
        }

        return null;
    }

    _launchSystemSettings() {
        const info = this._firstDesktopInfo([
            'cinnamon-settings.desktop',
            'gnome-control-center.desktop',
            'systemsettings.desktop',
        ]);
        if (info) {
            this._launchAppInfo(info);
            return;
        }

        const commands = ['cinnamon-settings', 'gnome-control-center'];
        const tryNext = index => {
            if (index >= commands.length)
                return;
            this._findProgram(commands[index], path => {
                if (path)
                    Util.spawn([path]);
                else
                    tryNext(index + 1);
            });
        };
        tryNext(0);
    }

    _launchSoftwareManager() {
        const wanted = (this.softwareManagerCommand || '').trim();
        if (wanted) {
            // A desktop file id, with or without the .desktop, or a command.
            const info = this._desktopInfo(wanted) || this._desktopInfo(`${wanted}.desktop`);
            if (info)
                this._launchAppInfo(info);
            else
                this._spawnCommandLine(wanted);
            return;
        }

        const info = this._firstDesktopInfo([
            'mintinstall.desktop',               // Linux Mint: Software Manager
            'org.gnome.Software.desktop',
            'gnome-software.desktop',
            'synaptic.desktop',
            'pamac-manager.desktop',
            'plasma-discover.desktop',
        ]);
        if (info)
            this._launchAppInfo(info);
    }

    _sleep() {
        Gio.DBus.system.call(
            'org.freedesktop.login1', '/org/freedesktop/login1',
            'org.freedesktop.login1.Manager', 'Suspend',
            new GLib.Variant('(b)', [true]), null,
            Gio.DBusCallFlags.NONE, -1, null, (conn, res) => {
                try {
                    conn.call_finish(res);
                } catch (e) {
                    global.logError(`Global Menu: could not sleep: ${e.message}`);
                }
            });
    }

    /**
     * _sessionQuit:
     * Log out, restart or shut down through Cinnamon's own session manager, which
     * asks before it ends the session.
     */
    _sessionQuit(action) {
        if (action === 'restart') {
            Gio.DBus.session.call(
                'org.gnome.SessionManager', '/org/gnome/SessionManager',
                'org.gnome.SessionManager', 'Reboot', null, null,
                Gio.DBusCallFlags.NONE, -1, null, (conn, res) => {
                    try {
                        conn.call_finish(res);
                    } catch (e) {
                        global.logError(`Global Menu: could not restart: ${e.message}`);
                    }
                });
            return;
        }

        const manager = GnomeSession.SessionManager();
        if (action === 'shutdown')
            manager.ShutdownRemote();
        else
            manager.LogoutRemote(0);
    }

    _lockScreen() {
        if (Main.screensaverController)
            Main.screensaverController.lockScreen(true);
        else
            ScreenSaver.ScreenSaverProxy().LockRemote('', () => {});
    }

    _userName() {
        try {
            const name = GLib.get_real_name();
            if (name)
                return name;
        } catch (e) {
            // Fall back to the account name.
        }
        return GLib.get_user_name();
    }

    /**
     * _syncIconSize:
     * The size of the system menu and application icons.
     *
     * The setting is one size for both, in pixels; 0 keeps them the size that
     * matches the panel, the way the applet has always drawn them.
     */
    _syncIconSize() {
        const size = Math.round(Number(this.iconSize) || 0);
        this._iconSize = size > 0 ? size : this._panelIconSize;

        if (this._systemIcon)
            this._systemIcon.icon_size = this._iconSize;
        if (this._appIcon)
            this._appIcon.icon_size = this._iconSize;
    }

    /**
     * _systemIconValue:
     * The icon of the system menu button.
     *
     * The setting is an icon file chooser, whose value is either an icon name
     * or the path of an image file, and it falls back to Cinnamon's symbolic
     * icon.  St.Icon wants one or the other as its construct property.
     */
    _systemIconValue() {
        const value = (this.systemMenuIcon || '').trim();

        if (value.charAt(0) === '/') {
            try {
                return { gicon: new Gio.FileIcon({ file: Gio.File.new_for_path(value) }) };
            } catch (e) {
                // The file is gone: fall back to the default icon.
            }
        }

        const name = value || 'cinnamon-symbolic';
        try {
            if (Gtk.IconTheme.get_default().lookup_icon(name, this._iconSize || 16, 0) !== null)
                return { icon_name: name };
        } catch (e) {
            // Take the name as it is.
        }
        return { icon_name: 'cinnamon-symbolic' };
    }

    /**
     * _appIconTakesSystemMenu:
     * Whether the application's icon stands in for the system menu icon.
     *
     * The setting has to ask for it and the system menu has to be shown; the
     * icon itself has to be there as well, since the desktop and programs that
     * name no icon leave the system menu button as it is.  "Show application
     * icon" does not come into it: with that off the icon stands in on the
     * system menu button alone.
     */
    _appIconTakesSystemMenu() {
        return !!(this.showSystemMenu && this.appIconInSystemMenu
            && this._appIconGIcon);
    }

    /**
     * _syncSystemIcon:
     * The icon of the system menu button.
     *
     * While the application's icon is shown there, the button carries that
     * icon instead of the one the setting names; otherwise it goes back to the
     * configured icon, which may be a theme icon or an image file.  It is the
     * next focused application that gives the button its own icon again.
     */
    _syncSystemIcon() {
        if (!this._systemIcon)
            return;

        if (this._appIconTakesSystemMenu()) {
            this._systemIcon.gicon = this._appIconGIcon;
            return;
        }

        const value = this._systemIconValue();
        if (value.gicon)
            this._systemIcon.gicon = value.gicon;
        else
            this._systemIcon.icon_name = value.icon_name;
    }

    _desktopInfo(id) {
        if (!id)
            return null;
        try {
            return Cinnamon.AppSystem.get_default().lookup_app(id) || null;
        } catch (e) {
            return null;
        }
    }

    /**
     * _desktopInfoForClass:
     * The application whose StartupWMClass is @wmClass, compared without
     * regard to case (Electron applications use their package name as the
     * window class, while the desktop file names itself in StartupWMClass:
     * "codebuff-freebuff-desktop" for "Freebuff").
     */
    _desktopInfoForClass(wmClass) {
        const wanted = (wmClass || '').toLowerCase();
        if (!wanted)
            return null;

        try {
            const system = Cinnamon.AppSystem.get_default();
            const matched = system.lookup_desktop_wmclass(wmClass);
            if (matched)
                return matched;

            for (const app of system.get_all()) {
                const info = app.get_app_info ? app.get_app_info() : null;
                if (!info || typeof info.get_startup_wm_class !== 'function')
                    continue;
                if ((info.get_startup_wm_class() || '').toLowerCase() === wanted)
                    return app;
            }
        } catch (e) {
            // Match the words of the class instead.
        }

        return null;
    }

    /**
     * _desktopInfoForToken:
     * The installed application whose desktop file id ends in @token
     * ("freebuff.desktop" for "freebuff"), or null.
     */
    _desktopInfoForToken(token) {
        try {
            for (const app of Cinnamon.AppSystem.get_default().get_all()) {
                const id = app.get_id ? (app.get_id() || '') : '';
                const base = id.replace(/\.desktop$/, '').split('.').pop()
                    .toLowerCase();
                if (base === token)
                    return app;
            }
        } catch (e) {
            // Try the next word.
        }

        return null;
    }

    /**
     * _desktopInfoForWindow:
     * The desktop file of the application in focus.
     *
     * The window tracker gives an application without a desktop file an id of
     * its own ("window:49"), which cannot be launched again later.  The window
     * class finds the desktop file the tracker missed: its StartupWMClass, or
     * the words of the class in a desktop file id.
     */
    _desktopInfoForWindow() {
        try {
            const info = this._app && this._app.get_app_info
                ? this._app.get_app_info() : null;
            const desktop = info && info.get_id() ? this._desktopInfo(info.get_id()) : null;
            if (desktop)
                return desktop;
        } catch (e) {
            // Fall back to the window class.
        }

        const wmClass = this._window && this._window.get_wm_class
            ? (this._window.get_wm_class() || '') : '';
        if (!wmClass)
            return null;

        const byClass = this._desktopInfoForClass(wmClass);
        if (byClass)
            return byClass;

        for (const token of wmClassTokens(wmClass)) {
            const desktop = this._desktopInfoForToken(token);
            if (desktop)
                return desktop;
        }

        return null;
    }

    _firstDesktopInfo(ids) {
        for (const id of ids) {
            const info = this._desktopInfo(id);
            if (info)
                return info;
        }
        return null;
    }

    _launchAppInfo(info) {
        if (!info)
            return;

        try {
            info.activate();
        } catch (e) {
            global.logError(`Global Menu: could not launch ${info.get_id()}: ${e.message}`);
        }
    }

    _spawnCommandLine(command) {
        // The command comes from the user's own setting.  GLib splits it into
        // an argument list, without a shell, and Util.spawn reports a failure.
        try {
            const [ok, argv] = GLib.shell_parse_argv(command);
            if (ok && argv.length)
                Util.spawn(argv);
        } catch (e) {
            // An incomplete command line does nothing.
        }
    }

    /**
     * _warmProgramPaths:
     * Look up the programs the system menu may start once, in the background.
     */
    _warmProgramPaths() {
        for (const program of ['gnome-control-center', 'cinnamon-settings'])
            this._findProgram(program, () => {});
    }

    _findProgram(program, callback) {
        const known = this._programPaths.get(program);
        if (known !== undefined) {
            callback(known);
            return;
        }
        findProgramInPath(program, path => {
            this._programPaths.set(program, path);
            callback(path);
        });
    }

    // ---------------------------------------------------------------------
    // Recently used applications
    // ---------------------------------------------------------------------

    _recentAppsPath() {
        return GLib.build_filenamev([
            GLib.get_user_cache_dir(), UUID, 'recent-apps.json']);
    }

    _loadRecentApps() {
        this._recentApps = [];

        Gio.File.new_for_path(this._recentAppsPath()).load_contents_async(null, (file, res) => {
            if (this._removed)
                return;

            let loaded = [];
            try {
                const [, contents] = file.load_contents_finish(res);
                const parsed = JSON.parse(ByteArray.toString(contents));
                if (Array.isArray(parsed)) {
                    loaded = parsed
                        .filter(recent => recent && typeof recent.id === 'string'
                            && typeof recent.name === 'string'
                            && recent.id.indexOf('window:') !== 0)
                        .slice(0, RECENT_APPS_MAX);
                }
            } catch (e) {
                // No history yet, or it is unreadable: start a new one.
            }

            // An application focused while the history was being read stays
            // at the front of the list.
            const known = new Set(this._recentApps.map(recent => recent.id));
            this._recentApps = this._recentApps
                .concat(loaded.filter(recent => !known.has(recent.id)))
                .slice(0, RECENT_APPS_MAX);
            this._recentAppsLoaded = true;

            if (this._recentAppsDirty) {
                this._recentAppsDirty = false;
                this._saveRecentApps();
            }
            this._refreshRecentItems();
        });
    }

    /**
     * _recordRecentApp:
     * Remember the application of the focused window for "Recent Items".  Only
     * the application is recorded, and only while the system menu is on.
     */
    _recordRecentApp() {
        if (!this.showSystemMenu || this._desktopFallback || !this._app)
            return;

        const info = this._desktopInfoForWindow();
        const id = info && info.get_id ? info.get_id() : '';
        if (!id || !this._appNameText)
            return;

        if (this._recentApps.length && this._recentApps[0].id === id)
            return;

        this._recentApps = [{ id: id, name: this._appNameText }]
            .concat(this._recentApps.filter(recent => recent.id !== id))
            .slice(0, RECENT_APPS_MAX);

        if (this._recentAppsSaveId)
            GLib.source_remove(this._recentAppsSaveId);
        this._recentAppsSaveId = GLib.timeout_add(GLib.PRIORITY_DEFAULT,
            RECENT_APPS_SAVE_DELAY_MS, () => {
                this._recentAppsSaveId = 0;
                this._saveRecentApps();
                return GLib.SOURCE_REMOVE;
            });
    }

    _saveRecentApps() {
        if (!this._recentAppsLoaded) {
            // The history has not been read back yet: write it when it has.
            this._recentAppsDirty = true;
            return;
        }

        try {
            writeTextFile(this._recentAppsPath(), JSON.stringify(this._recentApps));
        } catch (e) {
            // The history is a convenience; the menu works without it.
        }
    }

    _syncAppearance() {
        if (this._systemMenu && !this.showSystemMenu && this._systemMenu.isOpen)
            this._systemMenu.close(true);

        this._syncSystemIcon();
        this._updateSystemForceQuit();

        this._appLabel.visible = this.showAppName;
        this._appIcon.visible = this.showAppIcon && !!this._appIconGIcon
            && !this._appIconTakesSystemMenu();
        this._appButton.visible = this._appMenuShown();

        if (this.boldAppName) {
            this._appLabel.add_style_class_name('globalmenu-bold');
            this._menubar.add_style_class_name('globalmenu-bold-app');
        } else {
            this._appLabel.remove_style_class_name('globalmenu-bold');
            this._menubar.remove_style_class_name('globalmenu-bold-app');
        }

        this._syncVisibility();
    }

    _syncVisibility() {
        const editing = this._editing;

        if (this._systemButton)
            this._systemButton.visible = this.showSystemMenu;

        // Keep the applet visible and labelled while panels are being edited,
        // even when no application is focused.
        if (editing && this._appNameText === '' && !this.showSystemMenu) {
            this._appLabel.set_text('Cinnamon Global Menu');
            this._appLabel.visible = true;
            this._appButton.visible = true;
            this.actor.visible = true;
            return;
        }

        this._appLabel.set_text(this._appNameText);
        this.actor.visible = editing || this.showSystemMenu
            || this._window != null || this._appNameText !== '';
    }

    _onEditModeChanged() {
        this._editing = global.settings.get_boolean('panel-edit-mode');
        if (this._editing) {
            this._closeAllMenus();
            this._syncVisibility();
        } else {
            this._appLabel.set_text(this._appNameText);
            this._onFocusChanged();
        }

        this._syncButtonsReactive();
    }

    /**
     * _syncButtonsReactive:
     * Let a press reach the applet, so it can be dragged in panel edit mode.
     *
     * Every part of the panel's menu bar is an St.Button, and an St.Button
     * takes the button press for itself, before the drag handler Cinnamon put
     * on the applet ever sees it.  While panels are being edited the buttons
     * give the press up (and stop opening menus), so the applet behaves like
     * the other applets and can be dragged to another place on the panel.
     */
    _syncButtonsReactive() {
        const editing = this._editing;
        const reactive = !this._inactive && !editing;

        // The application menu belongs to the focused window, so it keeps
        // working while the menus kept from another window are greyed out.
        if (this._appButton)
            this._appButton.reactive = !editing;

        // The system menu belongs to the session, not to the window in focus, so
        // it keeps working while the window's menus are greyed out.
        if (this._systemButton)
            this._systemButton.reactive = !editing;

        for (const button of this._buttons) {
            button.reactive = reactive;
            button.can_focus = reactive;
        }
    }

    /**
     * _syncButtonHover:
     * Give the pointer back its hover state after a menu lets go of it.
     *
     * St.Button only reports a click when the pointer is over it at press
     * time, and a menu keeps the panel from following the pointer while it is
     * open, so the button a click lands on may not know it is hovered.  The
     * stage can find the pointer again once the grab is gone; asking each
     * button instead would read a pointer position that the grab left stale,
     * and would take the hover state away from the button under the pointer.
     */
    _syncButtonHover() {
        global.sync_pointer();
    }

    /**
     * _isMenuButton:
     * Whether @actor is one of the applet's buttons, or sits inside one.
     */
    _isMenuButton(actor) {
        if (!actor)
            return false;

        const matches = button => button && !button.is_finalized()
            && (button === actor || button.contains(actor));

        if (matches(this._systemButton) || matches(this._appButton))
            return true;
        for (const button of this._buttons) {
            if (matches(button))
                return true;
        }
        return false;
    }

    /**
     * _hasOtherOpenMenu:
     * Whether a menu opened by a different button is still on screen.
     */
    _hasOtherOpenMenu(button) {
        const menus = [this._systemMenu, this._appMenu].concat(this._menus || []);
        for (const menu of menus) {
            if (menu && menu.isOpen && menu.sourceActor !== button)
                return true;
        }
        return false;
    }

    /**
     * _openMenuOnPress:
     * Run @action when the first mouse button goes down on @button.
     *
     * Every panel applet opens its menu from the press: Cinnamon calls
     * on_applet_clicked from the button-press event of the applet.  A click
     * made of a press and a release needs the pointer to be over the button at
     * the release, and a menu grab or an extension that follows the pointer can
     * take that state away, which leaves the click doing nothing.  The press is
     * stopped before St.Button sees it, so its own click does not run @action a
     * second time.
     */
    _openMenuOnPress(button, action) {
        this._appSignals.connect(button, 'button-press-event', (actor, event) => {
            // A middle or right click still belongs to the applet and to the
            // panel: only the left button opens a menu.
            if (event.get_button() !== Clutter.BUTTON_PRIMARY)
                return Clutter.EVENT_PROPAGATE;

            // When the menu's grab is late, the manager has not seen this
            // press yet.  Keep the panel click rule here too, so a click on
            // another button cannot open the next menu in one click unless
            // the setting asks for that.
            if (this._hasOtherOpenMenu(button)) {
                const switchOnClick = this._clickSwitchesMenus();
                this._closeAllMenus();
                if (!switchOnClick)
                    return Clutter.EVENT_STOP;
            }

            action();
            return Clutter.EVENT_STOP;
        });

        // The press stops before St.Button sees it, so a mouse click reports no
        // click of its own.  The keyboard still does: Space or Enter on the
        // focused button must open the menu as before.
        this._appSignals.connect(button, 'clicked', () => action());
    }

    /**
     * _trackMenuButton:
     * Keep a button lit while its menu is open.
     *
     * The system menu, the Title menu and every menu of the bar are opened from
     * their own button, so they share this handler instead of each repeating it.
     * @entry is the menu bar entry the menu belongs to: only those report their
     * opening and closing to the application.
     *
     * The entry the button was made for is not always the one the menu now
     * holds.  A window the panel has seen before draws its bar at once from the
     * labels it remembers, and its menus are filled from the tree a moment
     * later; that first drawing has no entries of its own.  The menu's current
     * entry is used, or an application would be asked about the wrong one - or,
     * as with DaVinci Resolve, not be asked at all, and never publish the
     * shortcuts of its menus.
     */
    _trackMenuButton(button, menu, entry) {
        this._appSignals.connect(menu, 'open-state-changed', (m, open) => {
            const item = menu._barItem || entry;

            if (open) {
                button.add_style_class_name('globalmenu-open');
                if (item)
                    this._notifyOpened(item);
                return;
            }

            button.remove_style_class_name('globalmenu-open');
            if (item)
                this._notifyClosed(item);

            // The menus that were held back while this one was open are
            // built now (see _warmStep).
            this._scheduleWarm();
        });

        // The pointer resting on a menu of the bar says which one comes next:
        // its rows are built before those of the menus further along.
        this._appSignals.connect(button, 'enter-event', () => {
            this._warmMenu(menu);
            return Clutter.EVENT_PROPAGATE;
        });
    }

    on_orientation_changed(orientation) {
        this._panelOrientation = orientation;
        this._appMenu.setOrientation(orientation);
        this._systemMenu.setOrientation(orientation);
        for (const menu of this._menus)
            menu.setOrientation(orientation);
    }

    // ---------------------------------------------------------------------
    // Focus tracking
    // ---------------------------------------------------------------------

    /**
     * _desktopWindow:
     * The window Nemo draws the desktop icons in, or null.
     *
     * Its menus are the desktop's own: File → Create New Folder, Change Desktop
     * Background, Display Settings, ….  The GTK module exports them for the
     * desktop window, so the panel can show them when no application window is
     * in focus.
     *
     * Nemo can keep more than one desktop window, one for each monitor, and a
     * window without an exported menu gives the panel nothing to show.  So a
     * window that exports a menu bar is taken first - the one in focus, when the
     * desktop was clicked on that monitor - and a window that exports nothing is
     * only the last resort.
     */
    _desktopWindow() {
        let fallback = null;
        try {
            const windows = [];
            for (const actor of global.get_window_actors()) {
                const win = actor.meta_window;
                if (win && win.get_window_type() === Meta.WindowType.DESKTOP
                        && windowXid(win))
                    windows.push(win);
            }

            // The desktop the person just clicked comes first.
            const focused = global.display.focus_window;
            if (focused && windows.indexOf(focused) > 0) {
                windows.splice(windows.indexOf(focused), 1);
                windows.unshift(focused);
            }

            for (const win of windows) {
                if (this._appmenuMenubarPath(win))
                    return win;
                if (!fallback)
                    fallback = win;
            }
        } catch (e) {
            // No window actors: nothing to fall back to.
        }

        return fallback;
    }

    _hasOpenAppWindow() {
        try {
            for (const actor of global.get_window_actors()) {
                const win = actor.meta_window;
                if (win && isAppWindow(win))
                    return true;
            }
        } catch (e) {
            // No window actors: no application window is open.
        }
        return false;
    }

    _onFocusChanged() {
        const focused = global.display.focus_window;

        // A dropdown or another popup can take the focus while it is open.
        // Keep the current menus and their greyed state.
        if (isPopupWindow(focused))
            return;

        // Focus can be empty for a moment while a popup grabs input.  Keep
        // greyed menus greyed while the application windows still exist.
        if (!focused && this._inactive && this._hasOpenAppWindow())
            return;

        const appWindow = isAppWindow(focused) ? focused : null;

        // Without an application window in focus the desktop's own menus are
        // shown, so the menu bar is never empty: not at login, and not when
        // every window is closed.
        const desktop = appWindow ? null : this._desktopWindow();
        const win = appWindow || desktop;

        this._focusWindow = win;

        // At login the desktop window may not exist yet; keep looking for it.
        if (win)
            this._cancelStartupRetry();
        else
            this._scheduleStartupRetry();

        // Any lookup still in flight belongs to the previous window.
        this._lookupToken++;
        const token = this._lookupToken;
        this._cancelRetries();
        this._optionsFallback = null;
        this._resubscribed = false;
        this._discardProbe();
        this._menuHistory = this._menuHistory.filter(item =>
            this._windowRunning(item));

        // The window the panel showed has closed: its menus must not stay up
        // as if that window were still running.
        const dropped = !!this._window && !this._windowRunning(this._window);
        if (dropped) {
            this._setDisplayedWindow(null);
            this._clearAppMenu();
            this._adoptWindow();
        }

        // A program the settings list as one to leave alone keeps its menus in
        // its own window: the panel shows its name and its Title menu, and no
        // menu bar.  The GTK modules leave its buttons alone as well, so the
        // program keeps every menu it draws itself.
        if (win && this._appIsIgnored(win)) {
            this._desktopFallback = desktop !== null;
            this._setDisplayedWindow(win);
            this._clearAppMenu();
            this._adoptWindow();
            return;
        }

        if (!win) {
            this._desktopFallback = false;
            this._setDisplayedWindow(null);
            this._adoptWindow();
            this._clearAppMenu();
            return;
        }

        // Focus came back to the window the panel's menus come from.
        if (win === this._menuOwnerWindow && this._client) {
            this._rememberMenuWindow(win);
            this._setMenusInactive(false);
            this._adoptWindow();
            return;
        }

        // A dialog has no menu of its own and must not change the panel.  The
        // application name and its menu stay as they are, mirrored over a dialog
        // of the same application.  A normal window of the application is
        // checked like any other window, so one with no menus is ignored too.
        if (this._client && !this._desktopFallback
                && this._sameApplication(win, this._menuOwnerWindow)
                && win.get_window_type() !== Meta.WindowType.NORMAL) {
            this._setMenusInactive(true);
            this._syncVisibility();
            return;
        }

        // Check the focused window's menus before changing anything on the
        // panel.  A window with no menu content never replaces the current
        // application name or menu; it only greys the menus out like a dialog.
        this._setMenusInactive(true);
        this._startProbe(win, token);
        if (!this._window && win.get_window_type() !== Meta.WindowType.DESKTOP
                && this._recentMenuWindow(win))
            this._scheduleFallback(win, token);
    }

    _setDisplayedWindow(win) {
        this._window = win;
        this._watchWindow(win);
    }

    _watchWindow(win) {
        if (this._unmanagedWindow === win)
            return;
        this._unwatchWindow();
        if (!win)
            return;
        this._unmanagedWindow = win;
        this._unmanagedId = win.connect('unmanaged', () => {
            this._unmanagedId = 0;
            this._unmanagedWindow = null;
            if (this._removed || this._window !== win)
                return;
            if (global.display.focus_window === win)
                return;
            this._onFocusChanged();
        });
    }

    _unwatchWindow() {
        if (this._unmanagedWindow && this._unmanagedId) {
            try {
                this._unmanagedWindow.disconnect(this._unmanagedId);
            } catch (e) {
                // The window was already gone.
            }
        }
        this._unmanagedId = 0;
        this._unmanagedWindow = null;
    }

    _windowRunning(win) {
        if (!win)
            return false;
        try {
            return !!win.get_compositor_private();
        } catch (e) {
            return false;
        }
    }

    _rememberMenuWindow(win) {
        if (!win)
            return;
        const index = this._menuHistory.indexOf(win);
        if (index !== -1)
            this._menuHistory.splice(index, 1);
        this._menuHistory.unshift(win);
        if (this._menuHistory.length > MENU_HISTORY_MAX)
            this._menuHistory.length = MENU_HISTORY_MAX;
    }

    _recentMenuWindow(except, skip) {
        this._menuHistory = this._menuHistory.filter(item =>
            this._windowRunning(item));
        for (const item of this._menuHistory) {
            if (item !== except && !(skip && skip.has(item)))
                return item;
        }
        const desktop = this._desktopWindow();
        if (desktop && desktop !== except && !(skip && skip.has(desktop)))
            return desktop;
        return null;
    }

    _scheduleFallback(win, token) {
        this._fallbackTried = new Set();
        if (!this._recentMenuWindow(win))
            return;
        this._cancelRetry('_fallbackId');
        this._fallbackId = GLib.timeout_add(GLib.PRIORITY_DEFAULT,
            MENU_FALLBACK_DELAY_MS, () => {
                this._fallbackId = 0;
                if (token !== this._lookupToken || this._focusWindow !== win
                        || this._probeWindow !== win)
                    return GLib.SOURCE_REMOVE;
                if (this._probeClient
                        && this._clientHasMenuContent(this._probeClient)) {
                    this._commitProbe();
                    return GLib.SOURCE_REMOVE;
                }
                this._startFallbackProbe();
                return GLib.SOURCE_REMOVE;
            });
    }

    _startFallbackProbe() {
        const focus = this._focusWindow;
        this._cancelRetries();
        this._discardProbe();
        this._optionsFallback = null;
        this._resubscribed = false;
        this._lookupToken++;
        const token = this._lookupToken;
        const fallback = this._recentMenuWindow(focus, this._fallbackTried);
        if (!fallback) {
            if (focus)
                this._startProbe(focus, token);
            return;
        }
        this._startProbe(fallback, token, true);
    }

    _fallbackProbeMissing(token) {
        if (token !== this._lookupToken)
            return;
        if (this._probeWindow)
            this._fallbackTried.add(this._probeWindow);
        this._startFallbackProbe();
    }

    _isLookupTarget(win) {
        return win === this._focusWindow || win === this._probeWindow;
    }

    _discardProbeClient() {
        if (!this._probeClient)
            return;
        try {
            this._probeClient.destroy();
        } catch (e) {
            // The client was already gone.
        }
        this._probeClient = null;
    }

    _discardProbe() {
        this._discardProbeClient();
        this._probeWindow = null;
        this._probeIsOptions = false;
        this._probeIsFallback = false;
        this._probeDesktop = false;
        this._probeOptionsFallback = null;
    }

    _startProbe(win, token, isFallback) {
        this._probeWindow = win;
        this._probeIsOptions = false;
        this._probeIsFallback = !!isFallback;
        this._probeDesktop = win.get_window_type() === Meta.WindowType.DESKTOP;
        this._probeOptionsFallback = null;
        this._lookupMenus(win, token, isFallback
            ? () => this._fallbackProbeMissing(token) : null);
        this._retryMenuLookup(win, token, 0);
    }

    _menuClientForWindow() {
        return this._probeWindow ? this._probeClient : this._client;
    }

    _setLookupFallback(fallback) {
        if (this._probeWindow)
            this._probeOptionsFallback = fallback;
        else
            this._optionsFallback = fallback;
    }

    /**
     * _clientHasMenuContent:
     * Whether @client has anything to show beyond the application name and
     * Quit: a menu bar row, an About or preferences entry for the Application
     * menu, or any other command.
     */
    _clientHasMenuContent(client) {
        const root = client && client.getRoot ? client.getRoot() : null;
        if (!root)
            return false;

        const hasContent = (node, top) => {
            for (const child of node.children || []) {
                if (!child.visible || child.type === 'separator')
                    continue;
                if (child.type === 'buttonRow') {
                    if (child.buttons && child.buttons.length > 0)
                        return true;
                    continue;
                }
                if (isBlankItem(child))
                    continue;
                if (top && (isAboutItem(child) || isPreferenceItem(child)))
                    return true;
                if (top && isQuitLikeItem(child))
                    continue;
                if (child.childrenDisplay === 'section'
                        || (child.children && child.children.length)) {
                    if (hasContent(child, top && child.childrenDisplay !== 'submenu'))
                        return true;
                    continue;
                }
                return true;
            }
            return false;
        };

        for (const item of root.children || []) {
            if (!item.visible || item.type === 'separator')
                continue;
            if (item.type === 'buttonRow') {
                if (item.buttons && item.buttons.length > 0)
                    return true;
                continue;
            }
            if (hasContent(item, true))
                return true;
        }

        return false;
    }

    _checkProbe() {
        if (!this._probeWindow || !this._probeClient)
            return;

        if (this._clientHasMenuContent(this._probeClient)) {
            this._commitProbe();
            return;
        }

        if (this._probeOptionsFallback) {
            const fallback = this._probeOptionsFallback;
            this._probeOptionsFallback = null;
            fallback();
        }
    }

    _commitProbe() {
        const win = this._probeWindow;
        const client = this._probeClient;
        if (!win || !client)
            return;

        const isOptions = this._probeIsOptions;
        const isDesktop = this._probeDesktop;
        const isFallback = this._probeIsFallback;

        this._probeWindow = null;
        this._probeClient = null;
        this._probeIsOptions = false;
        this._probeIsFallback = false;
        this._probeDesktop = false;
        this._probeOptionsFallback = null;

        this._cancelRetries();
        this._optionsFallback = null;
        this._resubscribed = false;

        this._releaseClient();
        this._desktopFallback = isDesktop;
        this._setDisplayedWindow(win);
        this._menuOwnerWindow = win;
        this._menuOwnerAppName = this._appNameOf(win);
        this._menuIsOptions = isOptions;
        this._client = client;
        this._adoptWindow();
        this._updateMenus();
        this._rememberMenuWindow(win);

        if (isFallback) {
            this._setMenusInactive(true);
            const focus = this._focusWindow;
            if (focus && focus !== win) {
                this._lookupToken++;
                this._startProbe(focus, this._lookupToken);
            }
        }
    }

    /**
     * _lookupMenus:
     * Find and show the menus of @win: a dbusmenu from the registrar, the GTK
     * menu model the window advertises, the header bar menu the Options module
     * exports, or, for a dialog, the menus of the window it belongs to.
     * @onMissing runs when none of those exists.
     */
    _lookupMenus(win, token, onMissing) {
        const lookupWindow = (target, next) => {
            const xid = windowXid(target);
            if (!xid) {
                next();
                return;
            }
            this._registrar.lookup(xid, (busName, path) => {
                // Focus changed while the lookup was in flight.
                if (token !== this._lookupToken)
                    return;
                if (busName && path)
                    this._loadClient(busName, path, target);
                else
                    next();
            });
        };

        lookupWindow(win, () => {
            // appmenu-gtk3-module exports a window's real menu bar from its
            // GtkMenuBar, but without the icons of the items.  The Options
            // module exports the same menu bar from the widgets, icons
            // included, so it is preferred for those windows.
            if (this._appmenuMenubarPath(win)) {
                const xid = windowXid(win);
                this._registrar.lookupOptions(xid, (optionsBus, optionsPath) => {
                    if (token !== this._lookupToken)
                        return;

                    if (optionsBus && optionsPath) {
                        this._loadOptionsMenu(win, token, () => {
                            if (this._loadGtkMenu(win, token, true)) {
                                this._setLookupFallback(() => this._loadOptionsMenu(win,
                                    token, () => this._retryGtkMenu(win, token, 0)));
                                return;
                            }
                            if (onMissing)
                                onMissing();
                        }, 2);
                        return;
                    }

                    // The module registers a window a moment after it appears,
                    // so the menu bar is shown for now and taken over when the
                    // export shows up.
                    if (this._loadGtkMenu(win, token, true)) {
                        this._setLookupFallback(() => this._loadOptionsMenu(win, token,
                            () => this._retryGtkMenu(win, token, 0)));
                        this._preferOptionsMenu(win, token, 0);
                        return;
                    }

                    if (onMissing)
                        onMissing();
                });
                return;
            }

            // A GTK window that advertises a menu bar (LibreOffice among them)
            // publishes it as a GMenuModel instead of a dbusmenu.
            if (this._loadGtkMenu(win, token, true)) {
                // Header bar applications are given an (empty) menu bar path by
                // appmenu-gtk3-module as well; if that model has nothing in it,
                // fall back to the Options menu (see _updateMenus), and if that
                // does not exist either, come back to the menu bar.
                this._setLookupFallback(() => this._loadOptionsMenu(win, token,
                    () => this._retryGtkMenu(win, token, 0)));
                return;
            }

            // Header bar applications keep their menus in a hamburger button;
            // the globalmenu-options GTK module exports that as "Options".
            this._loadOptionsMenu(win, token, () => {
                // Only now guess the menu bar path GTK uses for application
                // windows: claiming it earlier would hide the Options menu.
                if (this._loadGtkMenu(win, token, false))
                    return;

                // Dialogs usually do not register a menu of their own: fall back
                // to the toplevel window they belong to.
                const parent = win.get_transient_for ? win.get_transient_for() : null;
                if (!parent) {
                    if (onMissing)
                        onMissing();
                    return;
                }
                lookupWindow(parent, () => {
                    if (this._loadGtkMenu(parent, token, true))
                        return;
                    this._loadOptionsMenu(parent, token, () => {
                        if (!this._loadGtkMenu(parent, token, false) && onMissing)
                            onMissing();
                    });
                });
            });
        });
    }

    /**
     * _appmenuMenubarPath:
     * The menu bar path appmenu-gtk3-module exports for @win, if it exports one.
     */
    _appmenuMenubarPath(win) {
        const path = win.get_gtk_menubar_object_path
            ? win.get_gtk_menubar_object_path() : null;
        return path && path.indexOf('/org/appmenu/') === 0 ? path : null;
    }

    /**
     * _preferOptionsMenu:
     * Replace an appmenu menu bar with the Options module's export once the
     * module registers the window.
     *
     * appmenu-gtk3-module exports a real menu bar without the icons of its
     * items; the Options module exports the same bar from the widgets, icons
     * included.  A window is registered shortly after it appears, which may be
     * after it was focused, hence the timed checks.
     */
    _preferOptionsMenu(win, token, attempt) {
        const xid = windowXid(win);
        if (!xid || token !== this._lookupToken)
            return;

        attempt = attempt || 0;

        this._registrar.lookupOptions(xid, (busName, path) => {
            if (token !== this._lookupToken)
                return;

            if (busName && path) {
                // Already showing this very export.
                const current = this._menuClientForWindow();
                if (current && current._busName === busName
                        && current._menuPath === path)
                    return;
                this._loadOptionsMenu(win, token, null, 1);
                return;
            }

            if (attempt < 4) {
                this._retryLater('_optionsRetryId',
                    () => this._preferOptionsMenu(win, token, attempt + 1));
            }
        });
    }

    /**
     * _setMenusInactive:
     * Grey out the menus without removing them, for a window of the same
     * application that has no menu of its own (a dialog).  The application
     * menu keeps working.
     */
    _setMenusInactive(inactive) {
        inactive = !!inactive;
        if (inactive === this._inactive)
            return;

        this._inactive = inactive;
        if (inactive) {
            this._closeOpenMenus();
            if (this._appMenu && this._appMenu.isOpen)
                this._appMenu.close(true);
        }
        this._applyInactiveStyle();
        if (this._appMenu)
            this._buildAppMenu();
    }

    /**
     * _hasAppMenuExtras:
     * Whether the focused window contributes anything to the Title menu
     * beyond its name and Quit: About, the preferences or entries of a title
     * menu it exports itself.
     */
    _hasAppMenuExtras() {
        if (this._aboutItems && this._aboutItems.length > 0)
            return true;
        if (this._preferenceItems && this._preferenceItems.length > 0)
            return true;
        if (!this._titleHost)
            return false;

        return (this._titleHost.children || []).some(child => child.visible
            && !isBlankItem(child) && child.type !== 'separator'
            && !isQuitLikeItem(child));
    }

    _applyInactiveStyle() {
        for (const button of this._buttons) {
            const label = button.get_child();
            if (!label)
                continue;
            if (this._inactive)
                label.add_style_class_name('globalmenu-inactive');
            else
                label.remove_style_class_name('globalmenu-inactive');
        }
        this._syncButtonsReactive();
    }

    /**
     * _processAppName:
     * The display name of the desktop file of @win's process.
     *
     * A window the tracker cannot identify only offers its window class, which
     * many programs share: Linux Mint's Python applications all call themselves
     * "App.py", and a desktop file that claims that class may name another
     * program.  The process's command line carries the program's own name (the
     * executable, or the directory of its script), which finds its desktop
     * file, and that file's name is the name to show.
     */
    _processAppName(win, callback) {
        const pid = win && win.get_pid ? win.get_pid() : 0;
        if (!pid) {
            callback('');
            return;
        }

        // The command line is read without holding up the desktop.  The answer
        // is not kept: a process id is used again after its process exits, and
        // an old name would then be shown for another program.
        Gio.File.new_for_path(`/proc/${pid}/cmdline`).load_contents_async(null, (file, res) => {
            let name = '';
            try {
                const [, contents] = file.load_contents_finish(res);
                name = this._nameFromArgv(
                    ByteArray.toString(contents).split('\u0000').filter(Boolean));
            } catch (e) {
                // The process exited, or its command line is unreadable.
            }

            callback(name);
        });
    }

    /**
     * _nameFromArgv:
     * The name of the desktop file of the program @argv starts, or ''.
     *
     * The first arguments name the program, and the script for an interpreter;
     * the rest can be a long list of options, and every word of it costs a
     * desktop file lookup.
     */
    _nameFromArgv(argv) {
        const words = [];

        for (const arg of argv.slice(0, 4)) {
            for (const part of arg.split('/'))
                words.push(part.replace(/\.py$/, ''));
        }

        for (const word of words) {
            const token = (word || '').toLowerCase();
            if (token.length < 4 || GENERIC_PATH_WORDS.has(token))
                continue;

            const info = this._desktopInfo(`${token}.desktop`);
            if (info)
                return info.get_name() || '';
        }

        return '';
    }

    _windowTitle() {
        if (!this._window || !this._window.get_title)
            return '';
        try {
            return (this._window.get_title() || '').trim();
        } catch (e) {
            return '';
        }
    }

    /**
     * _appOf:
     * The application @win belongs to.  The window tracker forgets a window's
     * application once focus has moved away and back, so the window's WM_CLASS
     * is looked up in the installed applications as well; that is how Writer
     * keeps showing "LibreOffice" instead of "libreoffice-writer".
     */
    _appOf(win) {
        if (!win)
            return null;

        const app = Cinnamon.WindowTracker.get_default().get_window_app(win);
        if (app)
            return app;

        const wmClass = win.get_wm_class ? win.get_wm_class() : null;
        if (!wmClass)
            return null;

        try {
            const appSystem = Cinnamon.AppSystem.get_default();
            return appSystem.lookup_startup_wmclass(wmClass)
                || appSystem.lookup_desktop_wmclass(wmClass)
                || null;
        } catch (e) {
            return null;
        }
    }

    /**
     * _sameApplication:
     * Whether @win is another window of the application that owns @owner.
     * A window tracker can lose an application, so the process id decides when
     * the names do not match: a dialog of an application runs in the same
     * process as the windows it belongs to.
     */
    _sameApplication(win, owner) {
        if (!win || !owner)
            return false;
        if (win === owner)
            return true;

        const name = this._appNameOf(win);
        if (name && this._menuOwnerAppName && name === this._menuOwnerAppName)
            return true;

        const pid = win.get_pid ? win.get_pid() : 0;
        const ownerPid = owner.get_pid ? owner.get_pid() : 0;
        return pid !== 0 && pid === ownerPid;
    }

    /**
     * _desktopAppName:
     * The display name of the application that owns @wmClass, from its desktop
     * file ("LibreOffice Writer" for "libreoffice-writer"), or ''.
     */
    _desktopAppName(wmClass) {
        if (!wmClass)
            return '';

        if (this._desktopNames.has(wmClass))
            return this._desktopNames.get(wmClass);

        // The desktop file's StartupWMClass is matched first, then the words
        // of the window class ("codebuff-freebuff-desktop" finds
        // freebuff.desktop).
        let info = this._desktopInfoForClass(wmClass);
        if (!info) {
            for (const token of wmClassTokens(wmClass)) {
                info = this._desktopInfoForToken(token);
                if (info)
                    break;
            }
        }

        const name = info ? (info.get_name() || '') : '';
        this._desktopNames.set(wmClass, name);
        return name;
    }

    /**
     * _appNameOf:
     * The name shown for the application @win belongs to.  It is remembered per
     * window, so a window that the tracker stops recognising keeps the name the
     * panel showed before instead of falling back to its WM_CLASS.
     */
    _appNameOf(win) {
        const app = this._appOf(win);
        if (app && app.get_name())
            return app.get_name();

        const xid = windowXid(win);
        if (xid && this._appNames.has(xid))
            return this._appNames.get(xid);

        return win && win.get_wm_class ? (win.get_wm_class() || '') : '';
    }

    /**
     * _appIsIgnored:
     * Whether @win belongs to a program the settings say to leave alone.
     *
     * A program that only shows a sample menu (a theme previewer, for one)
     * looks exactly like one with a real menu, and taking that menu into the
     * panel can even hide a button the program needs.  Such a program is named
     * in the settings and keeps its menus to itself.
     */
    _appIsIgnored(win) {
        const keys = this._ignoredKeys;
        if (!keys || !keys.size || !win)
            return false;

        const app = this._appOf(win);
        const info = app && app.get_app_info ? app.get_app_info() : null;
        const names = [
            this._appNameOf(win),
            win.get_wm_class ? (win.get_wm_class() || '') : '',
            win.get_wm_class_instance ? (win.get_wm_class_instance() || '') : '',
            app && app.get_id ? (app.get_id() || '') : '',
            info && info.get_id ? (info.get_id() || '') : '',
        ];

        for (const name of names) {
            // A desktop file id keeps its own suffix, which no one lists.
            const stem = name.replace(/\.desktop$/i, '');
            if (keys.has(ignoreKey(stem)))
                return true;

            // An application id ("io.github.lainsce.ThemeRoller") is matched
            // by its last part as well.
            const dot = stem.lastIndexOf('.');
            if (dot !== -1 && keys.has(ignoreKey(stem.slice(dot + 1))))
                return true;
        }

        return false;
    }

    /**
     * _writeIgnoredApps:
     * Hand the list of ignored programs to the GTK modules.
     *
     * The modules run inside the applications, where the applet's settings
     * cannot be read, so the list is written next to them; Flatpak
     * applications see that directory read-only, which is enough for them.
     * That directory is the user's state directory, named after the applet.
     */
    _writeIgnoredApps() {
        try {
            const path = GLib.build_filenamev([
                GLib.get_user_state_dir(), UUID, 'ignored-apps.txt']);
            const names = [];

            for (const entry of String(this.ignoredApps || '').split(/[,\n]/)) {
                const name = entry.trim();
                if (name)
                    names.push(name);
            }

            writeTextFile(path, names.length ? names.join('\n') + '\n' : '');
        } catch (e) {
            // Only the modules read the file; without it they keep showing menus.
        }
    }

    /**
     * _retryLater:
     * Run @callback once after a short wait, and keep the timer in @slot.
     *
     * Each retry is a one-shot timer of its own rather than one repeating
     * timer: the work of an attempt is answered asynchronously, and the next
     * attempt must not start before that answer is in.  The id is kept so the
     * timer is cleared in its callback and can be stopped at any time, as the
     * Cinnamon review rules ask.
     */
    _retryLater(slot, callback) {
        this._cancelRetry(slot);
        this[slot] = GLib.timeout_add(GLib.PRIORITY_DEFAULT, RETRY_MS, () => {
            this[slot] = 0;
            callback();
            return GLib.SOURCE_REMOVE;
        });
    }

    _cancelRetry(slot) {
        if (this[slot]) {
            GLib.source_remove(this[slot]);
            this[slot] = 0;
        }
    }

    _cancelRetries() {
        this._cancelRetry('_gtkRetryId');
        this._cancelRetry('_menuRetryId');
        this._cancelRetry('_optionsRetryId');
        this._cancelRetry('_optionsLoadId');
        this._cancelRetry('_fallbackId');
    }

    /**
     * _retryGtkMenu:
     * Keep asking a window for its menu bar for a moment when none was found.
     *
     * Focus can change before the application has finished publishing its
     * menus: LibreOffice replaces the Start Center with the document frame in
     * the same window, so the lookup runs while the window advertises nothing
     * yet.  Without this the panel keeps an empty menu bar until the focus
     * changes again.
     */
    _retryGtkMenu(win, token, attempt) {
        if (attempt >= 8)
            return;

        this._retryLater('_gtkRetryId', () => {
            if (token !== this._lookupToken || !this._isLookupTarget(win)
                    || this._menuClientForWindow())
                return;

            if (this._loadGtkMenu(win, token, true)) {
                this._setLookupFallback(() => this._loadOptionsMenu(win, token,
                    () => this._retryGtkMenu(win, token, 0)));
                return;
            }

            this._retryGtkMenu(win, token, attempt + 1);
        });
    }

    /**
     * _retryMenuLookup:
     * Keep looking for a window's menu bar for a moment after it got the focus.
     *
     * Programs publish their menus a little after their window appears, and
     * they do it in different ways: Chrome and the other Chromium applications
     * register with com.canonical.AppMenu.Registrar a moment late, a GTK
     * application's menu model appears when its frame is ready, and Firefox
     * takes a few seconds of starting up before its menu is there.  Every
     * source is asked again, so a program is covered whatever it uses, and for
     * as long as such a start takes (about twenty seconds).  Firefox in
     * particular can take a while to register a window it is restoring, and a
     * registration that arrived after the retries stopped left the panel empty
     * until the focus changed.  Without this the
     * panel shows only the application menu until the focus moves away and
     * back, which makes the program look as if it had no menu bar at all.
     */
    _retryMenuLookup(win, token, attempt) {
        if (attempt >= 50)
            return;

        this._retryLater('_menuRetryId', () => {
            if (token !== this._lookupToken || !this._isLookupTarget(win))
                return;

            // A client that published no menu yet is not an answer: it may be
            // a menu still on its way, or an export the application has
            // already replaced.  A window id is reused when a window is closed
            // and opened again, and the GTK4 module publishes the new window's
            // menu under another path; without this the panel kept the old,
            // empty client and showed only the application name until the
            // focus changed.
            const current = this._menuClientForWindow();
            if (current && current.getRoot().children.length)
                return;

            const xid = windowXid(win);
            if (!xid)
                return;

            // Every source is asked once per attempt, without the longer
            // retries of the first lookup, so one that appears later is picked
            // up within half a second of it being there.
            this._registrar.lookup(xid, (busName, path) => {
                if (token !== this._lookupToken || !this._isLookupTarget(win))
                    return;

                if (busName && path) {
                    const client = this._menuClientForWindow();
                    if (!client || client._busName !== busName
                            || (client._menuPath || client._busPath) !== path)
                        this._loadClient(busName, path, win);
                    return;
                }

                // A client that is already there and still empty is not
                // answered by asking for that model again: the desktop's
                // appmenu export stays empty, and its menus come from the
                // Options module, which can register after the window.  Only
                // a window without a client is given one here.
                if (!this._menuClientForWindow()
                        && this._loadGtkMenu(win, token, true))
                    return;

                this._registrar.lookupOptions(xid, (optionsBus, optionsPath) => {
                    if (token !== this._lookupToken || !this._isLookupTarget(win))
                        return;

                    if (optionsBus && optionsPath) {
                        this._loadOptionsMenu(win, token, null, 1);
                        return;
                    }

                    this._retryMenuLookup(win, token, attempt + 1);
                });
            });
        });
    }

    _newGtkMenuClient(win, busName, menuPath, retries) {
        const token = this._lookupToken;
        let client = null;
        client = new GtkMenuClient(
            busName,
            menuPath,
            {
                window: win.get_gtk_window_object_path
                    ? win.get_gtk_window_object_path() : null,
                app: win.get_gtk_application_object_path
                    ? win.get_gtk_application_object_path() : null,
            },
            () => {
                if (this._client === client && !this._probeWindow) {
                    this._scheduleUpdate();
                    return;
                }
                if (token === this._lookupToken && this._probeClient === client)
                    this._checkProbe();
            },
            { retries: retries });
        return client;
    }

    /**
     * _loadGtkMenu:
     * Follow the window's GTK menu model, if it exports one.
     *
     * The window advertises the model's object path on its own bus name; Muffin
     * exposes the pieces as window methods.
     */
    _loadGtkMenu(win, token, advertisedOnly) {
        if (token !== this._lookupToken)
            return false;

        const busName = win.get_gtk_unique_bus_name ? win.get_gtk_unique_bus_name() : null;
        const windowPath = win.get_gtk_window_object_path ? win.get_gtk_window_object_path() : null;

        // The window says where its menu bar lives: GTK itself uses
        // "<window object path>/menus/menubar", while appmenu-gtk3-module
        // exports the in-window GtkMenuBar at "/org/appmenu/gtk/window/<n>".
        // The module also handles plain GtkWindow applications, which have no
        // window object path at all, so only the bus name and the menu path are
        // required here.
        const menubarPath = win.get_gtk_menubar_object_path
            ? win.get_gtk_menubar_object_path()
            : null;

        // Callers that only want a menu the window really advertises stop here;
        // the guessed path is tried after the Options menu.
        if (advertisedOnly && !menubarPath)
            return false;

        const menuPath = menubarPath || (windowPath ? `${windowPath}/menus/menubar` : null);
        if (!busName || !menuPath)
            return false;

        const probing = !!this._probeWindow;
        const current = probing ? this._probeClient : this._client;
        // Already following this very model.
        if (current && current._busName === busName
                && current._menuPath === menuPath)
            return true;

        // A window that advertises a menu bar has one; a path we only guessed
        // may belong to an application that has no menu at all (header bar
        // applications), so that is not worth many retries.
        const retries = menubarPath ? 12 : 2;

        if (probing) {
            this._discardProbeClient();
            this._probeClient = this._newGtkMenuClient(win, busName, menuPath, retries);
            this._probeIsOptions = false;
            return true;
        }

        this._releaseClient();
        this._menuOwnerWindow = win;
        this._menuOwnerAppName = this._appNameOf(win);
        this._client = this._newGtkMenuClient(win, busName, menuPath, retries);
        return true;
    }

    /**
     * _loadOptionsMenu:
     * Show the window's header bar menu as an "Options" menu.
     *
     * Applications built around a header bar have no menu bar to export; the
     * globalmenu-options GTK module exports their hamburger menu and registers
     * it with this applet's registry, keyed by window id.  @fallback runs when
     * the window has no such menu.
     */
    _loadOptionsMenu(win, token, fallback, maxAttempts) {
        const xid = windowXid(win);
        if (!xid) {
            if (fallback)
                fallback();
            return;
        }

        const limit = maxAttempts || 8;

        // The GTK module registers the window a moment after it appears, so a
        // window focused straight away has nothing registered yet.
        let attempts = 0;

        const attempt = () => {
            if (token !== this._lookupToken)
                return;

            this._registrar.lookupOptions(xid, (busName, path) => {
                if (token !== this._lookupToken)
                    return;

                if (busName && path) {
                    if (this._probeWindow) {
                        const current = this._probeClient;
                        if (current && current._busName === busName
                                && current._menuPath === path)
                            return;
                        this._discardProbeClient();
                        this._probeClient = this._newGtkMenuClient(win, busName, path, 3);
                        this._probeIsOptions = true;
                        return;
                    }
                    // Already following this very export.
                    if (this._client && this._client._busName === busName
                            && this._client._menuPath === path)
                        return;
                    this._releaseClient();
                    this._menuOwnerWindow = win;
                    this._menuOwnerAppName = this._appNameOf(win);
                    this._menuIsOptions = true;
                    this._client = this._newGtkMenuClient(win, busName, path, 3);
                    return;
                }

                if (++attempts < limit) {
                    this._retryLater('_optionsLoadId', attempt);
                    return;
                }

                if (fallback)
                    fallback();
            });
        };

        attempt();
    }

    _updateAppName() {
        const app = this._appOf(this._window);
        this._app = app;

        const xid = windowXid(this._window);
        const wmClass = this._window && this._window.get_wm_class
            ? (this._window.get_wm_class() || '') : '';

        let name = app ? (app.get_name() || '') : '';
        const appId = app && app.get_id ? (app.get_id() || '') : '';

        // A window the tracker could not match to a desktop file is named after
        // its command ("App.py" for Linux Mint's System Information), and that
        // window class is claimed by several desktop files, so the name can
        // even belong to another program.  The process's command line and the
        // desktop file of the window class name the program that is really in
        // focus.  The window title is only used when neither does: it carries
        // the document or project as well ("Hydrogen 1.2.0-beta - Untitled
        // Song"), and a window of the same application may not even be named
        // after it ("Mixer").  The Title menu wants the program alone.
        const desktopName = wmClass ? this._desktopAppName(wmClass) : '';

        if (appId.indexOf('window:') === 0 && !this._desktopFallback) {
            const title = this._windowTitle();
            const win = this._window;
            if (desktopName)
                name = desktopName;
            else if (title)
                name = title;

            // The command line names the program best, but reading it does not
            // hold up the desktop: its name replaces the one above when it
            // arrives, as long as the window is still the one in focus.
            this._processAppName(win, processName => {
                if (!processName || win !== this._window || this._removed)
                    return;
                this._appNameText = processName;
                this._appLabel.set_text(processName);
                this.set_applet_tooltip(processName);
                if (xid && processName !== wmClass)
                    this._appNames.set(xid, processName);
                // "Quit App.py" and "About App.py" name the program, so the
                // Title menu is built again with the name that just came in.
                this._buildAppMenu();
                this._updateSystemForceQuit();
            });
        }

        // The window tracker falls back to an application named after the
        // window's WM_CLASS once its window has been refocused
        // ("libreoffice-writer" instead of "LibreOffice").  The name the panel
        // already showed for this window, or the name of its desktop file, is
        // better than that and keeps the menu stable across focus changes.
        if (!name || name.toLowerCase() === wmClass.toLowerCase()) {
            // The tracker only knows the window class ("codebuff-freebuff-desktop")
            // when it cannot match the window to a desktop file.  The desktop
            // file's name is the better one; a name remembered for the window is
            // only a fallback, since the window id may have been used before.
            // An application the tracker knows keeps its own name, even when
            // that name is the window class (Rhythmbox is called that): the
            // name remembered for the window id may be another program's, as
            // X11 hands the id of a closed window to the next one.
            const known = !!app && appId.indexOf('window:') !== 0;
            if (desktopName)
                name = desktopName;
            else if (!known && xid && this._appNames.has(xid))
                name = this._appNames.get(xid);
            else if (wmClass)
                name = wmClass;
        }

        // System Settings opens every page in a window of the same application,
        // with the page's name as the window title.  The page's own name is the
        // one to show, not the name of the settings application.
        if (name === 'System Settings') {
            const title = this._windowTitle();
            if (title && title !== name)
                name = title;
        }

        // The application names itself in the title menu it exports ("DaVinci
        // Resolve"), and that name says what the window title says only in its
        // first part.  It is the name to show, whether the panel is looking at
        // the application's window or at one of its dialogs.
        const hostLabel = this._titleHost ? cleanLabel(this._titleHost.label || '').trim() : '';
        if (hostLabel && isTitleMenuLabel(hostLabel, name.toLowerCase()))
            name = hostLabel;

        // A name a wrong entry held for this window id is replaced, so a later
        // focus change, when the tracker has forgotten the window, shows the
        // name of the program that is really there.
        if (xid && name)
            this._appNames.set(xid, name);

        this._appNameText = name;
        this._appLabel.set_text(name);

        const appInfo = app && app.get_app_info ? app.get_app_info() : null;
        const icon = appInfo && appInfo.get_icon ? appInfo.get_icon() : null;
        // St.Icon warns for anything that is not a GIcon, and without an
        // application (the desktop has focus) there is nothing to show anyway.
        // The icon is dropped when the window has none: an application that
        // does not register one (a child process of another program, or one
        // that just does not export an icon) would otherwise keep the picture
        // of the window that was in focus before it.  St does not take a null
        // gicon, so the actor is hidden instead (see _syncAppearance).
        this._appIconGIcon = icon instanceof Gio.Icon ? icon : null;
        if (this._appIconGIcon)
            this._appIcon.gicon = this._appIconGIcon;
        this._recordRecentApp();
        this.set_applet_tooltip(name || 'Cinnamon Global Menu');
    }

    // ---------------------------------------------------------------------
    // Menu bar
    // ---------------------------------------------------------------------

    _newMenuClient(busName, path) {
        const token = this._lookupToken;
        let client = null;
        client = new MenuClient(busName, path,
            () => {
                if (this._client === client && !this._probeWindow) {
                    this._scheduleUpdate();
                    return;
                }
                if (token === this._lookupToken && this._probeClient === client)
                    this._checkProbe();
            },
            ids => {
                if (this._client === client && !this._probeWindow)
                    this._applyLiveUpdates(client, ids);
            });
        return client;
    }

    _loadClient(busName, path, win) {
        if (this._probeWindow) {
            const current = this._probeClient;
            if (current && current._busName === busName
                    && (current._menuPath || current._busPath) === path)
                return;
            this._discardProbeClient();
            this._probeClient = this._newMenuClient(busName, path);
            this._probeIsOptions = false;
            return;
        }

        this._releaseClient();
        this._menuOwnerWindow = win || this._window;
        this._menuOwnerAppName = this._appNameOf(this._menuOwnerWindow);
        this._client = this._newMenuClient(busName, path);
    }

    _clearAppMenu() {
        this._discardProbe();
        this._releaseClient();
        this._destroyMenus();
    }

    /**
     * _releaseClient:
     * Let go of the client the panel's menus come from, leaving the menus
     * themselves where they are.
     *
     * The menu controls go with the old client.  The menus on the panel stay
     * until the caller replaces or removes them.
     */
    _releaseClient() {
        if (this._updateId) {
            GLib.source_remove(this._updateId);
            this._updateId = 0;
        }
        this._menuOwnerWindow = null;
        this._menuOwnerAppName = '';
        this._inactive = false;
        this._applyInactiveStyle();
        this._menuIsOptions = false;
        this._aboutItems = [];
        this._aboutLabels = '';
        this._preferenceItems = [];
        this._preferenceLabels = '';
        this._quitAccel = '';
        this._quitItem = null;
        this._titleHost = null;
        this._titleHostSignature = '';
        this._menuSignature = '';
        this._cancelAboutToShows();
        if (this._client) {
            this._client.destroy();
            this._client = null;
        }
    }

    /**
     * _adoptWindow:
     * Take the focused window's name, Title menu and icon as the panel's own.
     *
     * The menus themselves are built by _updateMenus as soon as their tree is
     * there; this happens right before that in the same update, so the whole
     * bar changes in one go.
     */
    _adoptWindow() {
        this._updateAppName();
        this._buildAppMenu();
        this._syncAppearance();
    }

    /**
     * _scheduleStartupRetry:
     * Keep looking for the desktop window for a while after the applet starts.
     *
     * Cinnamon starts its applets before Nemo has drawn the desktop, so at login
     * there is no window to take the menus from and nothing changes the focus
     * afterwards: the panel would stay empty until the desktop was clicked.  The
     * desktop window appears within a few seconds; the retries stop as soon as
     * one is found, or when they run out if there is no desktop at all.
     */
    _scheduleStartupRetry() {
        if (this._startupId || this._startupAttempts >= STARTUP_RETRIES)
            return;

        this._startupAttempts++;
        this._startupId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, STARTUP_RETRY_MS, () => {
            this._startupId = 0;
            this._onFocusChanged();
            return GLib.SOURCE_REMOVE;
        });
    }

    _cancelStartupRetry() {
        if (this._startupId) {
            GLib.source_remove(this._startupId);
            this._startupId = 0;
        }
        this._startupAttempts = 0;
    }

    _destroyMenus() {
        this._cancelAboutToShows();
        for (const menu of this._menus) {
            if (menu._refillId) {
                GLib.source_remove(menu._refillId);
                menu._refillId = 0;
            }
            if (menu.isOpen)
                menu.close(false);
            // The manager is shared with the system and application menus, so
            // only this menu is taken out of it, not the manager itself.
            if (this._menusManager)
                this._menusManager.removeMenu(menu);
            menu.destroy();
        }
        if (this._warmId) {
            GLib.source_remove(this._warmId);
            this._warmId = 0;
        }
        this._warmIndex = 0;
        this._warmSeen = 0;
        this._menus = [];
        this._menusClient = null;
        this._buttons = [];
        this._menuSignatures = [];
        this._menuSignature = '';
        this._menubar.destroy_all_children();
    }

    _scheduleUpdate() {
        if (this._updateId)
            return;
        this._updateId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, UPDATE_DELAY_MS, () => {
            this._updateId = 0;
            this._updateMenus();
            return GLib.SOURCE_REMOVE;
        });
    }

    /**
     * _updateMenus:
     * Refresh the menu bar from the client's tree. Existing menus are refilled
     * in place so an open menu stays open while its contents change.
     */
    _updateMenus() {
        if (!this._client) {
            this._destroyMenus();
            this._syncVisibility();
            return;
        }

        let allMenus = this._dedupeMenus(this._client.getRoot().children);

        // An application that exports its own title menu keeps it: the panel
        // shows that menu as the Title menu instead of a second one of the same
        // name, so it is taken out of the menu bar.
        this._titleHost = this._findTitleHost(allMenus);
        if (this._titleHost) {
            allMenus = allMenus.filter(item => item !== this._titleHost);
            this._applyTitleHostName();
        }

        // The Title menu follows the rows of that menu, so it is built again
        // when they change (an application adds "Check for Updates" late, for
        // one).
        const hostSignature = this._titleHost
            ? this._treeSignature(this._titleHost.children) : '';
        if (hostSignature !== this._titleHostSignature) {
            this._titleHostSignature = hostSignature;
            this._buildAppMenu();
        }

        allMenus = this._syncHelpMenu(allMenus);
        this._syncAboutItems(allMenus);
        this._syncPreferences(allMenus);
        this._syncQuitItem(allMenus);
        allMenus = this._categorizeHamburgerMenu(allMenus);
        allMenus = this._applyButtonLayouts(allMenus);
        allMenus = this._orderMenus(allMenus);

        // Menus whose only entries stay out of the menu (About lives in the
        // application menu, Quit there as well) would open empty.
        const items = allMenus.filter(item => this._showsItems(item));

        const minimal = items.length === 0 && !this._hasAppMenuExtras()
            && !this._desktopFallback;

        // Menus left from another client are not this window's: take them
        // down as soon as this window's own tree says it has none.
        if (!minimal && items.length === 0 && this._menus.length > 0
                && this._menusClient !== this._client) {
            this._setMenusInactive(false);
            this._destroyMenus();
        }

        // A model can come back empty for a moment while the application
        // publishes a new one: LibreOffice replaces the Start Center with the
        // document frame in the same window, and the menu bar is empty until
        // the new frame has published its menus.  Subscribe again once before
        // deciding the window has no menu bar at all.
        if (items.length > 0) {
            this._resubscribed = false;
        } else if (!this._resubscribed && this._window) {
            this._resubscribed = true;
            if (this._loadGtkMenu(this._window, this._lookupToken, true)) {
                // The window already existed, so an Options menu would have been
                // registered by now: one look is enough before going back to the
                // menu bar, which keeps the gap short while a frame is replaced.
                this._optionsFallback = () => this._loadOptionsMenu(this._window,
                    this._lookupToken, () => this._retryGtkMenu(this._window,
                        this._lookupToken, 0), 2);
                return;
            }
        }

        // A menu bar with no top level items is not a menu bar: header bar
        // applications get one from appmenu-gtk3-module even though their
        // menus live in a hamburger button.
        if (items.length === 0 && this._optionsFallback) {
            const fallback = this._optionsFallback;
            this._optionsFallback = null;
            this._releaseClient();
            fallback();
            return;
        }

        if (minimal) {
            // The window exports nothing useful beyond the name and Quit in
            // its Title menu.  Menus that belong to this window are taken down;
            // another window's menus stay greyed out.
            if (this._menus.length > 0 && this._menusClient === this._client) {
                this._setMenusInactive(false);
                this._destroyMenus();
            } else {
                this._setMenusInactive(this._menus.length > 0);
            }
            this._syncVisibility();
            return;
        }

        // Menus left from another client are no longer greyed out when this
        // client brings content of its own.
        if (this._menus.length > 0 && this._menusClient !== this._client)
            this._setMenusInactive(false);

        // Applications that push an unchanged tree would otherwise make the
        // panel rebuild its menus, which closes whichever menu is open.
        const itemSignatures = items.map(item => this._itemSignature(item));
        const signature = itemSignatures.join('\u0003');
        if (signature === this._menuSignature && items.length === this._menus.length) {
            this._menusClient = this._client;
            this._syncVisibility();
            return;
        }
        this._menuSignature = signature;
        // Remember which client the bar on the panel belongs to.
        this._menusClient = this._client;

        if (items.length !== this._menus.length) {
            this._rebuildMenus(items);
            this._scheduleWarm();
            return;
        }

        for (let i = 0; i < items.length; i++) {
            const label = this._buttons[i].get_child();
            if (label)
                label.set_text(cleanLabel(items[i].label));
            setClient(items[i], this._client);
            this._queuePopulate(items[i], this._menus[i], i, itemSignatures[i]);
        }
        this._syncVisibility();
        this._scheduleWarm();
    }

    /**
     * _queuePopulate:
     * Show @item's rows in @menu, now if the menu is open and when it opens
     * otherwise.
     *
     * A menu whose rows have not changed is left alone: an application that
     * reports a change every time a command becomes available would otherwise
     * have every row of every menu built again for it.
     */
    _queuePopulate(item, menu, index, signature) {
        // The entry this menu belongs to, for the build ahead of opening.
        menu._barItem = item;

        if (signature === undefined)
            signature = this._itemSignature(item);
        if (signature === this._menuSignatures[index] && menu._prepareOpen === null)
            return;

        this._menuSignatures[index] = signature;

        // Rows built while the menu is on the screen are built from the tree as
        // it is now, and what they show is kept for the next time it opens; a
        // menu that is being closed or is still shut starts from what the
        // application gave the last time (see _applyMemory).
        const fill = live => this._populateMenu(item, menu, live);

        const sameStructure = menu._rowRecords
            && menu._structureSignature === this._structureSignature(item);
        const sameRows = menu._rowRecords
            && menu._rowShape === this._structureSignature(item, undefined, true);

        if (menu.isOpen) {
            // An open menu whose top-level rows still have the same shape is
            // updated in place: shortcuts, greyed rows and the entries a
            // submenu fills in after it opens appear at once, and neither the
            // menu nor its open submenu closes.  Only a change of the top-level
            // rows themselves waits for the application to stop changing and
            // builds the menu again.
            if (!menu._refillId && menu._prepareOpen === null && sameRows
                    && this._patchOpenMenu(menu)) {
                menu._warmSignature = signature;
                return;
            }

            // Not while the menu is being swept through: wait until the tree
            // has stopped changing.  If the menu closes first, the rows are
            // rebuilt when it is opened again instead.
            menu._prepareOpen = fill;
            if (menu._refillId)
                GLib.source_remove(menu._refillId);
            menu._refillId = GLib.timeout_add(GLib.PRIORITY_DEFAULT,
                OPEN_MENU_REFILL_DELAY_MS, () => {
                    menu._refillId = 0;
                    if (menu.isOpen) {
                        menu._prepareOpen = null;
                        fill(true);
                    }
                    return GLib.SOURCE_REMOVE;
                });
            return;
        }

        // A shut menu whose rows still have the same shape is updated in place
        // too.  Rebuilding every row of a menu just because the application
        // changed an enabled state or a shortcut makes hover-switching churn
        // through hundreds of actors, which holds up the panel and can lose
        // timers during garbage collection.  The rows of the next menu are
        // then already up to date when it opens.
        if (sameStructure && this._patchOpenMenu(menu, false)) {
            menu._warmSignature = signature;
            menu._prepareOpen = null;
            return;
        }

        menu._prepareOpen = () => fill(false);
    }

    /**
     * _scheduleWarm:
     * Build the rows of the menus ahead of time, one menu per slice of idle
     * time.
     *
     * A menu bar can hold far more rows than the panel may build while the
     * user waits: DaVinci Resolve's holds 1683 rows over 15 menus, and the rows
     * of one menu take up to 130 ms to build.  Built when the menu opens, they
     * look like a menu that is being made after the click.  Built here, while
     * no menu is open, every menu is complete when it is opened.
     */
    _scheduleWarm() {
        if (this._warmId || !this._client || this._menus.length === 0)
            return;

        this._warmId = GLib.timeout_add(GLib.PRIORITY_DEFAULT_IDLE, PREWARM_GAP_MS,
            () => {
                this._warmId = 0;
                this._warmStep();
                return GLib.SOURCE_REMOVE;
            });
    }

    /**
     * _warmMenu:
     * Build @menu's rows before those of the menus after it.
     *
     * The pointer resting on a menu of the bar is the sign of which menu comes
     * next; without it a menu at the end of the bar waits for every menu before
     * it.
     */
    _warmMenu(menu) {
        const index = this._menus.indexOf(menu);
        if (index === -1)
            return;

        this._warmIndex = index;
        this._warmSeen = 0;
        this._scheduleWarm();
    }

    /**
     * _warmStep:
     * Build the rows of one menu, then ask for the next step.
     *
     * The rows are built from the tree the application published, and the
     * application is not asked for the menu here: DaVinci Resolve takes the
     * keyboard of the whole desktop for itself when it is asked for a menu
     * that is not being shown, and never gives it back.  A shortcut that a
     * program publishes only when its menu is shown therefore arrives when
     * the menu is opened, as before.
     */
    _warmStep() {
        // A menu that is open is being used: its rows are not changed from
        // under the pointer.  The build goes on when it closes (see
        // _trackMenuButton).
        if (this._menus.some(menu => menu.isOpen))
            return;

        // One round of the bar for this pass, starting where the last pass
        // stopped: the build can begin at the menu under the pointer, so it
        // wraps round to the menus before it.
        while (this._warmSeen < this._menus.length) {
            if (this._warmIndex >= this._menus.length)
                this._warmIndex = 0;

            const index = this._warmIndex;
            const menu = this._menus[index];
            const item = menu._barItem;
            this._warmSeen++;

            // The bar was rebuilt, or belongs to another window, since this
            // menu was queued: start again from the first menu of the bar, and
            // have the bar drawn from the current tree.  Without the second
            // step a menu could stay without its rows, because the build that
            // would have filled it has gone.
            if (!item || item.__client !== this._client
                    || !menu._section || menu.actor.is_finalized()) {
                this._warmIndex = 0;
                this._warmSeen = 0;
                this._scheduleUpdate();
                return;
            }

            const signature = this._menuSignatures[index] || this._itemSignature(item);
            if (signature === menu._warmSignature && menu._prepareOpen === null) {
                this._warmIndex++;
                continue;
            }

            menu._warmSignature = signature;
            this._menuSignatures[index] = signature;
            menu._prepareOpen = null;
            this._warmIndex++;

            // A row that cannot be built must not stop the rest: the menu is
            // built again from the start when it is opened.
            try {
                this._populateMenu(item, menu, false);
                // Measure the rows here as well.  Laying out the 45 rows of a
                // menu of DaVinci Resolve takes the panel longer than building
                // them, and the measurement would otherwise be made in the
                // step that opens the menu.
                menu._section.actor.get_preferred_width(-1);
                menu._section.actor.get_preferred_height(-1);
            } catch (e) {
                // A build that failed is not remembered: the next round of the
                // warm pass builds the menu again, so opening it does not show
                // a menu that is half built.
                menu._warmSignature = '';
                this._menuSignatures[index] = '';
                logError(e, 'Global Menu: could not build a menu ahead of time');
            }
            break;
        }

        // The round is over: every menu of the bar was looked at in it.  A
        // menu that the application changes later is queued by its own update
        // (see _queuePopulate).
        if (this._warmSeen >= this._menus.length) {
            this._warmSeen = 0;
            return;
        }

        this._scheduleWarm();
    }

    /**
     * _rowAccel:
     * The accelerator of a row: the one its tree holds, or the one the
     * application gave for it the last time the menu was shown.
     */
    _rowAccel(item) {
        return item.accel || item.__accel || '';
    }

    /**
     * _rowEnabled:
     * Whether a row may be used.
     *
     * A row of a menu that is not on the screen is greyed as it was when the
     * menu was last shown; a row of an open menu follows the tree, which holds
     * the answer that has just arrived.
     */
    _rowEnabled(item, live) {
        // A remembered disabled state stays until the live tree says otherwise:
        // an application may publish the state only when the menu is shown, and
        // a row the tree does not describe must not look enabled in between.
        if (item.__enabled === false
                && (!live || !item.properties || !('enabled' in item.properties)))
            return false;
        return item.enabled;
    }

    /**
     * _memoryFor:
     * What an application published for one of its menus, by row.
     *
     * Kept per application and per menu label, so the File menu of one program
     * does not take the rows of the File menu of another.  A row is named by
     * its labels from the menu down to it: applications keep those, while the
     * ids of a dbusmenu change every time its menu is read again.
     */
    _memoryFor(label) {
        const wmClass = this._window && this._window.get_wm_class
            ? (this._window.get_wm_class() || '') : '';
        const key = (wmClass || this._appNameText || 'app') + '\u0001' + cleanLabel(label);

        let memory = this._menuMemory.get(key);
        if (!memory) {
            memory = new Map();
            this._menuMemory.set(key, memory);
            this._pruneMenuMemory();
        }
        return memory;
    }

    /**
     * _applyMemory:
     * Put the shortcuts and the greyed rows of the last time on the rows of a
     * menu that is not on the screen.
     *
     * A value the tree holds of its own is left alone: the tree is the newer
     * answer.  The remembered values fill in what the tree does not say.
     */
    _applyMemory(item, memory) {
        const visit = (node, path) => {
            for (const child of node.children || []) {
                const rowPath = path.concat([cleanLabel(child.label)]);
                const known = memory.get(rowPath.join('\u0002'));

                if (known) {
                    if (!child.accel && known.accel) {
                        Object.defineProperty(child, '__accel',
                            { value: known.accel, writable: true, configurable: true });
                    }
                    // A row whose tree names its state is left alone: the
                    // tree may be newer than the memory (a shortcut that a
                    // window's menu model publishes, for one).
                    const declared = child.properties
                        ? ('enabled' in child.properties) : true;
                    if (known.enabled === false && child.enabled && !declared) {
                        Object.defineProperty(child, '__enabled',
                            { value: false, writable: true, configurable: true });
                    }
                }

                if (child.children && child.children.length)
                    visit(child, rowPath);
            }
        };

        visit(item, []);
    }

    /**
     * _menuMemoryPath:
     * The file the memory is kept in, next to the list of ignored programs.
     */
    _menuMemoryPath() {
        return GLib.build_filenamev([GLib.get_user_state_dir(), UUID,
            'menu-memory.json']);
    }

    /**
     * _loadMenuMemory:
     * Read back what applications gave for their menus before the panel
     * started, so the first menu opened after a login already has its
     * shortcuts and its greyed rows.
     *
     * The file is read without holding up the panel; @callback runs when the
     * read is over, whether it found the file or not.
     */
    _loadMenuMemory(callback) {
        try {
            Gio.File.new_for_path(this._menuMemoryPath()).load_contents_async(null,
                (file, res) => {
                    try {
                        const [, contents] = file.load_contents_finish(res);
                        const saved = JSON.parse(ByteArray.toString(contents));

                        for (const app in saved) {
                            const rows = new Map();
                            const known = saved[app];

                            for (const key in known) {
                                const row = known[key];
                                const entry = {};
                                if (typeof row.a === 'string' && row.a)
                                    entry.accel = row.a;
                                if (row.e === false)
                                    entry.enabled = false;
                                rows.set(key, entry);
                            }

                            if (rows.size)
                                this._menuMemory.set(app, rows);
                        }
                    } catch (e) {
                        // There is no memory yet, or it cannot be read: the menus
                        // start without it, as they did before.
                    }
                    if (callback)
                        callback();
                });
        } catch (e) {
            // The read could not be started: the menus start without the memory.
            if (callback)
                callback();
        }
    }

    /**
     * _scheduleMemorySave:
     * Write the memory once the menus have stopped changing.
     */
    _scheduleMemorySave() {
        if (this._memorySaveId)
            return;

        this._memorySaveId = GLib.timeout_add(GLib.PRIORITY_LOW, 3000, () => {
            this._memorySaveId = 0;
            this._saveMenuMemory();
            return GLib.SOURCE_REMOVE;
        });
    }

    /**
     * _pruneMenuMemory:
     * Keep the memory of the last few applications only.
     *
     * The keys hold the application and the menu, so a whole application is
     * dropped at a time: the menus of one program go together.
     */
    _pruneMenuMemory() {
        const apps = [];
        for (const key of this._menuMemory.keys()) {
            const app = key.split('\u0001')[0];
            if (!apps.includes(app))
                apps.push(app);
        }

        if (apps.length <= MEMORY_APPS_MAX)
            return;

        const drop = new Set(apps.slice(0, apps.length - MEMORY_APPS_MAX));
        for (const key of Array.from(this._menuMemory.keys())) {
            if (drop.has(key.split('\u0001')[0]))
                this._menuMemory.delete(key);
        }
    }

    /**
     * _saveMenuMemory:
     * Write the memory to the user's state directory.
     *
     * It is a help, not a record: only the menus of the last few applications
     * are kept, and a file that cannot be written is dropped without a word.
     */
    _saveMenuMemory() {
        try {
            const out = {};

            for (const [app, memory] of this._menuMemory) {
                const rows = {};
                for (const [key, known] of memory) {
                    const row = {};
                    if (known.accel)
                        row.a = known.accel;
                    if (known.enabled === false)
                        row.e = false;
                    rows[key] = row;
                }
                out[app] = rows;
            }

            writeTextFile(this._menuMemoryPath(), JSON.stringify(out));
        } catch (e) {
            // The memory is a help only; the menus work without it.
        }
    }

    /**
     * _rememberRow:
     * Keep the shortcut and the state a row shows while its menu is open.
     *
     * An accelerator the tree has lost stays as it was: an application that
     * drops the shortcuts of a menu when it closes (DaVinci Resolve does) must
     * not erase them from here.
     */
    _rememberRow(memory, rowPath, item, withState) {
        const accel = item.accel || '';
        const enabled = this._rowEnabled(item, true);

        // A row that shows nothing of its own is not worth a line in the file.
        if (!accel && enabled) {
            if (withState) {
                const key = rowPath.join('\u0002');
                const known = memory.get(key);
                if (known && known.enabled === false) {
                    delete known.enabled;
                    if (!known.accel)
                        memory.delete(key);
                }
            }
            return;
        }

        const key = rowPath.join('\u0002');
        let known = memory.get(key);

        if (!known) {
            known = {};
            memory.set(key, known);
        }

        if (accel)
            known.accel = accel;

        // Only a menu that is on the screen says which rows may be used: a
        // menu that is going away may already hold its default state again.
        if (withState)
            known.enabled = enabled;
    }

    /**
     * _storeMemory:
     * Keep the shortcuts of a menu that is closing.
     *
     * The shortcuts are the part that a program withholds from its tree until
     * the menu is shown, and that it may drop again afterwards, so they are
     * kept from the tree while it still holds them.
     */
    _storeMemory(item) {
        const memory = this._memoryFor(item.label);

        const store = (node, path) => {
            for (const child of node.children || []) {
                const rowPath = path.concat([cleanLabel(child.label)]);
                if (child.accel)
                    this._rememberRow(memory, rowPath, child, false);
                if (child.children && child.children.length)
                    store(child, rowPath);
            }
        };

        store(item, []);
        this._scheduleMemorySave();
    }

    /**
     * _showsItems:
     * Whether a menu built from @item would show a row.
     *
     * Entries that stay out of a menu (Quit, which lives in the application
     * menu, and "About ...", which is shown there instead) do not count, and
     * neither do separators or sections left empty: a menu whose only entry
     * was the About item would otherwise open as an empty popup.
     */
    _showsItems(item, nested) {
        if (item.__helpSearch)
            return true;
        for (const child of item.children) {
            if (!child.visible)
                continue;
            if (child.type === 'separator')
                continue;
            if (child.type === 'buttonRow') {
                if (child.buttons && child.buttons.length > 0)
                    return true;
                continue;
            }

            // Entries that move to the application menu are left out of the
            // menu they were in, but only at the top level: the same label
            // inside a submenu means something else (see _collectMenuItems).
            if (!nested && (child.__about || child.__settings
                    || this._leavesQuitRowOut(child)))
                continue;

            if (isBlankItem(child))
                continue;

            // A section or a submenu shows a row for what is inside it.
            if (child.childrenDisplay === 'section'
                    || (child.children && child.children.length)) {
                const submenu = child.childrenDisplay !== 'section';
                if (this._showsItems(child, nested || submenu))
                    return true;
                continue;
            }

            return true;
        }

        return false;
    }

    /**
     * _syncAboutItems:
     * Find every "About ..." entry and show them at the top of the application
     * menu, where macOS keeps them, instead of leaving them buried in Help or
     * the hamburger menu.  The entries are skipped where they were.
     */
    _syncAboutItems(items) {
        const found = [];
        this._collectMenuItems(items, isAboutItem, found);

        const labels = found.map(item => cleanLabel(item.label)).join('\u0004');
        for (const item of found)
            item.__about = this._liftsAppEntries();

        this._aboutItems = found;
        if (labels !== this._aboutLabels) {
            this._aboutLabels = labels;
            this._buildAppMenu();
        }
    }

    /**
     * _collectMenuItems:
     * The entries of the top-level menus of @items that @matches accepts.
     *
     * Only rows of a top-level menu are collected: a section shows its rows in
     * that same menu, so it is looked through, but a submenu is a menu of its
     * own and its entries stay where they are.  An entry inside one can mean
     * something else than its label suggests - OpenLP's *Import → Settings*
     * imports settings from an older version rather than opening the
     * preferences.
     */
    _collectMenuItems(items, matches, found) {
        for (const menu of items) {
            if (menu.children)
                this._collectEntries(menu.children, matches, found);
        }
    }

    _collectEntries(entries, matches, found) {
        for (const item of entries) {
            if (isLeafItem(item) && matches(item)) {
                const label = cleanLabel(item.label);
                if (!found.some(other => cleanLabel(other.label) === label))
                    found.push(item);
                continue;
            }

            if (item.childrenDisplay === 'section' && item.children && item.children.length)
                this._collectEntries(item.children, matches, found);
        }
    }

    /**
     * _syncPreferences:
     * Lift the application's settings entries out of the menus they live in
     * (usually Edit, Tools or the hamburger menu) into the application menu,
     * where macOS keeps "Settings…".
     */
    _syncPreferences(items) {
        const found = [];
        this._collectMenuItems(items, isPreferenceItem, found);

        const labels = found.map(item => cleanLabel(item.label)).join('\u0004');
        for (const item of found)
            item.__settings = this._liftsAppEntries();

        this._preferenceItems = found;
        if (labels !== this._preferenceLabels) {
            this._preferenceLabels = labels;
            this._buildAppMenu();
        }
    }

    /**
     * _syncQuitItem:
     * The keybinding of the entry the panel's Quit stands in for.
     *
     * The application's own Quit is taken out of its menu, and the panel's
     * Quit takes its place in the Title menu and runs that same entry, so the
     * application can save work and show its exit prompt.  The shortcut the
     * application labels that entry with has to move with it, or the panel
     * would be the one place where it is not mentioned.  Only an entry that
     * stays out of its menu is used: an application that exports a title menu
     * keeps its own Quit there, with its keybinding, and leaves the panel's out
     * of it.
     *
     * A Close entry that closes one window stays in its menu, so its shortcut
     * stays with it and is never put on the panel's Quit.  A Close entry with
     * Ctrl+Q does quit the program, so it is read like a Quit.
     */
    _syncQuitItem(items) {
        const found = [];
        this._collectMenuItems(items, isQuitLikeItem, found);

        const quit = found[found.length - 1] || null;
        this._quitItem = quit;
        if (quit)
            setClient(quit, this._client);

        if (this._titleHost) {
            this._quitAccel = '';
            return;
        }

        const accel = quit && quit.accel ? quit.accel : '';
        if (accel === this._quitAccel)
            return;

        this._quitAccel = accel;
        this._buildAppMenu();
    }

    /**
     * _categorizeHamburgerMenu:
     * Sort the rows of a hamburger menu into the menus a menu bar has.
     *
     * A header bar application puts every command in one menu button: saving
     * next to copying next to zooming.  macOS keeps those commands in File, Edit
     * and View, and its help, shortcuts and feedback entries in Help, so the
     * panel shows them there instead of as one long Options menu.  An entry
     * whose label names none of them stays in Options.
     */
    _categorizeHamburgerMenu(items) {
        if (!this._menuIsOptions)
            return items;

        // The export wraps the hamburger's rows in one menu called Options.  A
        // menu of the menu bar may stand next to it: the Help menu this applet
        // builds for the keyboard shortcuts, and the File menu an application
        // exports beside its hamburger (Celluloid keeps its Open entries in
        // one).  Such a menu - File, Edit, View, Playback or Help - takes the
        // rows of its own kind, so File does not stand twice on the bar.
        // Other menus the application exports stay beside it; _orderMenus puts
        // them after the common menus and before Help.
        const index = items.findIndex(item => isSubmenuItem(item)
            && menuKey(item) === 'options');
        if (index === -1)
            return items;

        const host = items[index];
        if (!(host.children || []).length)
            return items;

        const groups = new Map();
        for (const menu of HAMBURGER_MENUS)
            groups.set(menu.label, []);
        groups.set('Help', []);
        const rest = [];
        let moved = false;

        const visit = entries => {
            for (const entry of entries) {
                if (!entry.visible)
                    continue;
                if (entry.type === 'separator') {
                    rest.push(entry);
                    continue;
                }
                // A section shows its rows in the same menu, so it is looked
                // through; a submenu is an entry of its own.
                if (entry.childrenDisplay === 'section' && entry.children) {
                    visit(entry.children);
                    continue;
                }

                // Help goes to a Help menu, built here unless the application
                // has one already (then _syncHelpMenu fills that one).  These
                // rows are a hamburger menu's own commands, so their community
                // links are matched too.
                if (isHelpContentItem(entry, true) || isHelpItem(entry)) {
                    groups.get('Help').push(entry);
                    moved = true;
                    continue;
                }

                const label = hamburgerMenuLabel(entry);
                if (!label) {
                    rest.push(entry);
                    continue;
                }
                groups.get(label).push(entry);
                moved = true;
            }
        };

        visit(host.children);

        if (!moved)
            return items;

        const kept = items.filter((item, i) => i !== index);
        const created = [];

        for (const menu of HAMBURGER_MENUS) {
            const entries = groups.get(menu.label);
            if (entries.length === 0)
                continue;

            // A menu of that name the window exported itself takes the rows,
            // so the bar keeps the rows the application already put there.
            const at = kept.findIndex(item => isSubmenuItem(item)
                && menuKey(item) === menu.label.toLowerCase());
            if (at === -1) {
                created.push(this._submenuItem(menu.label, entries));
            } else {
                kept[at] = copyMenuItem(kept[at],
                    this._joinRows(kept[at].children || [], entries));
            }
        }

        // Whatever the File, Edit and View menus did not take stays where it
        // was, in Options.
        const remaining = this._trimSeparators(rest);
        const position = Math.min(index, kept.length);
        kept.splice(position, 0, ...created);
        if (remaining.length > 0)
            kept.splice(position + created.length, 0, copyMenuItem(host, remaining));

        // Help is the last menu, as it is in a menu bar, never before Options,
        // and a Help menu the window exported itself is filled instead.
        const help = this._trimSeparators(groups.get('Help'));
        if (help.length > 0) {
            const at = kept.findIndex(item => isSubmenuItem(item)
                && menuKey(item) === 'help');
            if (at === -1) {
                kept.push(this._submenuItem('Help', help));
            } else {
                kept[at] = copyMenuItem(kept[at],
                    this._joinRows(kept[at].children || [], help));
            }
        }

        return kept;
    }

    /**
     * _orderMenus:
     * Put the common menus first, in their usual order, then the application's
     * other menus, and Help last, for a converted header bar menu button.
     *
     * An application that exports its own menu bar keeps its own menu order.
     * A converted menu for something else - an application's own Tabs or
     * Profiles menu - follows the common menus, also in its own order, and Help
     * stays at the end of the bar.  A common menu keeps its place within its own
     * name.
     */
    _orderMenus(items) {
        if (!this._menuIsOptions)
            return items;

        const common = [];
        const other = [];
        const help = [];
        const known = new Map();

        for (const item of items) {
            const label = isSubmenuItem(item) ? menuKey(item) : '';

            if (label === 'help') {
                help.push(item);
            } else if (COMMON_MENU_NAMES.indexOf(label) !== -1) {
                if (!known.has(label))
                    known.set(label, []);
                known.get(label).push(item);
            } else {
                other.push(item);
            }
        }

        for (const name of COMMON_MENU_NAMES) {
            for (const item of known.get(name) || [])
                common.push(item);
        }

        return common.concat(other, help);
    }

    /**
     * _submenuItem:
     * A menu of the bar the panel builds itself (File, Edit, View, Help).
     */
    _submenuItem(label, children) {
        return {
            type: 'submenu',
            id: 0,
            label: menuTitle(label),
            __menuKey: (label || '').toLowerCase(),
            visible: true,
            enabled: true,
            childrenDisplay: 'submenu',
            children: children,
        };
    }

    /**
     * _joinRows:
     * The rows a menu holds, with @rows added at its end.
     *
     * A separator keeps the rows the application wrote from running into the
     * ones the hamburger menu adds, as a menu bar separates its sections.
     */
    _joinRows(children, rows) {
        const kept = children.slice();
        if (kept.length > 0 && rows.length > 0
                && kept[kept.length - 1].type !== 'separator')
            kept.push({
                type: 'separator',
                id: 0,
                label: '',
                visible: true,
                enabled: true,
                childrenDisplay: 'none',
                children: [],
            });

        return this._trimSeparators(kept.concat(rows));
    }

    /**
     * _applyButtonLayouts:
     * Put the button rows of a widget popover into the menus, and take their
     * ordinary rows out.
     *
     * The GTK4 Options module reads a row of buttons inside a popover (as Linux
     * Mint 27's terminal has) and publishes it next to the menu model.  Each
     * button names the action of its ordinary row; here the row is taken out of
     * its menu and the buttons are put at the top of the menu their names
     * choose, with the same keyword rules as a hamburger menu.
     */
    _applyButtonLayouts(allMenus) {
        const layout = this._client ? this._client.layout : null;
        if (!layout || !Array.isArray(layout.groups) || layout.groups.length === 0)
            return allMenus;

        const byAction = new Map();
        const collect = entries => {
            for (const item of entries) {
                if (item.children && item.children.length)
                    collect(item.children);
                else if (item.action)
                    byAction.set(item.action, item);
            }
        };
        for (const menu of allMenus)
            collect(menu.children || []);

        const nodesByTarget = new Map();
        const wanted = new Set();

        for (const group of layout.groups) {
            const buttons = [];

            for (const raw of (group.buttons || [])) {
                const item = raw && raw.action ? byAction.get(raw.action) : null;
                if (!item || wanted.has(item))
                    continue;
                if (item.__about || item.__settings || this._leavesQuitRowOut(item))
                    continue;

                const button = {
                    label: raw.label || item.label || '',
                    tooltip: raw.tooltip || '',
                    name: raw.name || '',
                    icon: item.iconName || raw.icon || '',
                    classes: Array.isArray(raw.classes) ? raw.classes : [],
                    enabled: raw.enabled !== false && item.enabled !== false,
                    toggle: item.toggleType === 'checkmark' || item.toggleType === 'radio',
                    checked: !!item.toggleState,
                    item: item,
                };

                if (!button.label && !button.tooltip && !button.icon
                        && cleanLabel(button.name).trim() === '')
                    continue;

                buttons.push(button);
                wanted.add(item);
            }

            if (buttons.length === 0)
                continue;

            const target = this._buttonRowMenuLabel(buttons);
            if (!nodesByTarget.has(target))
                nodesByTarget.set(target, []);
            nodesByTarget.get(target).push({
                type: 'buttonRow',
                id: 0,
                label: '',
                visible: true,
                enabled: true,
                childrenDisplay: 'none',
                children: [],
                buttons: buttons,
            });
        }

        if (wanted.size === 0)
            return allMenus;

        // The client's tree stays as it is: menus that lose a row are copied,
        // as the hamburger split does.
        const strip = entries => {
            let changed = false;
            const kept = [];

            for (const item of entries) {
                if (wanted.has(item)) {
                    changed = true;
                    continue;
                }
                if (item.children && item.children.length) {
                    const children = strip(item.children);
                    if (children !== item.children) {
                        kept.push(copyMenuItem(item, children));
                        changed = true;
                        continue;
                    }
                }
                kept.push(item);
            }

            return changed ? kept : entries;
        };

        const menus = allMenus.map(menu => {
            if (!menu.children || !menu.children.length)
                return menu;
            const children = strip(menu.children);
            return children === menu.children ? menu : copyMenuItem(menu, children);
        });

        for (const [target, nodes] of nodesByTarget) {
            const at = menus.findIndex(item => isSubmenuItem(item)
                && menuKey(item) === target.toLowerCase());
            if (at !== -1) {
                menus[at] = copyMenuItem(menus[at], nodes.concat(menus[at].children || []));
                continue;
            }

            const created = this._submenuItem(target, nodes);
            let pos = menus.findIndex(item => isSubmenuItem(item)
                && menuKey(item) === 'options');
            if (pos === -1)
                pos = menus.length;
            menus.splice(pos, 0, created);
        }

        return menus;
    }

    /**
     * _buttonRowMenuLabel:
     * The menu a button row belongs in, from the words in its button names.
     */
    _buttonRowMenuLabel(buttons) {
        for (const button of buttons) {
            const texts = [
                button.label,
                button.tooltip,
                (button.name || '').replace(/^(app|win)\./, '').replace(/[._-]+/g, ' '),
            ];

            for (const text of texts) {
                const label = cleanLabel(text || '').trim();
                if (!label)
                    continue;
                if (isHelpItem({ label: label })
                        || isHelpContentItem({ label: label }, true))
                    return 'Help';
                const menu = hamburgerMenuLabel({ label: label });
                if (menu)
                    return menu;
            }
        }
        return 'Options';
    }

    /**
     * _createButtonRowItem:
     * A row of buttons inside a menu, as the application's popover shows it.
     */
    _createButtonRowItem(item) {
        const row = new PopupMenu.PopupBaseMenuItem({
            reactive: false,
            activate: false,
            style_class: 'globalmenu-button-row-item',
        });
        const box = new St.BoxLayout({
            style_class: 'globalmenu-button-row',
            reactive: false,
            x_expand: true,
        });
        row.addActor(box, { span: -1, expand: true });

        // The row is not a clickable menu entry, but a non-reactive container
        // gets the theme's insensitive gray text color.  Keep it reactive so
        // the buttons inherit the normal menu text color, and skip hover and
        // keyboard focus on the row itself.
        row.actor.reactive = true;
        row.actor.track_hover = false;
        row.actor.can_focus = false;

        for (const button of (item.buttons || [])) {
            setClient(button.item, this._client);

            const text = cleanLabel(button.label || button.tooltip || '');
            const enabled = button.enabled !== false;
            const btn = new St.Button({
                style_class: 'globalmenu-layout-button',
                reactive: enabled,
                can_focus: enabled,
                x_expand: true,
            });
            if (!enabled)
                btn.add_style_class_name('globalmenu-layout-button-disabled');
            if (button.toggle)
                btn.checked = !!button.checked;

            const content = new St.BoxLayout({
                style_class: 'globalmenu-layout-button-content',
                reactive: false,
                vertical: true,
            });
            const classes = Array.isArray(button.classes) ? button.classes : [];
            const swatch = classes.includes('theme-selector')
                ? ['follow', 'light', 'dark'].find(name => classes.includes(name))
                : null;
            if (swatch) {
                const swatchActor = new St.Widget({
                    style_class: 'globalmenu-layout-swatch '
                        + `globalmenu-layout-swatch-${swatch}`
                        + (button.checked ? ' globalmenu-layout-swatch-checked' : ''),
                    reactive: false,
                });
                content.add(swatchActor, { x_fill: false, x_align: St.Align.MIDDLE });
            } else if (button.icon) {
                const icon = new St.Icon({
                    icon_name: button.icon,
                    style_class: 'popup-menu-icon globalmenu-layout-button-icon',
                });
                content.add(icon, { x_fill: false, x_align: St.Align.MIDDLE });
            }
            if (text) {
                const label = new St.Label({
                    text: text,
                    style_class: 'globalmenu-layout-button-label',
                });
                content.add(label, { x_fill: false, x_align: St.Align.MIDDLE });
            }

            btn.set_child(content);

            row._signals.connect(btn, 'clicked', () => {
                if (!this._client || button.item.__client !== this._client)
                    return;
                this._activateItem(button.item);
                this._closeOpenMenus();
            });
            box.add(btn, { x_fill: true });
        }

        return row;
    }

    /**
     * _syncHelpMenu:
     * Give a hamburger menu the Help menu a menu bar would have.
     *
     * A hamburger menu puts every command in one place and carries no Help
     * menu of its own, so the entry that opens Help, the keyboard shortcuts,
     * the documentation and the application's community links are gathered
     * into one.  A menu bar already carries its own Help menu, and that menu is
     * left as the application wrote it: its rows are the application's, and
     * nothing is added to them.
     */
    _syncHelpMenu(items) {
        let menuItems = items;

        if (this._menuIsOptions) {
            // An application that attaches a Help menu of its own to the
            // hamburger menu keeps its rows as written.
            const existing = menuItems.find(item => item.type !== 'separator'
                && menuKey(item) === 'help');
            if (!existing) {
                const moved = [];       // the entry that opens Help
                const helpEntries = []; // "Keyboard shortcuts", "Documentation"
                const kept = menuItems.map(item =>
                    this._splitHelpItems(item, moved, helpEntries));

                if (moved.length > 0 || helpEntries.length > 0) {
                    kept.push(this._submenuItem('Help',
                        this._trimSeparators(moved.concat(helpEntries))));
                    menuItems = kept;
                }
            }
        }

        const helpIndex = menuItems.findIndex(item => isSubmenuItem(item)
            && (menuKey(item) === 'help'
                || cleanLabel(item.label || '').trim().toLowerCase() === 'help'));
        if (helpIndex !== -1) {
            const help = menuItems[helpIndex];
            if (!help.__helpSearch) {
                const copy = copyMenuItem(help, (help.children || []).slice());
                copy.__helpSearch = true;
                menuItems = menuItems.slice();
                menuItems[helpIndex] = copy;
            }
            return menuItems;
        }

        if (menuItems.length === 0)
            return menuItems;

        menuItems = menuItems.slice();
        const help = this._submenuItem('Help', []);
        help.__helpSearch = true;
        menuItems.push(help);
        return menuItems;
    }

    _installHelpSearch(item, container) {
        if (!item || !container || typeof container.addMenuItem !== 'function')
            return;

        const normalItems = container._getMenuItems
            ? container._getMenuItems().slice() : [];

        const searchRow = new PopupMenu.PopupBaseMenuItem({
            reactive: true,
            activate: false,
            hover: false,
            focusOnHover: false,
        });
        searchRow.actor.can_focus = false;
        searchRow.actor._globalmenuSearchRow = true;

        const entry = new St.Entry({
            style_class: 'globalmenu-search-entry',
            hint_text: _('Search'),
            can_focus: true,
            track_hover: true,
            x_expand: true,
        });
        entry._globalmenuSearchEntry = true;
        entry.clutter_text._globalmenuSearchEntry = true;
        searchRow.addActor(entry, { span: -1, expand: true });

        const resultsSection = new PopupMenu.PopupMenuSection();
        const separator = new PopupMenu.PopupSeparatorMenuItem();
        const state = {
            container,
            entry,
            searchRow,
            resultsSection,
            normalItems,
            results: [],
            topMenu: null,
        };
        container.__helpSearchState = state;

        const syncSeparator = () => {
            separator.actor.visible = normalItems.length > 0
                || resultsSection.actor.visible;
        };

        container.addMenuItem(searchRow, 0);
        container.addMenuItem(separator, 1);
        container.addMenuItem(resultsSection, 2);
        resultsSection.actor.hide();
        syncSeparator();

        const update = () => {
            if (entry.is_finalized() || container.__helpSearchState !== state)
                return;
            const query = (entry.get_text ? entry.get_text()
                : entry.clutter_text.get_text()).trim();
            resultsSection.removeAll();
            state.results = [];

            for (const normal of normalItems) {
                if (normal && normal.actor && !normal.actor.is_finalized())
                    normal.actor.visible = !query;
            }

            if (!query) {
                resultsSection.actor.hide();
                syncSeparator();
                this._syncColumnWidths(container);
                return;
            }

            const results = this._searchHelpCommands(query);
            state.results = results;
            for (const result of results)
                resultsSection.addMenuItem(this._createSearchResultItem(result));

            if (results.length === 0) {
                const empty = new PopupMenu.PopupMenuItem(_('No Results'));
                empty.setSensitive(false);
                resultsSection.addMenuItem(empty);
            }
            resultsSection.actor.show();
            syncSeparator();
            this._syncColumnWidths(container);
        };

        try {
            entry.clutter_text.connect('text-changed', update);
        } catch (e) {
            entry.connect('text-changed', update);
        }
        entry.clutter_text.connect('key-press-event', (actor, event) => {
            const symbol = event.get_key_symbol();
            if ((symbol === Clutter.KEY_Return || symbol === Clutter.KEY_KP_Enter)
                    && state.results.length > 0) {
                this._runHelpSearchResult(state.results[0]);
                return Clutter.EVENT_STOP;
            }
            return Clutter.EVENT_PROPAGATE;
        });
    }

    _createSearchResultItem(result) {
        const item = new PopupMenu.PopupIndicatorMenuItem(result.label);
        if (item._ornament)
            item.removeActor(item._ornament);
        if (item._accel)
            item.removeActor(item._accel);
        const pathLabel = new St.Label({
            text: result.path.join(' > '),
            style_class: 'globalmenu-search-path',
            y_align: Clutter.ActorAlign.CENTER,
        });
        item.addActor(pathLabel, { span: -1, align: St.Align.END });
        item._signals.connect(item, 'activate',
            () => this._runHelpSearchResult(result));
        return item;
    }

    _runHelpSearchResult(result) {
        if (!result || !result.item)
            return;
        const item = result.item;
        if (typeof item.__activate === 'function')
            item.__activate();
        else
            this._activateItem(item);
        this._closeAllMenus();
    }

    _connectHelpSearchFocus(menu) {
        if (!menu || menu.__helpFocusConnected)
            return;
        menu.__helpFocusConnected = true;
        menu._signals.connect(menu, 'open-state-changed', (m, open) => {
            const state = m.__helpSearchState;
            if (!state || !state.entry || state.entry.is_finalized())
                return;
            if (!open) {
                const text = state.entry.get_text ? state.entry.get_text()
                    : state.entry.clutter_text.get_text();
                if (text)
                    state.entry.set_text('');
                return;
            }
            const focusEntry = () => {
                if (!m.isOpen || m.__helpSearchState !== state
                        || !state.entry || state.entry.is_finalized())
                    return;
                const current = global.stage.key_focus;
                if (current === state.entry
                        || current === state.entry.clutter_text)
                    return;
                if (current && current !== m.actor
                        && current !== state.searchRow.actor
                        && m.actor.contains(current))
                    return;
                state.entry.grab_key_focus();
            };
            GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
                focusEntry();
                return GLib.SOURCE_REMOVE;
            });
            GLib.timeout_add(GLib.PRIORITY_DEFAULT, 80, () => {
                focusEntry();
                return GLib.SOURCE_REMOVE;
            });
        });
    }

    _searchHelpCommands(query) {
        const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
        if (!terms.length)
            return [];

        const entries = [];
        for (const menu of this._menus) {
            if (!menu || !menu._barItem)
                continue;
            const label = cleanLabel(menu._barItem.label || '').trim();
            if (!label)
                continue;
            this._collectHelpSearchEntries(menu._barItem, [label], false, entries);
        }

        if (this._appMenu && this._appMenu._getMenuItems) {
            const appLabel = this._appNameText || _('Application');
            for (const item of this._appMenu._getMenuItems()) {
                if (!item || !item.actor || item.actor.is_finalized()
                        || !item.actor.visible || item.sensitive === false
                        || typeof item.__activate !== 'function')
                    continue;
                const label = item.label && typeof item.label.get_text === 'function'
                    ? item.label.get_text().trim() : '';
                if (!label)
                    continue;
                entries.push({
                    item,
                    label,
                    path: [appLabel, label],
                    order: entries.length,
                });
            }
        }

        const lowerQuery = query.toLowerCase();
        const matches = [];
        for (const entry of entries) {
            const haystack = (entry.label + ' ' + entry.path.join(' ')).toLowerCase();
            if (!terms.every(term => haystack.indexOf(term) !== -1))
                continue;
            const label = entry.label.toLowerCase();
            let score = 2;
            if (label === lowerQuery)
                score = 0;
            else if (label.startsWith(lowerQuery))
                score = 1;
            entry.score = score;
            matches.push(entry);
        }

        matches.sort((a, b) => a.score - b.score || a.order - b.order);
        return matches.slice(0, HELP_SEARCH_RESULT_LIMIT);
    }

    _collectHelpSearchEntries(node, path, nested, out) {
        for (const child of (node && node.children) || []) {
            if (!child || child.visible === false)
                continue;
            if (child.type === 'separator' || child.type === 'buttonRow')
                continue;
            if (isBlankItem(child))
                continue;
            if (!nested && (child.__about || child.__settings
                    || this._leavesQuitRowOut(child)))
                continue;

            const label = cleanLabel(child.label || '').trim();
            const section = child.childrenDisplay === 'section';
            const submenu = child.childrenDisplay === 'submenu'
                || (!section && child.children && child.children.length > 0);

            if (section) {
                this._collectHelpSearchEntries(child, path, nested, out);
            } else if (submenu) {
                this._collectHelpSearchEntries(child,
                    label ? path.concat([label]) : path, true, out);
            } else if (isLeafItem(child) && child.enabled !== false && label) {
                out.push({
                    item: child,
                    label,
                    path: path.concat([label]),
                    order: out.length,
                });
            }
        }
    }

    /**
     * _splitHelpItems:
     * A copy of @item without its Help entry, which moves to @moved, and
     * without the entries that belong in Help ("Keyboard shortcuts",
     * "Documentation"), which move to @helpEntries.
     *
     * The client's own tree is left untouched, so the entries are found again
     * on the next update even when the tree is served from the client's cache.
     */
    _splitHelpItems(item, moved, helpEntries) {
        if (!item.children || item.children.length === 0)
            return item;

        const children = [];
        let changed = false;

        for (const child of item.children) {
            if (isHelpItem(child)) {
                moved.push(child);
                changed = true;
                continue;
            }
            // These rows are a hamburger menu's own commands, so their
            // community links belong in Help too (a menu bar's menus are never
            // taken apart - see _syncHelpMenu).
            if (isHelpContentItem(child, true)) {
                helpEntries.push(child);
                changed = true;
                continue;
            }

            const copy = this._splitHelpItems(child, moved, helpEntries);
            if (copy !== child)
                changed = true;
            children.push(copy);
        }

        if (!changed)
            return item;

        return copyMenuItem(item, this._trimSeparators(children));
    }

    /**
     * _trimSeparators:
     * Separators left doubled or at an end by a removed entry.
     */
    _trimSeparators(children) {
        const kept = [];

        for (const child of children) {
            if (child.type === 'separator'
                    && (kept.length === 0 || kept[kept.length - 1].type === 'separator'))
                continue;
            kept.push(child);
        }

        while (kept.length > 0 && kept[kept.length - 1].type === 'separator')
            kept.pop();

        return kept;
    }

    _rebuildMenus(items) {
        this._destroyMenus();

        if (this._client) {
            this._menusClient = this._client;
            for (const item of items) {
                setClient(item, this._client);
                this._addMenuButton(item);
            }
        }

        this._applyInactiveStyle();
        this._syncVisibility();
        this._syncButtonsReactive();
    }

    /**
     * _addMenuButton:
     * One button of the menu bar and the menu it opens.
     */
    _addMenuButton(item) {
        const button = new St.Button({
            style_class: 'globalmenu-menu-button applet-box',
            reactive: true,
            can_focus: true,
            track_hover: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        button.set_child(new St.Label({
            style_class: 'globalmenu-menu-label',
            text: cleanLabel(item.label),
            y_align: Clutter.ActorAlign.CENTER,
        }));
        button.set_alignment(St.Align.MIDDLE, St.Align.MIDDLE);

        const menu = new GlobalMenuPopup(button, this._panelOrientation);
        menu.setCompressed(this.compressMenuSizing !== false);
        menu._barItem = item;
        this._trackMenuButton(button, menu, item);

        // Built ahead of opening (see _warmStep), and from what the application
        // gave the last time when the build did not reach it.
        menu._prepareOpen = () => this._populateMenu(item, menu, false);
        menu._syncColumns = () => this._syncColumnWidths(menu._section);
        this._menuSignatures[this._menus.length] = this._itemSignature(item);

        this._menusManager.addMenu(menu);
        this._openMenuOnPress(button, () => menu.toggle());

        this._menubar.add(button, { y_fill: true });
        this._menus.push(menu);
        this._buttons.push(button);
        return menu;
    }

    /**
     * _dedupeMenus:
     * The top level entries of a menu bar: one per label, no separators.
     *
     * Some applications publish the same menus more than once - LibreOffice's
     * Start Center exports its File/Tools/Help bar in two model sections - which
     * would put every menu on the panel twice.  A menu bar has no separators
     * between its menus either.
     */
    _dedupeMenus(items) {
        const seen = new Set();
        const kept = [];

        for (const item of items) {
            // A menu the application has switched off (DaVinci Resolve's
            // Accessories is one) is not part of its menu bar.
            if (!item.visible)
                continue;

            const label = item.type === 'separator' ? '' : cleanLabel(item.label || '');
            if (!label || seen.has(label))
                continue;

            seen.add(label);
            kept.push(item);
        }

        return kept;
    }

    /**
     * _treeSignature:
     * A cheap description of everything the panel shows for a menu tree, used
     * to skip updates that would change nothing.
     *
     * The item id and action are part of it: a client can keep the same labels
     * and still renumber its items, and an old row would then run another
     * command.
     */
    _treeSignature(items) {
        return items.map(item => this._itemSignature(item)).join('\u0003');
    }

    _itemSignature(item) {
        if (item.type === 'separator')
            return '-';
        if (item.type === 'buttonRow') {
            return 'B' + (item.buttons || []).map(button => [button.label,
                button.tooltip, button.icon || '', button.enabled ? 1 : 0,
                button.checked ? 1 : 0, button.item ? (button.item.id || '') : ''].join('\u0001')).join('\u0002');
        }

        return [item.id || 0, item.action || '', item.label, item.type,
            item.enabled ? 1 : 0, item.toggleState ? 1 : 0,
            item.accel || '', item.iconKey || item.iconName
                || (item.gicon ? 'gicon' : '') || fallbackIconName(item.label),
            item.children.map(child => this._itemSignature(child)).join('\u0002')]
            .join('\u0001');
    }

    /**
     * _newRowRecords:
     * A fresh list of the rows of a menu, with a lookup by item id.
     */
    _newRowRecords() {
        return { list: [], byId: new Map() };
    }

    /**
     * _trackRow:
     * Remember the row built for @item, so a property change can update it
     * where it is.
     */
    _trackRow(records, item, rowPath, memory) {
        if (!records || !item)
            return null;

        const record = {
            item: item,
            rowPath: rowPath || [],
            memory: memory || null,
            kind: '',
            widget: null,
            label: '',
            accel: '',
            accelPlaced: false,
            toggleState: !!item.toggleState,
        };
        records.list.push(record);

        if (item.id !== undefined && item.id !== null) {
            let list = records.byId.get(item.id);
            if (!list) {
                list = [];
                records.byId.set(item.id, list);
            }
            list.push(record);
        }

        return record;
    }

    /**
     * _populateMenu:
     * Build a top-level menu's rows and remember them for in-place updates.
     */
    _populateMenu(item, menu, live) {
        menu._rowRecords = null;
        menu._rowRoot = null;
        menu._structureSignature = '';

        const records = this._newRowRecords();
        this._populate(item, menu._section, false, undefined,
            this._memoryFor(item.label), undefined, live, records);

        if (item.__helpSearch && menu._section.__helpSearchState) {
            const state = menu._section.__helpSearchState;
            state.topMenu = menu;
            menu.__helpSearchState = state;
            this._connectHelpSearchFocus(menu);
        }

        menu._rowRecords = records;
        menu._rowRoot = item;
        menu._structureSignature = this._structureSignature(item);
        menu._rowShape = this._structureSignature(item, undefined, true);
    }

    /**
     * _structureSignature:
     * The shape of the rows @item shows: its labels, separators, icons and
     * submenus, without the properties that can be changed on an open row
     * (enabled, shortcut and toggle state).
     *
     * When this is unchanged, a menu that is already open can be updated in
     * place instead of being built again.  With @shallowSubmenus the contents
     * of submenus are left out, so a submenu that is filled in after it opens
     * does not make the top-level menu look rebuilt.
     */
    _structureSignature(item, nested, shallowSubmenus = false) {
        if (!item)
            return '';

        const parts = [];
        let lastSeparator = false;

        for (const child of item.children || []) {
            if (!child.visible)
                continue;
            if (!nested && (child.__about || child.__settings
                    || this._leavesQuitRowOut(child)))
                continue;
            if (isBlankItem(child))
                continue;

            const separator = child.type === 'separator';
            if (separator && (parts.length === 0 || lastSeparator))
                continue;
            if (separator) {
                parts.push('-');
                lastSeparator = true;
                continue;
            }
            lastSeparator = false;

            if (child.type === 'buttonRow') {
                parts.push('B' + (child.buttons || []).map(button => [
                    button.label, button.tooltip, button.icon || '',
                    button.name || '', (button.classes || []).join(','),
                    button.enabled ? 1 : 0, button.toggle ? 1 : 0,
                    button.checked ? 1 : 0,
                    button.item ? (button.item.id || '') : '',
                ].join('\u0001')).join('\u0002'));
                continue;
            }

            if (child.childrenDisplay === 'section') {
                parts.push('S[' + this._structureSignature(child, nested,
                    shallowSubmenus) + ']');
                continue;
            }

            const icon = child.iconKey || child.iconName
                || (child.gicon ? 'gicon' : '') || fallbackIconName(child.label);
            if ((child.children || []).length > 0
                    || child.childrenDisplay === 'submenu') {
                const inner = shallowSubmenus ? ''
                    : this._structureSignature(child, true);
                parts.push('M' + [cleanLabel(child.label), child.toggleType || '',
                    child.symbolic ? 1 : 0, icon, inner].join('\u0001'));
                continue;
            }

            parts.push('L' + [cleanLabel(child.label), child.type || '',
                child.toggleType || '', icon].join('\u0001'));
        }

        while (parts.length > 0 && parts[parts.length - 1] === '-')
            parts.pop();

        return parts.join('\u0003');
    }

    /**
     * _updateRowRecord:
     * Put an item's current shortcut, enabled state and label on the row that
     * was built for it.
     */
    _updateRowRecord(record, live) {
        const item = record.item;
        const row = record.widget;
        if (!item || !row)
            return false;

        const actor = row.actor;
        if (actor && actor.is_finalized && actor.is_finalized())
            return false;

        let changed = false;
        const enabled = this._rowEnabled(item, live);
        if (typeof row.setSensitive === 'function' && row.sensitive !== enabled) {
            row.setSensitive(enabled);
            changed = true;
        }

        if (record.kind === 'leaf') {
            const label = cleanLabel(item.label);
            if (record.label !== label && row.label && row.label.set_text) {
                row.label.set_text(label);
                record.label = label;
                changed = true;
            }

            const accel = formatAccel(this._rowAccel(item));
            if (accel !== (record.accel || '')) {
                row.setAccel(accel);
                if (accel && !record.accelPlaced && row._accel) {
                    if (!row._accel.has_style_class_name('globalmenu-accel'))
                        row._accel.add_style_class_name('globalmenu-accel');
                    this._placeAccel(row);
                    record.accelPlaced = true;
                }
                record.accel = accel;
                changed = true;
            }

            if ((item.toggleType === 'checkmark' || item.toggleType === 'radio')
                    && record.toggleState !== !!item.toggleState) {
                this._applyOrnament(row, item);
                record.toggleState = !!item.toggleState;
                changed = true;
            }
        } else if (record.kind === 'submenu') {
            const label = cleanLabel(item.label);
            if (record.label !== label && row.label && row.label.set_text) {
                row.label.set_text(label);
                record.label = label;
                changed = true;
            }
        }

        if (live && record.memory && record.rowPath && record.rowPath.length)
            this._rememberRow(record.memory, record.rowPath, item, true);

        return changed;
    }

    /**
     * _patchOpenMenu:
     * Update the rows of a menu from its current item tree.
     *
     * @live is TRUE for a menu on the screen; a shut menu keeps the state it
     * last showed.  Returns FALSE when a row belongs to an item that is no
     * longer in the client's tree: the menu then has to be built again.
     */
    _patchOpenMenu(menu, live = true) {
        if (!menu._rowRecords)
            return false;

        const client = this._client;
        if (client && typeof client.getItem === 'function') {
            for (const record of menu._rowRecords.list) {
                const item = record.item;
                if (!item || !item.id)
                    continue;

                const current = client.getItem(item.id);
                if (!current)
                    return false;
                if (current === item)
                    continue;

                // A whole-tree read builds new item objects with the same ids.
                // Bind the row to the new object when it is still the same row,
                // instead of building every row again.  A different label, or
                // a row that changed kind, means the id was reused and the
                // menu has to be built again.
                if (cleanLabel(current.label) !== record.label)
                    return false;
                if (record.kind === 'button' && current.type !== 'buttonRow')
                    return false;
                if (record.kind === 'submenu'
                        && !((current.children && current.children.length)
                            || current.childrenDisplay === 'submenu'))
                    return false;
                if (record.kind === 'leaf' && current.type === 'separator')
                    return false;

                record.item = current;
                setClient(current, client);
            }
        }

        const records = menu._rowRecords;
        const submenuRecords = records.list.filter(record =>
            record.kind === 'submenu' && record.item && record.widget);
        for (const record of submenuRecords) {
            if (!records.list.includes(record))
                continue;
            if (record.structure === this._structureSignature(record.item, true))
                continue;
            this._refillSubmenu(records, record, live);
        }

        const changedColumns = new Set();
        for (const record of records.list) {
            if (this._updateRowRecord(record, live) && live && record.widget) {
                const container = this._columnContainer(record.widget.actor);
                if (container)
                    changedColumns.add(container);
            }
        }
        for (const container of changedColumns)
            this._syncColumnWidths(container);
        if (menu._barItem) {
            menu._rowRoot = menu._barItem;
            menu._structureSignature = this._structureSignature(menu._barItem);
            menu._rowShape = this._structureSignature(menu._barItem, undefined, true);
        }
        if (live)
            this._scheduleMemorySave();
        return true;
    }

    /**
     * _refillSubmenu:
     * Build the rows of a submenu again from its current item tree.
     *
     * A submenu may be filled only after it is opened, when the application is
     * asked for it.  Its rows are replaced in place and the submenu stays open;
     * the top-level menu is not built again, so it does not close and keeps the
     * pointer and focus.
     */
    _refillSubmenu(records, record, live) {
        const row = record.widget;
        if (!row || !row.menu || !row.menu.actor || row.menu.actor.is_finalized())
            return;

        this._removeRowRecords(records, record.childRecords);
        const start = records.list.length;
        this._populate(record.item, row.menu, true, undefined, record.memory,
            record.rowPath, live, records);
        record.childRecords = records.list.slice(start);
        record.structure = this._structureSignature(record.item, true);

        const top = row.menu._getTopMenu ? row.menu._getTopMenu() : null;
        if (top && top.scheduleScrollbarSync)
            top.scheduleScrollbarSync();
    }

    /**
     * _removeRowRecords:
     * Drop @list and everything under it from the row lookup of @records.
     */
    _removeRowRecords(records, list) {
        if (!records || !list || list.length === 0)
            return;

        const removed = new Set(list);
        for (let i = records.list.length - 1; i >= 0; i--) {
            if (removed.has(records.list[i]))
                records.list.splice(i, 1);
        }
        for (const record of list) {
            const id = record.item && record.item.id;
            if (id === undefined || id === null)
                continue;
            const byId = records.byId.get(id);
            if (!byId)
                continue;
            const kept = byId.filter(other => !removed.has(other));
            if (kept.length > 0)
                records.byId.set(id, kept);
            else
                records.byId.delete(id);
        }
    }

    /**
     * _keepFocusForRebuild:
     * Move the key focus out of @container before its rows are removed.
     *
     * The menu manager closes a menu when the key focus leaves it.  Destroying
     * the focused row would clear the focus and close the whole menu, so it is
     * moved to the menu itself, which stays.
     */
    _keepFocusForRebuild(container) {
        if (!container || !container.actor || container.actor.is_finalized())
            return;
        const focus = global.stage.key_focus;
        if (!focus || !container.actor.contains(focus))
            return;

        let actor = container.actor.get_parent();
        while (actor) {
            if (actor._delegate instanceof PopupMenu.PopupMenu
                    && !actor.is_finalized()) {
                actor.grab_key_focus();
                return;
            }
            actor = actor.get_parent();
        }
    }

    /**
     * _applyLiveUpdates:
     * Update the rows of open menus as soon as the application reports a
     * property change.
     *
     * DaVinci Resolve reports one row at a time when a menu is about to show.
     * Updating that row at once means the shortcut or greyed state appears
     * when the application gives it, without waiting for the delayed rebuild
     * of the whole menu.
     */
    _applyLiveUpdates(client, ids) {
        if (!client || client !== this._client || !ids || ids.length === 0)
            return;

        const menus = [];
        for (const menu of this._menus) {
            if (menu.isOpen && menu._rowRecords)
                menus.push(menu);
        }
        if (this._appMenu && this._appMenu.isOpen && this._appMenu._rowRecords)
            menus.push(this._appMenu);

        const changedColumns = new Set();
        let touched = false;
        for (const menu of menus) {
            const recordsById = menu._rowRecords.byId;
            for (const id of ids) {
                const list = recordsById.get(id);
                if (!list)
                    continue;
                const current = typeof client.getItem === 'function'
                    ? client.getItem(id) : null;
                for (const record of list) {
                    if (current && record.item !== current)
                        continue;
                    if (this._updateRowRecord(record, true) && record.widget) {
                        const container = this._columnContainer(record.widget.actor);
                        if (container)
                            changedColumns.add(container);
                    }
                    touched = true;
                }
            }
        }

        for (const container of changedColumns)
            this._syncColumnWidths(container);
        if (touched)
            this._scheduleMemorySave();
    }

    /**
     * _populate:
     * Build the rows of @item in @container.
     *
     * @memory holds what the application published for this menu the last time
     * it was shown, and @rowPath is where these rows sit in it.  @live says that
     * the menu is on the screen: its rows are then built from the tree as it is
     * now, and what they show is kept for the next time.
     */
    _populate(item, container, nested, iconColumn, memory, rowPath, live, records,
        parentMenu = container) {
        this._keepFocusForRebuild(container);
        container.removeAll();

        if (iconColumn === undefined)
            iconColumn = this._usesIconColumn(item);

        if (rowPath === undefined)
            rowPath = [];

        // A menu that is not on the screen has no shortcuts and no greyed rows
        // of its own: an application publishes them only when the menu is about
        // to be shown.  What it gave the last time is put back here, so the menu
        // opens with them already in place.
        if (memory && !live && rowPath.length === 0)
            this._applyMemory(item, memory);

        const rows = [];

        try {
            for (const child of item.children) {
                if (!child.visible)
                    continue;

                // Which client's tree this row belongs to, so a menu that is still
                // on the panel during a switch cannot act on the new application.
                setClient(child, this._client);

                // Entries that move to the application menu (About, the
                // preferences, and Quit/Exit, whose job the Title menu's Quit takes
                // over) are left out of their menu, but only at the top level:
                // inside a submenu the same label means something else.
                if (!nested && (child.__about || child.__settings
                        || this._leavesQuitRowOut(child)))
                    continue;

                // An entry with no text and no picture shows nothing; applications
                // keep such placeholders in their trees (the first row of DaVinci
                // Resolve's Help menu is one), and a blank row in a menu reads as a
                // fault.
                if (isBlankItem(child))
                    continue;

                // Separators are dropped at the ends of a menu and next to each
                // other, which leaves the ones that divide its groups.  A dropped
                // separator is not built at all.
                const separator = child.type === 'separator';
                if (separator && (rows.length === 0 || rows[rows.length - 1].separator))
                    continue;

                const shellItem = this._createShellItem(child, nested, iconColumn, memory,
                    rowPath.concat([cleanLabel(child.label)]), live, records, parentMenu);
                if (!shellItem)
                    continue;

                rows.push({ item: shellItem, separator });
            }
        } catch (e) {
            // Rows built before the failure were never added to the menu, so
            // destroy them here; otherwise their actors stay until GC finds
            // their signal handlers.
            for (const row of rows) {
                try {
                    row.item.destroy();
                } catch (_) {
                    // The row may have failed before it was complete.
                }
            }
            throw e;
        }

        while (rows.length > 0 && rows[rows.length - 1].separator) {
            const dropped = rows.pop();
            if (dropped && dropped.item) {
                try {
                    dropped.item.destroy();
                } catch (_) {
                    // Nothing else holds this separator.
                }
            }
        }

        for (const row of rows)
            container.addMenuItem(row.item);

        if (item.__helpSearch)
            this._installHelpSearch(item, container);
        this._syncColumnWidths(container);

        // What the rows of an open menu show is kept, and written out once the
        // menus have stopped changing (see _scheduleMemorySave).
        if (live && rowPath.length === 0)
            this._scheduleMemorySave();
    }

    _createShellItem(item, nested, iconColumn, memory, rowPath, live, records,
        parentMenu) {
        if (item.type === 'separator')
            return new PopupMenu.PopupSeparatorMenuItem();

        // What this row shows while its menu is on the screen is kept for the
        // next time the menu opens.
        if (live && memory)
            this._rememberRow(memory, rowPath, item, true);

        if (item.type === 'buttonRow') {
            const row = this._createButtonRowItem(item);
            const record = this._trackRow(records, item, rowPath, memory);
            if (record) {
                record.kind = 'button';
                record.widget = row;
                record.label = cleanLabel(item.label);
            }
            return row;
        }

        if (item.childrenDisplay === 'section') {
            const section = new PopupMenu.PopupMenuSection();
            try {
                this._populate(item, section, nested, iconColumn, memory, rowPath,
                    live, records, parentMenu);
            } catch (e) {
                section.destroy();
                throw e;
            }
            return section;
        }

        if (item.children.length > 0 || item.childrenDisplay === 'submenu') {
            const submenuItem = new GlobalSubMenuMenuItem(cleanLabel(item.label), animate => {
                const menu = submenuItem.menu;
                // The stock open checks the height after showing the submenu.
                // Show it now so the same height decides both animations.
                menu.actor.show();
                this._syncColumnWidths(menu);
                const animateClose = animate
                    && Main.wm.desktop_effects_menus
                    && !menu._needsScrollbar();
                this._closeSiblingSubmenus(parentMenu, submenuItem, animateClose);
            });
            try {
                const record = this._trackRow(records, item, rowPath, memory);
                if (record) {
                    record.kind = 'submenu';
                    record.widget = submenuItem;
                    record.label = cleanLabel(item.label);
                }
                this._addSubMenuIcon(submenuItem, item, iconColumn);
                const childStart = records ? records.list.length : 0;
                this._populate(item, submenuItem.menu, true, undefined, memory, rowPath,
                    live, records, submenuItem.menu);
                if (item.__helpSearch && submenuItem.menu.__helpSearchState) {
                    const state = submenuItem.menu.__helpSearchState;
                    state.topMenu = submenuItem.menu;
                    this._connectHelpSearchFocus(submenuItem.menu);
                }
                if (record) {
                    record.childRecords = records ? records.list.slice(childStart) : [];
                    record.structure = this._structureSignature(item, true);
                }
                const menu = submenuItem.menu;
                menu._signals.connect(menu, 'open-state-changed', (menu, open) => {
                    if (open)
                        this._notifyOpened(item);
                    else
                        this._notifyClosed(item);

                    // A submenu changes the height of the menu it is in, which may
                    // need its scroll bar now, or no longer.
                    const top = menu._getTopMenu ? menu._getTopMenu() : null;
                    if (top && top.scheduleScrollbarSync)
                        top.scheduleScrollbarSync();
                });
                if (!this._rowEnabled(item, live))
                    submenuItem.setSensitive(false);
            } catch (e) {
                submenuItem.destroy();
                throw e;
            }
            return submenuItem;
        }

        const menuItem = new PopupMenu.PopupIndicatorMenuItem(cleanLabel(item.label));
        const record = this._trackRow(records, item, rowPath, memory);

        const accel = formatAccel(this._rowAccel(item));
        if (accel) {
            menuItem.setAccel(accel);
            menuItem._accel.add_style_class_name('globalmenu-accel');
            this._placeAccel(menuItem);
        }

        if (record) {
            record.kind = 'leaf';
            record.widget = menuItem;
            record.label = cleanLabel(item.label);
            record.accel = accel;
            record.accelPlaced = !!accel;
            record.toggleState = !!item.toggleState;
        }

        if (item.toggleType === 'checkmark' || item.toggleType === 'radio') {
            this._applyOrnament(menuItem, item);
        } else if (iconColumn && menuItem._icon) {
            this._applyIcon(menuItem._icon, item);
        }

        // A menu with no icons at all starts its text at the left edge instead
        // of leaving the icon column empty.  The column has to be taken out of
        // the row, not just hidden: the row would still be spaced for it, and
        // the text would sit one spacing to the right of a submenu title.
        if (iconColumn)
            menuItem._ornament.set_width(this._menuSlotSize());
        else
            menuItem.removeActor(menuItem._ornament);

        if (!this._rowEnabled(item, live))
            menuItem.setSensitive(false);

        menuItem._signals.connect(menuItem, 'activate',
            item.__activate ? () => item.__activate() : () => this._activateItem(item));
        return menuItem;
    }

    /**
     * _closeSiblingSubmenus:
     * Close every open submenu of @menu except the one given by @keepItem.
     *
     * Sections are transparent, so their rows count as rows of the same
     * parent menu.  Parent submenus stay open, and the new submenu keeps its
     * place and focus.
     */
    _closeSiblingSubmenus(menu, keepItem, animate = true) {
        for (const item of menu._getMenuItems()) {
            if (item instanceof PopupMenu.PopupMenuSection) {
                this._closeSiblingSubmenus(item, keepItem, animate);
            } else if (item !== keepItem
                    && item instanceof PopupMenu.PopupSubMenuMenuItem
                    && item.menu && item.menu.actor && item.menu.actor.visible) {
                this._closeSubmenuTree(item.menu, animate);
            }
        }
    }

    /**
     * _closeSubmenuTree:
     * Close @menu and every open submenu inside it, without leaving a child
     * open while its parent closes.
     */
    _closeSubmenuTree(menu, animate) {
        for (const item of menu._getMenuItems()) {
            if (item instanceof PopupMenu.PopupMenuSection) {
                this._closeSubmenuTree(item, animate);
            } else if (item instanceof PopupMenu.PopupSubMenuMenuItem
                    && item.menu && item.menu.actor && item.menu.actor.visible) {
                this._closeSubmenuTree(item.menu, animate);
            }
        }
        if (menu.isOpen)
            menu.close(animate);
    }

    /**
     * _usesIconColumn:
     * Whether a menu needs the leading icon column.
     *
     * A menu whose rows have no icon at all puts its text at the left edge, so
     * nothing is reserved for an icon that is not there.  A check box or a
     * radio button does need the column, and so does a submenu whose title has
     * an icon.
     */
    _usesIconColumn(menu) {
        return (menu.children || []).some(child => {
            if (!child.visible || child.type === 'separator' || child.type === 'buttonRow')
                return false;

            return child.toggleType === 'checkmark' || child.toggleType === 'radio'
                || !!child.gicon || !!iconGIcon(child) || !!child.iconName
                || !!fallbackIconName(child.label);
        });
    }

    /**
     * _menuSlotSize:
     * Width of the leading column every menu row shares.
     *
     * The theme draws a menu icon smaller than a check box, so a row would
     * otherwise start its text at a different place depending on whether it
     * has an icon, a check mark or neither.  Both sizes are measured once from
     * the theme; the larger one keeps every kind of row in line.
     */
    _menuSlotSize() {
        if (this._slotSize > 0)
            return this._slotSize;

        const icon = new St.Icon({
            style_class: 'popup-menu-icon',
            icon_name: 'open-menu-symbolic',
            opacity: 0,
        });
        Main.uiGroup.add_child(icon);
        const measured = [icon];
        const testItems = [];

        // The check box and the radio button are drawn by the row itself, so
        // its own ornament is measured.  The check box class is not used: from
        // Cinnamon 6.8 it lives in St, and imports.ui.checkBox no longer builds
        // one, which made this call throw and left every menu of the bar closed.
        for (const ornament of [PopupMenu.OrnamentType.CHECK,
                PopupMenu.OrnamentType.DOT]) {
            const item = new PopupMenu.PopupIndicatorMenuItem('');
            item.setOrnament(ornament, false);
            Main.uiGroup.add_child(item.actor);
            testItems.push(item);
            if (item._ornament)
                measured.push(item._ornament);
        }

        let size = 1;
        try {
            for (const actor of measured)
                size = Math.max(size, actor.get_preferred_width(-1)[1]);
        } finally {
            for (const item of testItems) {
                if (item.actor && !item.actor.is_finalized())
                    item.destroy();
            }
            if (!icon.is_finalized())
                icon.destroy();
        }

        this._slotSize = size;
        return this._slotSize;
    }

    /**
     * _useIconSlot:
     * Reserve the leading icon column of a row that has no icon.
     *
     * Cinnamon moves the text past the leading actor and the theme's spacing,
     * so an empty icon would leave this row's text short of the rows that do
     * have one.  A transparent icon keeps the column the same width.
     */
    _useIconSlot(icon) {
        icon.icon_name = 'open-menu-symbolic';
        icon.opacity = 0;
    }

    /**
     * _addSubMenuIcon:
     * Give a submenu title the same leading icon column as a normal item.
     *
     * PopupSubMenuMenuItem puts its label first, with no leading actor, so its
     * text sat one spacing (and, once icons are shown, one icon) to the left of
     * every other row.  The arrow stays at the end of the row.
     */
    _addSubMenuIcon(submenuItem, item, iconColumn) {
        if (!iconColumn)
            return;

        const slot = new St.Bin({ width: this._menuSlotSize() });
        const icon = new St.Icon({ style_class: 'popup-menu-icon' });
        if (item.symbolic)
            icon.icon_type = St.IconType.SYMBOLIC;

        this._applyIcon(icon, item);

        slot.child = icon;
        submenuItem.addActor(slot, { span: 0, position: 0 });
    }

    /**
     * _applyIcon:
     * Give an icon actor the icon of a row, or a blank slot when the row has
     * none but the menu shows a leading column.
     */
    _applyIcon(icon, item) {
        const gicon = item.gicon || iconGIcon(item);
        const iconName = item.iconName || fallbackIconName(item.label);

        if (gicon) {
            icon.gicon = gicon;
            icon.icon_type = St.IconType.FULLCOLOR;
        } else if (iconName) {
            icon.icon_name = iconName;
            if (item.symbolic)
                icon.icon_type = St.IconType.SYMBOLIC;
        } else {
            this._useIconSlot(icon);
        }
    }

    /**
     * _applyOrnament:
     * Show a check box or radio button for a toggle item.
     *
     * PopupIndicatorMenuItem.setOrnament() builds its CheckButton with the
     * arguments in the wrong order on Cinnamon 6.x (CheckButton takes the
     * checked state first), so a checked item is drawn unchecked; the state is
     * set again here.
     */
    _applyOrnament(menuItem, item) {
        const ornamentType = item.toggleType === 'checkmark'
            ? PopupMenu.OrnamentType.CHECK
            : PopupMenu.OrnamentType.DOT;
        menuItem.setOrnament(ornamentType, item.toggleState);

        const ornament = menuItem._ornament;
        const delegate = ornament && ornament.child ? ornament.child._delegate : null;
        if (delegate && typeof delegate.setToggleState === 'function')
            delegate.setToggleState(item.toggleState);

        // The check box is a button of its own, and a click on it would tick the
        // box without telling the application.  The row takes the click instead,
        // and the box then shows the state the application reports.
        if (ornament && ornament.child) {
            ornament.child.reactive = false;
            ornament.child.can_focus = false;
        }
    }

    _activateItem(item) {
        // A row built for the previous application means different things in the
        // new one.  While the menu bar is switching, its menus stay up but its
        // rows must not run in the application that has just been focused.
        if (!this._client || item.__client !== this._client)
            return;
        this._client.sendEvent(item.id, 'clicked', new GLib.Variant('i', 0),
            global.get_current_time());
        if (!isQuitLikeItem(item))
            this._watchActionWindow(this._window);
    }

    /**
     * _watchActionWindow:
     * Bring a window that the application opens for a menu entry to the front.
     *
     * Activating the entry from the panel runs it over D-Bus, so no user event
     * reaches the application and the window it creates gets the application's
     * old user time.  Muffin takes that as a window opened without the user's
     * asking and keeps it behind the window the menu came from (Update
     * Manager's View -> Linux Kernels opens that way).  Activating it here is
     * what the application's own menu, and the window list, do to it.
     */
    _watchActionWindow(source) {
        if (this._actionWatchId) {
            GLib.source_remove(this._actionWatchId);
            this._actionWatchId = 0;
        }
        if (!source)
            return;

        const pid = source.get_pid ? source.get_pid() : 0;
        const wmClass = source.get_wm_class ? (source.get_wm_class() || '') : '';
        const known = new Set(this._mappedWindows());
        let attempts = 0;
        const maxAttempts = Math.ceil(ACTION_WINDOW_WATCH_MS / ACTION_WINDOW_POLL_MS);

        this._actionWatchId = GLib.timeout_add(GLib.PRIORITY_DEFAULT,
            ACTION_WINDOW_POLL_MS, () => {
                attempts++;

                for (const win of this._mappedWindows()) {
                    if (known.has(win) || win === source)
                        continue;
                    if (!this._windowFromAction(win, pid, wmClass))
                        continue;
                    // A window that is not on screen yet cannot be activated;
                    // keep looking, the application may map it a moment later.
                    if (!win.get_compositor_private())
                        continue;

                    try {
                        Main.activateWindow(win, global.get_current_time());
                    } catch (e) {
                        // The window went away again before it could be raised.
                    }
                    this._actionWatchId = 0;
                    return GLib.SOURCE_REMOVE;
                }

                if (attempts >= maxAttempts) {
                    this._actionWatchId = 0;
                    return GLib.SOURCE_REMOVE;
                }
                return GLib.SOURCE_CONTINUE;
            });
    }

    /**
     * _mappedWindows:
     * The windows that are on screen.  Cinnamon keeps an actor for each of
     * them, created when the window is mapped, which is also when a window can
     * be activated.
     */
    _mappedWindows() {
        const windows = [];
        for (const actor of global.get_window_actors()) {
            if (actor.meta_window)
                windows.push(actor.meta_window);
        }
        return windows;
    }

    /**
     * _windowFromAction:
     * Whether a window that appeared belongs to the application whose menu was
     * just used.  The process is the precise answer; the window class covers
     * windows that publish no process id.
     */
    _windowFromAction(win, pid, wmClass) {
        const type = win.get_window_type ? win.get_window_type() : null;
        if (type === Meta.WindowType.DESKTOP || type === Meta.WindowType.DOCK)
            return false;

        const winPid = win.get_pid ? win.get_pid() : 0;
        if (pid > 0 && winPid > 0 && winPid === pid)
            return true;

        const winClass = win.get_wm_class ? (win.get_wm_class() || '') : '';
        return wmClass !== '' && winClass === wmClass;
    }

    _notifyOpened(item) {
        if (!this._client || item.__client !== this._client)
            return;
        const timestamp = global.get_current_time();
        this._client.sendEvent(item.id, 'opened', new GLib.Variant('i', 0), timestamp);
        this._scheduleAboutToShow(item);
    }

    /**
     * _scheduleAboutToShow:
     * Ask the application for @item's rows once it has stayed open for a
     * moment.  A menu swept through in passing is not asked at all.
     */
    _scheduleAboutToShow(item) {
        const client = this._client;
        if (!client || item.__client !== client)
            return;

        this._cancelAboutToShow(item);
        const id = GLib.timeout_add(GLib.PRIORITY_DEFAULT, ABOUT_TO_SHOW_DELAY_MS, () => {
            this._aboutToShowTimers.delete(item);
            if (this._removed || this._client !== client || !this._isItemShown(item))
                return GLib.SOURCE_REMOVE;
            client.aboutToShow(item.id,
                () => this._client === client && this._isItemShown(item));
            return GLib.SOURCE_REMOVE;
        });
        this._aboutToShowTimers.set(item, id);
    }

    _cancelAboutToShow(item) {
        const id = this._aboutToShowTimers.get(item);
        if (id) {
            GLib.source_remove(id);
            this._aboutToShowTimers.delete(item);
        }
    }

    _cancelAboutToShows() {
        for (const id of this._aboutToShowTimers.values())
            GLib.source_remove(id);
        this._aboutToShowTimers.clear();
    }

    /**
     * _isItemShown:
     * Whether @item is still open: the top-level menu of the bar, or a
     * submenu that is open in a menu on the screen.
     */
    _isItemShown(item) {
        if (!item || !this._client || item.__client !== this._client)
            return false;

        if (this._menus.some(menu => menu.isOpen && menu._barItem === item))
            return true;

        const menus = [this._appMenu, this._systemMenu].concat(this._menus);
        for (const menu of menus) {
            if (!menu || !menu.isOpen || !menu._rowRecords)
                continue;
            for (const record of menu._rowRecords.list) {
                if (record.item !== item || record.kind !== 'submenu')
                    continue;
                const submenu = record.widget;
                if (submenu && submenu.menu && submenu.menu.isOpen)
                    return true;
            }
        }
        return false;
    }

    _notifyClosed(item) {
        if (!this._client || item.__client !== this._client)
            return;
        this._cancelAboutToShow(item);
        const barLevel = this._menus.some(menu => menu._barItem === item);
        const topLevel = barLevel || (this._appMenu && this._appMenu._barItem === item);
        if (topLevel)
            this._client.cancelSubtreeRefreshes();
        else
            this._client.cancelRefresh(item.id);

        this._client.sendEvent(item.id, 'closed', new GLib.Variant('i', 0),
            global.get_current_time());

        // A menu of the bar keeps the shortcuts it was just showing, for the
        // next time it opens (see _storeMemory).
        if (barLevel)
            this._storeMemory(item);
    }

    // ---------------------------------------------------------------------
    // Application menu actions
    // ---------------------------------------------------------------------

    /**
     * _appWindows:
     * Every window of the focused application, the focused one included.
     *
     * An application can have more than one window (GIMP's toolboxes, an
     * application's dialogs), and "Minimize" is about the application, as
     * macOS means it, not about one window of it.
     */
    _appWindows() {
        // On the desktop the tracker reports no application for the desktop
        // window, so its application's windows are found by window class.
        if (this._desktopFallback)
            return this._desktopClassWindows();

        const windows = [];
        const appWindows = this._app && this._app.get_windows
            ? (this._app.get_windows() || []) : [];

        for (const win of appWindows) {
            if (win && windows.indexOf(win) === -1)
                windows.push(win);
        }
        if (this._window && windows.indexOf(this._window) === -1)
            windows.push(this._window);

        return windows;
    }

    /**
     * _desktopClassWindows:
     * The windows of the application that draws the desktop.
     *
     * The window tracker does not report the desktop window as an application
     * window, so the application is found by window class instead, without the
     * "-desktop" part: Nemo draws its desktop as "Nemo-desktop" and its file
     * windows as "nemo".
     */
    _desktopClassWindows() {
        const windows = [];
        const wmClass = this._window && this._window.get_wm_class
            ? (this._window.get_wm_class() || '') : '';
        const stem = wmClass.replace(/-desktop$/i, '').toLowerCase();
        if (!stem)
            return windows;

        for (const actor of global.get_window_actors()) {
            const win = actor.meta_window;
            if (!win || win.skip_taskbar || !isAppWindow(win))
                continue;
            const cls = win.get_wm_class ? (win.get_wm_class() || '') : '';
            if (cls.toLowerCase() === stem)
                windows.push(win);
        }

        return windows;
    }

    /**
     * _hasMinimizableAppWindows:
     * Whether the application has a window that Minimize can hide.
     */
    _hasMinimizableAppWindows() {
        return this._appWindows().some(win => this._canMinimizeWindow(win));
    }

    /**
     * _hasOtherWindows:
     * Whether Minimize Others has a window to hide.
     */
    _hasOtherWindows() {
        const own = this._appWindows();
        for (const actor of global.get_window_actors()) {
            const win = actor.meta_window;
            if (!win || win.skip_taskbar || own.indexOf(win) !== -1
                    || !isAppWindow(win) || !this._canMinimizeWindow(win))
                continue;
            return true;
        }

        return false;
    }

    _minimizeApplication() {
        for (const win of this._appWindows())
            this._minimizeWindow(win);
    }

    /**
     * _minimizeOtherApplications:
     * Minimize every window that does not belong to the focused application.
     * The desktop and the windows of the panel stay where they are.
     */
    _minimizeOtherApplications() {
        const own = this._appWindows();
        for (const actor of global.get_window_actors()) {
            const win = actor.meta_window;
            if (!win || win.skip_taskbar || own.indexOf(win) !== -1
                    || !isAppWindow(win))
                continue;
            this._minimizeWindow(win);
        }
    }

    /**
     * _canMinimizeWindow:
     * Whether Minimize can hide @win.
     */
    _canMinimizeWindow(win) {
        if (!win || win.get_window_type() === Meta.WindowType.DESKTOP)
            return false;
        if (win.minimized)
            return false;
        if (win.can_minimize && !win.can_minimize())
            return false;

        return true;
    }

    _minimizeWindow(win) {
        if (!this._canMinimizeWindow(win))
            return;

        try {
            win.minimize();
        } catch (e) {
            // A window that went away while the menu was open.
        }
    }

    /**
     * _minimizeAppEntry:
     * The Minimize row of the Title menu.
     */
    _minimizeAppEntry(iconColumn) {
        const item = this._createAppEntry(this._minimizeAppLabel(),
            () => this._minimizeApplication(), iconColumn, undefined,
            appletIcon('minimize'));
        item.setSensitive(this._hasMinimizableAppWindows());
        return item;
    }

    _minimizeAppLabel() {
        return this._appNameText ? _('Minimize %s').format(this._appNameText) : _('Minimize');
    }

    /**
     * _minimizeOthersEntry:
     * The Minimize Others row of the Title menu.
     */
    _minimizeOthersEntry(iconColumn) {
        const item = this._createAppEntry(_('Minimize Others'),
            () => this._minimizeOtherApplications(), iconColumn, undefined,
            appletIcon('minimize'));
        item.setSensitive(this._hasOtherWindows());
        return item;
    }

    /**
     * _showAllEntry:
     * The Show All row of the Title menu.
     *
     * It is in the menu every time the menu is built, the desktop menu
     * included.  With no window open at all there is nothing to bring back, so
     * the row is greyed out then.
     */
    _showAllEntry(iconColumn) {
        const item = this._createAppEntry(_('Show All'), () => this._showAllWindows(),
            iconColumn, undefined, appletIcon('showAll'));
        item.setSensitive(this._hasAppWindows());
        return item;
    }

    /**
     * _hasAppWindows:
     * Whether any application window is open, minimized windows included.
     *
     * A window that stays out of the window list is not one the user has open:
     * the desktop, Cinnamon's own windows and docks (Plank) are such windows,
     * and so are the hidden helper windows a program keeps for itself.
     */
    _hasAppWindows() {
        for (const actor of global.get_window_actors()) {
            const win = actor.meta_window;
            if (win && !win.skip_taskbar && isAppWindow(win))
                return true;
        }

        return false;
    }

    /**
     * _showAllWindows:
     * Bring back every minimized application window.
     */
    _showAllWindows() {
        for (const actor of global.get_window_actors()) {
            const win = actor.meta_window;
            if (!win || !win.minimized || !isAppWindow(win))
                continue;

            try {
                win.unminimize();
            } catch (e) {
                // A window that went away while the menu was open.
            }
        }
    }

    _quitApplication() {
        // The desktop is not an application; there is nothing to quit.
        if (this._desktopFallback)
            return;

        // Run the application's own Quit entry so it can save work and show
        // its exit prompt.  If it has none, end its processes directly.
        if (this._quitItem && this._client
                && this._quitItem.__client === this._client) {
            this._activateItem(this._quitItem);
            return;
        }

        // The focused window is in this list even when the tracker leaves it
        // out of the application's windows.
        const pids = this._applicationPids(this._appWindows());
        if (!pids.length)
            return;

        // Check the same process again before signalling, so an exited
        // process id that was reused is not signalled.
        this._processIdentities(pids, identities => {
            if (this._removed || !identities.size)
                return;
            this._liveProcesses(identities, live => {
                if (live.length && !this._removed)
                    this._signalProcesses(live, 'TERM');
            });
        });
    }

    /**
     * _applicationPids:
     * The process ids of the application of @windows.
     */
    _applicationPids(windows) {
        const pids = new Set();
        for (const win of windows) {
            const pid = win && win.get_pid ? win.get_pid() : 0;
            if (pid > 1)
                pids.add(pid);
        }
        if (this._app && this._app.get_pids) {
            try {
                for (const pid of this._app.get_pids() || []) {
                    if (pid > 1)
                        pids.add(pid);
                }
            } catch (e) {
                // The window's process id is enough.
            }
        }
        pids.delete(global.get_pid());
        return Array.from(pids);
    }

    /**
     * _processStart:
     * The start time of @pid from /proc, or ''.  A process id can be used
     * again after the process exits; the start time tells the same process
     * from a new one.
     */
    _processStart(pid, callback) {
        Gio.File.new_for_path(`/proc/${pid}/stat`).load_contents_async(null,
            (file, res) => {
                let start = '';
                try {
                    const [, contents] = file.load_contents_finish(res);
                    const stat = ByteArray.toString(contents);
                    const end = stat.lastIndexOf(')');
                    if (end !== -1) {
                        const fields = stat.slice(end + 2).split(' ');
                        const state = fields[0] || '';
                        if (state && state !== 'Z' && state !== 'X' && state !== 'x')
                            start = fields[19] || '';
                    }
                } catch (e) {
                    // The process has exited.
                }
                callback(start);
            });
    }

    _processIdentities(pids, callback) {
        const identities = new Map();
        let pending = pids.length;
        if (!pending) {
            callback(identities);
            return;
        }
        for (const pid of pids) {
            this._processStart(pid, start => {
                if (start)
                    identities.set(pid, start);
                if (--pending === 0)
                    callback(identities);
            });
        }
    }

    _liveProcesses(identities, callback) {
        const live = [];
        let pending = identities.size;
        if (!pending) {
            callback(live);
            return;
        }
        for (const [pid, start] of identities) {
            this._processStart(pid, current => {
                if (current && current === start)
                    live.push(pid);
                if (--pending === 0)
                    callback(live);
            });
        }
    }

    _signalProcesses(pids, signal) {
        // GJS has no POSIX signal call; the standard kill program sends it.
        // Its output is discarded so a gone process cannot log an error.
        const argv = ['kill', `-${signal}`, ...pids.map(pid => String(pid))];
        try {
            const [ok, child] = GLib.spawn_async(null, argv, null,
                GLib.SpawnFlags.SEARCH_PATH | GLib.SpawnFlags.DO_NOT_REAP_CHILD
                    | GLib.SpawnFlags.STDOUT_TO_DEV_NULL
                    | GLib.SpawnFlags.STDERR_TO_DEV_NULL,
                null);
            if (ok) {
                GLib.child_watch_add(GLib.PRIORITY_DEFAULT, child, () => {
                    GLib.spawn_close_pid(child);
                });
            }
        } catch (e) {
            // The kill program could not be started.
        }
    }

    // ---------------------------------------------------------------------
    // Teardown
    // ---------------------------------------------------------------------

    on_applet_removed_from_panel() {
        this._removed = true;
        this._lookupToken++;
        this._appSignals.disconnectAllSignals();
        this._cancelStartupRetry();
        this._cancelRetries();
        this._cancelAboutToShows();
        if (this._updateId) {
            GLib.source_remove(this._updateId);
            this._updateId = 0;
        }
        if (this._warmId) {
            GLib.source_remove(this._warmId);
            this._warmId = 0;
        }
        if (this._actionWatchId) {
            GLib.source_remove(this._actionWatchId);
            this._actionWatchId = 0;
        }
        this._unwatchWindow();
        this._clearAppMenu();
        this._menuHistory = [];
        this._fallbackTried.clear();

        if (this._recentAppsSaveId) {
            GLib.source_remove(this._recentAppsSaveId);
            this._recentAppsSaveId = 0;
            this._saveRecentApps();
        }

        if (this._memorySaveId) {
            GLib.source_remove(this._memorySaveId);
            this._memorySaveId = 0;
            this._saveMenuMemory();
        }

        if (this._appMenu) {
            this._appMenu.destroy();
            this._appMenu = null;
        }
        if (this._systemMenu) {
            this._systemMenu.destroy();
            this._systemMenu = null;
        }
        this._systemRecentItems = null;
        this._systemForceQuitItem = null;
        this._systemForceQuitMenu = null;
        this._systemForceQuitMode = '';
        this._systemForceQuitSignature = '';
        this._forceQuitTargetWindows = null;
        if (this._menusManager) {
            this._menusManager.destroy();
            this._menusManager = null;
        }
        if (this._registrar) {
            this._registrar.stop();
            this._registrar = null;
        }
        if (this.settings)
            this.settings.finalize();
    }
};

function main(metadata, orientation, panelHeight, instanceId) {
    return new GlobalMenuApplet(metadata, orientation, panelHeight, instanceId);
}
