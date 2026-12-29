// SPDX-License-Identifier: GPL-3.0-or-later
namespace CinnaMetrics {
  const SEVERITY_CLASSES = ["cinnametrics-alert-attention", "cinnametrics-alert-warning", "cinnametrics-alert-critical"] as const;
  export function applyAlertSeverity(actor: any, state: MetricAlertState | null | undefined): void {
    const severity = state?.severity ?? "normal";
    // Removing and re-adding the current class would restyle the actor every sample.
    for (const name of SEVERITY_CLASSES) if (name !== `cinnametrics-alert-${severity}`) actor.remove_style_class_name(name);
    if (severity !== "normal") actor.add_style_class_name(`cinnametrics-alert-${severity}`);
  }
  /** Non-color cue for the most severe level; hwmon alarm values may already end in "!". */
  /**
   * Panel and popup show severity by color, and critical is also bold, so a
   * trailing "!" (hardware alarm marker from the formatter) is redundant there.
   * Hardware alarms always become critical. The plain-text tooltip keeps "!".
   */
  export function withoutAlarmMarker(text: string): string {
    return text.replace(/\s+!\s*$/u, "");
  }
  /** Spoken severity for screen readers, appended to accessible names. */
  export function alertSeverityText(state: MetricAlertState | null | undefined, i18n: I18n): string {
    const severity = state?.severity ?? "normal";
    return severity === "attention" ? i18n.text("alertAttention") : severity === "warning" ? i18n.text("alertWarning")
      : severity === "critical" ? i18n.text("alertCritical") : "";
  }
  /** true when the theme's inherited text color is dark, i.e. the background is light. */
  export function themeTextIsDark(actor: any): boolean | null {
    try {
      if (!actor || typeof actor.get_stage !== "function" || !actor.get_stage()) return null;
      const color = actor.get_theme_node().get_foreground_color();
      const channel = (value: number): number => {
        const c = value / 255;
        return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
      };
      const luminance = 0.2126 * channel(color.red) + 0.7152 * channel(color.green) + 0.0722 * channel(color.blue);
      return luminance < 0.4;
    } catch (_) { return null; }
  }
  /** Toggles .cinnametrics-on-light so alert colors keep their contrast on light themes. */
  export function syncLightBackgroundClass(actor: any): void {
    const dark = themeTextIsDark(actor);
    if (dark === null) return;
    if (dark) actor.add_style_class_name("cinnametrics-on-light");
    else actor.remove_style_class_name("cinnametrics-on-light");
  }
  export function applyAlertSpike(actor: any, active: boolean): void {
    if (active) actor.add_style_class_name("cinnametrics-alert-spike");
    else actor.remove_style_class_name("cinnametrics-alert-spike");
  }
}
