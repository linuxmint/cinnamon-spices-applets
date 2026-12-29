// SPDX-License-Identifier: GPL-3.0-or-later
namespace CinnaMetrics {
  export interface PopupInteraction { clickToggle: boolean; showStatus: boolean; showHint: boolean; compact: boolean; rememberGroups?: boolean; }
  export const DEFAULT_POPUP_INTERACTION: PopupInteraction = { clickToggle: true, showStatus: true, showHint: true, compact: true, rememberGroups: false };
  const AppletUi = imports.ui.applet;
  const Popup = imports.ui.popupMenu;
  const St = imports.gi.St;
  const Pango = imports.gi.Pango;
  interface Row { item: any; parent: any; name: any; value: any; icon?: any; pinLabel?: any; metricId?: string; lastName: string; lastValue: string; dynamic: boolean; }
  interface Group { item: any; parent: any; openSignal: number; }
  /** Persistent actors. Sampling is explicitly forbidden from changing topology. */
  export class MetricsMenu {
    readonly menu: any;
    private readonly manager: any;
    private readonly content: any;
    private readonly footer: any;
    private readonly rows = new Map<string, Row>();
    private readonly groups = new Map<string, Group>();
    private readonly headers = new Map<TextKey, any>();
    private readonly iconActors = new Map<any, IconKind>();
    /** Icons of titles and groups, which sit in a PopupBaseMenuItem column. */
    private readonly columnIcons = new Set<any>();
    private iconsVisible = true;
    private pinned = new Set<string>();
    private interaction = DEFAULT_POPUP_INTERACTION;
    private readonly hintItem: any;
    private readonly configureItem: any;
    private appearance: AppearanceOptions;
    private readonly coreMenu: any;
    private readonly cpuDetails: any;
    private readonly powerMenu: any;
    private readonly networkMenu: any;
    private readonly storageMountMenu: any;
    private readonly storageDeviceMenu: any;
    private readonly gpuSection: any;
    private readonly gpuMenu: any;
    private readonly batterySection: any;
    private readonly batteryMenu: any;
    private readonly hardwareSection: any;
    private readonly emptyHardware: any;
    private readonly rescanItem: any;
    private snapshot: MetricsSnapshot | null = null;
    private options: ViewOptions;
    private alertStates: ReadonlyMap<string, MetricAlertState> = new Map();
    private alertPopupColors = true;
    private disposed = false;
    private readonly openSignal: number;
    constructor(owner: any, orientation: number, private readonly i18n: I18n, options: ViewOptions, onRescan: () => void,
      private readonly icons?: IconService, appearance: AppearanceOptions = DEFAULT_APPEARANCE,
      private readonly onTogglePanelMetric?: (metricId: string) => void, onConfigure?: () => void) {
      this.appearance = appearance;
      this.options = options;
      this.menu = new AppletUi.AppletPopupMenu(owner, orientation);
      this.menu.actor.add_style_class_name("cinnametrics-menu");
      this.manager = new Popup.PopupMenuManager(owner);
      this.manager.addMenu(this.menu);
      this.content = new Popup.PopupMenuSection();
      this.content.box.add_style_class_name("cinnametrics-popup-content");
      const scroll = new St.ScrollView({ x_fill: true, y_fill: true, style_class: "vfade cinnametrics-scroll" });
      scroll.set_policy(St.PolicyType.NEVER, St.PolicyType.AUTOMATIC);
      scroll.set_overlay_scrollbars(true);
      scroll.set_clip_to_allocation(true);
      const scrollbar = scroll.get_vscroll_bar();
      scrollbar.connect("scroll-start", () => { this.menu.passEvents = true; });
      scrollbar.connect("scroll-stop", () => { this.menu.passEvents = false; });
      scroll.add_actor(this.content.actor);
      // Keep native menu signals and navigation while allowing the whole content to shrink.
      this.content.actor = scroll;
      scroll._delegate = this.content;
      this.menu.addMenuItem(this.content);
      const setMaxHeight = this.menu.setMaxHeight.bind(this.menu);
      this.menu.setMaxHeight = (): void => {
        setMaxHeight();
        const scale = Math.max(1, global.ui_scale || 1);
        const theme = this.menu.actor.get_theme_node();
        const available = Math.floor(this.menu.box.get_theme_node().adjust_for_height(
          theme.adjust_for_height(theme.get_max_height())) / scale);
        let footerLogical = 68;
        try {
          if (typeof this.footer.actor.get_preferred_height === "function") {
            const [, natural] = this.footer.actor.get_preferred_height(-1);
            if (Number.isFinite(natural) && natural > 0) footerLogical = Math.ceil(natural / scale);
          }
        } catch (_) { /* mock actors without get_preferred_height */ }
        // Keep the monitoring area discreet and proportional to the display resolution
        // while keeping the bottom action bar fixed and always unclipped.
        const maxFit = Math.max(120, available - footerLogical - 8);
        const preferredTotal = Math.round(Math.min(680, Math.max(360, available * 0.62)));
        const scrollMax = Math.max(120, Math.min(maxFit, preferredTotal - footerLogical));
        scroll.set_style(`max-height: ${scrollMax}px;`);
      };
      this.hintItem = new Popup.PopupMenuItem("", { reactive: false });
      this.hintItem.actor.add_style_class_name("cinnametrics-hint");
      this.hintItem.label.add_style_class_name("cinnametrics-hint-label");
      this.flexLabel(this.hintItem.label, true);
      this.content.addMenuItem(this.hintItem);
      const cpu = this.section("processor");
      this.row(cpu, "cpu", "CPU", "--", false, "cpu", "cpu.total.usage");
      this.row(cpu, "cpu-temp-average", this.i18n.tr("Temperature"), "--", false, "temperature", "temperature.cpu.average");
      const temperatures = this.group(cpu, "temperatures", this.i18n.tr("More CPU temperatures"), "temperature");
      this.row(temperatures, "cpu-temp-selected", this.i18n.tr("Selected temperature"), "--", false, "temperature", "temperature.selected");
      this.row(temperatures, "cpu-temp-primary", this.i18n.tr("Primary CPU"), "--", false, "temperature", "temperature.cpu.primary");
      this.cpuDetails = this.group(cpu, "cpu-details", this.i18n.tr("More CPU readings"), "cpu");
      this.row(this.cpuDetails, "cpu-frequency", this.i18n.tr("Average frequency (logical CPUs)"), "--", false, "cpu", "cpu.frequency.average");
      this.row(this.cpuDetails, "cpu-package-power", this.i18n.tr("Package power"), "--", false, "power", "cpu.power.package");
      this.row(this.cpuDetails, "cpu-load1", this.i18n.tr("Load 1 min"), "--", false, "cpu", "cpu.load.1");
      this.row(this.cpuDetails, "cpu-load5", this.i18n.tr("Load 5 min"), "--", false, "cpu", "cpu.load.5");
      this.row(this.cpuDetails, "cpu-load15", this.i18n.tr("Load 15 min"), "--", false, "cpu", "cpu.load.15");
      this.row(this.cpuDetails, "uptime", this.i18n.tr("Uptime"), "--", false, "hardware", "system.uptime");
      this.powerMenu = this.group(cpu, "power-domains", this.i18n.tr("Power domains"), "power");
      this.groups.get("power-domains")!.item.actor.visible = false;
      this.coreMenu = this.group(cpu, "cores", this.i18n.text("logical"));
      const mem = this.section("memory");
      this.row(mem, "ram", "RAM", "--", false, "memory", "memory.used.percent");
      this.row(mem, "ram-used", this.i18n.tr("Used RAM"), "--", false, "memory", "memory.used.bytes");
      const memoryDetails = this.group(mem, "memory-details", this.i18n.tr("More memory readings"), "memory");
      this.row(memoryDetails, "ram-total", this.i18n.tr("Total RAM"), "--", false, "memory", "memory.total.bytes");
      this.row(memoryDetails, "ram-combined", this.i18n.tr("Used / total"), "--", false, "memory", "memory.used-total");
      this.row(memoryDetails, "available", this.i18n.text("available"), "--", false, "memory", "memory.available.bytes");
      this.row(memoryDetails, "swap", this.i18n.text("swap"), "--", false, "memory", "swap.used.bytes");
      this.row(memoryDetails, "swap-total", this.i18n.tr("Swap total"), "--", false, "memory", "swap.total.bytes");
      const storage = this.section("storage");
      this.row(storage, "storage-usage", this.i18n.tr("Usage of /"), "--", false, "storage", "storage.root.used.percent");
      this.row(storage, "storage-free", this.i18n.tr("Free on /"), "--", false, "storage", "storage.root.free.bytes");
      const storageDetails = this.group(storage, "storage-details", this.i18n.text("storageDetails"), "storage");
      this.row(storageDetails, "storage-device", this.i18n.text("disk"), "--", false, "storage");
      this.row(storageDetails, "storage-filesystem", this.i18n.text("filesystem"), "--", false, "storage");
      this.row(storageDetails, "storage-used", this.i18n.text("used"), "--", false, "storage", "storage.root.used.bytes");
      this.row(storageDetails, "storage-total", this.i18n.text("total"), "--", false, "storage", "storage.root.total.bytes");
      this.row(storageDetails, "storage-read", this.i18n.text("read"), "--", false, "storage", "storage.root.read.rate");
      this.row(storageDetails, "storage-write", this.i18n.text("write"), "--", false, "storage", "storage.root.write.rate");
      this.row(storageDetails, "storage-read-iops", this.i18n.tr("Reads/s"), "--", false, "storage", "storage.root.read.iops");
      this.row(storageDetails, "storage-write-iops", this.i18n.tr("Writes/s"), "--", false, "storage", "storage.root.write.iops");
      this.row(storageDetails, "storage-activity", this.i18n.text("activity"), "--", false, "storage", "storage.root.utilization");
      this.row(storageDetails, "storage-read-latency", this.i18n.tr("Read latency"), "--", false, "storage", "storage.root.read.latency");
      this.row(storageDetails, "storage-write-latency", this.i18n.tr("Write latency"), "--", false, "storage", "storage.root.write.latency");
      this.storageMountMenu = this.group(storage, "storage-mounts", this.i18n.tr("Filesystems"), "storage");
      this.storageDeviceMenu = this.group(storage, "storage-devices", this.i18n.tr("Block devices"), "storage");
      const net = this.section("network");
      this.row(net, "interface", this.i18n.text("interface"));
      this.row(net, "rx", this.i18n.text("download"), "--", false, "download", "network.selected.download");
      this.row(net, "tx", this.i18n.text("upload"), "--", false, "upload", "network.selected.upload");
      this.networkMenu = this.group(net, "network-details", this.i18n.text("details"));
      this.row(this.networkMenu, "received", this.i18n.text("received"), "--", false, "download", "network.selected.received");
      this.row(this.networkMenu, "sent", this.i18n.text("sent"), "--", false, "upload", "network.selected.sent");
      this.row(this.networkMenu, "link-speed", this.i18n.text("linkSpeed"), "--", false, "network", "network.selected.speed");
      this.row(this.networkMenu, "wifi-signal", this.i18n.text("signal"), "--", false, "wifi", "network.selected.signal");
      this.gpuSection = this.section("gpu");
      this.gpuMenu = this.group(this.gpuSection, "gpu-devices", this.i18n.tr("Graphics devices"), "gpu");
      this.batterySection = this.section("battery");
      this.batteryMenu = this.group(this.batterySection, "battery-devices", this.i18n.tr("Batteries"), "battery");
      this.hardwareSection = this.group(this.section("hardware"), "hardware-devices", this.i18n.tr("Devices and sensors"), "hardware");
      this.emptyHardware = new Popup.PopupMenuItem(this.i18n.text("noSensors"), { reactive: false });
      this.hardwareSection.addMenuItem(this.emptyHardware);
      this.footer = new Popup.PopupMenuSection();
      this.footer.box.add_style_class_name("cinnametrics-popup-footer");
      this.footer.addMenuItem(new Popup.PopupSeparatorMenuItem());
      this.rescanItem = new Popup.PopupMenuItem(this.i18n.text("rescan"));
      // User action, but keep the popup open while the next sample rescans.
      this.rescanItem.activate = (event: any): void => this.rescanItem.emit("activate", event, true);
      this.rescanItem.connect("activate", () => { if (!this.disposed) onRescan(); });
      this.footer.addMenuItem(this.rescanItem);
      this.attachIcon(this.rescanItem, "refresh");
      this.configureItem = new Popup.PopupMenuItem(this.i18n.tr("Organize panel..."));
      this.configureItem.connect("activate", () => { if (!this.disposed && onConfigure) onConfigure(); });
      this.footer.addMenuItem(this.configureItem);
      this.attachIcon(this.configureItem, "hardware");
      this.menu.addMenuItem(this.footer);
      this.setInteraction(DEFAULT_POPUP_INTERACTION);
      this.openSignal = this.menu.connect("open-state-changed", (_menu: any, open: boolean) => {
        // No hardware reads, no removeAll(), no actor destruction. A dismissed
        // popup always returns to a compact collapsed state on the next open.
        if (!open) { this.collapseSubmenus(); return; }
        if (!this.disposed) syncLightBackgroundClass(this.menu.actor);
        if (!this.disposed && this.snapshot) this.updateValues(this.snapshot);
        if (!this.disposed && this.interaction.rememberGroups) this.restoreGroups();
      });
    }
    private flexLabel(label: any, wrap = false): void {
      if (!label) return;
      try {
        const text = label.clutter_text;
        if (!text) return;
        if (wrap) {
          if (typeof text.set_line_wrap === "function") text.set_line_wrap(true);
          if (Pango?.WrapMode && typeof text.set_line_wrap_mode === "function") text.set_line_wrap_mode(Pango.WrapMode.WORD_CHAR);
        } else {
          if (typeof text.set_line_wrap === "function") text.set_line_wrap(false);
          if (Pango?.EllipsizeMode && typeof text.set_ellipsize === "function") text.set_ellipsize(Pango.EllipsizeMode.END);
        }
      } catch (_) { /* Older Cinnamon themes/actors may not expose ClutterText helpers. */ }
    }

    private section(title: TextKey): any {
      let separator: any = null;
      if (this.headers.size) { separator = new Popup.PopupSeparatorMenuItem(); this.content.addMenuItem(separator); }
      const section = new Popup.PopupMenuSection();
      (section as any)._cinnametricsSeparator = separator;
      const heading = new Popup.PopupMenuItem(this.i18n.text(title), { reactive: false });
      heading.actor.add_style_class_name("cinnametrics-section-header");
      heading.label.add_style_class_name("cinnametrics-section-label");
      this.flexLabel(heading.label);
      section.addMenuItem(heading); this.headers.set(title, heading);
      this.attachIcon(heading, title === "processor" ? "cpu" : title === "memory" ? "memory" : title === "storage" ? "storage"
        : title === "network" ? "network" : title === "gpu" ? "gpu" : title === "battery" ? "battery" : "hardware");
      this.content.addMenuItem(section);
      return section;
    }
    private group(parent: any, id: string, title: string, icon?: IconKind): any {
      let existing = this.groups.get(id);
      // A device moved between "single" (directly in its section) and "several"
      // (inside the devices list). Only reconcile() calls this with a new parent,
      // and reconcile runs while the popup is closed.
      if (existing && existing.parent !== parent) { this.destroyGroup(id); existing = undefined; }
      if (existing) { if (existing.item.label.get_text() !== title) existing.item.label.set_text(title); return existing.item.menu; }
      const item = new Popup.PopupSubMenuMenuItem(title);
      // One scroll owner: nested ScrollViews must not swallow wheel/touchpad events or reserve gutters.
      item.menu.actor.set_mouse_scrolling(false);
      item.menu.actor.set_policy(St.PolicyType.NEVER, St.PolicyType.NEVER);
      item.menu._needsScrollbar = () => false;
      item.label.add_style_class_name("cinnametrics-group-label");
      this.flexLabel(item.label);
      this.attachIcon(item, icon ?? (id === "cores" ? "cpu" : "network"));
      parent.addMenuItem(item);
      const openSignal = item.menu.connect("open-state-changed", (_menu: any, open: boolean) => {
        // Cinnamon turns the arrow by the animated height and never sets the final
        // angle: when the last frame lags, the arrow stays visibly tilted.
        const rtl = item.menu.actor.get_direction?.() === St.TextDirection.RTL;
        if (item._triangle) item._triangle.rotation_angle_z = open ? (rtl ? -90 : 90) : 0;
        if (open && !this.disposed) this.collapseCompetingSubmenus(id);
        if (open) this.expandedGroups.add(id);
        else if (this.menu.isOpen) this.expandedGroups.delete(id);
      });
      this.groups.set(id, { item, parent, openSignal });
      return item.menu;
    }
    /**
     * Global accordion for expandable popup lists. Opening a group closes every
     * other open branch, even when it belongs to another top-level section
     * (CPU -> Memory -> Storage, etc.). Ancestors of the newly opened group are
     * preserved so nested hardware/device menus can remain open together.
     */
    private collapseCompetingSubmenus(openId: string): void {
      const keep = new Set<string>([openId]);
      let parent = this.groups.get(openId)?.parent;
      const visited = new Set<any>();
      while (parent && !visited.has(parent)) {
        visited.add(parent);
        let ancestorId: string | null = null;
        for (const [id, group] of this.groups) {
          if (group.item.menu === parent) { ancestorId = id; break; }
        }
        if (ancestorId == null) break;
        keep.add(ancestorId);
        parent = this.groups.get(ancestorId)?.parent;
      }

      const depth = (group: Group): number => {
        let value = 0;
        let current = group.parent;
        const seen = new Set<any>();
        while (current && !seen.has(current)) {
          seen.add(current);
          let ancestor: Group | null = null;
          for (const candidate of this.groups.values()) {
            if (candidate.item.menu === current) { ancestor = candidate; break; }
          }
          if (!ancestor) break;
          value++;
          current = ancestor.parent;
        }
        return value;
      };

      // Close children before parents. Native Cinnamon also closes descendants
      // with a parent, but doing it explicitly avoids stale grabs/animations and
      // makes the behavior deterministic across Cinnamon versions.
      const competing = Array.from(this.groups.entries())
        .filter(([id, group]) => !keep.has(id) && group.item.menu.isOpen)
        .sort((a, b) => depth(b[1]) - depth(a[1]));
      for (const [, group] of competing) if (group.item.menu.isOpen) group.item.menu.close(false);
    }
    /** Groups the user left expanded. Closing the popup itself does not count as collapsing. */
    private readonly expandedGroups = new Set<string>();
    /** Parents were created before children, so map order opens ancestors first. */
    private restoreGroups(): void {
      for (const [id, group] of this.groups) {
        if (!this.expandedGroups.has(id)) continue;
        if (group.item.actor.visible !== false && !group.item.menu.isOpen) group.item.menu.open(false);
      }
    }
    private collapseSubmenus(): void {
      if (this.disposed) return;
      for (const group of Array.from(this.groups.values()).reverse()) if (group.item.menu.isOpen) group.item.menu.close(false);
    }
    private row(parent: any, id: string, title: string, value = "--", dynamic = false, icon?: IconKind, metricId?: string): void {
      if (this.rows.has(id)) return;
      const interactive = Boolean(metricId && this.onTogglePanelMetric);
      const item = new Popup.PopupBaseMenuItem({ reactive: interactive, activate: interactive,
        hover: interactive, focusOnHover: interactive });
      item.actor.add_style_class_name("cinnametrics-metric-row");
      this.keepReadable(item.actor);
      // A single column contains the entire row. Separate PopupMenu columns used
      // to push the status button beyond the available allocation in some themes.
      const content = new St.BoxLayout({ style_class: "cinnametrics-row-content", reactive: false, x_expand: true });
      const kind = icon ?? (id === "cpu" || id.startsWith("core:") ? "cpu"
        : ["ram", "available", "swap"].includes(id) ? "memory"
        : /(?:^|:)(rx|received)$/.test(id) ? "download"
        : /(?:^|:)(tx|sent)$/.test(id) ? "upload" : "network");
      let glyph: any = undefined;
      if (this.icons) {
        glyph = this.icons.create();
        content.add(glyph, { y_align: St.Align.MIDDLE, y_fill: false });
        this.iconActors.set(glyph, kind);
        glyph.connect("destroy", () => this.iconActors.delete(glyph));
        this.icons.apply(glyph, kind, this.appearance, 16, this.appearance.popupIcons);
      }
      const name = new St.Label({ text: title, style_class: "cinnametrics-metric-label", reactive: false, x_expand: true });
      const val = new St.Label({ text: value, style_class: "cinnametrics-metric-value", reactive: false });
      this.flexLabel(name);
      content.add(name, { expand: true, x_fill: true, y_align: St.Align.MIDDLE });
      content.add(val, { y_align: St.Align.MIDDLE });
      // Read-only rows keep the column empty, so every value ends at the same edge.
      const pinLabel = this.onTogglePanelMetric
        ? new St.Label({ text: interactive ? "+" : "", style_class: "cinnametrics-selection", reactive: false }) : undefined;
      if (pinLabel) content.add(pinLabel, { y_align: St.Align.MIDDLE });
      item.addActor(content, { span: -1, expand: true, align: St.Align.START });
      if (interactive) {
        // Use Cinnamon's native activation path for pointer, touch and keyboard,
        // propagating keepMenu=true all the way through nested submenus.
        item.activate = (event: any): void => {
          if (this.disposed || !this.interaction.clickToggle) return;
          const type = event && typeof event.type === "function" ? event.type() : null;
          const types = imports.gi.Clutter.EventType;
          if (types && (type === types.BUTTON_PRESS || type === types.BUTTON_RELEASE) && typeof event?.get_button === "function" && event.get_button() !== 1) return;
          item.emit("activate", event, true);
        };
        item.connect("activate", () => {
          if (!this.disposed && this.interaction.clickToggle) this.onTogglePanelMetric!(metricId!);
        });
        // "+" is an affordance, not a status: reveal it on hover/keyboard focus only.
        item.connect("active-changed", () => {
          const current = this.rows.get(id);
          if (!this.disposed && current) this.updateRowState(current);
        });
      }
      parent.addMenuItem(item);
      const row: Row = { item, parent, name, value: val, icon: glyph, pinLabel, metricId, lastName: title, lastValue: value, dynamic };
      this.rows.set(id, row);
      this.updateRowState(row);
    }

    /** PopupBaseMenuItem reserves the column of a hidden child, a BoxLayout does not:
     * without this, titles would stay indented and the readings would not. */
    private sizeIconColumn(icon: any): void { icon.set_width(this.iconsVisible ? -1 : 0); }
    private attachIcon(item: any, kind: IconKind): void {
      if (!this.icons) return;
      const icon = this.icons.create();
      // Position is tracked by PopupBaseMenuItem, not only by the actor tree.
      // span=0 keeps icon + label in one column and preserves right-aligned values.
      item.addActor(icon, { position: 0, span: 0, align: St.Align.START });
      this.iconActors.set(icon, kind);
      this.columnIcons.add(icon);
      icon.connect("destroy", () => { this.iconActors.delete(icon); this.columnIcons.delete(icon); });
      this.icons.apply(icon, kind, this.appearance, 16, this.appearance.popupIcons);
      this.sizeIconColumn(icon);
    }
    private destroyGroup(id: string): void {
      const group = this.groups.get(id);
      if (!group) return;
      const menu = group.item.menu;
      for (const [childId, child] of Array.from(this.groups.entries())) if (child.parent === menu) this.destroyGroup(childId);
      for (const [rowId, row] of Array.from(this.rows.entries())) if (row.parent === menu) this.rows.delete(rowId);
      try { if (menu.isOpen) menu.close(false); } catch (_) { /* already closed */ }
      try { menu.disconnect(group.openSignal); } catch (_) { /* already disconnected */ }
      try { group.item.destroy(); } catch (_) { /* already destroyed */ }
      this.groups.delete(id);
      this.expandedGroups.delete(id);
    }
    /** One device: show it directly in its section instead of "Devices > Device". */
    private deviceParent(section: any, listId: string, count: number, activeGroups: Set<string>): any {
      const list = this.groups.get(listId)!;
      const single = count === 1;
      // reconcile() applies visibility from activeGroups once topology is final.
      if (single) activeGroups.delete(listId);
      if (single && list.item.menu.isOpen) list.item.menu.close(false);
      return single ? section : list.item.menu;
    }
    private pruneDynamicTopology(activeRows: ReadonlySet<string>, activeGroups: ReadonlySet<string>): void {
      // Reconcile runs only while the top-level popup is closed. It is therefore
      // safe to destroy actors that belonged to hardware which disappeared.
      // This bounds memory during long sessions with VPN/USB/sensor churn.
      for (const [id, row] of Array.from(this.rows.entries())) {
        if (!row.dynamic || activeRows.has(id)) continue;
        try { row.item.destroy(); } catch (_) { /* native menu may already own teardown */ }
        this.rows.delete(id);
      }
      for (const [id, group] of Array.from(this.groups.entries())) {
        const dynamic = /^(?:net|mount|disk|gpu|battery|hw):/.test(id);
        if (!dynamic || activeGroups.has(id)) continue;
        try { if (group.item.menu.isOpen) group.item.menu.close(false); } catch (_) { /* already closed */ }
        try { group.item.menu.disconnect(group.openSignal); } catch (_) { /* already disconnected */ }
        try { group.item.destroy(); } catch (_) { /* already destroyed */ }
        this.groups.delete(id);
      }
    }

    /** St marks actors that do not react as ":insensitive" and themes dim them.
     * A reading that cannot be clicked is still live information, not disabled. */
    private keepReadable(actor: any): void { actor.remove_style_pseudo_class("insensitive"); }
    private updateRowState(row: Row): void {
      if (row.pinLabel) row.pinLabel.visible = this.interaction.showStatus;
      if (!row.metricId || !this.onTogglePanelMetric) return;
      const active = this.pinned.has(row.metricId);
      if (row.pinLabel) {
        row.pinLabel.set_text(active ? "\u2713" : "+");
        // Opacity (not visibility) keeps the column width, so values never shift.
        row.pinLabel.opacity = active || (row.item.active && this.interaction.clickToggle) ? 255 : 0;
      }
      row.item.actor.can_focus = this.interaction.clickToggle;
      row.item.actor.reactive = this.interaction.clickToggle;
      this.keepReadable(row.item.actor);
      const severityText = alertSeverityText(this.alertPopupColors ? this.alertStates.get(row.metricId) : null, this.i18n);
      row.item.actor.accessible_name = `${row.lastName}: ${row.lastValue}${severityText ? ` (${severityText})` : ""}${
        this.interaction.clickToggle ? `. ${this.i18n.tr(active ? "In panel. Click to hide." : "Not in panel. Click to show.")}` : ""}`;
    }
    setInteraction(interaction: PopupInteraction): void {
      if (this.disposed) return;
      this.interaction = { ...interaction };
      this.hintItem.label.set_text(this.i18n.tr("Click readings to show/hide them in the panel."));
      this.hintItem.actor.visible = interaction.showHint && interaction.clickToggle;
      this.menu.actor[interaction.compact ? "add_style_class_name" : "remove_style_class_name"]("cinnametrics-compact");
      for (const row of this.rows.values()) this.updateRowState(row);
    }
    setPinnedMetrics(ids: ReadonlySet<string>): void {
      if (this.disposed) return;
      this.pinned = new Set(ids);
      for (const row of this.rows.values()) this.updateRowState(row);
    }
    setAppearance(appearance: AppearanceOptions): void {
      if (this.disposed) return;
      this.appearance = appearance;
      let hasVisibleIcons = Boolean(this.icons && appearance.popupIcons);
      if (this.icons) {
        let anyApplied = false;
        for (const [actor, kind] of this.iconActors) {
          if (this.icons.apply(actor, kind, appearance, 16, appearance.popupIcons)) anyApplied = true;
        }
        if (this.iconActors.size > 0) hasVisibleIcons = anyApplied;
      }
      this.iconsVisible = hasVisibleIcons;
      for (const icon of this.columnIcons) this.sizeIconColumn(icon);
      this.menu.actor[hasVisibleIcons ? "remove_style_class_name" : "add_style_class_name"]("cinnametrics-no-icons");
    }
    private gpuRuntimeText(gpu: GpuDeviceMetrics): string {
      return gpu.runtimeStatus === "suspended" ? this.i18n.text("suspended") : this.i18n.text("awake");
    }
    private set(id: string, title: string, value: string): void {
      const row = this.rows.get(id);
      if (!row) return; // New hardware is materialized only before a user opens the popup.
      if (row.lastName !== title) { row.name.set_text(title); row.lastName = title; }
      const alert = row.metricId && this.alertPopupColors ? this.alertStates.get(row.metricId) : null;
      // With popup colors on, severity is the color (critical also bold): no "!".
      // With colors off, a hardware alarm keeps its "!" as the only cue.
      if (this.alertPopupColors) value = withoutAlarmMarker(value);
      if (row.lastValue !== value) { row.value.set_text(value); row.lastValue = value; }
      const severityText = alertSeverityText(alert, this.i18n);
      if (row.metricId && this.onTogglePanelMetric) this.updateRowState(row);
      else row.item.actor.accessible_name = `${title}: ${value}${severityText ? ` (${severityText})` : ""}`;
      // Popup alerts are static: the reading shares one sustained color, without pulsing.
      applyAlertSeverity(row.name, alert);
      applyAlertSeverity(row.value, alert);
      if (row.icon) applyAlertSeverity(row.icon, alert);
    }
    receive(snapshot: MetricsSnapshot, options: ViewOptions, alertStates: ReadonlyMap<string, MetricAlertState> = new Map(),
      alertPopupColors = true): void {
      if (this.disposed) return;
      this.snapshot = snapshot;
      this.options = options;
      this.alertStates = alertStates;
      this.alertPopupColors = alertPopupColors;
      if (this.menu.isOpen) this.updateValues(snapshot);
    }
    toggle(): void {
      if (this.disposed) return;
      if (!this.menu.isOpen && this.snapshot) {
        this.reconcile(this.snapshot);
        this.updateValues(this.snapshot);
      }
      this.menu.toggle();
    }
    private reconcile(snapshot: MetricsSnapshot): void {
      // This method is called ONLY from the user's open action, never the timer.
      if (this.menu.isOpen) throw new Error("CinnaMetrics: topology change while popup is open");
      const activeRows = new Set<string>();
      const activeGroups = new Set<string>(["cores", "cpu-details", "network-details", "temperatures", "memory-details", "storage-details",
        "storage-mounts", "storage-devices", "gpu-devices", "battery-devices", "hardware-devices"]);
      for (const core of snapshot.cpu?.cores ?? []) {
        const usage = `core:${core.id}`, freq = `corefreq:${core.id}`;
        activeRows.add(usage); activeRows.add(freq);
        this.row(this.coreMenu, usage, core.label, "--%", true, "cpu", metricIdForCpuCore(core.id));
        this.row(this.coreMenu, freq, `${core.label} · ${this.i18n.text("frequency")}`, "--", true, "cpu", metricIdForCpuCoreFrequency(core.id));
      }
      if ((snapshot.powercap?.domains.length ?? 0) > 0) activeGroups.add("power-domains");
      for (const domain of snapshot.powercap?.domains ?? []) {
        for (const suffix of ["power", "energy"] as const) {
          const id = `power:${domain.id}:${suffix}`; activeRows.add(id);
          const label = suffix === "power" ? `${domain.name} · ${this.i18n.text("power")}` : `${domain.name} · ${this.i18n.text("energy")}`;
          this.row(this.powerMenu, id, label, "--", true, "power", metricIdForPowerDomain(domain.id, suffix));
        }
      }
      for (const network of snapshot.network?.interfaces ?? []) {
        const groupId = `net:${network.name}`; activeGroups.add(groupId);
        const parent = this.group(this.networkMenu, groupId, network.name, network.wireless ? "wifi" : "network");
        const rows: readonly ["rx" | "tx" | "received" | "sent" | "speed" | "signal" | "quality" | "state", boolean][] = [
          ["rx", true], ["tx", true], ["received", true], ["sent", true],
          ["speed", Boolean(network.speedCapable)], ["signal", Boolean(network.wireless)], ["quality", Boolean(network.wireless)], ["state", true]
        ];
        for (const [suffix, supported] of rows) {
          if (!supported) continue;
          const id = `${groupId}:${suffix}`; activeRows.add(id);
          const metricSuffix = suffix === "rx" ? "download" : suffix === "tx" ? "upload" : suffix === "received" ? "received"
            : suffix === "sent" ? "sent" : suffix === "speed" ? "speed" : suffix === "signal" ? "signal" : suffix === "quality" ? "quality" : null;
          const icon: IconKind | undefined = suffix === "rx" || suffix === "received" ? "download" : suffix === "tx" || suffix === "sent" ? "upload"
            : suffix === "signal" || suffix === "quality" ? "wifi" : "network";
          const qualityLabel = network.wirelessQualityEstimated ? this.i18n.tr("Wi-Fi quality (estimate)") : this.i18n.tr("Wi-Fi quality");
          const label = suffix === "rx" ? this.i18n.text("download") : suffix === "tx" ? this.i18n.text("upload")
            : suffix === "received" ? this.i18n.text("received") : suffix === "sent" ? this.i18n.text("sent")
              : suffix === "speed" ? this.i18n.text("linkSpeed") : suffix === "signal" ? this.i18n.text("signal")
                : suffix === "quality" ? qualityLabel : this.i18n.text("state");
          this.row(parent, id, label, "--", true, icon, metricSuffix ? metricIdForNetworkInterface(network.name, metricSuffix) : undefined);
        }
      }
      for (const mount of snapshot.storage?.mounts ?? []) {
        const groupId = `mount:${mount.path}`; activeGroups.add(groupId);
        const parent = this.group(this.storageMountMenu, groupId, mount.path, "storage");
        for (const suffix of ["usage", "used", "free", "total"] as const) {
          const id = `${groupId}:${suffix}`; activeRows.add(id);
          const label = suffix === "usage" ? this.i18n.text("usage") : suffix === "used" ? this.i18n.text("used")
            : suffix === "free" ? this.i18n.text("free") : this.i18n.text("total");
          this.row(parent, id, label, "--", true, "storage", metricIdForStorageMount(mount.path, suffix));
        }
      }
      for (const device of snapshot.storage?.devices ?? []) {
        // Not the kernel name: another disk can reuse sdX and would inherit these rows.
        const groupId = `disk:${device.stableId || device.name}`; activeGroups.add(groupId);
        const parent = this.group(this.storageDeviceMenu, groupId, storageDeviceTitle(device, snapshot.storage, this.i18n), "storage");
        const rows: readonly [string, boolean][] = [
          ["read.rate", true], ["write.rate", true], ["read.iops", true], ["write.iops", true],
          ["utilization", true], ["read.latency", true], ["write.latency", true] // no value while idle
        ];
        for (const [suffix, supported] of rows) {
          if (!supported) continue;
          const id = `${groupId}:${suffix}`; activeRows.add(id);
          const label = suffix === "read.rate" ? this.i18n.text("read") : suffix === "write.rate" ? this.i18n.text("write")
            : suffix === "read.iops" ? this.i18n.tr("Read IOPS") : suffix === "write.iops" ? this.i18n.tr("Write IOPS")
              : suffix === "utilization" ? this.i18n.text("activity") : suffix === "read.latency" ? this.i18n.tr("Read latency")
                : this.i18n.tr("Write latency");
          this.row(parent, id, label, "--", true, "storage", metricIdForStorageDevice(device.stableId, suffix));
        }
      }
      const gpuVisible = (snapshot.gpu?.devices.length ?? 0) > 0;
      this.gpuSection.actor.visible = gpuVisible;
      if ((this.gpuSection as any)._cinnametricsSeparator) (this.gpuSection as any)._cinnametricsSeparator.actor.visible = gpuVisible;
      const gpuParent = this.deviceParent(this.gpuSection, "gpu-devices", snapshot.gpu?.devices.length ?? 0, activeGroups);
      for (const gpu of snapshot.gpu?.devices ?? []) {
        const groupId = `gpu:${gpu.id}`; activeGroups.add(groupId);
        const parent = this.group(gpuParent, groupId, gpu.name, "gpu");
        for (const [suffix, label, value] of [
          ["driver", this.i18n.tr("Driver"), gpu.driver ?? "--"],
          ["pci", "PCI", gpu.pciAddress ?? "--"],
          ...(gpu.runtimeStatus ? [["runtime", this.i18n.tr("Power state"), this.gpuRuntimeText(gpu)] as const] : [])
        ] as const) {
          const id = `${groupId}:${suffix}`; activeRows.add(id);
          this.row(parent, id, label, value, true, "gpu");
        }
        const memoryName = gpu.memoryKind === "gtt" ? "GTT" : gpu.memoryKind === "shared"
          ? this.i18n.tr("Shared memory") : "VRAM";
        const caps = new Set<GpuCapability>(gpu.capabilities ?? [
          ...(gpu.usagePercent !== null ? ["usage" as GpuCapability] : []),
          ...(gpu.memoryUsedBytes !== null ? ["memory.used" as GpuCapability] : []), ...(gpu.memoryTotalBytes !== null ? ["memory.total" as GpuCapability] : []),
          ...(gpu.memoryUsagePercent !== null && gpu.memoryUsagePercent !== undefined ? ["memory.usage" as GpuCapability] : []),
          ...(gpu.sharedMemoryUsedBytes !== null && gpu.sharedMemoryUsedBytes !== undefined ? ["memory.shared.used" as GpuCapability] : []),
          ...(gpu.sharedMemoryTotalBytes !== null && gpu.sharedMemoryTotalBytes !== undefined ? ["memory.shared.total" as GpuCapability] : []),
          ...(gpu.coreClockMHz !== null ? ["clock.core" as GpuCapability] : []),
          ...(gpu.requestedCoreClockMHz !== null && gpu.requestedCoreClockMHz !== undefined ? ["clock.requested" as GpuCapability] : []),
          ...(gpu.memoryClockMHz !== null ? ["clock.memory" as GpuCapability] : []),
          ...(gpu.temperatureCelsius !== null ? ["temperature" as GpuCapability] : []), ...(gpu.powerWatts !== null ? ["power" as GpuCapability] : []),
          ...(gpu.fanRpm !== null ? ["fan.rpm" as GpuCapability] : []), ...(gpu.fanPercent !== null ? ["fan.percent" as GpuCapability] : [])
        ]);
        const gpuRows: readonly [GpuCapability, string, IconKind][] = [
          ["usage", gpu.telemetry?.usage?.quality === "derived" ? this.i18n.tr("Activity (non-idle)") : this.i18n.tr("Usage / activity"), "gpu"],
          ["memory.used", memoryName, "gpu"], ["memory.total", `${memoryName} ${this.i18n.text("total")}`, "gpu"],
          ["memory.usage", this.i18n.tr("Memory activity"), "gpu"],
          ["memory.shared.used", "GTT", "gpu"], ["memory.shared.total", `GTT ${this.i18n.text("total")}`, "gpu"],
          ["clock.core", this.i18n.tr("Actual clock"), "gpu"],
          ["clock.requested", this.i18n.tr("Requested clock"), "gpu"],
          ["clock.memory", this.i18n.tr("Memory clock"), "gpu"],
          ["temperature", this.i18n.tr("Temperature"), "temperature"],
          ["power", this.i18n.text("power"), "power"], ["fan.rpm", this.i18n.tr("Fan RPM"), "fan"],
          ["fan.percent", gpu.fanPercentKind === "pwm" ? this.i18n.tr("PWM / fan duty") : this.i18n.tr("Fan %"), "fan"]
        ];
        for (const [suffix, label, icon] of gpuRows) {
          if (!caps.has(suffix)) continue;
          const id = `${groupId}:${suffix}`; activeRows.add(id);
          this.row(parent, id, label, "--", true, icon, metricIdForGpu(gpu.id, suffix));
        }
      }
      const batteryVisible = (snapshot.battery?.batteries.length ?? 0) > 0;
      this.batterySection.actor.visible = batteryVisible;
      if ((this.batterySection as any)._cinnametricsSeparator) (this.batterySection as any)._cinnametricsSeparator.actor.visible = batteryVisible;
      const batteryParent = this.deviceParent(this.batterySection, "battery-devices", snapshot.battery?.batteries.length ?? 0, activeGroups);
      for (const battery of snapshot.battery?.batteries ?? []) {
        const groupId = `battery:${battery.id}`; activeGroups.add(groupId);
        const parent = this.group(batteryParent, groupId, battery.model || battery.name, "battery");
        const caps = new Set<BatteryCapability>(battery.capabilities ?? [
          ...(battery.capacityPercent !== null ? ["capacity" as BatteryCapability] : []), "status" as BatteryCapability,
          ...(battery.energyNowWh !== null ? ["energy.now" as BatteryCapability] : []), ...(battery.energyFullWh !== null ? ["energy.full" as BatteryCapability] : []),
          ...(battery.energyFullDesignWh !== null ? ["energy.design" as BatteryCapability] : []), ...(battery.powerWatts !== null ? ["power" as BatteryCapability] : []),
          ...(battery.healthPercent !== null ? ["health" as BatteryCapability] : []), ...(battery.cycleCount !== null ? ["cycles" as BatteryCapability] : []),
          ...(battery.timeToEmptySeconds !== null || battery.timeToFullSeconds !== null ? ["remaining" as BatteryCapability] : []),
          ...(battery.voltageVolts !== null ? ["voltage" as BatteryCapability] : []), ...(battery.currentAmps !== null ? ["current" as BatteryCapability] : [])
        ]);
        for (const [suffix, label, icon] of [
          ["capacity", this.i18n.tr("Charge"), "battery"], ["status", this.i18n.tr("Status"), "battery"],
          ["energy.now", this.i18n.tr("Current energy"), "battery"], ["energy.full", this.i18n.tr("Full energy"), "battery"],
          ["energy.design", this.i18n.tr("Design energy"), "battery"], ["power", this.i18n.text("power"), "power"], ["health", this.i18n.text("health"), "battery"], ["cycles", this.i18n.text("cycles"), "battery"],
          ["remaining", this.i18n.text("remaining"), "battery"], ["voltage", this.i18n.text("voltage"), "battery"], ["current", this.i18n.text("current"), "battery"]] as readonly [BatteryCapability, string, IconKind][]) {
          if (!caps.has(suffix)) continue;
          const id = `${groupId}:${suffix}`; activeRows.add(id);
          this.row(parent, id, label, "--", true, icon, metricIdForBattery(battery.id, suffix));
        }
      }
      const counts = new Map<string, number>(), labels = new Map<string, string>();
      for (const reading of snapshot.hardware.sensors) {
        const sensor = reading.sensor;
        if (!labels.has(sensor.groupId)) {
          const number = (counts.get(sensor.group) ?? 0) + 1; counts.set(sensor.group, number);
          labels.set(sensor.groupId, `${this.i18n.group(sensor.group)} #${number}`);
        }
        const groupId = `hw:${sensor.groupId}`; activeGroups.add(groupId);
        const parent = this.group(this.hardwareSection, groupId, labels.get(sensor.groupId)!, hardwareIcon(sensor.group));
        const id = `sensor:${sensor.id}`; activeRows.add(id);
        const icon: IconKind = sensor.kind === "fan" ? "fan" : sensor.kind === "power" || sensor.kind === "energy" ? "power"
          : sensor.kind === "temperature" ? hardwareIcon(sensor.group) : "hardware";
        this.row(parent, id, this.i18n.sensorLabel(sensor.label), "--", true, icon, metricIdForSensor(sensor.id));
      }
      this.pruneDynamicTopology(activeRows, activeGroups);
      for (const [id, row] of this.rows) if (row.dynamic) row.item.actor.visible = activeRows.has(id);
      for (const [id, group] of this.groups) group.item.actor.visible = activeGroups.has(id);
      this.emptyHardware.actor.visible = snapshot.hardware.sensors.length === 0;
    }
    private updateValues(snapshot: MetricsSnapshot): void {
      const t = (key: TextKey): string => this.i18n.text(key);
      const glanceDecimals = precisionProfileDecimals(this.options.precisionProfile);
      const percent = (value: number | null | undefined): string => formatPercentPrecision(value, glanceDecimals);
      const fixed = (value: number | null | undefined, suffix: string, decimals = 1): string => value === null || value === undefined || !Number.isFinite(value) ? "--" : `${value.toFixed(decimals)} ${suffix}`;
      for (const [key, item] of this.headers) if (item.label.get_text() !== t(key)) item.label.set_text(t(key));
      this.configureItem.label.set_text(this.i18n.tr("Organize panel..."));
      this.groups.get("temperatures")!.item.label.set_text(this.i18n.tr("More CPU temperatures"));
      this.groups.get("cpu-details")!.item.label.set_text(this.i18n.tr("More CPU readings"));
      this.groups.get("power-domains")!.item.label.set_text(this.i18n.tr("Power domains"));
      this.groups.get("memory-details")!.item.label.set_text(this.i18n.tr("More memory readings"));
      this.groups.get("storage-details")!.item.label.set_text(this.i18n.text("storageDetails"));
      this.groups.get("storage-mounts")!.item.label.set_text(this.i18n.tr("Filesystems"));
      this.groups.get("storage-devices")!.item.label.set_text(this.i18n.tr("Block devices"));
      this.groups.get("gpu-devices")!.item.label.set_text(this.i18n.tr("Graphics devices"));
      this.groups.get("battery-devices")!.item.label.set_text(this.i18n.tr("Batteries"));
      this.groups.get("hardware-devices")!.item.label.set_text(this.i18n.tr("Devices and sensors"));
      this.rescanItem.label.set_text(t("rescan")); this.emptyHardware.label.set_text(t("noSensors"));
      this.groups.get("cores")!.item.label.set_text(`${t("logical")} (${snapshot.cpu?.cores.length ?? 0})`);
      this.groups.get("network-details")!.item.label.set_text(t("details"));
      this.set("cpu", "CPU", percent(snapshot.cpu?.percent));
      this.set("cpu-frequency", this.i18n.tr("Average frequency (logical CPUs)"), formatFrequency(snapshot.cpu?.frequencyAverageMHz));
      const packagePowerCapable = (snapshot.powercap?.domains ?? []).some(domain => /(?:^|\b)(?:package|pkg)(?:[-_\s]*\d+)?(?:\b|$)/i.test(domain.name));
      const packagePowerRow = this.rows.get("cpu-package-power");
      if (packagePowerRow) packagePowerRow.item.actor.visible = packagePowerCapable;
      this.set("cpu-package-power", this.i18n.tr("Package power"), formatPower(snapshot.powercap?.packagePowerWatts));
      this.set("cpu-load1", this.i18n.tr("Load 1 min"), snapshot.cpu?.load1 == null ? "--" : snapshot.cpu.load1.toFixed(2));
      this.set("cpu-load5", this.i18n.tr("Load 5 min"), snapshot.cpu?.load5 == null ? "--" : snapshot.cpu.load5.toFixed(2));
      this.set("cpu-load15", this.i18n.tr("Load 15 min"), snapshot.cpu?.load15 == null ? "--" : snapshot.cpu.load15.toFixed(2));
      this.set("uptime", this.i18n.tr("Uptime"), formatDuration(snapshot.cpu?.uptimeSeconds));
      const selected = pickPrimaryTemperature(snapshot.hardware.sensors, this.options.temperatureSensor);
      const primary = pickPrimaryTemperature(snapshot.hardware.sensors, "auto");
      this.set("cpu-temp-average", this.i18n.tr("Temperature"), formatTemperature(cpuAverageTemperature(snapshot.hardware.sensors), this.options.temperatureUnit, glanceDecimals));
      this.set("cpu-temp-selected", this.i18n.tr("Selected temperature"), selected ? formatSensorValue(selected, this.i18n, this.options, glanceDecimals) : t("unavailable"));
      this.set("cpu-temp-primary", this.i18n.tr("Primary CPU"), primary ? formatSensorValue(primary, this.i18n, this.options, glanceDecimals) : t("unavailable"));
      const m = snapshot.memory, n = snapshot.network;
      this.set("ram", this.i18n.tr("RAM usage"), percent(m?.percent));
      this.set("ram-used", this.i18n.tr("Used RAM"), formatBytes(m?.usedBytes));
      this.set("ram-total", this.i18n.tr("Total RAM"), formatBytes(m?.totalBytes));
      this.set("ram-combined", this.i18n.tr("Used / total"), `${formatBytes(m?.usedBytes)} / ${formatBytes(m?.totalBytes)}`);
      this.set("swap-total", this.i18n.tr("Swap total"), formatBytes(m?.swapTotalBytes));
      this.set("available", t(m?.estimatedAvailable ? "estimated" : "available"), formatBytes(m?.availableBytes));
      this.set("swap", t("swap"), m && m.swapTotalBytes === 0 ? t("noSwap") : formatBytes(m?.swapUsedBytes));
      const storage = snapshot.storage?.root;
      this.set("storage-usage", this.i18n.tr("Usage of /"), percent(storage?.usedPercent));
      this.set("storage-free", this.i18n.tr("Free on /"), formatBytes(storage?.freeBytes));
      this.set("storage-device", t("disk"), storage?.source || storage?.deviceName || t("unavailable"));
      this.set("storage-filesystem", t("filesystem"), storage?.fsType || t("unavailable"));
      this.set("storage-used", t("used"), formatBytes(storage?.usedBytes)); this.set("storage-total", t("total"), formatBytes(storage?.totalBytes));
      this.set("storage-read", t("read"), formatRate(storage?.readBytesPerSecond, this.options.rateUnit));
      this.set("storage-write", t("write"), formatRate(storage?.writeBytesPerSecond, this.options.rateUnit));
      this.set("storage-read-iops", this.i18n.tr("Reads/s"), storage?.readsPerSecond == null ? "--" : `${storage.readsPerSecond.toFixed(storage.readsPerSecond >= 10 ? 0 : 1)} IOPS`);
      this.set("storage-write-iops", this.i18n.tr("Writes/s"), storage?.writesPerSecond == null ? "--" : `${storage.writesPerSecond.toFixed(storage.writesPerSecond >= 10 ? 0 : 1)} IOPS`);
      this.set("storage-activity", t("activity"), percent(storage?.utilizationPercent));
      this.set("storage-read-latency", this.i18n.tr("Read latency"), fixed(storage?.readLatencyMs, "ms", 1));
      this.set("storage-write-latency", this.i18n.tr("Write latency"), fixed(storage?.writeLatencyMs, "ms", 1));
      this.set("interface", t("interface"), n?.selected.join(" + ") || t("unavailable"));
      this.set("rx", t("download"), formatRate(n?.rxBytesPerSecond, this.options.rateUnit)); this.set("tx", t("upload"), formatRate(n?.txBytesPerSecond, this.options.rateUnit));
      this.set("received", t("received"), formatBytes(n?.rxBytesTotal)); this.set("sent", t("sent"), formatBytes(n?.txBytesTotal));
      const selectedIface = n?.selected.length === 1 ? n.interfaces.find(item => item.name === n.selected[0]) : undefined;
      const speedRow = this.rows.get("link-speed"), signalRow = this.rows.get("wifi-signal");
      if (speedRow) speedRow.item.actor.visible = Boolean(selectedIface?.speedCapable);
      if (signalRow) signalRow.item.actor.visible = Boolean(selectedIface?.wireless);
      this.set("link-speed", t("linkSpeed"), selectedIface?.speedMbps == null ? "--" : `${selectedIface.speedMbps} Mbps`);
      this.set("wifi-signal", t("signal"), selectedIface?.wirelessSignalDbm == null ? "--" : `${selectedIface.wirelessSignalDbm} dBm`);

      const seen = new Set<string>();
      for (const core of snapshot.cpu?.cores ?? []) {
        const usage = `core:${core.id}`, freq = `corefreq:${core.id}`; seen.add(usage); seen.add(freq);
        this.set(usage, core.label, percent(core.percent)); this.set(freq, `${core.label} · ${t("frequency")}`, formatFrequency(core.frequencyMHz));
      }
      for (const domain of snapshot.powercap?.domains ?? []) {
        const powerId = `power:${domain.id}:power`, energyId = `power:${domain.id}:energy`;
        seen.add(powerId); seen.add(energyId);
        this.set(powerId, `${domain.name} · ${t("power")}`, formatPower(domain.powerWatts));
        this.set(energyId, `${domain.name} · ${t("energy")}`, formatEnergy(domain.energyJoules));
      }
      for (const network of n?.interfaces ?? []) {
        const id = `net:${network.name}`;
        const values: [string, string, string][] = [["rx", t("download"), formatRate(network.rxBytesPerSecond, this.options.rateUnit)],
          ["tx", t("upload"), formatRate(network.txBytesPerSecond, this.options.rateUnit)], ["received", t("received"), formatBytes(network.rxBytes)],
          ["sent", t("sent"), formatBytes(network.txBytes)], ["speed", t("linkSpeed"), network.speedMbps == null ? "--" : `${network.speedMbps} Mbps`],
          ["signal", t("signal"), network.wirelessSignalDbm == null ? "--" : `${network.wirelessSignalDbm} dBm`],
          ["quality", network.wirelessQualityEstimated ? this.i18n.tr("Wi-Fi quality (estimate)") : this.i18n.tr("Wi-Fi quality"), percent(network.wirelessQualityPercent)],
          ["state", t("state"), `${this.i18n.networkState(network.state)} / ${t(network.physical ? "physical" : "virtual")}`]];
        for (const [suffix, title, value] of values) { seen.add(`${id}:${suffix}`); this.set(`${id}:${suffix}`, title, value); }
      }
      for (const mount of snapshot.storage?.mounts ?? []) {
        const id = `mount:${mount.path}`;
        const values: [string, string, string][] = [["usage", t("usage"), percent(mount.usedPercent)], ["used", t("used"), formatBytes(mount.usedBytes)],
          ["free", t("free"), formatBytes(mount.freeBytes)], ["total", t("total"), formatBytes(mount.totalBytes)]];
        for (const [suffix, title, value] of values) { seen.add(`${id}:${suffix}`); this.set(`${id}:${suffix}`, title, value); }
      }
      for (const device of snapshot.storage?.devices ?? []) {
        const id = `disk:${device.stableId || device.name}`;
        const formatIops = (value: number | null): string => value == null ? "--" : `${value.toFixed(value >= 10 ? 0 : 1)} IOPS`;
        const values: [string, string, string][] = [["read.rate", t("read"), formatRate(device.readBytesPerSecond, this.options.rateUnit)],
          ["write.rate", t("write"), formatRate(device.writeBytesPerSecond, this.options.rateUnit)], ["read.iops", this.i18n.tr("Read IOPS"), formatIops(device.readsPerSecond)],
          ["write.iops", this.i18n.tr("Write IOPS"), formatIops(device.writesPerSecond)], ["utilization", t("activity"), percent(device.utilizationPercent)],
          ["read.latency", this.i18n.tr("Read latency"), fixed(device.readLatencyMs, "ms")], ["write.latency", this.i18n.tr("Write latency"), fixed(device.writeLatencyMs, "ms")]];
        for (const [suffix, title, value] of values) { seen.add(`${id}:${suffix}`); this.set(`${id}:${suffix}`, title, value); }
      }
      for (const gpu of snapshot.gpu?.devices ?? []) {
        const id = `gpu:${gpu.id}`;
        const identity: [string, string, string][] = [["driver", this.i18n.tr("Driver"), gpu.driver ?? "--"], ["pci", "PCI", gpu.pciAddress ?? "--"]];
        if (gpu.runtimeStatus) identity.push(["runtime", this.i18n.tr("Power state"), this.gpuRuntimeText(gpu)]);
        const asleep = gpu.runtimeStatus === "suspended";
        for (const [suffix, title, value] of identity) { seen.add(`${id}:${suffix}`); this.set(`${id}:${suffix}`, title, value); }
        const memoryName = gpu.memoryKind === "gtt" ? "GTT" : gpu.memoryKind === "shared"
          ? this.i18n.tr("Shared memory") : "VRAM";
        const values: [string, string, string][] = [["usage", gpu.telemetry?.usage?.quality === "derived" ? this.i18n.tr("Activity (non-idle)") : this.i18n.tr("Usage"), percent(gpu.usagePercent)], ["memory.used", memoryName, formatBytes(gpu.memoryUsedBytes)],
          ["memory.total", `${memoryName} ${this.i18n.text("total")}`, formatBytes(gpu.memoryTotalBytes)], ["memory.usage", this.i18n.tr("Memory activity"), percent(gpu.memoryUsagePercent)],
          ["memory.shared.used", "GTT", formatBytes(gpu.sharedMemoryUsedBytes)], ["memory.shared.total", `GTT ${this.i18n.text("total")}`, formatBytes(gpu.sharedMemoryTotalBytes)],
          ["clock.core", this.i18n.tr("Actual clock"), gpu.coreClockMHz === 0 ? t("idle") : formatFrequency(gpu.coreClockMHz)],
          ["clock.requested", this.i18n.tr("Requested clock"), formatFrequency(gpu.requestedCoreClockMHz)],
          ["clock.memory", this.i18n.tr("Memory clock"), formatFrequency(gpu.memoryClockMHz)], ["temperature", this.i18n.tr("Temperature"), formatTemperature(gpu.temperatureCelsius, this.options.temperatureUnit, glanceDecimals)],
          ["power", t("power"), formatPower(gpu.powerWatts)], ["fan.rpm", this.i18n.tr("Fan RPM"), gpu.fanRpm == null ? "--" : `${Math.round(gpu.fanRpm)} RPM`],
          ["fan.percent", gpu.fanPercentKind === "pwm" ? this.i18n.tr("PWM / fan duty") : this.i18n.tr("Fan %"), percent(gpu.fanPercent)]];
        for (const [suffix, title, value] of values) { seen.add(`${id}:${suffix}`); this.set(`${id}:${suffix}`, title, asleep ? t("suspended") : value); }
      }
      for (const battery of snapshot.battery?.batteries ?? []) {
        const id = `battery:${battery.id}`;
        const remaining = battery.timeToEmptySeconds ?? battery.timeToFullSeconds;
        const values: [string, string, string][] = [["capacity", this.i18n.tr("Charge"), percent(battery.capacityPercent)],
          ["status", this.i18n.tr("Status"), this.i18n.batteryStatus(battery.status)],
          ["energy.now", this.i18n.tr("Current energy"), battery.energyNowWh == null ? "--" : `${battery.energyNowWh.toFixed(1)} Wh`],
          ["energy.full", this.i18n.tr("Full energy"), battery.energyFullWh == null ? "--" : `${battery.energyFullWh.toFixed(1)} Wh`],
          ["energy.design", this.i18n.tr("Design energy"), battery.energyFullDesignWh == null ? "--" : `${battery.energyFullDesignWh.toFixed(1)} Wh`],
          ["power", t("power"), formatPower(battery.powerWatts)], ["health", t("health"), percent(battery.healthPercent)],
          ["cycles", t("cycles"), battery.cycleCount == null ? "--" : String(battery.cycleCount)], ["remaining", t("remaining"), formatDuration(remaining)],
          ["voltage", t("voltage"), formatVoltage(battery.voltageVolts)], ["current", t("current"), formatCurrent(battery.currentAmps)]];
        for (const [suffix, title, value] of values) { seen.add(`${id}:${suffix}`); this.set(`${id}:${suffix}`, title, value); }
      }
      for (const reading of snapshot.hardware.sensors) { const id = `sensor:${reading.sensor.id}`; seen.add(id); this.set(id, this.i18n.sensorLabel(reading.sensor.label), formatSensorValue(reading, this.i18n, this.options, glanceDecimals)); }
      for (const [id, row] of this.rows) if (row.dynamic && !seen.has(id)) this.set(id, row.lastName, t("unavailable"));
    }
    destroy(): void {
      if (this.disposed) return;
      // Disconnect our submenu accordion handlers before native close emits
      // their final state changes during teardown.
      this.menu.disconnect(this.openSignal);
      for (const group of this.groups.values()) group.item.menu.disconnect(group.openSignal);
      // Close deepest child menus BEFORE disposing their ScrollViews. Let the
      // native menu manager release its grabs/references while actors still exist.
      for (const group of Array.from(this.groups.values()).reverse()) if (group.item.menu.isOpen) group.item.menu.close(false);
      this.disposed = true;
      this.menu.close(false);
      this.menu.destroy(); // destroy signals also deregister child menus from manager
      this.manager.removeMenu(this.menu); // compatibility fallback; no-op if already removed
      this.rows.clear(); this.groups.clear(); this.headers.clear(); this.iconActors.clear(); this.columnIcons.clear(); this.snapshot = null; this.alertStates = new Map();
    }
  }
}
