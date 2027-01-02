# Dark Mode for Linux

Automatically switch Cinnamon and GTK themes and the desktop color preference at your chosen times.

## Features

- Choose separate start times for light and dark mode.
- Select any installed Cinnamon/GTK theme for each mode.
- Updates the desktop `color-scheme` preference for applications that support it.
- Shows the active mode in the panel and includes a menu item to apply the mode scheduled for the current time.
- Schedules the next change directly instead of polling repeatedly.

## Settings

The defaults are 07:00 for light mode (`Mint-Y`) and 19:00 for dark mode (`Mint-Y-Dark`). Change the times and theme names in the applet preferences. The automatic schedule can be paused and resumed.

The system color preference only affects applications that honor the desktop color scheme. It does not force every application or website to change appearance.

Click either time field and type a time directly, for example `08:30` using the 24-hour clock. The schedule pauses while an invalid time is entered and resumes when corrected.
