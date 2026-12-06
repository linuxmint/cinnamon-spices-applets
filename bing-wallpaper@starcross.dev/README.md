<div align="center">

<img src="docs/banner.svg" alt="Bing Desktop Wallpaper: today's picture, every earlier day, and a live preview on your desktop" width="100%">

<img src="docs/t-cinnamon.svg" alt="Cinnamon 6" height="28">&nbsp;
<img src="docs/t-soup.svg" alt="Soup 2 and 3" height="28">&nbsp;
<img src="docs/t-uhd.svg" alt="UHD pictures" height="28">&nbsp;
<img src="docs/t-gpl.svg" alt="GPL-3.0" height="28">

**A Cinnamon applet that puts Bing's picture of the day on your desktop**, keeps the earlier days,
and lets you point at any of them to see it on your desktop right away.

</div>

<img src="docs/h-preview.svg" alt="Point, preview, keep" width="100%">

Click the applet to open a gallery of the saved days and the last two weeks Bing still offers.
**Point at a picture and your desktop shows it at once.** Move to another one and it cross-fades. Move away and your
wallpaper is back. Click to keep the picture.

<img src="docs/hover.webp" alt="The pointer moves over the gallery and the desktop behind it changes to each picture" width="100%">

The preview is drawn by Cinnamon on top of your wallpaper, below your windows and desktop icons. Your wallpaper
setting does not change until you click, so nothing else on your system reacts to pictures you only look at.

<img src="docs/h-browse.svg" alt="Older, newer, today" width="100%">

<table><tr>
<td width="58%" valign="top"><img src="docs/browse.webp" alt="Stepping to older and newer pictures with the arrow buttons, back to today, then scrolling on the panel icon" width="100%"></td>
<td valign="top">

**◀ ▶** step to an older or newer saved picture.

**⌂** goes back to today's picture. The applet then follows Bing again each day.

**Scroll on the panel icon** to step through the days without opening the menu.

**ⓘ** opens Bing's page about the picture. **📁** opens the folder where the pictures are kept.

The tooltip shows the title, the credit and the date.

</td>
</tr></table>

<img src="docs/h-slideshow.svg" alt="A slideshow of your saved days" width="100%">

<table><tr>
<td valign="top">

Switch on **Change the picture by itself** and the applet goes through your saved pictures.

Set how often right in the menu: type the minutes or use **−** / **+**. Choose **In order** (newest to oldest, then
again) or **Random**.

</td>
<td width="56%" valign="top"><img src="docs/slideshow.webp" alt="Turning the slideshow on, setting 15 minutes and choosing Random in the menu" width="100%"></td>
</tr></table>

<img src="docs/h-features.svg" alt="What you get" width="100%">

<table>
<tr>
<td width="33%" valign="top"><img src="docs/i-sun.svg" width="52" alt=""><br><b>Today's picture</b><br>As soon as Bing publishes it, in the largest size (UHD, 4K or more) or 1920 × 1080.</td>
<td width="33%" valign="top"><img src="docs/i-calendar.svg" width="52" alt=""><br><b>Every day is kept</b><br>Saved as <code>YYYYMMDD.jpg</code> for as many days as you like. Older days than Bing lists stay available.</td>
<td width="33%" valign="top"><img src="docs/i-gallery.svg" width="52" alt=""><br><b>Gallery</b><br>Newest first, three to a row, scrolls. <b>↓</b> marks a day not downloaded yet; it comes when you choose it.</td>
</tr>
<tr>
<td valign="top"><img src="docs/i-eye.svg" width="52" alt=""><br><b>Live preview</b><br>Thumbnail at once, full picture a moment later, cross-fades. Can be switched off.</td>
<td valign="top"><img src="docs/i-arrows.svg" width="52" alt=""><br><b>Older / newer</b><br>Buttons in the menu, or the mouse wheel on the panel icon.</td>
<td valign="top"><img src="docs/i-shuffle.svg" width="52" alt=""><br><b>Slideshow</b><br>Every N minutes, in order or at random, set in the menu.</td>
</tr>
<tr>
<td valign="top"><img src="docs/i-globe.svg" width="52" alt=""><br><b>Region and language</b><br>Bing's editions differ: pick the pictures and descriptions of a country.</td>
<td valign="top"><img src="docs/i-check.svg" width="52" alt=""><br><b>No broken pictures</b><br>A download is saved only when it is complete, and replaces the file in one step.</td>
<td valign="top"><img src="docs/i-sliders.svg" width="52" alt=""><br><b>Your choice stays</b><br>A chosen picture stays until you go back to today's. The picture in use is never deleted.</td>
</tr>
</table>

<img src="docs/h-settings.svg" alt="Settings" width="100%">

<table><tr>
<td width="50%" valign="top"><img src="docs/settings.webp" alt="The applet's settings page" width="100%"></td>
<td valign="top">

Right-click the applet → **Configure**.

| Setting | Default |
| --- | --- |
| Show: today's picture, the picture I chose, or saved pictures in turn | today's |
| Change the picture every … minutes | 30 |
| Order: newest to oldest, or random | newest to oldest |
| Picture aspect: zoom, scaled, spanned, centered, stretched | zoom |
| Preview on the desktop while pointing | on |
| Region and language | automatic |
| Picture size: UHD or 1920 × 1080 | UHD |
| Keep pictures for … days (0 keeps all) | 30 |

</td>
</tr></table>

<img src="docs/h-install.svg" alt="Install" width="100%">

**System Settings → Applets → Download**, search for *Bing Desktop Wallpaper*, install, then add it to the panel.

Updating from an earlier version? Your current picture (`BingWallpaper.jpg`) becomes the first saved day, so
nothing is lost.

<img src="docs/h-how.svg" alt="How it works" width="100%">

- Bing lists its pictures in two pages of eight days (`HPImageArchive.aspx`, `idx=0` and `idx=7`). The list is read at
  start and every hour, with retries after 1, 5 and 15 minutes when the network is down.
- Thumbnails are Bing's own small sizes (320 × 180), so the gallery appears without downloading full pictures.
- The preview decodes the full picture in a background thread. It keeps the last four in memory and gets the
  neighbours of the hovered picture ready.
- All network and file work is asynchronous, with Soup 2 or Soup 3, and every timer is removed with the applet.
- Pictures live in `~/.config/bingwallpaper/`: `YYYYMMDD.jpg`, `thumbs/`, and `index.json` with titles, credits and links.

<img src="docs/h-more.svg" alt="Good to know" width="100%">

- Bing lists about the last 15 days. Older days are available only if they were saved here.
- Regions sometimes publish the same picture on different days. It is listed once.
- Inspired by the [GNOME Shell extension](https://github.com/neffo/bing-wallpaper-gnome-extension).

Bing is a trademark of Microsoft, and the copyright for the images belongs to the individual owners; use is restricted to
wallpaper only. This software has no affiliation with Microsoft or Bing.
