/*
 * Clinnamon — release notes, newest first. In English in every language.
 * Plain JSON between the brackets: tools/package.py also makes CHANGELOG.md from it.
 */

const NOTES = [
    {
        "version": "1.9.4", "date": "2026-12-27", "title": "A window that keeps its size",
        "changes": [
            ["Fixed", "Opening About or the release notes no longer resizes the window: long texts scroll."],
            ["Changed", "About and the first-launch presentation are now a single page."],
            ["Improved", "Click the name or the version number again to go back to where you were."]
        ]
    },
    {
        "version": "1.9.3", "date": "2026-12-27", "title": "The pace, explained",
        "changes": [
            ["New", "Point at the small vertical mark of a usage bar: a card compares the time elapsed with what you have used, and tells where the current pace leads."]
        ]
    },
    {
        "version": "1.9.2", "date": "2026-12-27", "title": "Smoother, ready for Cinnamon 6.8",
        "changes": [
            ["Improved", "Files are read and written in the background: opening a long history no longer holds up the desktop."],
            ["Improved", "The list of conversations opens at once and fills in; a message waits for its attachments."],
            ["Changed", "Prepared for Cinnamon 6.8, which changes the way applets load their files."]
        ]
    },
    {
        "version": "1.9.1", "date": "2026-12-27", "title": "Arabic and starter prompts",
        "changes": [
            ["New", "Arabic, with the whole window laid out from right to left."],
            ["Improved", "Short answer, Translator and Expert are provided on a first installation. Your own prompts are not changed."],
            ["Improved", "The list of prompts reminds you that you can edit them and add your own."]
        ]
    },
    {
        "version": "1.9.0", "date": "2026-12-27", "title": "Release notes",
        "changes": [
            ["New", "Release notes: click the version number, under the name, to see what changed."]
        ]
    },
    {
        "version": "1.8.1", "date": "2026-12-27", "title": "About",
        "changes": [
            ["New", "About screen: version, author, licence, source code and problem reports. Click the name, or open the About page of the settings."],
            ["Improved", "The presentation says where to click to open the window."]
        ]
    },
    {
        "version": "1.7.0", "date": "2026-12-27", "title": "Twelve languages",
        "changes": [
            ["New", "German, Spanish, Italian, Dutch, Polish, Brazilian Portuguese, Russian, Turkish, Japanese and Simplified Chinese join English and French."],
            ["New", "Language setting, independent of the system. It applies at once and keeps your conversations."]
        ]
    },
    {
        "version": "1.6.6", "date": "2026-12-27", "title": "A clearer chat bar",
        "changes": [
            ["New", "The model behind “Default” is named."],
            ["Improved", "Folder, permissions, model and prompt are grouped on the left of the chat."],
            ["Improved", "Permissions have a colour: yellow for read-only, orange for editing files, red for full access."],
            ["Improved", "Sessions running in a terminal have their own icon."],
            ["Changed", "The applet no longer offers to install Claude Code: it must already be on the computer."]
        ]
    },
    {
        "version": "1.6.0", "date": "2026-12-27", "title": "Signals, your way",
        "changes": [
            ["New", "Choose how activity is signalled: colours, system notifications, both or nothing, with a colour of your own for each state."],
            ["New", "In the applet's chats, the panel turns orange when a reply ends with a question, and red when it fails."],
            ["Improved", "Usage and Chat have the same size."],
            ["Fixed", "In long conversations, the buttons above the messages could stop responding."]
        ]
    },
    {
        "version": "1.5.0", "date": "2026-12-27", "title": "Straight to the right terminal",
        "changes": [
            ["New", "Sessions that need you are listed at the top of the window. Click one to bring its terminal to the front."]
        ]
    },
    {
        "version": "1.4.0", "date": "2026-12-27", "title": "A panel that moves",
        "changes": [
            ["New", "A soft light crosses the panel button while Claude works, and the button pulses when Claude waits for your answer."],
            ["Fixed", "Closing a chat during a reply no longer causes an error."]
        ]
    },
    {
        "version": "1.3.0", "date": "2026-12-26", "title": "Activity at a glance",
        "changes": [
            ["New", "The panel button changes colour when Claude Code is working, waiting for you or done, terminals included."],
            ["New", "Select text in the chat with the mouse and paste it with a middle click."],
            ["Improved", "Prompts, conversations and folders have clear titles."]
        ]
    },
    {
        "version": "1.2.0", "date": "2026-12-26", "title": "System prompts",
        "changes": [
            ["New", "Write named instructions, apply them to any conversation, and choose a default one."]
        ]
    },
    {
        "version": "1.1.0", "date": "2026-12-26", "title": "Countdown and sign-in",
        "changes": [
            ["New", "Optional countdown to the next reset, in the panel."],
            ["Improved", "The usage is updated as soon as Claude Code renews its sign-in."],
            ["Fixed", "Very long messages could appear blank."]
        ]
    },
    {
        "version": "1.0.0", "date": "2026-12-22", "title": "First version",
        "changes": [
            ["New", "Session, weekly and per-model limits of your Claude plan in the Cinnamon panel."],
            ["New", "Claude Code chat with history, attachments, choice of model, detached windows and twelve themes."]
        ]
    }
];

var exports_ = { NOTES };
