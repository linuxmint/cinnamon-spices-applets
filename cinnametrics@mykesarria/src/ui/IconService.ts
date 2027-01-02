// SPDX-License-Identifier: GPL-3.0-or-later
namespace CinnaMetrics {
  const IconSt = imports.gi.St;
  const IconGio = imports.gi.Gio;
  /** One theme listener per applet, cached resolution and cached GIcons. No polling. */
  export class IconService {
    private readonly choices = new Map<string, IconChoice>();
    private readonly gicons = new Map<string, any>();
    private readonly failed = new Set<string>();
    private readonly applied = new WeakMap<object, string>();
    private cache: any = null;
    private theme: any = null;
    private themeSignal = 0;
    private generation = 0;
    private disposed = false;
    constructor(private readonly path: string, onThemeChanged: () => void) {
      try {
        this.cache = IconSt.TextureCache.get_default();
        this.theme = typeof this.cache.get_icon_theme === "function" ? this.cache.get_icon_theme() : null;
        this.themeSignal = this.cache.connect("icon-theme-changed", () => {
          if (this.disposed) return;
          this.generation++;
          this.choices.clear(); this.gicons.clear(); this.failed.clear();
          this.theme = typeof this.cache.get_icon_theme === "function" ? this.cache.get_icon_theme() : null;
          onThemeChanged();
        });
      } catch (_) {
        // Older/partial APIs still support bundled SVGs or the readable text fallback.
        this.theme = null;
      }
    }
    resolve(kind: IconKind, options: AppearanceOptions): IconChoice {
      const key = JSON.stringify([kind, options.iconSource, options.iconFallback, options.systemNames[kind] ?? ""]);
      const cached = this.choices.get(key);
      if (cached) return cached;
      const choice = chooseIcon(kind, options, this.path, name => {
        try { return Boolean(this.theme && this.theme.lookup_icon(name, 16, 0)); } catch (_) { return false; }
      }, () => true); // The bundled SVGs ship with the applet.
      this.choices.set(key, choice);
      return choice;
    }
    create(): any {
      return new IconSt.Icon({ style_class: "system-status-icon cinnametrics-symbolic-icon",
        icon_type: IconSt.IconType.SYMBOLIC, icon_size: 16, reactive: false, can_focus: false });
    }
    /** Reconfigures existing actors. Returns false when the text fallback is needed. */
    apply(actor: any, kind: IconKind, options: AppearanceOptions, size: number, visible: boolean): boolean {
      if (this.disposed) return false;
      if (!visible) { if (actor.visible) actor.hide(); return false; }
      const choice = this.resolve(kind, options);
      if (choice.type === "text") { if (actor.visible) actor.hide(); return false; }
      const identity = choice.type === "theme" ? `theme:${choice.name}` : `file:${choice.path}`;
      if (this.failed.has(identity)) { if (actor.visible) actor.hide(); return false; }
      const signature = `${this.generation}:${identity}:${size}`;
      if (signature !== this.applied.get(actor)) {
        try {
        let gicon = this.gicons.get(identity);
        if (!gicon) {
          gicon = choice.type === "theme" ? new IconGio.ThemedIcon({ name: choice.name })
            : new IconGio.FileIcon({ file: IconGio.File.new_for_path(choice.path) });
          this.gicons.set(identity, gicon);
        }
        actor.set_gicon(gicon);
        actor.set_icon_type(IconSt.IconType.SYMBOLIC);
        actor.set_icon_size(size);
        this.applied.set(actor, signature);
        } catch (_) {
          // A decorative icon must never interrupt CPU/RAM/network presentation.
          // Retry only after a theme/source change, not on every metrics tick.
          this.failed.add(identity);
          if (actor.visible) actor.hide();
          return false;
        }
      }
      if (!actor.visible) actor.show();
      return true;
    }
    dispose(): void {
      if (this.disposed) return;
      this.disposed = true;
      if (this.cache && this.themeSignal) this.cache.disconnect(this.themeSignal);
      this.themeSignal = 0; this.cache = null; this.theme = null;
      this.choices.clear(); this.gicons.clear(); this.failed.clear();
    }
  }
}
