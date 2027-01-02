// Native API doubles only. These tests do not replace a real Cinnamon session.
const path = require('node:path');
const fs = require('node:fs');
function parsePoCatalog(file) {
  const simple = new Map(), plurals = new Map();
  if (!fs.existsSync(file)) return {simple, plurals};
  const blocks = fs.readFileSync(file, 'utf8').split(/\n\s*\n/);
  const unquote = raw => { try { return JSON.parse(raw.trim()); } catch (_) { return ''; } };
  for (const block of blocks) {
    const lines = block.split(/\n/).map(line => line.trim()).filter(Boolean).filter(line => !line.startsWith('#'));
    let msgid = null, plural = null, msgstr = '', form0 = '', form1 = '';
    for (const line of lines) {
      if (line.startsWith('msgid ')) msgid = unquote(line.slice(6));
      else if (line.startsWith('msgid_plural ')) plural = unquote(line.slice(13));
      else if (line.startsWith('msgstr[0] ')) form0 = unquote(line.slice(line.indexOf(' ') + 1));
      else if (line.startsWith('msgstr[1] ')) form1 = unquote(line.slice(line.indexOf(' ') + 1));
      else if (line.startsWith('msgstr ')) msgstr = unquote(line.slice(7));
    }
    if (!msgid) continue;
    if (plural !== null) plurals.set(msgid, {plural, forms: [form0, form1]});
    else if (msgstr) simple.set(msgid, msgstr);
  }
  return {simple, plurals};
}
const ptCatalog = parsePoCatalog(path.resolve(__dirname, '../files/cinnametrics@mykesarria/po/pt_BR.po'));
const state = { actors: 0, destroyed: 0, removeAll: 0, reads: 0, settingsWrites: 0, settingsSeed: null, keyWrites: new Map(), finalized: 0,
  timerId: 0, timers: new Map(), now: 100000, logs: [], gio: new Map(), dirs: new Map(), links: new Map(), filesystems: new Map(), stalls: new Set(), enumerators: 0,
  failIconSets: false, themeLookups: 0, iconSets: 0, gicons: 0, childMutations: 0, panelIconSize: 16, themeIcons: new Set(),
  tooltipShows: 0, animationsEnabled: true, gettextLocale: 'pt_BR', gettextDomain: '', gettextDir: '', translationCopies: [],
  programs: new Set(), commands: new Map(), commandStalls: new Set(), processes: 0, forcedProcesses: 0,
  appletPath: path.resolve(__dirname, '../files/cinnametrics@mykesarria') };
class Signals {
  constructor() { this.listeners = new Map(); this.nextSignal = 0; }
  connect(name, fn) { const id = ++this.nextSignal; this.listeners.set(id, [name, fn]); return id; }
  disconnect(id) { this.listeners.delete(id); }
  emit(name, ...args) { for (const [event, fn] of [...this.listeners.values()]) if (event === name) fn(this, ...args); }
}
class Actor extends Signals {
  constructor(props = {}) { super(); Object.assign(this, props); this.visible = true; this.destroyed = false;
    if (this.has_pointer === undefined) this.has_pointer = false;
    this.children = []; this.parent = null; this.clutter_text = {ellipsize: 0}; state.actors++; }
  alive() { if (this.destroyed) throw new Error('Disposed actor access'); }
  set_text(text) { this.alive(); this.text = text; }
  get_text() { this.alive(); return this.text; }
  // Deterministic text metrics for layout tests: 7 px per character.
  // Like ClutterActor: forced min/natural widths replace the measured ones.
  get_preferred_width() {
    this.alive(); const w=String(this.text ?? '').length*7;
    const min=this._minWidthSet ? this._minWidth : w, nat=this._naturalWidthSet ? this._naturalWidth : w;
    if (nat < min) state.naturalBelowMinimum = (state.naturalBelowMinimum ?? 0) + 1;
    const margin=(this.margin_left ?? 0)+(this.margin_right ?? 0); // Clutter includes margins
    return [min+margin, nat+margin];
  }
  get min_width_set() { return this._minWidthSet ?? false; }
  set min_width_set(value) { this._minWidthSet = Boolean(value); if (!value) this._minWidth = undefined; }
  get min_width() { return this._minWidth ?? -1; }
  set min_width(value) { this._minWidth = value; this._minWidthSet = true; }
  get natural_width_set() { return this._naturalWidthSet ?? false; }
  set natural_width_set(value) { this._naturalWidthSet = Boolean(value); if (!value) this._naturalWidth = undefined; }
  get natural_width() { return this._naturalWidth ?? -1; }
  set natural_width(value) { this._naturalWidth = value; this._naturalWidthSet = true; }
  set_style(style) { this.alive(); this.style = style; }
  get_theme_node() {
    return {get_max_height: () => this.maxHeight ?? 688,
      adjust_for_height: height => Math.max(0,height-(this.verticalInsets ?? 0))};
  }
  set_vertical(value) { this.alive(); this.vertical = Boolean(value); }
  add_style_class_name(name) { this.alive(); this.styleClasses = this.styleClasses || new Set(); this.styleClasses.add(name); }
  remove_style_class_name(name) { this.alive(); if (this.styleClasses) this.styleClasses.delete(name); }
  // St marks every actor that stops being reactive as ":insensitive" (dimmed by themes).
  get reactive() { return this._reactive; }
  set reactive(value) {
    if (Boolean(value) === Boolean(this._reactive) && this._reactive !== undefined) return;
    this._reactive = value; this.pseudoClasses = this.pseudoClasses || new Set();
    if (value) this.pseudoClasses.delete('insensitive'); else this.pseudoClasses.add('insensitive');
  }
  remove_style_pseudo_class(name) { this.alive(); this.pseudoClasses?.delete(name); }
  set_width(value) { this.alive(); this.fixedWidth = value; }
  add_child(child) { this.insert_child_at_index(child, -1); }
  add(child) { this.add_child(child); }
  insert_child_at_index(child, index) {
    this.alive(); child.alive();
    if (child.parent) throw new Error('Actor already parented');
    child.parent = this;
    this.children.splice(index < 0 ? this.children.length : index, 0, child);
    state.childMutations++;
  }
  set_child_at_index(child, index) {
    this.alive(); child.alive();
    const previous = this.children.indexOf(child);
    if (previous < 0) throw new Error('Reordering an unparented actor');
    if (previous !== index) {
      this.children.splice(previous, 1); this.children.splice(index, 0, child); state.childMutations++;
    }
  }
  show() { this.alive(); this.visible = true; }
  hide() { this.alive(); this.visible = false; }
  set_gicon(gicon) { this.alive(); if (state.failIconSets) throw new Error("Bad icon fixture"); this.gicon = gicon; state.iconSets++; }
  set_icon_type(type) { this.alive(); this.icon_type = type; }
  set_icon_size(size) { this.alive(); this.icon_size = size; }
  destroy() {
    this.alive();
    for (const child of [...this.children]) child.destroy();
    if (this.parent) { this.parent.children = this.parent.children.filter(x => x !== this); this.parent = null; }
    this.destroyed = true; state.destroyed++; this.emit('destroy'); this.listeners.clear();
  }
}
const textureCache = new Signals();
textureCache.get_icon_theme = () => ({ lookup_icon: name => { state.themeLookups++; return state.themeIcons.has(name) ? {} : null; } });
state.textureCache = textureCache;
class FileIcon { constructor(props) { Object.assign(this, props); state.gicons++; } }
class ThemedIcon { constructor(props) { Object.assign(this, props); state.gicons++; } }
class BaseItem extends Signals {
  constructor(params = {}) {
    super(); this.actor = new Actor({reactive: params.reactive !== false}); this.params = params; this.actors = [];
    if (params.activate !== false && params.reactive !== false) {
      this.actor.connect('button-release-event', (_, event) => { if(this.actor.reactive !== false) this.activate(event); });
      this.actor.connect('key-press-event', (_, event) => {
        if (this.actor.reactive !== false && [32, 65293, 65421].includes(event.get_key_symbol())) this.activate(event);
      });
    }
  }
  addActor(actor, params = {}) {
    const position = params.position >= 0 ? params.position : this.actors.length;
    this.actors.splice(position, 0, actor); this.actor.insert_child_at_index(actor, position);
  }
  activate(event) { this.emit('activate', event, false); }
  destroy() { this.actor.destroy(); this.emit('destroy'); }
}
class MenuItem extends BaseItem {
  constructor(title, params = {}) { super(params); this.label = new Actor({text: title}); this.addActor(this.label); }
}
class Menu extends Signals {
  constructor() { super(); this.actor = new Actor(); this.box = this.actor; this.items = []; this.isOpen = false; this.scroll = 0; }
  addMenuItem(item) {
    this.actor.alive(); this.items.push(item);
    this.box.add_child(item.actor);
    if (item.menu) this.box.add_child(item.menu.actor);
    const propagate = (_, event, keepMenu) => {
      this.emit('activate', event, keepMenu);
      if (!keepMenu && !(this instanceof Section)) this.close(false);
    };
    item.connect('activate', propagate);
    if (item.menu) item.menu.connect('activate', propagate);
    item.connect('destroy', () => { this.items = this.items.filter(x => x !== item); });
  }
  toggle() { this.isOpen ? this.close(false) : this.open(); }
  setMaxHeight() {}
  open() { this.actor.alive(); this.setMaxHeight(); this.isOpen = true; this.emit('open-state-changed', true); }
  close() {
    this.actor.alive();
    // Like Cinnamon's PopupMenu.close(): the menu is marked closed before any child closes.
    const wasOpen = this.isOpen; this.isOpen = false;
    for (const item of this.items) {
      if (item.menu?.isOpen) item.menu.close(false);
      if (item instanceof Section) item.close(false);
    }
    if (wasOpen) this.emit('open-state-changed', false);
  }
  removeAll() { state.removeAll++; for (const item of this.items) item.destroy(); this.items = []; }
  destroy() {
    if (this.isOpen) throw new Error('Destroying an OPEN menu/ScrollView');
    this.removeAll(); this.actor.destroy(); this.emit('destroy');
  }
}
class Section extends Menu { }
class ScrollView extends Actor {
  constructor(props = {}) {
    super(props); this.mouse_scrolling = true;
    this.scrollbar = new Actor(); this.add_child(this.scrollbar);
    this.scrollValue = 0;
  }
  add_actor(child) { this.add_child(child); }
  set_policy(horizontal, vertical) { this.policy = [horizontal, vertical]; this.vscrollbar_policy = vertical; }
  set_mouse_scrolling(value) { this.mouse_scrolling = value; }
  set_overlay_scrollbars(value) { this.overlay_scrollbars = value; }
  get_vscroll_bar() { return this.scrollbar; }
  set_clip_to_allocation(value) { this.clip_to_allocation = value; }
}
class SubMenu extends Menu {
  constructor() { super(); this.actor = new ScrollView(); this.actor.add_actor(this.box); }
  _needsScrollbar() { return true; }
  open() {
    this.actor.vscrollbar_policy = this._needsScrollbar() ? 1 : 0;
    super.open();
  }
}
state.scrollAt = (actor, delta) => {
  for (let current = actor; current; current = current.parent) {
    if (current instanceof ScrollView && current.mouse_scrolling) {
      current.scrollValue += delta;
      return current;
    }
  }
  return null;
};
class SubItem extends MenuItem {
  constructor(title) { super(title); this.menu = new SubMenu(); this._triangle = { rotation_angle_z: 0 }; }
  destroy() { this.menu.destroy(); super.destroy(); }
}
class Manager { constructor() { this.menus = []; } addMenu(menu) { this.menus.push(menu); } removeMenu(menu) { this.menus = this.menus.filter(x => x !== menu); } }
class TextApplet {
  constructor(orientation = 0) {
    this.actor = new Actor(); this.label = ''; this.tooltip = ''; this.orientation = orientation; this.allowedLayout = 'horizontal';
    this._applet_tooltip = { visible: false, preventShow: false, mousePosition: [0, 0], text: '',
      show: () => { if (!this._applet_tooltip.preventShow && this.actor.has_pointer) { this._applet_tooltip.visible = true; state.tooltipShows++; } } };
    // Model Cinnamon TooltipBase: an owner allocation change hides the tooltip
    // on the next idle turn. CinnaMetrics should restore it when still hovered.
    this.actor.connect('notify::allocation', () => {
      if (!this._applet_tooltip.visible) return;
      global.imports.mainloop.idle_add(() => { this._applet_tooltip.visible = false; return false; });
    });
  }
  set_applet_label(value) { this.actor.alive(); this.label = value; }
  set_applet_tooltip(value) { this.actor.alive(); this.tooltip = value; this._applet_tooltip.text = value; }
  configureApplet(tab) { this.configuredTab = tab; }
  getPanelIconSize() { return state.panelIconSize; }
  setAllowedLayout(layout) { this.allowedLayout = layout; }
}
class Settings {
  constructor(owner) {
    this.owner = owner;
    this.data = JSON.parse(fs.readFileSync(path.join(__dirname, '../files/cinnametrics@mykesarria/settings-schema.json')));
    this.bindings = new Map();
    this.values = new Map(Object.entries(state.settingsSeed || {}));
    state.settingsSeed = null;
  }
  clone(value) { return value && typeof value === 'object' ? JSON.parse(JSON.stringify(value)) : value; }
  bind(key, prop, callback) {
    if (!this.data[key]) throw new Error('Missing setting ' + key);
    const value = this.values.has(key) ? this.values.get(key) : this.clone(this.data[key].default);
    this.values.set(key, this.clone(value));
    Object.defineProperty(this.owner, prop, { configurable: true,
      get: () => this.values.get(key), set: v => this.setValue(key, v) });
    this.bindings.set(key, {prop, callback});
  }
  getValue(key) {
    if (!this.data[key]) throw new Error('Missing setting ' + key);
    return this.clone(this.values.has(key) ? this.values.get(key) : this.data[key].default);
  }
  setValue(key, value) {
    if (!this.data[key]) throw new Error('Missing setting ' + key);
    const copy = this.clone(value);
    if (JSON.stringify(this.getValue(key)) === JSON.stringify(copy)) return;
    this.values.set(key, copy); state.settingsWrites++;
    state.keyWrites.set(key, (state.keyWrites.get(key) || 0) + 1);
    // Native Cinnamon setValue saves but does not invoke its own binding callback.
  }
  externalChange(key, value) {
    this.values.set(key, this.clone(value));
    const binding = this.bindings.get(key);
    if (binding?.callback) binding.callback();
  }
  // "Reset to defaults" and "Import": Cinnamon loads the whole file, then notifies.
  externalReplace(values) {
    const changed = Object.keys(values).filter(key => JSON.stringify(this.getValue(key)) !== JSON.stringify(values[key]));
    for (const key of changed) this.values.set(key, this.clone(values[key]));
    for (const key of changed) this.bindings.get(key)?.callback?.();
  }
  getOptions(key) { return this.data[key].options; }
  getDefaultValue(key) { return this.clone(this.data[key].default); }
  setOptions(key, options) { if (!this.data[key]?.options) throw new Error('Not a combobox'); state.settingsWrites++; this.data[key].options = options; }
  finalize() { state.finalized++; }
}
class Cancellable { cancel() { this.cancelled = true; } }

class Subprocess {
  constructor(argv) { this.argv = argv; this.forced = false; state.processes++; }
  static new(argv, flags) {
    if (!argv[0].includes('/') && !state.programs.has(argv[0])) throw new Error('No such file or directory');
    return new Subprocess(argv);
  }
  communicate_utf8_async(input, cancellable, callback) {
    if (state.commandStalls.has(this.argv[0])) return;
    queueMicrotask(() => callback(this, {cancellable}));
  }
  communicate_utf8_finish(result) {
    if (result.cancellable?.cancelled || this.forced) throw new Error('cancelled');
    const key = this.argv.join(' ');
    if (!state.commands.has(key)) throw new Error('missing command fixture');
    return [true, state.commands.get(key)];
  }
  get_successful() { return !this.forced; }
  force_exit() { if (!this.forced) { this.forced = true; state.forcedProcesses++; } }
}
function file(p) {
  return {
    path: p,
    load_contents_async(c, cb) { state.reads++; if (state.stalls.has(p)) return; queueMicrotask(() => cb(this, c)); },
    load_contents_finish(c) { if (c.cancelled || !state.gio.has(p)) throw new Error('ENOENT/cancelled'); return [true, state.gio.get(p)]; },
    query_info_async(a, f, priority, c, cb) { queueMicrotask(() => cb(this, c)); },
    query_info_finish(c) {
      if (c.cancelled) throw new Error('cancelled');
      const isLink = state.links.has(p);
      return {
        get_is_symlink: () => isLink,
        has_attribute: key => key === 'standard::symlink-target' && isLink,
        get_symlink_target: () => { if (!isLink) throw new Error('symlink target requested for ordinary file'); return state.links.get(p) ?? null; }
      };
    },
    query_filesystem_info_async(a, priority, c, cb) { queueMicrotask(() => cb(this, c)); },
    query_filesystem_info_finish(c) {
      if (c.cancelled || !state.filesystems.has(p)) throw new Error('missing filesystem');
      const info = state.filesystems.get(p);
      return { has_attribute: key => key !== 'filesystem::used' || info.usedBytes !== undefined,
        get_attribute_uint64: key => key === 'filesystem::size' ? info.totalBytes : key === 'filesystem::free' ? info.freeBytes : key === 'filesystem::used' ? info.usedBytes : 0 };
    },
    copy(target, flags, c, progress) { state.translationCopies.push([p, target.path]); return true; },
    copy_async(target, flags, priority, c, progress, cb) { state.translationCopies.push([p, target.path]); queueMicrotask(() => cb(this, {target})); },
    copy_finish(result) { return true; },
    enumerate_children_async(a, f, priority, c, cb) { queueMicrotask(() => cb(this, c)); },
    enumerate_children_finish(c) {
      if (c.cancelled || !state.dirs.has(p)) throw new Error('missing dir');
      state.enumerators++;
      let offset = 0;
      const names = state.dirs.get(p);
      return {
        next_files_async(n, priority, c, cb) { const batch = names.slice(offset, offset + n); offset += n; queueMicrotask(() => cb(this, {batch, c})); },
        next_files_finish({batch, c}) { if (c.cancelled) throw new Error('cancelled'); return batch.map(name => ({ get_name: () => name })); },
        close_async(priority, c, cb) { state.enumerators--; queueMicrotask(() => cb(this, {})); },
        close_finish() { return true; }
      };
    }
  };
}
global.MockNative = state;
global.imports = {
  gettext: {
    bindtextdomain(domain, dir) { state.gettextDomain = domain; state.gettextDir = dir; return dir; },
    dgettext(domain, message) {
      if (!String(state.gettextLocale).toLowerCase().startsWith('pt')) return message;
      return ptCatalog.simple.get(message) || message;
    },
    dngettext(domain, singular, plural, count) {
      if (!String(state.gettextLocale).toLowerCase().startsWith('pt')) return count === 1 ? singular : plural;
      const entry = ptCatalog.plurals.get(singular);
      if (!entry) return count === 1 ? singular : plural;
      return entry.forms[count > 1 ? 1 : 0] || (count === 1 ? singular : plural);
    }
  },
  ui: { applet: {Applet: TextApplet, TextApplet, AppletPopupMenu: Menu, AllowedLayout: {VERTICAL: 'vertical', HORIZONTAL: 'horizontal', BOTH: 'both'}}, popupMenu: {PopupMenuManager: Manager, PopupBaseMenuItem: BaseItem,
    PopupMenuItem: MenuItem, PopupSubMenuMenuItem: SubItem, PopupSeparatorMenuItem: BaseItem, PopupMenuSection: Section}, settings: {AppletSettings: Settings} },
  mainloop: {
    timeout_add(ms, fn) { const id = ++state.timerId; state.timers.set(id, {ms, fn}); return id; },
    idle_add(fn) { const id = ++state.timerId; state.timers.set(id, {ms: -1, fn}); return id; },
    source_remove(id) { state.timers.delete(id); }
  },
  gi: { St: {ScrollView, TextDirection: {NONE: 0, LTR: 1, RTL: 2}, PolicyType: {NEVER: 0, AUTOMATIC: 1}, Label: Actor, BoxLayout: Actor, Icon: Actor, Button: Actor, Align: {START: 0, END: 1, MIDDLE: 2}, Side: {TOP: 0, BOTTOM: 1, LEFT: 2, RIGHT: 3}, IconType: {SYMBOLIC: 0},
      Settings: {get: () => ({animations_enabled: state.animationsEnabled})}, TextureCache: {get_default: () => textureCache}}, Clutter: {ActorAlign: {FILL: 0, START: 1, END: 2, CENTER: 3}, EventType: {BUTTON_PRESS: 1, BUTTON_RELEASE: 2, KEY_PRESS: 3}},
    GLib: {get_user_data_dir: () => '/home/test/.local/share', SOURCE_REMOVE: false, SOURCE_CONTINUE: true, file_test: file => fs.existsSync(file), FileTest: {EXISTS: 1}, get_monotonic_time: () => state.now * 1000, get_language_names: () => [state.gettextLocale === 'en' ? 'en_US.UTF-8' : 'pt_BR.UTF-8'], get_home_dir: () => '/home/test', PRIORITY_DEFAULT: 0,
      mkdir_with_parents: () => 0, canonicalize_filename: (target, base) => path.resolve(base, target), path_get_dirname: path.dirname},
    Gio: {FileIcon, ThemedIcon, File: {new_for_path: file}, FileCopyFlags: {OVERWRITE: 1}, FileQueryInfoFlags: {NONE: 0, NOFOLLOW_SYMLINKS: 1}, Cancellable,
      Subprocess, SubprocessFlags: {STDOUT_PIPE: 1, STDERR_SILENCE: 2}}
  },
  byteArray: {toString: value => String(value)}
};
global.ui_scale = 1;
global.logError = error => state.logs.push(String(error));
module.exports = {state, imports: global.imports};
if (require.main === module) require('../build/tests.js');
