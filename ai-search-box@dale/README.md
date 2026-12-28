# Ollama Helper (AI Search)

A Cinnamon panel applet that searches local applications and files, asks local
Ollama models, and searches the web with optional AI page summaries.

## Features

- Search installed applications, file names, and text-file contents as you type.
- Search file and folder names across the whole system by default, including
  Linux Mint wallpaper and theme folders, with local results ranked first.
- Optional prefixes for focused searches, including `//` for folders only.
- File-search filters: `ext:pdf`, `in:Documents`, `modified:7d`, `older:30d`,
  `size:>10MB`, `recent`, `bookmark`, and
  `type:folder`/`file`/`image`/`document`/`audio`/`video`.
- Search inside PDF, DOCX, ODT, RTF, PPTX, XLSX, EPUB, and legacy DOC/XLS/PPT
  documents using local extraction tools, with optional OCR fallback and
  extracted text cached under the user cache directory.
- Clipboard actions for summarizing, explaining, fixing grammar, and translating
  copied text.
- Answer actions: copy answer, **Save note**, **Copy code**, **Copy sources**,
  and **Open all** sources. Local `?` answers also get follow-up buttons:
  **Explain more**, **Shorter**, and **Search web**.
- Source rows show their search snippet and remain clickable to open the page.
- Recent-query recall: press Up in an empty box, or Alt+Up / Alt+Down from the
  search entry, to cycle through recent searches. The right-click **Recent
  queries** submenu lists them and can clear them.
- Right-click **Export conversation** saves the current conversation as a
  Markdown file in Documents. State writes are debounced to avoid repeated disk
  writes.
- Web result lists include an **All web results** row for opening the top links
  or copying all result links.
- Conversation history and app-usage ranking are saved locally across Cinnamon
  reloads and can be cleared with **New chat**.
- App search ranks frequently/recently launched apps higher and tolerates small
  typos.
- Timers and reminders with Cinnamon notifications, relative or clock times,
  a timer list with per-timer cancellation, and persistence across reloads.
- Model menu shows model sizes and loaded/CPU/GPU status, with **Warm up model**
  and an explicit option to download `llama3.2:1b`.
- Calculator, unit/timezone conversions, date math, and direct URL handling.
- File results show size and modified date and offer **Copy path** and
  **Folder**/**Parent** actions.
- Local Ollama chat with read-only tools for searching files, reading text,
  checking the current time, checking local system status (disk, memory, CPU,
  battery, network, updates), looking up weather, calendar dates and holidays,
  and moon phases.
- Built-in Linux Mint and Cinnamon help, including Windows-to-Mint equivalents,
  with clickable **Open** buttons for matching installed apps, files, and folders.
- DuckDuckGo web results with automatic Bing fallback.
- `@` web search with page excerpts, an Ollama summary, and clickable sources.
- Configurable search folders, excluding folders, colors, popup size, and shortcut.

## Usage

Open the popup from the panel icon or the global shortcut `Ctrl+Alt+Space`
(configurable in settings), then type.

| Input | What it does |
| --- | --- |
| `>term` | Installed applications only |
| `/term` | Files/folders and matching file contents only |
| `//term` | Folders only, across configured and system search scope |
| `!query` | DuckDuckGo HTML results (automatically after a short pause) |
| `?question` | Ask Ollama; follow-up questions keep a short conversation history |
| `@question` | Web search, read the top pages, then ask Ollama to answer with numbered sources |
| `@https://example.com` | Read that page directly and summarize it |
| `:summarize`, `:explain`, `:fix`, `:translate Spanish` | Clipboard actions |
| `report ext:pdf modified:7d` | Combine text with file filters (`ext:`, `in:`, `modified:`, `type:`) |
| `invoice ext:pdf` | Search inside PDF/DOCX/ODT/RTF/PPTX/XLSX documents |
| `set a timer for 10 minutes` | Set a local timer; `timers` lists active timers; `cancel timers` clears active ones |
| `remind me in 20 minutes to check the oven` | Set a reminder with a Cinnamon notification |
| `remind me at 3pm to call Alex` / `timer until 6:30pm` | Clock-time timers and reminders |
| `@https://example.com/file.pdf` | Read and summarize a PDF URL directly |
| `2+2`, `sqrt(16)`, `50%` | Calculator (first row; Enter copies the result) |
| `10 km in miles`, `72 F to C`, `3pm EST in PST` | Unit and timezone conversions |
| `days between Dec 28 and Jan 15`, `25% of 84` | Date math and percentages |
| `example.com` | Open a URL in the default browser |

Plain text searches apps, file names, and file contents as you type. Questions
are detected and **Ask Ollama** is selected first while local matches remain
available below it. If there are no local matches, **Ask Ollama** and **Search
Google in browser** are still offered. Direct URLs, conversions, date math, and
calculator results float to the top when they apply.

### Keyboard

- `Enter` — run the selected row, open a file/app/URL, copy a calc result, or
  start/retry an answer.
- `Shift+Enter` — search the current query with Google in the default browser.
- `Up` / `Down` — move through selectable rows.
- `Esc` — stop a streaming answer; otherwise closes the popup.
- `Ctrl+Alt+Space` — open/focus the popup (configurable).

Closing the popup cancels any in-flight stream or search. Completed rows and
answers stay visible when reopened; a stopped answer can be retried with
`Enter`.

The applet's right-click menu has **New chat** (clears conversation history)
and **Model** (lists models from Ollama; the choice is saved).

## Ollama and web details

- Ollama URL defaults to `http://127.0.0.1:11434`; the default model is
  `llama3.2:latest`.
- `?` streams `/api/chat` and uses read-only tools when enabled:
  `search_files`, `search_file_contents`, `list_apps`, `read_text_file`,
  `get_current_time`, `get_system_info`, `get_weather`, `get_calendar_info`,
  `get_holiday`, `get_moon_phase`, `search_mint_help`, `suggest_open`. Models
  never open, launch, modify, or delete anything by themselves.
- `get_system_info` reports local disk space and mounted filesystems, RAM/swap
  and top memory processes, CPU load/temperature/top CPU processes, battery
  charge/health/cycles, active Wi‑Fi/Ethernet connection, network
  addresses/gateway, pending update count when available, kernel, and uptime.
  It performs no network requests. It also summarizes the GPU/driver from
  `lspci` and includes SMART health when `smartctl` is available and readable.
  Relevant answers can also offer explicit **Open System Monitor**, **Open
  Disks**, **Open Update Manager**, **Open Driver Manager**, or **Open Network**
  buttons.
- To keep local Ollama responses fast, only tools relevant to the question are
  sent with each request (for example, a time question only gets
  `get_current_time`, and general-knowledge questions get no tools), history is
  limited to the last 6 messages, and the default context size is 4096 tokens.
  The model also stays loaded for 10 minutes between requests to avoid reload
  delays.
- Date and time questions include the current local date, time, and
  today/tomorrow/yesterday dates directly in the request, so simple date
  questions are answered reliably without an extra tool round-trip.
- `search_mint_help` uses an offline bundled guide covering common Linux Mint
  and Cinnamon tasks: finding apps, Files (Nemo), System Monitor (Task Manager),
  updates, Software Manager, drivers, terminal basics, keyboard shortcuts,
  display/sound/network/Bluetooth, printers, users, backups/Timeshift, firewall,
  Windows apps and Office files, browsers, gaming, screenshots, logs,
  troubleshooting, slow/full disks, USB installs, Windows drives, upgrades, and
  Windows equivalents. Relevant help is also added automatically for Mint
  questions so small models answer in one pass from accurate steps without a
  redundant lookup round-trip.
- App recommendation questions (for example “What program should I use to
  write a paper?”) include installed desktop apps that match the task, plus
  recent/frequent launch history from this applet. The model is told to prefer
  an installed app the user uses most when it fits, mention reasonable
  alternatives, and compare Microsoft Office compatibility tradeoffs (for
  example LibreOffice Writer vs ONLYOFFICE). This avoids recommending apps
  solely because Mint help calls them the default.
- `suggest_open` never launches anything itself. It resolves an installed app
  (with aliases such as Task Manager → System Monitor, File Explorer → Files,
  Control Panel → System Settings, Command Prompt → Terminal) or an existing
  file/folder inside the configured search folders and offers a clickable
  **Open** button under the answer. System search can also offer explicit Open
  buttons for existing directories when whole-system search is enabled. Nothing
  opens until you click it; the applet also offers an Open button when an answer
  clearly names an installed app and the model forgot to call the tool.
- Wallpaper questions can offer explicit **Open Linux Mint wallpapers** /
  **Open Linux Mint extra wallpapers** buttons for the system wallpaper folders.
- The Model submenu shows each model's size, parameter size, and whether it is
  currently loaded (and whether Ollama reports CPU, GPU, or CPU+GPU). **Warm up
  model** sends a tiny request to load the selected model ahead of time.
  **Download smaller model (llama3.2:1b)** downloads that model only after you
  click it; model downloads go only to the configured Ollama server.
- `get_weather` uses Open-Meteo for current conditions and a three-day outlook.
  Set **Weather location** in settings to a city, or leave it empty to detect
  an approximate location from your IP address.
- Calendar tools calculate dates locally, including common US/cultural holidays
  (for example, Thanksgiving is the fourth Thursday in November). Moon phase
  calculations are approximate and also run locally.
- `@` searches the web, reads excerpts from the top pages (default 3), and asks
  the model to answer using only those excerpts, citing `[1]`, `[2]`, …
  Numbered source rows are clickable. If the query contains a URL (for example
  `@https://example.com/article`), that page is fetched directly instead of
  running a web search.
- Clipboard actions use the system clipboard when you select a `:` row; text is
  sent only to the configured Ollama server. Very long clipboard text is
  truncated before sending.
- `!` and `@` use DuckDuckGo's HTML results. If DuckDuckGo is busy or rate
  limits the request, the helper falls back to Bing HTML results and marks
  those rows `Bing`.
- Web search results do not require an API key, but they depend on the public
  HTML pages; rate limits or site changes can reduce results or cause an error
  message with a browser-search fallback.
- Network requests are sent only to the configured Ollama server, to
  DuckDuckGo/Bing when web search is used, and to Open-Meteo and the IP location
  service when weather is requested. User queries and `@` page URLs are sent to
  those web services as part of the search. Built-in Mint help, calendar, moon
  phase, and open-button resolution run locally with no extra network calls.

## Requirements

Tested on Cinnamon 6.8.7 (Linux Mint). The applet itself runs under Cinnamon's
GJS runtime; the search and AI backend is a Python 3 helper:

- Python 3
- `tesseract-ocr` and `poppler-utils` (optional, `pdftoppm` + `tesseract` for
  OCR fallback on scanned PDFs)
- `python3-requests` (Ollama and web requests)
- `python3-bs4` (page text extraction for `@`)
- Ollama running locally (optional, needed only for `?`, `@` summaries, and
  model warm-up/download)
- `plocate`/`locate` (optional, for fast file-name search; a bounded scan is
  used for unindexed folders)
- `grep` and `find` (file-content and fallback searches)
- `pdftotext` from `poppler-utils` (optional, for PDF text search; DOCX/ODT/RTF/
  PPTX/XLSX extraction uses Python’s built-in zip/XML support)

On Linux Mint, the Python packages, plocate, and PDF extraction can be
installed with:

```bash
sudo apt install python3-requests python3-bs4 plocate poppler-utils
```

## Installation

Install **Ollama Helper (AI Search)** from **System Settings → Applets → Download**, then
add it to a panel and enable it. If Cinnamon does not refresh immediately,
reload it with `Ctrl+Alt+Esc`, then type `r` and press `Enter`.

## Settings

Right-click the panel icon → **Configure**. Main options:

- **Ollama**: URL, model, temperature, context size (default 4096, faster and
  uses less memory on 4 GB GPUs), read-only tools toggle, weather location,
  system prompt. App recommendations use installed apps and recent/frequent
  launches recorded by this applet.
- **Local search**: **Folders to search** list with add/edit/remove buttons,
  **Clear custom search folders**, **Search scope** selector (home/custom only,
  add Mint system folders, or entire system names/folders), excluded directory
  names/paths with an **Add a folder to exclude** picker and reset button,
  content search toggle, max results, reset after action.
- **System prompt**: editor plus **Reset system prompt** button.
- **Web**: **Offline mode** (disables `!`/`@` built-in web search and external
  weather lookups), optional **SearXNG URL**, browser search URL (default
  `https://www.google.com/search?q=`), max web results, pages to read for `@`.
- **Appearance**: **Match system theme** (default on) uses the Cinnamon theme
  foreground and neutral modern surfaces; turn it off to set custom search-box
  background and text colors. Also includes popup width, max results height,
  and panel icon style. The popup is a floating, rounded, semi-transparent box
  positioned just above the panel.
- **Keyboard**: global shortcut (default `<Primary><Alt>space`).

### Searching additional drives

Leave **Folders to search** empty to search your home folder only. To search
more locations, enter comma-separated paths, for example:

```text
/home/you,/mnt/backup,/run/media/you/DRIVE_LABEL
```

The applet searches all configured roots for files and content. The **Search
scope** setting controls filename/folder search: **Home and custom folders
only**, **Add Linux Mint system folders**, or **Entire system (names and
folders)** (default). Entire-system search uses the system `plocate` index
across `/`, while excluding virtual and noisy paths such as `/proc`, `/sys`,
`/dev`, `/run`, `/tmp`, caches, containers, and Timeshift snapshots. Linux Mint
wallpaper/theme folders are included even when `plocate` is unavailable. The
read-only AI file-content tools (`search_file_contents`, `read_text_file`) and
content search still use only the configured roots. External drives must be
mounted; unmounted paths are ignored automatically.

Recently opened files (from `recently-used.xbel`) and recently/frequently
launched apps receive a ranking boost. Folder and recent-document matches are
preferred when scores tie.

Conversation history, active timers, and app-usage counts are stored under
`~/.local/state/ai-search-box@dale/state.json` (or the XDG state directory).
**New chat** clears the saved conversation. Answer notes are saved only when
you click **Save note**, into your Documents folder. Active timers are restored
after reload, and timers that elapsed while Cinnamon was reloading produce a
missed-timer notification.

Relevant diagnostic and wallpaper answers emit explicit clickable Open buttons
for system folders and tools such as System Monitor, Disks, and Update Manager.

File-name search uses `plocate` when a root is in its database. Roots that are
not indexed are also scanned with a bounded breadth-first search (about 2.5 s,
running in parallel with the content search) so large external drives still
produce matches without hanging the popup. To make an external drive fully and
instantly indexed by `plocate`, mount it and run:

```bash
sudo updatedb
```

Content search uses `grep` and is intentionally limited to a few seconds across
all roots. It skips the configured excluded folders, including `.Trash-1000`,
`$RECYCLE.BIN`, `.dtrash`, and `System Volume Information` by default.

File filters apply after filename matching: `ext:pdf` (or comma-separated
extensions like `ext:txt,md`), `in:folder` (path substring), `modified:7d`
(also `24h`, `today`, or `YYYY-MM-DD`), `older:30d`, `size:>10MB` (also `<`,
`<=`, `>=`, or ranges like `size:>=1MB`), `recent` (modified in the last
7 days), `bookmark` (inside GTK bookmarked folders), and `type:folder|file|
image|document|audio|video`.

File result rows offer **Copy path**, **Copy folder**, and **Folder**/**Parent**;
**Open with…** is not included because Cinnamon has no built-in app chooser in
the shell process.

Document text search runs when a document filter is used, such as
`invoice ext:pdf`, `contract ext:docx`, `book ext:epub`, or
`budget type:document`. PDF text uses `pdftotext` when available; if a PDF
yields no text, OCR is attempted for the first two pages when `pdftoppm` and
`tesseract` are installed. DOCX, ODT, PPTX, XLSX,
and EPUB files are read directly with Python’s standard library; RTF uses a
lightweight local extractor; legacy DOC/XLS/PPT formats use `antiword`/`catdoc`/
`catppt`/`xls2csv` when installed. A missing `pdftotext` produces a visible
notice when PDF searching is requested. Extracted document text is cached under
`~/.cache/ai-search-box@dale/documents` and invalidated when the file changes.
Use **Clear document search cache** in settings to delete it. Document search
remains limited to configured folders and the short search time budget.

Image and wallpaper results use the image file as their row icon where
Cinnamon can load a thumbnail.

When a **SearXNG URL** is configured, `!` and `@` query its JSON search API
first and fall back to DuckDuckGo/Bing if it is unavailable. **Offline mode**
disables `!`, `@`, and external weather lookups; local `?` Ollama answers, local
file searches, system diagnostics, and timers still work. **Clear saved history
and usage** is available in settings and the right-click menu.

Answer follow-ups include **Explain more**, **Shorter**, and **Search web** on
local `?` answers. Mode shortcuts in the search entry: `Ctrl+1` Ask, `Ctrl+2`
Files, `Ctrl+3` Web, `Ctrl+4` Clipboard, and `Ctrl+5` Web+AI. Recent queries
are recalled with Up in an empty box or Alt+Up/Alt+Down.

### Translations

The applet uses Gettext for its UI strings. The translation template is
`po/ai-search-box@dale.pot` under the applet source directory. To add a
translation, copy the template to `po/<locale>.po`, translate the `msgstr`
entries with Poedit or a text editor, and commit the `.po` source file only—do
not commit compiled `.mo` files. New user-visible strings should be wrapped with
`_()` using complete sentences and `%s`/`%d` placeholders.

## Limitations

- `?`/`@` quality and speed depend on the selected Ollama model and GPU; small
  models can be slow on limited hardware or may not follow instructions
  perfectly. The first request after the model unloads pays a model-load delay.
- `@` answers are restricted to fetched page excerpts and are not a live
  browser; paywalled/dynamic pages may yield few or no excerpts.
- Web scraping is best-effort and can hit DuckDuckGo/Bing rate limits.
- File-name search relies on `plocate`'s database when available; unindexed
  roots use the bounded fallback scan.
- Content search is intentionally bounded and may miss matches in large files
  or unusual file types.
- Document search is bounded and skips very large files; PDF search requires
  `pdftotext`, and scanned/image-only PDFs only work when optional OCR
  (`pdftoppm` + `tesseract`) is installed and the first pages yield text.
- Timers and reminders are local to the running Cinnamon session; removing the
  applet cancels its active timers.
- Conversation persistence, timers, and app-usage ranking are local-only state;
  use **New chat** to clear saved conversation history or **Clear saved history
  and usage** in the right-click menu/settings to clear all saved state. Fuzzy
  app matching is intentionally lightweight and may not catch every misspelling.
- SearXNG must have its JSON search API enabled (`format=json`). Offline mode
  stops the applet's built-in web and weather requests; it does not prevent
  explicit browser-opening actions such as Shift+Enter or opening a URL.
- Local file tools only read from the configured search roots and respect
  excluded directories. System-wide search finds names and folders, not file
  contents. The model never modifies files or launches anything; apps and files
  open only when you click an **Open** button or select a search row. File Open
  buttons are limited to configured search folders; folder Open buttons can also
  offer existing system folders when whole-system search is enabled.
- System diagnostics depend on readable local files/commands (`/proc`,
  `/sys`, `ip`, `ps`); some fields such as pending-update counts may be
  unavailable on systems that do not provide them.

## License

MIT — see [LICENSE](LICENSE).
