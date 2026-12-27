<img src="https://github.com/linuxmint/cinnamon-spices-applets/raw/master/clinnamon%40fran/files/clinnamon@fran/icon.png" width="112" alt="Clinnamon icon: two concentric usage rings">

# Clinnamon

**English** · [Français](https://github.com/linuxmint/cinnamon-spices-applets/blob/master/clinnamon%40fran/README.fr.md)

**Chat, Claude Code sessions and plan usage: all in one applet.**

See when Claude Code needs you, chat with it, and keep an eye on your Claude plan, right from your Cinnamon panel.

An applet for the Cinnamon desktop (Linux Mint), in thirteen languages. It uses the sign-in of the Claude Code already on your computer: no key to copy, no password to type.

*An independent project, not affiliated with or endorsed by Anthropic. “Claude” and “Claude Code” are Anthropic's trademarks.*

![Clinnamon open on its two tabs: Usage, with the session and weekly limits, and Chat, with a reply about a script](https://github.com/linuxmint/cinnamon-spices-applets/raw/master/clinnamon%40fran/screenshot.png?v=1.9.1-graphite)

**Three things you will not want to give up:**

1. 🔔 [**Know when a Claude Code needs you**](#-know-when-a-claude-code-needs-you), even in a terminal hidden behind ten windows.
2. 🎯 [**System prompts in one click**](#-system-prompts-in-one-click): a short answer, a translator, an expert who spots your blind spots, and all those you add.
3. 🪟 [**Windows that detach**](#-windows-that-detach): several Claude chats side by side on your desktop.

The panel itself shows two rings and two percentages: your 5-hour session (outer ring) and your week (inner ring). Click them to open the window.

## 🔔 Know when a Claude Code needs you

You start a task in a terminal, switch to something else, and find out ten minutes later that Claude had been waiting for a “yes” since minute two. Not any more: **the panel changes colour**.

![The applet in the panel: at rest, blue while Claude works, pulsing orange when it waits for an answer, green when it has finished, red when a reply failed](https://github.com/linuxmint/cinnamon-spices-applets/raw/master/clinnamon%40fran/screenshot-activity.gif?v=1.9.1-graphite)

- **Every Claude Code session on the computer** is covered, in terminals and editors, as well as the applet's own chats.
- **Nothing to set up**: no hook, no change to your Claude Code settings, and none of your plan is used.

**Which one is waiting?** Open the window: each terminal session has its own line, with its name and state. **One click brings its terminal to the front.**

![Three Claude Code sessions listed at the top of the window: one waits for an answer, one has finished, one is working](https://github.com/linuxmint/cinnamon-spices-applets/raw/master/clinnamon%40fran/screenshot-sessions.png?v=1.9.1-graphite)

**Just curious?** Hover over the applet: your limits, the time left before they reset, and what each session is doing.

![The tooltip above the panel: session, weekly and Fable limits with their reset times, then three sessions with their state](https://github.com/linuxmint/cinnamon-spices-applets/raw/master/clinnamon%40fran/screenshot-tooltip.png?v=1.9.1-graphite)

**Rather have notifications?** System notifications have a *Go there* button that leads to the right window. Choose colours, notifications, both or nothing, and your own colour for each state, in *Settings → Activity*.

## 🎯 System prompts in one click

Stop typing the same instructions again and again. Write them once, give them a name, and apply them to any conversation.

![Left: the list of system prompts. Right: the prompt editor](https://github.com/linuxmint/cinnamon-spices-applets/raw/master/clinnamon%40fran/screenshot-prompts.png?v=1.9.1-graphite)

**Three prompts are provided to start with. They are only a beginning: edit them, delete them, and add as many of your own as you like.**

| Provided prompt | What it asks Claude |
|---|---|
| **Short answer** | Answer yes or no when the question allows it, otherwise in one sentence. |
| **Translator** | Translate everything I send into English, or into French if it is already in English. In another language, the applet pairs that language with English. |
| **Expert** | Be precise and complete, give the reliability of the answer as a percentage, consider the alternatives and point out the blind spots. |

Then make your own: a proofreader, a code reviewer, a tutor for your children, the tone of your company's emails…

- **Switch at any time**, even in the middle of a conversation: it applies from the next message.
- **One prompt per conversation**: a translator in one window, a coding assistant in another.
- **A default prompt**, marked with a star, for every new conversation.

## 🪟 Windows that detach

Take a conversation, or your usage, out of the panel and leave it on the desktop. Open as many windows as you like.

![Three detached windows: the usage in blue, a translator chat in grey, a coding chat in purple](https://github.com/linuxmint/cinnamon-spices-applets/raw/master/clinnamon%40fran/screenshot-windows.png?v=1.9.1-graphite)

- **Each window is independent**: its own conversation, model, system prompt, working folder and colour theme.
- **Always at hand**: they stay above your other windows, and can be moved and resized.
- **Drop files on them** to attach them to your message.
- **They come back in place** at the next login; earlier conversations are in the history.

## And also

### Your plan

- **Current session and week**, with the reset time and a countdown.
- **Steady-pace marker** on each bar: beyond it, you are using your plan faster than it refills. Point at it: a small card compares the time elapsed with what you have used, and tells where the current pace leads.
- **Limits per model**, this week's breakdown, and extra credits when your plan has them.
- **Alerts** at 75 % and 90 %, adjustable.

### Chat with Claude Code

![Left: the conversation history of a folder. Right: the model selector, with the versions of Opus](https://github.com/linuxmint/cinnamon-spices-applets/raw/master/clinnamon%40fran/screenshot-chat.png?v=1.9.1-graphite)

- **Replies as they are written**, with tables, code blocks and a Copy button.
- **Conversation history**, folder by folder, including the conversations started in a terminal.
- **Choice of model** for each conversation, at any time.
- **Images and files**: paste a picture, attach files, or drop them on a detached window.
- **Text selection with the mouse**, pasted with a middle click as anywhere else on Linux.
- **Permissions always in sight**: yellow for read-only (the default), orange when Claude may edit files, red for full access.

### Twelve themes

![The chat in the twelve colour themes](https://github.com/linuxmint/cinnamon-spices-applets/raw/master/clinnamon%40fran/screenshot-themes.png?v=1.9.1-graphite)

Midnight, Ocean, Forest, Violet, Rose, Ember, Sunset, Nord, Graphite, High contrast, Light and Paper.

*The figures and conversations in these screenshots are made up.*

## Requirements

- The **Cinnamon** desktop. Tested on Linux Mint 22.3 (Cinnamon 6.6, X11).
- **Claude Code** (the `claude` command), recent, installed and signed in with a **Pro, Max, Team or Enterprise** plan. The applet does not install it. With an API key there are no plan limits to show.

## Installation

Open **System Settings → Applets → Download**, search for **Clinnamon** and install it, then add it to the panel from the **Manage** tab.

## Settings

Everything is in *right-click → Configure*:

| Page | What you choose |
|---|---|
| **General** | language, percentages and ring in the panel, theme, alert thresholds, refresh interval |
| **Activity** | colours, notifications, both or nothing; the colour of each state; animation |
| **Chat** | what Claude may do, default model, working folder |
| **About** | version, author, licence, source code, reporting a problem |

⚠️ **Full access** lets Claude run commands on your computer without asking. The chat has no confirmation dialog: keep read-only unless you need more.

## Privacy

- **Your sign-in**: the applet reads the file where Claude Code keeps it (`~/.claude/.credentials.json`), never writes it, and only uses it with `api.anthropic.com`.
- **Your messages** go through the `claude` command, exactly as in a terminal, and count against your plan.
- **Session tracking** is local: it uses `claude agents --json`, which sends nothing and uses none of your plan.
- No statistics, no other server.

If your sign-in has expired, the applet asks Claude Code to renew it, with a command that does not call the model. This can be turned off in the settings.

## Good to know

- The usage figures come from the address Claude Code uses for its own `/usage` screen. It is **not a documented public interface**: it may change without notice, and the applet would then need an update.
- A session in a terminal turns green even if its last sentence is a question: only Claude Code's own questions and permission requests turn it orange there. In the applet's chats, a reply that ends with a question does.
- With several tabs in one terminal window, the applet brings the window to the front, not the tab.

## Languages

English, French, German, Spanish, Italian, Dutch, Polish, Portuguese (Brazil), Russian, Turkish, Japanese, Simplified Chinese and Arabic (laid out right to left). The applet follows the system language; choose another one in *Settings → General → Language*, and it applies at once.

English and French are maintained by the author. The others were written with Claude and have not been proofread by native speakers yet: corrections are welcome. To add a language, copy `po/clinnamon@fran.pot` to `po/<language>.po` and translate it.

The settings window always follows the system language.

## Credits and licence

Created by **François Billard**. ✦ **Made with Claude**: developed with the help of Claude (Anthropic), designed, tested and approved by the author.

Code under the MIT licence, see [LICENSE](https://github.com/linuxmint/cinnamon-spices-applets/blob/master/clinnamon%40fran/files/clinnamon@fran/LICENSE).
