### 1.3.2 - 20261219

* Declared support for vertical panels, so adding the applet to a panel on the left or right edge no longer shows the "does not support panels of that type" dialog.
* The applet label is hidden in vertical panels, where it does not fit.

### 1.3.1 - 20250928

* Added (optional) retry logic to monitor detection process to handle intermittent detection issues.
* Added setting to enable/disable retry logic and configure target monitor count.

### 1.3.0 - 20250822

* Refactored applet to extend `TextIconApplet` for label support.
* Added configurable brightness adjustment step size.
* Added middle-click support to toggle between up to 3 user-defined brightness values.
* Added option to restrict scroll & middle-click events to selected monitors.
* Added applet label customization setting.
* Removed hardcoded `BRIGHTNESS_ADJUSTMENT_STEP` (now configurable).
* Centralized brightness update logic into `_incrementBrightnessForMonitors`.
* Updated settings schema and strings.

### Previous Versions

**Note:** This is the first published changelog for this applet. Previous versions did not include a changelog file.