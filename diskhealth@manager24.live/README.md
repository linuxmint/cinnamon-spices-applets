# Disk Health

**Know about a failing drive before your data is gone.**

Disk Health watches your SSDs and hard disks while you work. One icon in the panel tells you whether everything is fine. It turns orange when a drive needs your attention, and red when you should back up your data now. Click the icon to see every drive with its status, remaining life and temperature.

It works right after you add it. There is nothing to set up.

## What you get

- **All drives at a glance:** SSDs, NVMe SSDs, hard disks and USB drives. DVD drives, USB sticks and memory cards are left out.
- **Clear words instead of raw numbers:** "8 sectors are unstable and may be unreadable", and what you should do about it. All SMART values are one click away.
- **Warnings that matter:** as a notification, even if something happened while you were away.
- **Self-tests with progress:** short or long, for one drive or all of them, with the time that is left. The computer can shut down when they are finished.
- **Regular self-tests, if you want them:** both are turned off until you enable them.
- **Fits your theme:** The colors adapt to light and dark themes by themselves.
- **Your language:** English, French, German, Greek, Italian, Russian, Spanish and Turkish. Dates, times, numbers and temperatures (°C or °F) follow your system settings.

## When it warns you

- The drive reports that it is about to fail, or a value falls below the manufacturer's limit
- Sectors are unstable, unreadable or had to be replaced, or errors could not be corrected
- An internal drive disappears or stops answering while the computer is running
- A self-test finds errors
- The drive gets too hot, an SSD is almost worn out, or new cable errors occur

You can tell the applet to report a known warning only if it gets worse. Serious problems cannot be silenced this way.

**A drive can also fail without any warning. This applet does not replace a backup.**

## Self-tests

- The menu shows how long a test will take and how much time is left. You can keep working in the meantime.
- **Long test of all** tests all drives at the same time. If you leave it running overnight, turn on the shutdown in the menu or in the message. The results are shown after the next login.
- The applet warns you at least 10 minutes before it shuts down the computer, and you can cancel it right in the message. Programs with unsaved documents can stop the shutdown.
- While a test is running, the computer does not suspend by itself.
- Regular tests do not start while a laptop runs on battery. Long tests have separate intervals for hard disks and SSDs, at least 30 days each.
- If a drive gets too hot during a self-test and the applet may stop tests without the password, it stops the test.

## Do I need the password?

Not for checking the drives. Most systems ask for it before a self-test and for every use of `smartctl`.

If you do not want to enter it each time, use **Allow or forbid self-tests without the password** in the settings:

- The applet explains what is allowed. Then your system asks for the password in its own dialog. The applet never gets to see the password and does not store it.
- A rule for polkit is written to `/etc/polkit-1/rules.d/49-diskhealth-selftest.rules`. It only applies to you, only while you are logged in at the computer, and only to starting and stopping self-tests and reading SMART values.
- All programs that you start can use this permission, not only the applet.
- The same button removes the permission. Remove it before you uninstall the applet, or delete the file as root.

## Requirements

- **UDisks2** is already installed on Linux Mint and most other distributions. NVMe SSDs need version 2.10 or newer.
- **smartmontools** is optional. It is needed for the full report and for USB drives that UDisks2 cannot read. If it is missing, the applet offers to install it from the package sources of your system. You can also do it yourself: `sudo apt install smartmontools`

## Good to know

- Sleeping hard disks are not woken up for the regular checks.
- Some USB adapters do not pass on any health data. Then the applet says so instead of guessing.
- Full reports are saved in a temporary folder. In the settings you can choose a folder of your own.
