# Changelog

## 1.4.0

* Added DeepL as a translation engine option. DeepL requires your own API key (DeepL offers a free API plan) which can be entered in the configuration dialog. Text-to-Speech still uses translate-shell when DeepL is selected
* The Translate button is disabled and a message is shown when DeepL is selected but no API key has been entered. DeepL errors (rejected key, character allowance used up, unsupported language, etc.) are shown at the bottom of the popup
* Added a font size option for the text boxes. The size can also be changed by scrolling over the new font size button in the popup or using Ctrl+scroll over either text box, and clicking the font size button resets it to the default
* Added a text box layout option to stack the text boxes vertically (one above the other) rather than side by side
* The translated text can now be edited. An "edited" marker and a Revert button appear next to the target language when the translation has been changed by hand, and the Copy and Play buttons use the edited text

## 1.3.0

* Use scrollbars when the text is too large for the text area
* Allow the text areas to hold up to 2000 characters (was 200)
* Auto-detect the input language when no language was entered
* Fix some issues with handling input to the from/to language entries fields

## 1.2.1

* Fix for a 1.2.0 regression when running under older Cinnamon releases where the PopupResizeHandler class does not exist. The popup window can only be resized in versions of Cinnamon where that class exists (5.8+), but the Applet will now work with or without that class.

## 1.2.0

* Fixed the output for right-to-left language output by using the -no-bidi translation-shell parameter when translating text
* Removed the Hotkey1/2 options and replaced them with 8 unique hotkey options on a new Hotkeys configuration dialog page. This makes the hotkey support more versatile and allows the Cinnamon Keyboard->Shortcuts setting page to properly show Panel Translator Hotkeys in it's user interface
* Added support for allowing the popup dialog window to be resized
* Save and restore popup window size on window resize events and applet startup
* Fix handling of display scaling factors

## 1.1.0

* Added two hotkey options that can perform any of the 8 translation options
* Fixed the swap-languages button so that it will save the new to/from languages to the configuration

## 1.0.2

* Pixelate disabled buttons so it more clear that they can't be clicked
* Added this CHANGELOG.md file

## 1.0.1

* Show any text-to-speech errors by placing the stderr text at the bottom of the GUI
