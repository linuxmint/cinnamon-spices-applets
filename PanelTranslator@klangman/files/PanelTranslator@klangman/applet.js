/*
 * applet.js
 * Copyright (C) 2024 Kevin Langman <klangman@gmail.com>
 *
 * PanelTranslator is free software: you can redistribute it and/or modify it
 * under the terms of the GNU General Public License as published by the
 * Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 *
 * PanelTranslator is distributed in the hope that it will be useful, but
 * WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.
 * See the GNU General Public License for more details.
 *
 * You should have received a copy of the GNU General Public License along
 * with this program.  If not, see <http://www.gnu.org/licenses/>.
*/

const Applet = imports.ui.applet;
const St = imports.gi.St;
const GLib = imports.gi.GLib;
const Pango = imports.gi.Pango;
const Gettext = imports.gettext;
const SignalManager = imports.misc.signalManager;
const PopupMenu = imports.ui.popupMenu;
const Settings = imports.ui.settings;
const Util = imports.misc.util;
const Lang = imports.lang;
const Tooltips = imports.ui.tooltips;
const Clutter = imports.gi.Clutter;
const Config = imports.misc.config;
const Gtk = imports.gi.Gtk;
const GdkPixbuf = imports.gi.GdkPixbuf;
const Cogl = imports.gi.Cogl;
const Main = imports.ui.main;

// St.PolicyType only exists in newer Cinnamon versions, older versions use Gtk.PolicyType
const PolicyType = St.PolicyType ? St.PolicyType : Gtk.PolicyType;

const ICONTHEME = Gtk.IconTheme.get_default();

const UUID = "PanelTranslator@klangman";
const ICON_SIZE = 16;

// Text box font size (points), must match "text-font-size" in settings-schema.json
const DEFAULT_FONT_SIZE = 11;
const MIN_FONT_SIZE = 6;
const MAX_FONT_SIZE = 32;

const majorVersion = parseInt(Config.PACKAGE_VERSION.substring(0,1));

const { hardcodedLanguages } = require('./languages_0_9_6_12.js');

// Keys that move the cursor or are modifiers, they don't change the language entry text
const NON_EDIT_KEYS = [
   Clutter.KEY_Left, Clutter.KEY_Right, Clutter.KEY_Home, Clutter.KEY_End,
   Clutter.KEY_KP_Left, Clutter.KEY_KP_Right, Clutter.KEY_KP_Home, Clutter.KEY_KP_End,
   Clutter.KEY_Shift_L, Clutter.KEY_Shift_R, Clutter.KEY_Control_L, Clutter.KEY_Control_R,
   Clutter.KEY_Alt_L, Clutter.KEY_Alt_R, Clutter.KEY_Super_L, Clutter.KEY_Super_R,
   Clutter.KEY_Tab, Clutter.KEY_ISO_Left_Tab, Clutter.KEY_Escape
];

const AutoPasteType = {
   Disabled: 0,
   Selection: 1,
   Clipboard: 2
}

const TranslateAction = {
   DoNothing: 0,
   PopupSelection: 1,
   PopupClipboard: 2,
   PopupSelectionPlay: 3,
   PopupClipboardPlay: 4,
   PlaySelection: 5,
   PlayClipboard: 6,
   TransSelectionCopy: 7,
   TransClipboardCopy: 8
}

const Hotkeys = [
   {name: "panelTranslator-trans-selection",      setting: "hotkey-trans-selection",      action: TranslateAction.PopupSelection,     enabled: false},
   {name: "panelTranslator-trans-clipboard",      setting: "hotkey-trans-clipboard",      action: TranslateAction.PopupClipboard,     enabled: false},
   {name: "panelTranslator-trans-play-selection", setting: "hotkey-trans-play-selection", action: TranslateAction.PopupSelectionPlay, enabled: false},
   {name: "panelTranslator-trans-play-clipboard", setting: "hotkey-trans-play-clipboard", action: TranslateAction.PopupClipboardPlay, enabled: false},
   {name: "panelTranslator-play-selection",       setting: "hotkey-play-selection",       action: TranslateAction.PlaySelection,      enabled: false},
   {name: "panelTranslator-play-clipboard",       setting: "hotkey-play-clipboard",       action: TranslateAction.PlayClipboard,      enabled: false},
   {name: "panelTranslator-trans-copy-selection", setting: "hotkey-trans-copy-selection", action: TranslateAction.TransSelectionCopy, enabled: false},
   {name: "panelTranslator-trans-copy-clipboard", setting: "hotkey-trans-copy-clipboard", action: TranslateAction.TransClipboardCopy, enabled: false},
]

const Engine = {
   Apertium: 0,
   Aspell: 1,
   Auto: 2,
   Bing: 3,
   Google: 4,
   Hunspell: 5,
   Spell: 6,
   Yandex: 7,
   DeepL: 8
}

Gettext.bindtextdomain(UUID, GLib.get_home_dir() + "/.local/share/locale");

function _(text) {
  let locText = Gettext.dgettext(UUID, text);
  if (locText == text) {
    locText = window._(text);
  }
  return locText;
}

function escapeQuotes(txt) {
   txt = txt.replace(/\"/g, "\\\"");
   return txt;
}

// ---------------------------------------------------------------------------------------------------------
// DeepL support. DeepL is called directly over HTTPS using libsoup (rather than spawning curl) so the API
// key never appears on a command line. Cinnamon may have Soup 2.4 or Soup 3 loaded and only one version can
// be used in a process, so use whichever is already loaded and handle both APIs. Soup is only imported the
// first time DeepL is used.
// ---------------------------------------------------------------------------------------------------------
let Soup = null;
let httpSession = null;

// POST a JSON body, callback(statusCode, responseText). statusCode is 0 for network errors.
function httpPostJson(url, headers, bodyObj, callback) {
   if (!httpSession) {
      Soup = imports.gi.Soup;
      httpSession = new Soup.Session();
   }
   let msg = Soup.Message.new("POST", url);
   let reqHeaders = msg.get_request_headers ? msg.get_request_headers() : msg.request_headers;
   for (let name in headers)
      reqHeaders.append(name, headers[name]);
   let json = JSON.stringify(bodyObj);
   if (Soup.MAJOR_VERSION >= 3) {
      msg.set_request_body_from_bytes("application/json", new GLib.Bytes(new TextEncoder().encode(json)));
      httpSession.send_and_read_async(msg, GLib.PRIORITY_DEFAULT, null, (session, result) => {
         let status, text;
         try {
            let bytes = session.send_and_read_finish(result);
            let data = bytes.get_data();
            status = msg.get_status();
            text = data ? new TextDecoder().decode(data) : "";
         } catch (e) {
            status = 0;
            text = e.message;
         }
         callback(status, text);
      });
   } else {
      msg.set_request("application/json", Soup.MemoryUse.COPY, json);
      httpSession.queue_message(msg, (session, m) => {
         // Soup 2 uses status codes below 100 for transport errors (DNS failure, no connection, etc.)
         callback(m.status_code >= 100 ? m.status_code : 0, m.response_body.data || "");
      });
   }
}

// Cancel any HTTP requests still in progress (called when the applet is removed)
function abortHttpRequests() {
   if (httpSession)
      httpSession.abort();
}

// Convert a translate-shell language code to a DeepL code. DeepL target languages need a variant for
// English and Portuguese, source languages only accept the base code. "" (auto-detect) stays "".
function deeplLanguageCode(code, isTarget) {
   if (!code)
      return "";
   let c = code.toUpperCase();
   const aliases = { "NO": "NB", "IW": "HE", "ZH-CN": "ZH-HANS", "ZH-TW": "ZH-HANT" };
   if (aliases[c])
      c = aliases[c];
   if (!isTarget)
      return c.split("-")[0];
   if (c == "EN")
      return "EN-US";
   if (c == "PT")
      return "PT-BR";
   return c;
}

// callback(translation, detectedSourceCode, errorMessage); translation is null on error
function deeplTranslate(apiKey, text, fromCode, toCode, callback) {
   // Free plan keys end in ":fx" and use their own host
   let host = apiKey.endsWith(":fx") ? "api-free.deepl.com" : "api.deepl.com";
   let body = { text: [text], target_lang: deeplLanguageCode(toCode, true) };
   let source = deeplLanguageCode(fromCode, false);
   if (source)
      body.source_lang = source;   // leaving it out makes DeepL detect the source language
   httpPostJson("https://" + host + "/v2/translate", { "Authorization": "DeepL-Auth-Key " + apiKey }, body, (status, data) => {
      if (status == 200) {
         try {
            let translation = JSON.parse(data).translations[0];
            callback(translation.text, translation.detected_source_language, null);
         } catch (e) {
            callback(null, null, _("DeepL returned an unexpected response"));
         }
         return;
      }
      let detail = "";
      try {
         detail = JSON.parse(data).message || "";
      } catch (e) {
         // Not JSON, ignore
      }
      let error;
      if (status == 0) {
         error = _("Unable to connect to DeepL") + (data ? ": " + data : "");
      } else if (status == 401 || status == 403) {
         error = _("DeepL rejected the API key, please check it in the Panel Translator settings");
      } else if (status == 456) {
         error = _("The DeepL character allowance for this API key has been used up");
      } else if (status == 429) {
         error = _("Too many requests to DeepL, please wait a moment and try again");
      } else if (status == 400 && detail.includes("target_lang")) {
         error = _("DeepL does not support translating to this language");
      } else if (status == 400 && detail.includes("source_lang")) {
         error = _("DeepL does not support translating from this language");
      } else {
         error = _("DeepL error") + " " + status + (detail ? ": " + detail : "");
      }
      callback(null, null, error);
   });
}

class PanelTranslatorApp extends Applet.IconApplet {

   constructor(orientation, panelHeight, instanceId) {
      super(orientation, panelHeight, instanceId);
      this.setAllowedLayout(Applet.AllowedLayout.BOTH);
      this._signalManager = new SignalManager.SignalManager(null);
      this.settings = new Settings.AppletSettings(this, UUID, instanceId);
      this.set_applet_icon_symbolic_name("panel-translator-symbolic");
      this.set_applet_tooltip(_("Translator"));
      this.menu = new Applet.AppletPopupMenu(this, orientation);
      this.menuManager = new PopupMenu.PopupMenuManager(this);
      this.menuManager.addMenu(this.menu);
      this.translatorPopup = new TranslatorPopupItem(this);
      this.menu.addMenuItem(this.translatorPopup);
      this.infomenuitem = new PopupMenu.PopupIconMenuItem("", "", St.IconType.SYMBOLIC);
      this.infomenuitem.actor.set_reactive(false);
      this.menu.addMenuItem(this.infomenuitem);
      this.infomenuitem.actor.hide();
      this.engine = "";
      this.getEngine();
      this.languages = [];
      this.getLanguages();
      if (typeof Applet.PopupResizeHandler === "function") {
         this._resizer = new Applet.PopupResizeHandler(this.menu.actor,
            () => this._orientation,
            (w,h) => this.translatorPopup.onBoxResized(w,h),
            () => this.popup_width,
            () => this.popup_height);
      }
      this.settings.bind("popup-width", "popup_width");
      this.settings.bind("popup-height", "popup_height");

   }

   on_applet_added_to_panel() {
      for ( let i=0 ; i < Hotkeys.length ; i++ ) {
         this._signalManager.connect(this.settings, "changed::" + Hotkeys[i].setting, this._updateHotkeys, this);
      }
      this._updateHotkeys()
   }

   on_applet_removed_from_panel() {
      this._removed = true;   // Late DeepL replies must not touch the destroyed widgets
      abortHttpRequests();
      this._updateHotkeys(false);
   }

   _updateHotkeys(register=true) {
      let i;
      for ( i=0 ; i < Hotkeys.length ; i++ ) {
         if (Hotkeys[i].enabled) {
            Main.keybindingManager.removeHotKey(Hotkeys[i].name);
            Hotkeys.enabled = false;
         }

         if (register) {
            let hotkeyCombo = this.getHotkeySequence(Hotkeys[i].setting);
            if (hotkeyCombo) {
               let action = Hotkeys[i].action;
               Main.keybindingManager.addHotKey(Hotkeys[i].name, hotkeyCombo, () => this._performTranslateAction(action));
               Hotkeys[i].enabled = true;
            }
         }
      }
   }

   getHotkeySequence(name) {
      let str = this.settings.getValue(name);
      if (str && str.length>0 && str != "::") {
         return str;
      }
      return null;
   }

   _performTranslateAction(action) {
      switch(action) {
         case TranslateAction.PopupSelection:
            this.openPopupMenu(AutoPasteType.Selection, false);
            break;
         case TranslateAction.PopupClipboard:
            this.openPopupMenu(AutoPasteType.Clipboard, false);
            break;
         case TranslateAction.PopupSelectionPlay:
            this.openPopupMenu(AutoPasteType.Selection, true);
            break;
         case TranslateAction.PopupClipboardPlay:
            this.openPopupMenu(AutoPasteType.Clipboard, true);
            break;
         case TranslateAction.PlaySelection:
            this.translatorPopup.translateClipboard(AutoPasteType.Selection, true);
            break;
         case TranslateAction.PlayClipboard:
            this.translatorPopup.translateClipboard(AutoPasteType.Clipboard, true);
            break;
         case TranslateAction.TransSelectionCopy:
            this.translatorPopup.translateClipboard(AutoPasteType.Selection, false, true);
            break;
         case TranslateAction.TransClipboardCopy:
            this.translatorPopup.translateClipboard(AutoPasteType.Clipboard, false, true);
            break;
      }
   }

   _onButtonPressEvent(actor, event) {
      let button = event.get_button();
      if (button == 2 ) {/* Middle Click */
         let action;
         if (event.has_control_modifier()) {
            action = this.settings.getValue("ctrl-middle-button-action");
         } else {
            action = this.settings.getValue("middle-button-action");
         }
         this._performTranslateAction(action);
         return;
      }
      super._onButtonPressEvent(actor, event);
   }

   on_applet_clicked() {
      this.openPopupMenu(this.settings.getValue("left-auto-paste"), this.settings.getValue("left-auto-play"));
   }

   openPopupMenu(autoPaste, play) {
      this.infomenuitem.actor.hide();
      this.translatorPopup.enableTranslateIfPossible();   // Re-shows the "DeepL API key needed" message if it applies
      if (this.languages.length == 0) {
         this.getLanguages();
      }
      if (!this.menu.isOpen && autoPaste != AutoPasteType.Disabled ) {
         this.translatorPopup.translateClipboard(autoPaste, play);
      }
      this.menu.toggle();
   }

   setInfoMessage(message) {
      if (message) {
         this.infomenuitem.setIconSymbolicName("emblem-important");
         this.infomenuitem.label.set_text(message);
         this.infomenuitem.actor.show();
      } else {
         this.infomenuitem.actor.hide();
      }
   }

   getLanguages() {
      // trans -list-all
      Util.spawnCommandLineAsyncIO( "trans -list-all", Lang.bind(this, this.readLanguages) );
   }

   // Read output from "trans -list-all", which is only available in newer versions of translate-shell
   readLanguages(stdout, stderr, exitCode) {
      if (exitCode===0) {
         let lines = stdout.split('\n');
         if (lines[0] == "-list-all") {
            // If the "trans -list-all" output starts with "-list-all" then we are dealing with a version of
            // translate shell that does not support the "-list-all" option, so lets just use a hard coded
            // list of languages! Also does not have a "auto" engine, so we'll use google in it's place.
            this.languages = hardcodedLanguages;
            if (this.engine == "auto") {
               this.engine = "google";
            }
         } else {
            let nameStart = lines[0].lastIndexOf(" ")+1;
            let englishNameStart = lines[0].substring(0,nameStart-1).trim().lastIndexOf(" ")+1;
            this.languages = [];
            for (let i=0 ; i < lines.length ; i++) {
               let code = lines[i].substring(0, englishNameStart).trim();
               let englishName = lines[i].substring(englishNameStart, nameStart).trim();
               let name = lines[i].substring(nameStart).trim();
               if (code.length>0 && englishName.length>0 && name.length>0) {
                  this.languages.push( {code: code, englishName: englishName, name: name} );
               }
            }
         }
         // Did we find the languages? If not, we need an error message
         if (this.languages.length == 0) {
            this.infomenuitem.label.set_text(_("Unable to query available languages from translate-shell"));
            this.infomenuitem.setIconSymbolicName("emblem-important");
            this.infomenuitem.actor.show();
         } else {
            let fromDefName = this.settings.getValue("default-from-language");
            let toDefName = this.settings.getValue("default-to-language");
            this.translatorPopup.setFromLanguage( this.getLanguage( fromDefName ), fromDefName );
            this.translatorPopup.setToLanguage(   this.getLanguage( toDefName ), toDefName );
            this.updateTooltip( fromDefName, toDefName );
         }
      } else if (exitCode===127){
         this.infomenuitem.label.set_text(_("Required \"trans\" command not found, please install translate-shell"));
         this.infomenuitem.setIconSymbolicName("emblem-important");
         this.infomenuitem.actor.show();
      } else {
         this.infomenuitem.label.set_text(_("Error, the \"trans\" command returned an exit code of ") + this.exitCode );
         this.infomenuitem.setIconSymbolicName("emblem-important");
         this.infomenuitem.actor.show();
      }
   }

   getLanguage(name) {
      if (name.length == 0)
         return null;
      for (let i=0 ; i<this.languages.length ; i++ ) {
         if (this.languages[i].englishName.toLowerCase().startsWith(name.toLowerCase()) ||
             this.languages[i].name.toLocaleLowerCase(this.languages[i].code).startsWith(name.toLocaleLowerCase(this.languages[i].code)))
          {
            return this.languages[i];
         }
      }
      return null;
   }

   getEngine() {
      let ret;
      let number = this.settings.getValue("translate-engine");
      switch (number) {
         case Engine.Apertium:
            ret = "apertium";
            break;
         case Engine.Aspell:
            ret = "aspell";
            break;
         case Engine.Auto:
            if (this.languages == hardcodedLanguages) {
               ret = "google";  // If we are using hardcodedLanguages then we think this is translate-shell 0.9.6.12 which does not support "auto"
            } else {
               ret = "auto";
            }
            break;
         case Engine.Bing:
            ret = "bing";
            break;
         case Engine.Google:
            ret = "google";
            break;
         case Engine.Hunspell:
            ret = "hunspell";
            break;
         case Engine.Spell:
            ret = "spell";
            break;
         case Engine.Yandex:
            ret = "yandex";
            break;
         case Engine.DeepL:
            ret = "deepl";   // Not a translate-shell engine, see TranslatorPopupItem._translate()
            break;
      }
      this.engine = ret;
   }

   // The translate-shell engine used for speech. DeepL can't speak, so let translate-shell choose one.
   speakEngine() {
      if (this.engine == "deepl")
         return (this.languages == hardcodedLanguages) ? "google" : "auto";
      return this.engine;
   }

   updateTooltip(fromLanguageTxt, toLanguageTxt) {
      if (fromLanguageTxt.length == 0) {
         fromLanguageTxt = _("Auto-detect");
      }
      if(majorVersion > 4 && fromLanguageTxt.length > 0 && toLanguageTxt.length > 0){
         this.set_applet_tooltip("<b>" + _("Translator") + "</b>" + "\n" + fromLanguageTxt + " \u{2B95} " + toLanguageTxt, true);
      } else {
         this.set_applet_tooltip(_("Translator"));
      }
   }
}

class TranslatorPopupItem extends PopupMenu.PopupMenuSection {

   constructor(applet) {
      super();
      this._applet = applet;

      this.vertBox     = new St.BoxLayout({ important: true, vertical: true, x_expand: true, style: 'padding-right:10px;padding-left:10px;'});
      // Each language selector and its text box form a "pair" (a vertical box). Both pairs sit in pairsBox,
      // either side by side (horizontal layout) or stacked (vertical layout). Switching layouts just toggles
      // pairsBox's "vertical" property (see _applyLayout()).
      this.pairsBox    = new St.BoxLayout({ important: true, vertical: false, style: 'border-width:2px;padding:2px;', x_align: Clutter.ActorAlign.FILL, x_expand: true});
      this.fromPair    = new St.BoxLayout({ vertical: true, x_expand: true });
      this.toPair      = new St.BoxLayout({ vertical: true, x_expand: true });
      this.fromLangRow = new St.BoxLayout({ vertical: false, x_expand: true });
      this.toLangRow   = new St.BoxLayout({ vertical: false, x_expand: true });
      // In the horizontal layout the language rows are moved out of the pairs into this row, with the swap button
      // between them, so the button can be centred over the gap between the two text boxes (see _applyLayout())
      this.langRowH    = new St.BoxLayout({ important: true, vertical: false, style: 'border-width:2px;padding:2px;', x_align: Clutter.ActorAlign.FILL, x_expand: true});
      this.actionBox   = new St.BoxLayout({ important: true, vertical: false, style: 'border-width:2px;padding:2px;', x_align: Clutter.ActorAlign.FILL, x_expand: true});
      this.fromPair.add_child(this.fromLangRow);
      this.toPair.add_child(this.toLangRow);
      this.pairsBox.add_child(this.fromPair);
      this.pairsBox.add_child(this.toPair);
      this.vertBox.add_child(this.langRowH);
      this.vertBox.add_child(this.pairsBox);
      this.vertBox.add_child(this.actionBox);

      // Setup the language selection box
      this.switchButton = new ControlButton("object-flip-horizontal-symbolic", _("Swap Languages"), () => {
         let from = this.fromLanguage;
         let fromTxt = this.fromSearchEntry.get_text();
         let to = this.toLanguage;
         let toTxt = this.toSearchEntry.get_text();
         if (this.fromLanguage) {
            this.toLanguage = from;
            this.toSearchEntry.set_text(fromTxt);
            this._applet.settings.setValue("default-to-language", fromTxt);
         }
         if (this.toLanguage) {
            this.fromLanguage = to;
            this.fromSearchEntry.set_text(toTxt);
            this._applet.settings.setValue("default-from-language", toTxt);
         }
         let fromText = this.fromTextBox.get_text();
         let toText = this.toTextBox.get_text();
         if (toText)
            this.fromTextBox.set_text(toText);
         if (fromText)
            this._setTranslation(fromText);
      });

      let monitor = this._applet.panel.monitor;
      let width = Math.min(monitor.width, this._applet.settings.getValue("popup-width"));
      let height = Math.min(monitor.height, this._applet.settings.getValue("popup-height"));
      this._applet.settings.setValue("popup-width", width);
      this._applet.settings.setValue("popup-height", height);
      this.fromSearchEntry = new St.Entry({ name: 'menu-search-entry', hint_text: _("{auto}"), width: 210*global.ui_scale, track_hover: true, can_focus: true, x_expand: true, x_align: Clutter.ActorAlign.START });
      this.fromSearchEntry.get_clutter_text().connect( 'key-press-event', Lang.bind(this, this._onKeyPressEvent) );
      this.fromSearchEntry.get_clutter_text().connect( 'key-release-event', (actor, event) => {this._onKeyReleaseEvent(actor, event, this.fromLanguage); } );
      this.toSearchEntry = new St.Entry({ name: 'menu-search-entry', width: 210*global.ui_scale, track_hover: true, can_focus: true, x_expand: true, x_align: Clutter.ActorAlign.END });
      this.toSearchEntry.get_clutter_text().connect( 'key-press-event', Lang.bind(this, this._onKeyPressEvent) );
      this.toSearchEntry.get_clutter_text().connect( 'key-release-event', (actor, event) => {this._onKeyReleaseEvent(actor, event, this.toLanguage); } );
      this._searchFromIcon = new St.Icon({ style_class: 'menu-search-entry-icon', icon_name: 'edit-find', icon_type: St.IconType.SYMBOLIC });
      this._searchToIcon = new St.Icon({ style_class: 'menu-search-entry-icon', icon_name: 'edit-find', icon_type: St.IconType.SYMBOLIC });
      this.fromSearchEntry.set_secondary_icon(this._searchFromIcon);
      this.toSearchEntry.set_secondary_icon(this._searchToIcon);
      // The swap button is placed by _applyLayout(): between the language rows (horizontal layout) or at the
      // end of the "from" language row (vertical layout)
      this.fromLangRow.add_child(this.fromSearchEntry);
      this.switchButton.getActor().set_y_align(Clutter.ActorAlign.CENTER);
      this.toLangRow.add_child(this.toSearchEntry);
      // "edited" marker and Revert button, only shown while the translation has been changed by hand
      this.originalTranslation = "";
      this.editedLabel = new St.Label({ text: "\u{270E} " + _("edited"), style_class: 'translator-edited-label', y_align: Clutter.ActorAlign.CENTER });
      this.revert = new ControlButton("edit-undo-symbolic", _("Revert to the original translation"), () => {
         this.toTextBox.set_text(this.originalTranslation);
         });
      this.toLangRow.add_child(this.editedLabel);
      this.toLangRow.add_child(this.revert.getActor());
      this.editedLabel.hide();
      this.revert.getActor().hide();

      // Setup the from/to text boxes
      // Each text box is wrapped in a St.ScrollView. The ScrollView gets the fixed size, the Entry
      // does NOT, so the Entry can grow taller than the view as text wraps, which makes the scrollbar appear.
      let boxWidth  = (width/2-45)*global.ui_scale;
      let boxHeight = (height-90)*global.ui_scale;
      this.fromTextBox = new St.Entry({x_expand: true, name: 'menu-search-entry', hint_text: _("{Text to translate}")});
      let text = this.fromTextBox.get_clutter_text();
      text.set_line_wrap(true);
      text.set_single_line_mode(false);
      text.set_max_length(2000);
      text.connect('text-changed', () => {this.enableTranslateIfPossible();});
      text.connect('activate', (actor, event) => {
         this._translate((translation) => this._setTranslation(translation));
         });
      this.fromScrollView = this._createScrollView(this.fromTextBox, boxWidth, boxHeight, 'margin-right:2px;');
      this.fromPair.add_child(this.fromScrollView);

      this.toTextBox = new St.Entry({x_expand: true, name: 'menu-search-entry', hint_text: _("{Translated text}")});
      text = this.toTextBox.get_clutter_text();
      text.set_line_wrap(true);
      text.set_single_line_mode(false);
      text.set_editable(true);   // The translation can be corrected by hand (see _updateEditedState())
      text.set_max_length(2000);
      text.connect('text-changed', () => {
         let state = (this.toTextBox.get_text().length != 0 );
         this.copy.setEnabled(state);
         this.playTo.setEnabled(state);
         this._updateEditedState();
         });
      this.toScrollView = this._createScrollView(this.toTextBox, boxWidth, boxHeight, 'margin-left:2px;');
      this.toPair.add_child(this.toScrollView);

      // Setup the action buttons
      this.config = new ControlButton("system-run", _("Configure"), () => {this._applet.menu.close(); this._applet.configureApplet()});
      this.help = new ControlButton("help-about", _("Help"), () => {
         this._applet.menu.close();
         Util.spawnCommandLineAsync("/usr/bin/xdg-open https://cinnamon-spices.linuxmint.com/applets/view/385");
         });
      this.playFrom = new ControlButton("audio-speakers-symbolic", _("Play"), () => {
         Util.spawnCommandLineAsyncIO("trans -no-translate -speak -e " + this._applet.speakEngine() + " " + (this.fromLanguage ? this.fromLanguage.code + ":" + this.fromLanguage.code : "") + " \"" + escapeQuotes(this.fromTextBox.get_text()) + "\"", Lang.bind(this, this.readSpeak));
         });
      this.playFrom.setEnabled(false);
      this.paste = new ControlButton("edit-paste-symbolic", _("Paste"), () => {
         let clipboard = St.Clipboard.get_default();
         clipboard.get_text(St.ClipboardType.CLIPBOARD, (cb, text) => {this.clipboardText(cb, text, true);} );
         });
      this.clear = new ControlButton("edit-clear", _("Clear"), () => {
         this.fromTextBox.set_text("");
         this._setTranslation("");
         });
      this.translate = new ControlButton("media-playback-start-symbolic", _("Translate"), () => {
         this._translate((translation) => this._setTranslation(translation));
         });
      this.translate.setEnabled(false);
      let toBtnBox = new St.BoxLayout({x_align: Clutter.ActorAlign.END, x_expand: true});
      this.copy = new ControlButton("edit-copy-symbolic", _("Copy"), () => {
         St.Clipboard.get_default().set_text(St.ClipboardType.CLIPBOARD, this.toTextBox.get_text());
         });
      this.copy.getActor().set_x_expand(true);
      this.copy.setEnabled(false);
      this.copy.getActor().set_x_align(Clutter.ActorAlign.END);
      this.playTo = new ControlButton("audio-speakers-symbolic", _("Play Translation"), () => {
         Util.spawnCommandLineAsyncIO("trans -no-translate -speak -e " + this._applet.speakEngine() + " " + this.toLanguage.code + ":" + this.toLanguage.code + " \"" + escapeQuotes(this.toTextBox.get_text()) + "\"", Lang.bind(this, this.readSpeak));
         });
      this.playTo.setEnabled(false);
      // Font size button, shows the current size. Scroll over it to change the size, click to reset it.
      // The icon is the first font icon found in the current icon theme
      let fontIcon = ["preferences-desktop-font-symbolic", "font-x-generic-symbolic", "zoom-in-symbolic"].find(
                        (name) => ICONTHEME.has_icon(name)) || "zoom-in-symbolic";
      let fontButtonBox = new St.BoxLayout({ vertical: false });
      fontButtonBox.add_child(new St.Icon({ icon_type: St.IconType.SYMBOLIC, icon_name: fontIcon, icon_size: ICON_SIZE,
                                            y_align: Clutter.ActorAlign.CENTER }));
      this.fontSizeLabel = new St.Label({ text: String(DEFAULT_FONT_SIZE), style: 'padding-left:3px;', y_align: Clutter.ActorAlign.CENTER });
      fontButtonBox.add_child(this.fontSizeLabel);
      this.fontButton = new St.Button({ style_class: 'menu-favorites-button', child: fontButtonBox,
                                        reactive: true, can_focus: true, track_hover: true });
      this.fontButton.connect('clicked', () => this._setFontSize(DEFAULT_FONT_SIZE));
      this.fontButton.connect('scroll-event', (actor, event) => this._onFontScroll(event));
      this.fontButtonTooltip = new Tooltips.Tooltip(this.fontButton, _("Font size: scroll to change, click to reset"));

      this.actionBox.add_child(this.config.getActor());
      this.actionBox.add_child(this.help.getActor());
      this.actionBox.add_child(this.paste.getActor());
      this.actionBox.add_child(this.clear.getActor());
      this.actionBox.add_child(this.playFrom.getActor());
      this.actionBox.add_child(this.translate.getActor());
      toBtnBox.add_child(this.copy.getActor());
      toBtnBox.add_child(this.playTo.getActor());
      toBtnBox.add_child(this.fontButton);
      this.actionBox.add_child(toBtnBox);

      this.addActor(this.vertBox, {expand: true});
      this._applet.settings.bind("text-layout", "textLayout", this._applyLayout.bind(this));
      this._applet.settings.bind("text-font-size", "textFontSize", this._applyFontSize.bind(this));
      this._applyLayout();
      this._applyFontSize();
      // Widths of the theme dependent widgets are only known once they are on stage, so redo the sizes on open
      this._applet._signalManager.connect(this._applet.menu, "open-state-changed", (menu, open) => {
         if (open) this._updateSearchWidths();
         }, this);
      this._applet._signalManager.connect(this._applet.settings, "changed::translate-engine", this._applet.getEngine, this._applet);
      // Connected after getEngine above so the engine is already updated when this runs
      this._applet._signalManager.connect(this._applet.settings, "changed::translate-engine", this.enableTranslateIfPossible, this);
      this._applet._signalManager.connect(this._applet.settings, "changed::deepl-api-key", this.enableTranslateIfPossible, this);
      this._applet._signalManager.connect(global, "scale-changed", this._onScaleChanged, this);
   }

   // Wrap a multi-line St.Entry in a vertically scrolling St.ScrollView.
   // Note: a St.ScrollView child must implement St.Scrollable. St.BoxLayout does, St.Bin does not
   // (which is why the Bin version never scrolled).
   _createScrollView(entry, width, height, style) {
      // The ScrollView takes the entry's theme look (name 'menu-search-entry') so the frame is drawn around
      // the whole ScrollView and the scrollbar ends up inside the box. The Entry itself is made frameless.
      let scrollView = new St.ScrollView({ name: 'menu-search-entry', width: width, height: height, style: style,
                                           x_fill: true, y_fill: true, reactive: true, track_hover: true,
                                           hscrollbar_policy: PolicyType.NEVER, vscrollbar_policy: PolicyType.AUTOMATIC });
      let text = entry.get_clutter_text();
      // A read-only box can still get key focus (so text can be selected/copied), but it should not show a text
      // cursor. St.Entry forces the cursor visible on focus, so instead make it zero width.
      // The base style is kept so _applyFontSize() can add the font size to it rather than replacing it
      entry._baseStyle = 'border: none; border-image: none; background-color: transparent; background-gradient-direction: none;' +
                         'box-shadow: none; padding: 0; margin: 0;' + (text.get_editable() ? '' : 'caret-size: 0px;');
      entry.set_style(entry._baseStyle);
      // Mirror the entry's focus state on the frame (the ScrollView) so the theme's focus highlight still shows
      text.connect('key-focus-in', () => scrollView.add_style_pseudo_class('focus'));
      text.connect('key-focus-out', () => scrollView.remove_style_pseudo_class('focus'));
      // St.Entry always centres its ClutterText vertically within whatever height it is allocated, and
      // there is no property to change that. So never let the entry be taller than its text: don't expand
      // it and pin it to the top of the box. The empty area below the text is just the ScrollView frame.
      entry.set_y_expand(false);
      entry.set_y_align(Clutter.ActorAlign.START);
      // Clicking anywhere in the box (e.g. the padding, or the empty area below the text) focuses the
      // entry, and a click below the text puts the cursor at the end, like a normal multi-line text box.
      scrollView.connect('button-press-event', (actor, event) => {
         if (global.stage.get_key_focus() != text)
            text.grab_key_focus();
         let [, y] = event.get_coords();
         let [, entryY] = entry.get_transformed_position();
         if (y > entryY + entry.get_height()) {
            // Move the selection bound too. Otherwise ClutterText sees a (zero width) selection between the old
            // cursor position and the end, and draws no cursor (and St.Entry stops blinking it).
            text.set_cursor_position(-1);
            text.set_selection_bound(-1);
         }
         return Clutter.EVENT_PROPAGATE;
      });
      // Ctrl+scroll changes the font size, a plain scroll still scrolls the text
      scrollView.connect('scroll-event', (actor, event) => {
         if (event.get_state() & Clutter.ModifierType.CONTROL_MASK)
            return this._onFontScroll(event);
         return Clutter.EVENT_PROPAGATE;
      });
      text.set_ellipsize(Pango.EllipsizeMode.NONE);
      text.set_line_wrap_mode(Pango.WrapMode.WORD_CHAR);  // also wrap long words with no spaces
      // St.ScrollView (and the St.BoxLayout inside it) size their content using the MINIMUM size of the
      // children, but St.Entry reports a one-line minimum height even when its text wraps onto many lines,
      // so the ScrollView never thinks it overflows. Letting the layout negotiate sizes is also unstable
      // (the entry can briefly get laid out as wide as the unwrapped text). So we give the entry an explicit
      // size: width = the ScrollView width minus room for the scrollbar, height = the wrapped text height.
      let pendingUpdate = 0;
      let updateEntrySize = () => {
         pendingUpdate = 0;
         if (!entry.get_stage())
            return GLib.SOURCE_REMOVE;
         let node = entry.get_theme_node();
         let [, sbWidth] = scrollView.vscroll.get_preferred_width(-1);
         let svNode = scrollView.get_theme_node();
         let svInner = scrollView.natural_width - svNode.get_horizontal_padding()
                       - svNode.get_border_width(St.Side.LEFT) - svNode.get_border_width(St.Side.RIGHT);
         let entryWidth = Math.floor(svInner - sbWidth);
         let textWidth = entryWidth - node.get_horizontal_padding()
                         - node.get_border_width(St.Side.LEFT) - node.get_border_width(St.Side.RIGHT);
         if (textWidth <= 0)
            return GLib.SOURCE_REMOVE;
         let [, textHeight] = text.get_preferred_height(textWidth);
         let entryHeight = Math.ceil(textHeight + node.get_vertical_padding()
                           + node.get_border_width(St.Side.TOP) + node.get_border_width(St.Side.BOTTOM));
         if (entry.natural_width != entryWidth || entry.natural_height != entryHeight)
            entry.set_size(entryWidth, entryHeight);
         return GLib.SOURCE_REMOVE;
      };
      // Deferred to idle so we never change sizes in the middle of a layout pass
      let queueUpdate = () => {
         if (!pendingUpdate)
            pendingUpdate = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, updateEntrySize);
      };
      scrollView._queueEntrySizeUpdate = queueUpdate;   // called after the popup is resized
      text.connect('text-changed', queueUpdate);
      entry.connect('style-changed', queueUpdate);        // first time on stage, and theme changes
      let box = new St.BoxLayout({ vertical: true, x_expand: true, y_expand: true });
      box.add_child(entry);
      scrollView.add_actor(box);
      // Keep the text cursor visible when typing/moving past the visible area
      let followCursor = () => {
         if (global.stage.get_key_focus() == text)
            this._scrollToCursor(scrollView, entry);
      };
      text.connect('cursor-changed', () => {
         GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            followCursor();
            return GLib.SOURCE_REMOVE;
         });
      });
      // When the text grows, the scroll range is only updated after the next layout, so follow the cursor again then
      scrollView.vscroll.adjustment.connect('changed', followCursor);
      return scrollView;
   }

   _scrollToCursor(scrollView, entry) {
      let text = entry.get_clutter_text();
      let [ok, x, y, lineHeight] = text.position_to_coords(text.get_cursor_position());
      if (!ok) return;
      let top = entry.y + text.y + y;
      let bottom = top + lineHeight;
      let adjustment = scrollView.vscroll.adjustment;
      if (top < adjustment.value)
         adjustment.set_value(top);
      else if (bottom > adjustment.value + adjustment.page_size)
         adjustment.set_value(bottom - adjustment.page_size);
   }

   onBoxResized(w,h) {
      w = Math.max(Math.trunc(w), 540);
      h = Math.max(Math.trunc(h), this._minPopupHeight());
      this._updateBoxSizes(w, h);
      this._applet.settings.setValue("popup-width", w);
      this._applet.settings.setValue("popup-height", h);
   }

   _isVertical() {
      return this._applet.settings.getValue("text-layout") == "vertical";
   }

   // The vertical layout has two text boxes stacked, so it needs more height to be usable
   _minPopupHeight() {
      return this._isVertical() ? 240 : 160;
   }

   // Size the text boxes (and language entries) for a popup of the given (unscaled) width/height
   _updateBoxSizes(width, height) {
      let scale = global.ui_scale;
      let boxWidth, boxHeight;
      if (this._isVertical()) {
         // Full popup width, the height (less the extra language row) is shared by the two boxes
         boxWidth  = (width-86)*scale;
         boxHeight = Math.max((height-126)/2, 30)*scale;
      } else {
         boxWidth  = (width/2-45)*scale;
         boxHeight = (height-90)*scale;
      }
      this._columnWidth = boxWidth;
      for (let scrollView of [this.fromScrollView, this.toScrollView]) {
         scrollView.set_width(boxWidth);
         scrollView.set_height(boxHeight);
         scrollView._queueEntrySizeUpdate();
      }
      this._updateSearchWidths();
   }

   // The language entries are normally 210px wide, but they must leave room for the swap button and the
   // "edited" marker + Revert button in the narrower horizontal layout. Also centres the swap button there.
   _updateSearchWidths() {
      if (this._columnWidth === undefined)
         return;
      let scale = global.ui_scale;
      let natWidth = (actor, fallback) => {
         if (!actor.get_stage())
            return fallback*scale;  // Theme widths are not known until the actor is on stage
         return actor.get_preferred_width(-1)[1];
      };
      let swapWidth = natWidth(this.switchButton.getActor(), 32);
      let rowWidth, fromReserve;
      if (this._isVertical()) {
         rowWidth = this._columnWidth;
         fromReserve = swapWidth + 4*scale;
         this.fromLangRow.set_width(-1);
         this.toLangRow.set_width(-1);
      } else {
         // Each language row is as wide as its text box plus the 2px margin, less half the swap button,
         // which puts the centre of the swap button over the centre of the gap between the text boxes
         rowWidth = Math.floor(this._columnWidth + 2*scale - swapWidth/2);
         fromReserve = 0;
         this.fromLangRow.set_width(rowWidth);
         this.toLangRow.set_width(rowWidth);
      }
      let toReserve = 0;
      if (this.editedLabel.visible)
         toReserve = natWidth(this.editedLabel, 60) + natWidth(this.revert.getActor(), 32) + 4*scale;
      let fit = (reserve) => Math.floor(Math.max(120*scale, Math.min(210*scale, rowWidth - reserve)));
      this.fromSearchEntry.set_width(fit(fromReserve));
      this.toSearchEntry.set_width(fit(toReserve));
   }

   // Called at startup and when the "text-layout" setting changes
   _applyLayout() {
      let vertical = this._isVertical();
      this.pairsBox.vertical = vertical;
      let swap = this.switchButton.getActor();
      let move = (actor, parent, index) => {
         let oldParent = actor.get_parent();
         if (oldParent == parent)
            return;
         if (oldParent)
            oldParent.remove_child(actor);
         parent.insert_child_at_index(actor, index);
      };
      if (vertical) {
         // Each language row goes back to the top of its pair, the swap button at the end of the "from" row
         move(this.fromLangRow, this.fromPair, 0);
         move(this.toLangRow, this.toPair, 0);
         move(swap, this.fromLangRow, -1);
         this.fromLangRow.set_style('padding-bottom:4px;');
         this.toLangRow.set_style('padding-bottom:4px;');
         this.langRowH.hide();
      } else {
         move(this.fromLangRow, this.langRowH, 0);
         move(swap, this.langRowH, 1);
         move(this.toLangRow, this.langRowH, 2);
         this.fromLangRow.set_style('');
         this.toLangRow.set_style('');
         this.langRowH.show();
      }
      if (vertical) {
         // The "to" language entry sits on the left with the edited marker right after it
         this.toSearchEntry.set_x_expand(false);
         this.toSearchEntry.set_x_align(Clutter.ActorAlign.START);
         this.fromScrollView.set_style('margin-bottom:4px;');
         this.toScrollView.set_style('');
      } else {
         this.toSearchEntry.set_x_expand(true);
         this.toSearchEntry.set_x_align(Clutter.ActorAlign.END);
         this.fromScrollView.set_style('margin-right:2px;');
         this.toScrollView.set_style('margin-left:2px;');
      }
      this.switchButton.setIcon(vertical ? "object-flip-vertical-symbolic" : "object-flip-horizontal-symbolic");
      let monitor = this._applet.panel.monitor;
      let width  = Math.min(monitor.width, this._applet.settings.getValue("popup-width"));
      let height = Math.min(monitor.height, Math.max(this._applet.settings.getValue("popup-height"), this._minPopupHeight()));
      this._updateBoxSizes(width, height);
   }

   // Called at startup and when the "text-font-size" setting changes (i.e. from the settings dialog)
   _applyFontSize() {
      let size = this._clampFontSize(this._applet.settings.getValue("text-font-size"));
      for (let entry of [this.fromTextBox, this.toTextBox]) {
         entry.set_style(entry._baseStyle + 'font-size: ' + size + 'pt;');  // triggers 'style-changed' which resizes the entry
      }
      this.fontSizeLabel.set_text(size.toLocaleString());
   }

   _clampFontSize(size) {
      size = Math.round(Number(size));
      if (isNaN(size))
         return DEFAULT_FONT_SIZE;
      return Math.max(MIN_FONT_SIZE, Math.min(MAX_FONT_SIZE, size));
   }

   // Every way of changing the font size ends up here, so the setting, button and text boxes stay in sync
   _setFontSize(size) {
      size = this._clampFontSize(size);
      if (size != this._applet.settings.getValue("text-font-size"))
         this._applet.settings.setValue("text-font-size", size);
      this._applyFontSize();
   }

   // Scroll handler for the font size button and Ctrl+scroll over the text boxes
   _onFontScroll(event) {
      // Mice can generate both a discrete and an emulated smooth event for the same wheel click
      if (event.is_pointer_emulated && event.is_pointer_emulated())
         return Clutter.EVENT_STOP;
      let step = 0;
      let direction = event.get_scroll_direction();
      if (direction == Clutter.ScrollDirection.UP) {
         step = 1;
      } else if (direction == Clutter.ScrollDirection.DOWN) {
         step = -1;
      } else if (direction == Clutter.ScrollDirection.SMOOTH) {
         // Touchpads send many small deltas, so add them up and change the size by one per whole unit
         let [, dy] = event.get_scroll_delta();
         this._fontScrollAccum = (this._fontScrollAccum || 0) - dy;
         if (Math.abs(this._fontScrollAccum) >= 1) {
            step = Math.trunc(this._fontScrollAccum);
            this._fontScrollAccum -= step;
         }
      }
      if (step != 0)
         this._setFontSize(this._applet.settings.getValue("text-font-size") + step);
      return Clutter.EVENT_STOP;
   }

   // Set the translation box text as a new (unedited) translation
   _setTranslation(text) {
      this.originalTranslation = text;
      this.toTextBox.set_text(text);
      this._updateEditedState();  // text-changed is not emitted if the text did not change
   }

   // Show the "edited" marker and Revert button when the translation differs from what translate-shell returned
   _updateEditedState() {
      let edited = this.originalTranslation.length > 0 && this.toTextBox.get_text() != this.originalTranslation;
      if (edited === this._edited)
         return;
      this._edited = edited;
      if (edited) {
         this.editedLabel.show();
         this.revert.getActor().show();
         this.toTextBox.add_style_class_name('translator-edited');
      } else {
         this.editedLabel.hide();
         this.revert.getActor().hide();
         this.toTextBox.remove_style_class_name('translator-edited');
      }
      this._updateSearchWidths();
   }

   _onScaleChanged() {
      let monitor = this._applet.panel.monitor;
      let width = Math.min(monitor.width, this._applet.settings.getValue("popup-width"));
      let height = Math.min(monitor.height, this._applet.settings.getValue("popup-height"));
      this._applet.settings.setValue("popup-width", width);
      this._applet.settings.setValue("popup-height", height);

      this._updateBoxSizes(width, Math.max(height, this._minPopupHeight()));

      this.switchButton.updateDisabledIcon();
      this.config.updateDisabledIcon();
      this.help.updateDisabledIcon();
      this.playFrom.updateDisabledIcon();
      this.paste.updateDisabledIcon();
      this.clear.updateDisabledIcon();
      this.translate.updateDisabledIcon();
      this.copy.updateDisabledIcon();
      this.playTo.updateDisabledIcon();
      this.revert.updateDisabledIcon();
   }

   // Handles key press events for the from/to language search entry widgets
   _onKeyPressEvent(actor, event) {
      let key = event.get_key_symbol();
      if (key == Clutter.KEY_BackSpace) {
         // If the auto-filled part of the name is selected (a selection that runs to the end of the text),
         // handle the Backspace here: drop the selection plus one typed character, then let the key release
         // handler auto-fill again. Doing it all here (and stopping the event) means the result does not
         // depend on when ClutterText processes the key or how many key-release events we get.
         let txt = actor.get_text();
         let pos = actor.get_cursor_position();
         let bound = actor.get_selection_bound();
         if (pos == -1) pos = txt.length;
         if (bound == -1) bound = txt.length;
         if (pos != bound && Math.max(pos, bound) == txt.length) {
            let start = Math.min(pos, bound);
            actor.set_text(txt.substring(0, Math.max(start-1, 0)));
            actor.set_cursor_position(-1);
            actor.set_selection_bound(-1);
            return Clutter.EVENT_STOP;
         }
      }
      if (key == Clutter.KEY_Up || key == Clutter.KEY_Down) {
         return Clutter.EVENT_STOP;
      }
   }

   // Handles key release events for the from/to language search entry widgets
   _onKeyReleaseEvent(actor, event, curLanguage) {
      let cursorPos = actor.get_cursor_position();
      let txt = actor.get_text();
      if (cursorPos == -1) {
         cursorPos = txt.length;
      }
      let key = event.get_key_symbol();
      // Keys that don't change the text must not re-run the match (i.e. Home would otherwise match
      // the empty string before the cursor and switch to auto-detect / no language)
      if (NON_EDIT_KEYS.includes(key)) {
         return;
      }
      if (key == Clutter.KEY_BackSpace && cursorPos == 0) {
         actor.set_text("");
         txt = "";
      }
      let txtSubstring = txt.substring(0, cursorPos);
      let language = this._applet.getLanguage(txtSubstring);
      let useEnglish = language ? language.englishName.toLowerCase().startsWith(txtSubstring.toLowerCase()) : true;
      if (language && key == Clutter.KEY_Up || key == Clutter.KEY_Down) {
         let idx = this._applet.languages.indexOf(language);
         if (key == Clutter.KEY_Up && idx > 0) {
            language = this._applet.languages[idx-1];
         } else if (key == Clutter.KEY_Down && idx < this._applet.languages.length-1) {
            language = this._applet.languages[idx+1];
         }
         if (useEnglish) {
            txtSubstring = language.englishName;
         } else {
            txtSubstring = language.name;
         }
         cursorPos = txtSubstring.length;
      }
      if (language != curLanguage) {
         curLanguage = language;
         // Set the text box to "" since the associated language has been changed.
         if (actor == this.fromSearchEntry.get_clutter_text()) {
            this.fromLanguage = language;
            this.fromTextBox.set_text(""); // Clear the text box since the language has changed!
            if (language) {
               this._applet.settings.setValue("default-from-language", useEnglish ? language.englishName : language.name);
            } else if (txt.length == 0) {
               this._applet.settings.setValue("default-from-language", "");  // Empty = auto-detect
            }
         } else {
            this.toLanguage = language;
            this._setTranslation(""); // Clear the text box since the language has changed!
            if (language) {
               this._applet.settings.setValue("default-to-language", useEnglish ? language.englishName : language.name);
            }
         }
      }
      this.enableTranslateIfPossible();
      if (curLanguage) {
         if (useEnglish) {
            actor.set_text(curLanguage.englishName);
         } else {
            actor.set_text(curLanguage.name);
         }
         actor.set_cursor_position(cursorPos);
      }
      this._applet.updateTooltip(this.fromSearchEntry.get_text(), this.toSearchEntry.get_text());
   }

   // Translate the source text box with the selected engine. onDone(translation) is only called on success,
   // errors are shown in the popup's info line.
   _translate(onDone) {
      let text = this.fromTextBox.get_text();
      if (text.length == 0 || !this.toLanguage)
         return;
      this._applet.setInfoMessage(null);
      if (this._applet.engine == "deepl") {
         let apiKey = this._applet.settings.getValue("deepl-api-key").trim();
         if (apiKey.length == 0) {
            this._updateDeepLKeyMessage();
            return;
         }
         deeplTranslate(apiKey, text, this._fromCode(), this.toLanguage.code, (translation, detected, error) => {
            if (this._applet._removed)
               return;
            if (translation === null)
               this._applet.setInfoMessage(error);
            else
               onDone(translation);
         });
      } else {
         Util.spawnCommandLineAsyncIO( "trans -no-bidi -b -e " + this._applet.engine + " " + this._fromCode() + ":" + this.toLanguage.code + " \"" + escapeQuotes(text) + "\"",
            (stdout, stderr, exitCode) => {
               if (exitCode === 0)
                  onDone(stdout.trim());
            });
      }
   }

   readSpeak(stdout, stderr, exitCode) {
      if (exitCode===0 && stderr.length > 0) {
         this._applet.setInfoMessage(stderr.trim());
      }
      return exitCode;
   }

   playTranslation(translation) {
      this._setTranslation(translation);
      Util.spawnCommandLineAsync("trans -b -p -e " + this._applet.speakEngine() + " " + this.toLanguage.code + ":" + this.toLanguage.code + " \"" + escapeQuotes(translation) + "\"");
   }

   copyTranslation(translation) {
      this._setTranslation(translation);
      St.Clipboard.get_default().set_text(St.ClipboardType.CLIPBOARD, translation);
   }

   translateClipboard(autoPaste, play, copy=false) {
      let clipboard = St.Clipboard.get_default();
      if (autoPaste != AutoPasteType.Selection) {
         clipboard.get_text(St.ClipboardType.CLIPBOARD, (cb, text) => {this.clipboardText(cb, text, true, play, copy);} );
      } else {
         clipboard.get_text(St.ClipboardType.PRIMARY, (cb, text) => {this.clipboardText(cb, text, true, play, copy);} );
      }
   }

   // Callback that gets the clipboard text then performs some action with that text.
   clipboardText(cb, text, translate, play=false, copy=false) {
      this.fromTextBox.set_text(text.trim());
      if (translate) {
         if (play) {
            this._translate((translation) => this.playTranslation(translation));
         } else if (copy) {
            this._translate((translation) => this.copyTranslation(translation));
         } else {
            this._translate((translation) => this._setTranslation(translation));
         }
      } else {
         this._setTranslation("");
      }
   }

   setFromLanguage(lang, name) {
      this.fromLanguage = lang;
      this.fromSearchEntry.set_text(lang ? name : "");  // Empty shows the "{auto}" hint
      this.enableTranslateIfPossible();
   }

   setToLanguage(lang, name) {
      this.toLanguage = lang;
      this.toSearchEntry.set_text(name);
      this.enableTranslateIfPossible();
   }

   enableTranslateIfPossible() {
      // An empty "from" language entry means translate-shell will auto-detect the source language. But if
      // text was entered that doesn't match any language, don't allow translating.
      let fromOk = this.fromLanguage || this.fromSearchEntry.get_text().length == 0;
      let keyOk = this._updateDeepLKeyMessage();
      let state = (this.fromTextBox.get_text().length != 0 && fromOk && this.toLanguage && keyOk) ? true : false;
      this.playFrom.setEnabled(state);
      this.translate.setEnabled(state);
      // Can't swap when the "from" language is auto-detect, since the "to" language can't be auto
      this.switchButton.setEnabled(this.fromLanguage ? true : false);
   }

   // When DeepL is selected without an API key, show a message (and return false so Translate is disabled).
   // Once that no longer applies, remove the message, but only if it is still the one being shown.
   _updateDeepLKeyMessage() {
      const message = _("DeepL needs an API key, please enter it in the Panel Translator settings");
      let missing = this._applet.settings.getValue("translate-engine") == Engine.DeepL &&
                    this._applet.settings.getValue("deepl-api-key").trim().length == 0;
      let info = this._applet.infomenuitem;
      if (!info)
         return !missing;   // Still in the applet constructor, the message line doesn't exist yet
      let showing = info.actor.visible && info.label.get_text() == message;
      if (missing && !showing)
         this._applet.setInfoMessage(message);
      else if (!missing && showing)
         this._applet.setInfoMessage(null);
      return !missing;
   }

   // The translate-shell source language code, "" means auto-detect
   _fromCode() {
      return this.fromLanguage ? this.fromLanguage.code : "";
   }
}

/* This class was borrowed from sound@cinnamon.org */
class ControlButton {
    constructor(icon, tooltip, callback) {
        this.actor = new St.Bin();
        this.button = new St.Button({style_class: 'menu-favorites-button' /*'panel-translator-button' 'menu-favorites-button' 'keyboard-key'*/});
        this.button.connect('clicked', callback);
        this.icon_name = icon;
        this.icon = new St.Icon({ icon_type: St.IconType.SYMBOLIC, icon_name: icon, icon_size: ICON_SIZE });
        this.updateDisabledIcon();
        this.button.set_child(this.icon);
        this.actor.add_actor(this.button);
        this.tooltip = new Tooltips.Tooltip(this.button, tooltip);
    }

    updateDisabledIcon() {
        let themeIcon = ICONTHEME.lookup_icon(this.icon_name, ICON_SIZE*global.ui_scale, 0);
        if (themeIcon) {
           let pixBuf = null;
           try {
              pixBuf = GdkPixbuf.Pixbuf.new_from_file_at_size(themeIcon.get_filename(), ICON_SIZE*global.ui_scale, ICON_SIZE*global.ui_scale);
           } catch(e) {
              // The icon may not be a real file (e.g. a GTK built-in resource), so just use the default!
           }
           if (pixBuf) {
              let image = new Clutter.Image();
              pixBuf.saturate_and_pixelate(pixBuf, 1, true);
              try {
                 image.set_data(pixBuf.get_pixels(), pixBuf.get_has_alpha() ? Cogl.PixelFormat.RGBA_8888 : Cogl.PixelFormat.RGBA_888,
                    ICON_SIZE*global.ui_scale, ICON_SIZE*global.ui_scale, pixBuf.get_rowstride() );
                 this.disabledIcon = new Clutter.Actor({width: ICON_SIZE*global.ui_scale, height: ICON_SIZE*global.ui_scale, content: image});
                 if (this.enabledStatus === false) {
                    // Since the disabledIcon has changed, we might need to reflect that change in the actual button
                    this.setEnabled(false);
                 }
              } catch(e) {
                 // Can't set the image data, so just use the default!
              }
           }
        }
    }

    getActor() {
        return this.actor;
    }

    // Change the icon (also rebuilds the greyed out icon used when disabled)
    setIcon(icon) {
        if (icon == this.icon_name)
            return;
        this.icon_name = icon;
        this.icon.icon_name = icon;
        this.disabledIcon = undefined;
        this.updateDisabledIcon();
        this.setEnabled(this.enabledStatus !== false);
    }

    setData(icon, tooltip) {
        this.icon.icon_name = icon;
        this.tooltip.set_text(tooltip);
    }

    setActive(status) {
        this.button.change_style_pseudo_class("active", status);
    }

    setEnabled(status) {
        this.enabledStatus = status;
        this.button.change_style_pseudo_class("insensitive", !status);
        this.button.can_focus = status;
        this.button.reactive = status;
        if (status || this.disabledIcon==undefined) {
           this.button.set_child(this.icon);
        } else {
           this.button.set_child(this.disabledIcon);
        }
    }
}

// Called by cinnamon when starting this applet
function main(metadata, orientation, panelHeight, instanceId) {
  return new PanelTranslatorApp(orientation, panelHeight, instanceId);
}