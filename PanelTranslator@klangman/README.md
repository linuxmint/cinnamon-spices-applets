# Panel Translator
A translator applet for the Cinnamon desktop environment

Uses [Google](https://translate.google.com/), [Bing](https://www.bing.com/translator) and others (via [translate-shell](https://github.com/soimort/translate-shell)) to translate text into more then 150 languages (depending on the version of translate-shell you install). [DeepL](https://www.deepl.com/) can also be used if you have a DeepL API key.

## Features

1. Type text into a popup dialog from the Cinnamon panel and translate to the language of your choice
2. Optional automatically translate and playback (Text-to-Speech) from the current selection or clipboard
3. Middle mouse button can be configured to perform 8 different translation actions
4. Ctrl + Middle mouse button can be configured to perform 8 different translation actions
5. Hotkeys that can be configured to perform 8 different translation actions
6. Smart language selection entry fields automatically finds language matches as you type, or use the up/down arrow keys to cycle through available languages
7. Optional DeepL translation engine (requires a DeepL API key, see below)
8. Adjustable text box font size, using the configuration dialog, the font size button in the popup (scroll to change, click to reset) or Ctrl+scroll over either text box
9. Side by side or vertically stacked text box layout
10. The translated text can be edited before copying it, an "edited" marker and a Revert button appear when the translation has been changed

The translation action options include translating the current selection or the clipboard contents and then showing the panel popup, playing the translation or placing the translated text into the clipboard.

## Current Limitations

1. The text boxes are limited to 2000 characters, but It seems like translation-shell can not perform "Text-to-Speech" when the text is more than than 200 characters. In such cases you may see an error message in the GUI, but reducing the size of the input text should allow the Text-to-Speech to work.
2. In my testing, only the Goggle translate engine works consistently (but Bing worked most of the time), and it's the only one that would perform Text-to-Speech for me. I allow other engines to be selected in case some future versions of translate-shell (or different OS setups) works better then what I have seen.
3. DeepL does not support Text-to-Speech, so when DeepL is selected the Play buttons still use translate-shell. DeepL also supports fewer languages than Google, if you select a language DeepL does not support you will see an error message at the bottom of the popup.

## Requirements

The [translate-shell](https://github.com/soimort/translate-shell) package must be installed for this applet to operate correctly.

```
sudo apt-get install translate-shell
```

It's best to install translate-shell 0.9.7.1 for more supported languages and other improvements, but the Mint 21.2 repositories only have version 0.9.6.12 currently. You might want to visit the translate-shell website below to learn how to install the most up to date version, but this is optional.

https://www.soimort.org/translate-shell/#installation

To enable Text-to-Speech one of these media players must be installed: mplayer, mpv, mpg123, or eSpeak. I tested with mplayer mostly.

```
sudo apt-get install mplayer
```

## Using DeepL (optional)

DeepL is not part of translate-shell, the applet talks to the DeepL API directly, so you need your own DeepL API key:

1. Sign up for a DeepL API plan at https://www.deepl.com/pro-api (DeepL offers a free API plan, free plan keys end in ":fx")
2. Open the Panel Translator configuration dialog, set the translation engine to "DeepL" and paste your key into the "DeepL API key" field

Note that the key is stored as plain text in the applet's settings file. translate-shell is still required for Text-to-Speech and the list of languages.

## Installation
1. Right click on the cinnamon panel that you wish to add PanelTranslator to and then click "Applets"
2. Click on the "Download" tab and select "Panel Translator" and then click the install button on the right
3. Click on the "Manage Tab"
4. Select the "Panel Translator" entry and then click the "+" button at the bottom of the Applet window
5. Right click on the cinnamon panel and use "Panel edit mode" to enable moving the applet within the panel
6. Click "Panel edit mode" again to disable edit mode once you have placed the applet icon where you like

## Feedback
You can leave a comment here on cinnamon-spices.linuxmint.com or you can create an issue on my development GitHub repository:

https://github.com/klangman/PanelTranslator

This is where I develop new features or test out any new ideas I have before pushing to cinnamon-spices.
Please, if you find any issues, feel free to create an issue on Github. Thanks!

If you use use this applet please let me know by liking it here and on my Github repository, that way I will be
encouraged to continue working on the project.
