const Applet = imports.ui.applet;
const Main = imports.ui.main;
const PopupMenu = imports.ui.popupMenu;
const Settings = imports.ui.settings;
const Tooltips = imports.ui.tooltips;
const Clutter = imports.gi.Clutter;

var Util = imports.misc.util;

const St = imports.gi.St;
const GLib = imports.gi.GLib;
const Gio = imports.gi.Gio;

const Lang = imports.lang;

const Extension = imports.ui.extension;
function _require(relPath) {
  if (Extension.getCurrentExtension) {
    var Me = Extension.getCurrentExtension();
    return Me.imports[relPath];
  } else {
    return require(relPath);
  }
}

const { HttpLib } = _require("./lib/httpLib");
const { to_string } = _require("./lib/to-string");
//mainloopTools:
const { timeout_add_seconds, setTimeout, clearTimeout, source_remove, remove_all_sources } = _require("./lib/mainloopTools");

const { readFileAsync, readJSONAsync } = _require("./lib/readFileAsync");

var MODULE_UUID; // Populated by main() function
const USER_DATA_DIR = GLib.get_user_data_dir();

const HOME_DIR = GLib.get_home_dir();
var APPLET_DIR;
var SPICES_ICONS_DIR;
var SCRIPTS_DIR;
var CACHE_UPDATER;
var CACHE_INIT;
var COPY_PNG_SCRIPT;


const TYPES = ["actions", "applets", "desklets", "extensions", "themes"];
const SPICES_URL = "https://cinnamon-spices.linuxmint.com";
const HTML_COUNT_ID = "count";

const COMMENTS_REGEX = new RegExp(`<span id="${HTML_COUNT_ID}">([0-9]+)</span>`);
const ISSUES_REGEX = new RegExp(`([0-9]+) Open`);

const DIR_MAP = {
  "applets": USER_DATA_DIR + "/cinnamon/applets",
  "themes": HOME_DIR + "/.themes",
  "desklets": USER_DATA_DIR + "/cinnamon/desklets",
  "extensions": USER_DATA_DIR + "/cinnamon/extensions",
  "actions": USER_DATA_DIR + "/nemo/actions"
}

const Gettext = imports.gettext;

function _(str, uuid=MODULE_UUID) {
  if (str == null) return "";
  Gettext.bindtextdomain(uuid, USER_DATA_DIR + "/locale");
  let _str = Gettext.dgettext(uuid, str);
  if (_str !== str)
    return _str;
  // If the text was not found locally then try with system-wide translations:
  return Gettext.gettext(str);
}

function _padTime(n) {
  return (n < 10 ? "0" : "") + n;
}
function _formatHMS(h, m, s) {
  if (h > 0)
    return _padTime(h) + ":" + _padTime(m) + ":" + _padTime(s);
  else
    return _padTime(m) + ":" + _padTime(s);
}

const DEBUG = false;
/**
 * Usage of log and logError:
 * log("Any message here") to log the message only if DEBUG is set to true.
 * log("Any message here", true) to log the message even if DEBUG is set to false.
 * logError("Any error message") to log the error message regardless of the DEBUG value.
 */
function log(message, alwaysLog=false) {
  if (DEBUG || alwaysLog) Main._logInfo("[" + MODULE_UUID + "]: " + message);
}

function logDebug(message) {
  log(message, true)
}

function logError(error) {
  global.logError("\n[" + MODULE_UUID + "]: " + error + "\n")
}

var SpiceSpyPopupSubMenuMenuItem = class SpiceSpyPopupSubMenuMenuItem extends PopupMenu.PopupSubMenuMenuItem {
  _init(text, needScrollbar=true) {

    super._init.call(this);

    this.needScrollbar = needScrollbar;

    let icon_box = new St.BoxLayout({ style: 'spacing: .25em;' });

    let cinnamon_icon = new St.Icon({ icon_name: 'cinnamon-symbolic', icon_type: St.IconType.SYMBOLIC, style_class: 'popup-menu-icon' });
    icon_box.add_actor(cinnamon_icon);
    this.addActor(icon_box, { expand: false, span: 1, align: St.Align.MIDDLE });

    this._triangle = null;

    // This check allows PopupSubMenu to be used as a generic scrollable container.
    if (typeof text === 'string') {
      this.actor.add_style_class_name('popup-submenu-menu-item');

      this.label = new St.Label({ text: text,
                                  y_expand: true,
                                  y_align: Clutter.ActorAlign.CENTER });
      this.addActor(this.label, { expand: true,
                                         span: 0,
                                         align: St.Align.START });
      this.actor.label_actor = this.label;

      this._triangleBin = new St.Bin({ x_align: St.Align.END });
      this.addActor(this._triangleBin, { expand: true,
                                         span: -1,
                                         align: St.Align.END });

      this._triangle = PopupMenu.arrowIcon(St.Side.RIGHT);
      this._triangle.pivot_point = new Clutter.Point({ x: 0.5, y: 0.5 });
      this._triangleBin.child = this._triangle;
    }

    this.menu = new PopupMenu.PopupSubMenu(this.actor, this._triangle);
    this._signals.connect(this.menu, 'open-state-changed', () => { this._subMenuOpenStateChanged(); });
  }

  _subMenuOpenStateChanged(menu, open) {
    if (this.actor.get_stage() == null) return;
      this.actor.change_style_pseudo_class('open', open);
  }

  _needsScrollbar() {
    return this.needScrollbar;
  }

  _boxGetPreferredWidth (actor, forHeight, alloc) {
    let columnWidths = this.getColumnWidths();
    this.setColumnWidths(columnWidths);

    // Now they will request the right sizes
    [alloc.min_size, alloc.natural_size] = this.box.get_preferred_width(forHeight || 0);
  }

  _boxGetPreferredHeight (actor, forWidth, alloc) {
    [alloc.min_size, alloc.natural_size] = this.box.get_preferred_height(forWidth || 0);
  }
}

var SpiceMenuItem = class SpiceMenuItem extends PopupMenu.PopupBaseMenuItem {
  constructor(parent, spice, new_stars, new_comments, new_translations, new_commits, new_issues, params) {
    super(params);
    this.parent = parent;
    this.spice = spice;
    this.new_stars = new_stars; // boolean
    this.new_comments = new_comments; // boolean
    this.new_translations = new_translations; // boolean
    this.new_commits = new_commits; // boolean
    this.new_issues = new_issues; // boolean
    this.url = this.spice.url;

    let label_text;
    if (parent.show_uuid) {
      label_text = spice.uuid;
    } else {
      if (parent.translate_name)
        label_text = _(spice.name, spice.uuid);
      else
        label_text = spice.name;
    }
    if (this.new_commits && this.parent.show_commits)
      label_text = COMMIT_CHAR + " " + label_text;

    let label = new St.Label({ text: label_text, reactive: true, track_hover: true });

    let label_box = new St.BoxLayout({ style: "spacing: .25em;", reactive: true, track_hover: true });
    label_box.add_actor(label);
    label_box.connect("enter-event", () => { this.url = this.spice.url });
    this.addActor(label_box);
    label_box.opacity = (this.new_commits && this.parent.show_commits) ? 255 : this.parent.standard_opacity;
    if (this.new_commits && this.parent.show_commits) label_box.set_style("color: %s;".format(this.parent.color_on_change));


    let stars_box = new St.BoxLayout({ style: "spacing: .25em;" , reactive: true, track_hover: true, can_focus: true });
    let star_icon = new St.Icon({ icon_name: "starred", icon_type: St.IconType.SYMBOLIC, style_class: "popup-menu-icon" });
    let star_count = new St.Label({ text: spice.score.toString() });
    stars_box.add_actor(star_icon);
    stars_box.add_actor(star_count);
    let stars_tooltip = new Tooltips.Tooltip(stars_box, _("score"));
    stars_box.connect("enter-event", () => { this.url = this.spice.url });
    this.addActor(stars_box);
    stars_box.opacity = (this.new_stars) ? 255 : this.parent.standard_opacity;
    if (this.new_stars) stars_box.set_style("color: %s;".format(this.parent.color_on_change));


    this.comments_box = new St.BoxLayout({ style: "spacing: .25em;", reactive: true, track_hover: true, can_focus: true });
    let comments_icon = new St.Icon({ icon_name: "user-available", icon_type: St.IconType.SYMBOLIC, style_class: "popup-menu-icon" });
    this.comments_label = new St.Label({ text:  spice.comments.toString()});
    this.comments_box.add_actor(comments_icon);
    this.comments_box.add_actor(this.comments_label);
    let comments_tooltip = new Tooltips.Tooltip(this.comments_box, _("comments"));
    this.comments_box.connect("enter-event", () => { this.url = this.spice.url+"#count" });
    this.addActor(this.comments_box);
    this.comments_box.opacity = (this.new_comments) ? 255 : this.parent.standard_opacity;
    if (this.new_comments) this.comments_box.set_style("color: %s;".format(this.parent.color_on_change));

    if (this.parent.show_issues) {
      let issues_box = new St.BoxLayout({ style: "spacing: .25em;", reactive: true, track_hover: true, can_focus: true });
      let issues_icon = new St.Icon({ icon_name: "nb-issues", icon_type: St.IconType.SYMBOLIC, style_class: "popup-menu-icon" });
      let issues_count = new St.Label({ text: spice.issues.toString() });
      issues_box.add_actor(issues_icon);
      issues_box.add_actor(issues_count);
      let issues_numbers = "";
      if (spice.numbers) issues_numbers = spice["numbers"].join(" #");
      if (issues_numbers.length > 0) issues_numbers = ": #" + issues_numbers;
      let issues_urls = [];
      if (spice.html_urls) issues_urls = spice["html_urls"];
      let issues_tooltip = new Tooltips.Tooltip(issues_box, _("recent issues") + issues_numbers);
      issues_box.connect("enter-event", () => {
        this.url = ["https://github.com/linuxmint/cinnamon-spices-"+this.spice.type+"/issues?utf8=%E2%9C%93&q=is%3Aissue+is%3Aopen+\""+this.spice.uuid+"\""];
        if (issues_urls.length > 0) {
          for (let u of issues_urls) {
            if (u.length > 0) this.url.push(u);
          }
        }
      });
      this.addActor(issues_box);
      issues_box.opacity = (parseInt(spice.issues) != 0) ? 255 : this.parent.standard_opacity;
      if (this.new_issues) issues_box.set_style("color: %s;".format(this.parent.color_on_change));
    }
    let translations_box, translations_icon, translations_count;
    if (this.parent.show_translations && this.spice.type != "themes") {
      translations_box = new St.BoxLayout({ style: "spacing: .25em;", reactive: true, track_hover: true, can_focus: true });
      translations_icon = new St.Icon({ icon_name: "nb-translations", icon_type: St.IconType.SYMBOLIC, style_class: "popup-menu-icon" });
      translations_count = new St.Label({ text: spice.translations.toString() });
      translations_box.add_actor(translations_icon);
      translations_box.add_actor(translations_count);
      let translations_tooltip = new Tooltips.Tooltip(translations_box, _("translations"));
      translations_box.connect("enter-event", () => { this.url = "https://github.com/linuxmint/cinnamon-spices-%s/blob/translation-status-tables/.translation-tables/tables/%s.md".format(this.spice.type, this.spice.uuid) });
      this.addActor(translations_box);
      translations_box.opacity = (this.new_translations) ? 255 : this.parent.standard_opacity;
      if (this.new_translations) translations_box.set_style("color: %s;".format(this.parent.color_on_change));
    }
    if (this.parent.show_translations && this.spice.type === "themes") {
      translations_box = new St.BoxLayout({ style: "spacing: .25em;", reactive: false, track_hover: false, can_focus: false });
      translations_icon = new St.Icon({ icon_name: "empty", icon_type: St.IconType.SYMBOLIC, style_class: "popup-menu-icon" });
      translations_count = new St.Label({ text: "" });
      translations_box.add_actor(translations_icon);
      translations_box.add_actor(translations_count);
      translations_box.opacity = 0;
      this.addActor(translations_box);
    }

    if (this.parent.show_icon_in_menu) {
      let icon_box = new St.BoxLayout({ style: "spacing: .25em;", reactive: true, track_hover: true });
      let icon_path = SPICES_ICONS_DIR+"/"+spice.uuid+".png";
      let icon_file = Gio.file_new_for_path(icon_path);
      let icon;
      if (icon_file.query_exists(null)) {
        let gicon = Gio.icon_new_for_string(icon_path);
        icon = new St.Icon({ gicon: gicon, icon_type: St.IconType.FULLCOLOR, icon_size: this.parent.icon_size });
      } else {
        let icon_name = "spices-"+spice.type;
        icon = new St.Icon({ icon_name, icon_type: St.IconType.SYMBOLIC, icon_size: this.parent.icon_size });
      }
      icon_box.add_actor(icon);
      icon_box.connect("enter-event", () => { this.url = this.spice.url });
      this.addActor(icon_box);
    }
  }

  activate() {
    if (typeof this.url === "string") {
      Util.spawn(["xdg-open", this.url]);
    } else {
      for (let u of this.url) Util.spawn(["xdg-open", u]);
    }
    this.update_comment_count(0);
    super.activate();
  }

  update_comment_count(count) {
    if (!this.comments_label || !this.comments_box)
      return;

    this.comments_label.set_text(count.toString());
    if (count > 0) {
      this.comments_box.opacity = 255;
      //this.parent.add_unread(count);
    } else {
      this.comments_box.opacity = 128;
      this.parent.mark_as_read(this.spice);
    }
  }

  _boxGetPreferredWidth (actor, forHeight, alloc) {
    let columnWidths = this.getColumnWidths();
    this.setColumnWidths(columnWidths);

    // Now they will request the right sizes
    [alloc.min_size, alloc.natural_size] = this.box.get_preferred_width(forHeight || 0);
    }

    _boxGetPreferredHeight (actor, forWidth, alloc) {
        [alloc.min_size, alloc.natural_size] = this.box.get_preferred_height(forWidth || 0);
    }
};

var TitleSeparatorMenuItem = class TitleSeparatorMenuItem extends PopupMenu.PopupBaseMenuItem {
  constructor(type, title, icon_name) {
    super({ reactive: true });
    if (typeof icon_name === "string") {
      let icon_box = new St.BoxLayout({ style: 'spacing: .25em;', reactive: true, track_hover: true, can_focus: true });
      let icon = new St.Icon({ icon_name, icon_type: St.IconType.SYMBOLIC, style_class: "popup-menu-icon" });
      icon_box.add_actor(icon);
      this.addActor(icon_box);
      new Tooltips.Tooltip(icon_box, _("Reload icons"));
      if (type !== "themes")
        icon_box.connect("button-press-event", () => { Util.spawnCommandLineAsync(`/usr/bin/env bash -c 'cinnamon-settings ${type} -t 1 -s 4'`) });
      else // for themes only:
        icon_box.connect("button-press-event", () => { Util.spawnCommandLineAsync(`/usr/bin/env bash -c 'cinnamon-settings ${type} -t 2 -s 4'`) });
    }
    let label_box = new St.BoxLayout({ style: 'spacing: .25em;', reactive: true, track_hover: true, can_focus: true });
    this.label = new St.Label({ text: title, style_class: "popup-subtitle-menu-item" });
    label_box.add_actor(this.label);
    new Tooltips.Tooltip(label_box, _("Visit website"));
    this.addActor(label_box);
    label_box.connect("button-press-event", () => { Util.spawnCommandLineAsync(`xdg-open "https://cinnamon-spices.linuxmint.com/${type}/"`) });
  }
}

const STAR_CHAR = "★";
const MESSAGE_CHAR = "✉";
const FLAG_CHAR = "⚑";
const ISSUE_CHAR = " ⚠"; //ⓘ: too strong!
const COMMIT_CHAR = "↻";

var SpiceSpy = class SpiceSpy extends Applet.TextIconApplet {
  constructor(metadata, orientation, panel_height, instance_id) {
    super(orientation, panel_height, instance_id);
    this.metadata = metadata;
    this.orientation = orientation;
    this.set_applet_icon_symbolic_name("cinnamon");
    this.set_applet_label("");
    this.setAllowedLayout(Applet.AllowedLayout.BOTH);

    Util.spawnCommandLine("/usr/bin/env bash -c 'cd "+ SCRIPTS_DIR + " && chmod 755 *.sh'");
    Util.spawnCommandLine(COPY_PNG_SCRIPT);

    this.refresh_allowed = false;

    this.hovered = false;
    this.actor.connect('enter-event', (actor, event) => { this.hovered = true });
    this.actor.connect('leave-event', (actor, event) => { this.hovered = false });

    this.menuManager = new PopupMenu.PopupMenuManager(this);
    this.menu = new Applet.AppletPopupMenu(this, orientation);
    this.menuManager.addMenu(this.menu);

    this.future_loop_datetime = null;

    this.issuesJsonLoopId = null;
    this.authors = [];
    this.uuids = [];
    this.commentsJobsList = []; // contains array items: [type, spice, page].
    this.issuesJobsList = [];

    this.fistTime = true;
    this.loopId = null;
    this.commentsJobsLoopId = null;
    this.issuesLoopId = null;
    this.is_looping = true;

    this.iconColorLoopId = null;

    this.settings = new Settings.AppletSettings(this, MODULE_UUID, instance_id);

  } // End of constructor

  get_user_settings() {
    this.settings.bind("update-interval-hours", "update_interval", () => { this.update_interval_value() });
    if (this.settings.getValue("update-interval") > 0) {
      // Converts old "update-interval" in minutes to new this.update_interval in hours.
      this.update_interval = 0.5 * Math.round(this.settings.getValue("update-interval") / 30);
      this.settings.setValue("update-interval", -1);
    }
    this.settings.bind("update-interruptible", "updateIsInterruptible", () => { this.make_menu() });
    this.settings.bind("coloredIcon", "coloredIcon");
    this.coloredIcon = true; // forced.
    this.settings.bind("colorWhileRefreshing", "colorWhileRefreshing");
    this.settings.bind("standard-opacity", "standard_opacity");
    this.settings.bind("color-on-change", "color_on_change", () => { this.make_menu() });
    this.show_icon_in_menu = true;
    this.settings.bind("icon-size", "icon_size");
    this.settings.bind("show-translations", "show_translations", () => { this._reload_this_applet() });
    this.settings.bind("show-commits", "show_commits", () => { this._reload_this_applet() });
    this.settings.bind("show-issues", "show_issues", () => { this._reload_this_applet() });
    this.settings.bind("ignored-issues", "ignored_issues");
    this.settings.bind("sort-by", "sort_by");
    this.settings.bind("show-uuid", "show_uuid");
    this.settings.bind("translate-name", "translate_name");
    this.settings.bind("display-on-panel", "display_on_panel");
    this.settings.bind("useful-only", "useful_only", () => { this.make_menu() });
    this.settings.bind("author-list", "author_list", () => { this.update_authors() });
    this.settings.bind("uuid-list", "uuid_list", () => { this.update_uuids() });
    this.settings.bind("spices_to_spy", "spices_to_spy");
    this.settings.bind("old_spices_to_spy", "old_spices_to_spy");
  } // End of get_user_settings

  setIconColorAndTooltip() {
    if (this.commentsJobsList.length > 0 || this.issuesJobsList.length > 0) {
      this.actor.style = `color: ${this.colorWhileRefreshing};`
    } else {
      this.actor.style = null
    }
    if (!this.hovered) return;

    var nbr_seconds;
    const nbCommentsJobs = this.commentsJobsList.length;
    const nbIssuesJobs = this.issuesJobsList.length;
    nbr_seconds = 15 * nbCommentsJobs;
    if (nbr_seconds > 0) {
      this.refresh_allowed = this.updateIsInterruptible;
      let end_time = GLib.DateTime.new_now_local().add_seconds(Math.trunc(nbr_seconds / 15) * 15);
      let end_hour = end_time.get_hour();
      let end_minute = end_time.get_minute();
      let end_second = Math.trunc(end_time.get_second() / 15) * 15;

      var nbr_minutes = Math.trunc(nbr_seconds / 60);
      nbr_seconds = nbr_seconds - 60 * nbr_minutes;

      this.set_applet_tooltip(
        _("Check in progress.\nTime remaining:") +
        "\n<b>" + _formatHMS(0, nbr_minutes, nbr_seconds) +
        "</b>\n" +
        _("Ends around:") +
        "\n<b>" + _formatHMS(end_hour, end_minute, end_second) +
        "</b>\n", true);
    } else {
      this.refresh_allowed = true;
      if (this.future_loop_datetime != null) {
        let now = GLib.DateTime.new_now_local();

        let diff = Math.max(0, Math.trunc(this.future_loop_datetime.difference(now) / 1000000));
        let _hour = Math.trunc(diff / 3600);
        let _minute = Math.trunc((diff - 3600 * _hour) / 60);
        let _second = diff - 3600 * _hour - 60 *_minute;

        let future_hour = this.future_loop_datetime.get_hour();
        let future_minute = this.future_loop_datetime.get_minute();
        let future_second = this.future_loop_datetime.get_second();

        this.set_applet_tooltip(
          _("Time remaining until the next check:") + "\n" +
          "<b>" + _formatHMS(_hour, _minute, _second) + "\n" + "</b>" +
          _("Next check at:") + "\n" +
          "<b>" + _formatHMS(future_hour, future_minute, future_second) + "</b>",
          true
        );
      } else {
        this.refresh_allowed = false;
        this.set_applet_tooltip(this.metadata.name + "\n" + _("Getting Started. Please wait..."));
      }
    }
  } // End of setIconColorAndTooltip

  update_interval_value() {
    const sec = Math.round(this.update_interval * 3600); // From hours to seconds.
    if (this.loopId != null) {
      let id = this.loopId;
      source_remove(id);
    }
    this.loopId = null;
    this.is_looping = true;
    this.future_loop_datetime = GLib.DateTime.new_now_local().add_seconds(sec);
    this.loopId = timeout_add_seconds(sec, () => { this.loop() });
  }

  _add_user_Spices() { ///Used by the "Add all the Spices I use" button in settings.
    var userSpices = [];
    let gsettings;
    let children, info, file_type;
    var name;

    for (let type of TYPES) {
      let index = (type == "applets") ? 3 : 0;
      let dir = Gio.file_new_for_path(DIR_MAP[type]);
      if (!dir.query_exists(null)) continue;
      switch (type) {
        case "actions":
          let disabled_actions = [];
          gsettings = Gio.Settings.new("org.nemo.plugins");
          disabled_actions = gsettings.get_strv("disabled-actions");
          let enabled_actions = [];
          children = dir.enumerate_children("standard::name,standard::type,standard::icon", Gio.FileQueryInfoFlags.NONE, null);

          while ((info = children.next_file(null)) != null) {
            file_type = info.get_file_type();
            if (file_type !== Gio.FileType.DIRECTORY) {
              name = info.get_name();
              if (userSpices.indexOf(name) < 0 && disabled_actions.indexOf(name) < 0) {
                userSpices.push(name.slice(0, - ".nemo_action".length));
              }
            }
          }
          children.close(null);
          break;
        case "applets":
        case "desklets":
        case "extensions":
          let enabled = [];
          gsettings = Gio.Settings.new("org.cinnamon");
          enabled = gsettings.get_strv("enabled-%s".format(type));
          for (let e of enabled) {
            let _name = e.split(":")[index];
            if (_name && !_name.endsWith("@cinnamon.org")) {
              userSpices.push(_name);
            }
          }
          break;
        case "themes":
          gsettings = Gio.Settings.new("org.cinnamon.theme");
          let theme_name = gsettings.get_string("name");
          children = dir.enumerate_children("standard::name,standard::type,standard::icon", Gio.FileQueryInfoFlags.NONE, null);
          while ((info = children.next_file(null)) != null) {
            file_type = info.get_file_type();
            if (file_type === Gio.FileType.DIRECTORY) {
              name = info.get_name();
              if (name === theme_name) {
                userSpices.push(name);
              }
            }
          }
          children.close(null);
      }
    }
    if (userSpices.length > 0) {
      var _uuid_list = this.uuid_list;
      for (let s of userSpices) {
        if (this.uuids.indexOf(s) < 0) {
          _uuid_list.push({ 'uuid': s });
        }
      }
      this.settings.setValue("uuid-list", _uuid_list);

      // Loop next tick (value 0) to ensure that this.actor is on stage:
      let _to = setTimeout(() => {
        clearTimeout(_to);
        this.loop()
      }, 0);
    }
  } // End of _add_user_Spices

  nothing_to_spy() {
    return (this.authors.length === 0 && this.uuids.length === 0);
  } // End of nothing_to_spy

  is_empty() {
    const keys_spices_to_spy = Object.keys(this.spices_to_spy);
    return (keys_spices_to_spy.length < 5);
  } // End of is_empty

  updateUI(score=0, comments=0, issues=0, translations=0, commits=0) {
    var _label = "";
    var _labels = [];
    if (score==0 && comments==0 && issues==0 && translations==0  && commits==0) {
      if (this.display_on_panel === "normal") {
        this.actor.show();
        if (!this.useful_only) {
          _labels = [`${STAR_CHAR} 0`, `${MESSAGE_CHAR} 0`];
          if (this.show_issues)
            _labels.push(`${ISSUE_CHAR} 0`);
          if (this.show_translations)
            _labels.push(`${FLAG_CHAR} 0`);
          if (this.show_commits)
            _labels.push(`${COMMIT_CHAR} 0`);

          if (this.is_vertical) {
            _label = ""+_labels.join("\n");
          } else {
            if (_labels.length * 20 <= this._panelHeight) {
              _label = ""+_labels.join("\n");
            } else if (_labels.length * 20 <= 2 * this._panelHeight) {
              for (let i=0, len=_labels.length; i<len; i++) {
                _label += ""+_labels[i];
                if (i == 1)
                  _label += "\n";
                else
                  _label += "  ";
              }
            } else {
              _label = ""+_labels.join("  ");
            }
          }
          this.set_applet_label(_label);
          this.actor.show();
          this.showLabel();
        } else {
          this.hideLabel();
        }
      } else if (this.display_on_panel === "icon") {
        this.actor.show();
        this.hideLabel();
      } else { // "mask"
        this.hideLabel();
        this.actor.hide();
      }
      this.actor.set_style(null);
      this._applet_label.set_style(null);
    } else {
      if (!this.useful_only || score!=0) _labels.push("%s %s".format(STAR_CHAR, score.toString()));
      if (!this.useful_only || comments!=0) _labels.push("%s %s".format(MESSAGE_CHAR, comments.toString()));
      if (!this.useful_only || (this.show_issues && issues!=0)) _labels.push("%s %s".format(ISSUE_CHAR, issues.toString()));
      if (!this.useful_only || (this.show_translations && translations!=0)) _labels.push("%s %s".format(FLAG_CHAR, translations.toString()));
      if (!this.useful_only || (this.show_commits && commits!=0)) _labels.push("%s %s".format(COMMIT_CHAR, commits.toString()));
      if (this.is_vertical) {
        _label = ""+_labels.join("\n");
      } else {
        if (_labels.length * 20 <= this._panelHeight) {
          _label = ""+_labels.join("\n");
        }else if (_labels.length * 20 <= 2 * this._panelHeight) {
          for (let i=0, len=_labels.length; i<len; i++) {
            _label += ""+_labels[i];
            if (i == 1)
              _label += "\n";
            else
              _label += "  ";
          }
        } else {
          _label = ""+_labels.join("  ");
        }
      }
      this.set_applet_label(_label);
      this.actor.show();
      this.showLabel();
      this.actor.set_style("color: %s;".format(this.color_on_change));
      this._applet_label.set_style("color: %s;".format(this.color_on_change));
    }
  } // End of updateUI

  issuesJobs_loop() {
    if (this.issuesJobsList.length > 0) {
      const [type, uuid] = this.issuesJobsList.shift();
      this.do_issuesJob(type, uuid);
    }
  } // End of issuesJobs_loop

  do_issuesJob(type, uuid) {
    const jsonFilePath = `${HOME_DIR}/.config/cinnamon/spices/SpiceSpy@claudiux/issues/issues-${type}.json`
    const jsonFile = Gio.file_new_for_path(jsonFilePath);

    readFileAsync(jsonFilePath).then( (jsonFileContents) => {
      const data = JSON.parse(jsonFileContents.replace(/\n/g, "")); //.replace(/\}\]\[\{/g, "},{"));
      const fullName = uuid;
      var issuesNumber = 0;
      var numbers = [];
      var html_urls = [];
      var ignored_issues = [];
      for (let ii of this.ignored_issues) {
        let id = ii["id"];
        if (id) {
          id = id.replace("#", "");
          if (!isNaN(id))
            ignored_issues.push(parseInt(id));
        }
      }
      //~ log("ignored_issues: " + ignored_issues, true);


      for (let d of data) {
        if ((d["number"] && ignored_issues.indexOf(d["number"]) == -1) && ((d["title"] && d["title"].includes(fullName)) || (d["body"] && d["body"].includes(fullName)))) {
          issuesNumber += 1;
          numbers.push(d["number"]);
          if (d["html_url"]) {
            html_urls.push(d["html_url"]);
          }
        }
      }
      if (this.spices_to_spy[type][uuid]) {
        this.spices_to_spy[type][uuid]["issues"] = issuesNumber;
        this.spices_to_spy[type][uuid]["numbers"] = numbers;
        this.spices_to_spy[type][uuid]["html_urls"] = html_urls;
      }
      if (!this.menu.isOpen)
        this.make_menu();
    }).catch( e => { logError("do_issuesJob - Unable to read json: " + e); return } );
  } // End of do_issuesJob

  commentsJobs_loop() {
    if (this.commentsJobsList.length > 0) {
      const [type, spice, page] = this.commentsJobsList.shift();
      this.do_commentsJob(type, spice, page);
    }
  } // End of commentsJobs_loop

  async do_commentsJob(type, spice, page) {
    if (!this.spices_to_spy[type] || !this.spices_to_spy[type][spice]) {
      this.commentsJobsList.push([type, spice, page]);
      return
    }
    var http = new HttpLib();
    let response = await http.LoadAsync(page.slice(0, -6));
    if (response.Success) {
      let result = COMMENTS_REGEX.exec(response.Data);
      if (result && result[1]) {
        let count = parseInt(result[1]);
        this.spices_to_spy[type][spice]['comments'] = count;
      } else {
        global.logWarning(spices[spice]['uuid'] + ": This spice is cached in the "
        + ".json file but doesn't actually exist in the "
        + "Spices now OR the Cinnamon Spices changed the ID "
        + "(please report if there are 0 items)");
      }
    }
    this.make_menu();
  } // End of do_commentsJob

  loop() {
    let id;
    if (this.loopId != null ) {
      id = this.loopId;
      source_remove(id);
    }
    this.loopId = null;

    // Initialization (first time this applet is launched):
    const old_keys = Object.keys(this.old_spices_to_spy);
    if (old_keys.length < 5) {
      this.old_spices_to_spy = this.spices_to_spy;
    }

    this.renew_caches();

    if (!this.fistTime) {
      this.update_authors();
      this.update_uuids();
      this.get_spices_to_spy();
      this.update_issues();
      this.update_comments();

      let spices_to_spy = this.spices_to_spy;
      this.settings.setValue("spices_to_spy", spices_to_spy);
      let old_spices_to_spy = this.old_spices_to_spy;
      this.settings.setValue("old_spices_to_spy", old_spices_to_spy);
      spices_to_spy = null;
      old_spices_to_spy = null;
    }
    this.fistTime = false;
    this.make_menu();

    if (!this.loopId) {
      var now = GLib.DateTime.new_now_local();
      let sec = Math.round(this.update_interval * 3600);
      this.future_loop_datetime = now.add_seconds(sec);
      this.set_applet_tooltip(_("Next check at:") + "\n<b>" + _formatHMS(this.future_loop_datetime.get_hour(), this.future_loop_datetime.get_minute(), this.future_loop_datetime.get_second()) + "</b>", true);
      this.loopId = timeout_add_seconds(sec, () => { this.loop() });
    }
    if (this.issuesLoopId) {
      id = this.issuesLoopId;
      source_remove(id);
    }
    this.issuesLoopId = null;
    this.issuesLoopId = timeout_add_seconds(5, () => {
      this.issuesJobs_loop();
      return (this.issuesJobsList.length > 0 && this.is_looping);
    });

    return this.is_looping;
  } // End of loop

  update_authors() {
    //FIXME: removing all spices of an author from this.spices_to_spy.
    var _authors = [];
    for (let author of this.author_list) {
      _authors.push(author["author"].toLowerCase());
    }
    this.authors = _authors;
  } // End of update_authors

  update_uuids() {
    //FIXME: removing an uuid from this.spices_to_spy.
    var _uuids = [];
    for (let uuid of this.uuid_list) {
      _uuids.push(""+uuid['uuid']);
    }
    this.uuids = _uuids;
  } // End of update_uuids

  /**
   * renew_caches():
   * Check if the local caches are older than 15 minutes.
   * If this is the case, local caches are renewed using CACHE_UPDATER.
   */
  renew_caches() {
    for (let type of TYPES) {
      const INDEX_DIR = HOME_DIR + "/.cache/cinnamon/spices/" + type.slice(0, -1);
      const INDEX = INDEX_DIR + "/index.json";
      const jsonFile = Gio.file_new_for_path(INDEX);

      if (jsonFile.query_exists(null)) {
        const jsonModifTime = parseInt(jsonFile.query_info("time::modified", Gio.FileQueryInfoFlags.NONE, null).get_modification_date_time().to_unix());
        const currentTime = parseInt(new Date / 1000);
        const difference = currentTime - jsonModifTime;
        if (difference >= 900) { // 900s = 15 min.
          Util.spawnCommandLineAsync(CACHE_UPDATER);
        }
      } else {
        Util.spawnCommandLineAsync(CACHE_INIT);
        break // CACHE_INIT calls CACHE_UPDATER --update-all.
      }
    }
  } // End of renew_caches

  get_spices_to_spy() {
    var _spices_to_spy = {};

    for (let type of TYPES) {
      _spices_to_spy[type] = {};
      const INDEX = HOME_DIR + "/.cache/cinnamon/spices/" + type.slice(0, -1) + "/index.json";
      const jsonFile = Gio.file_new_for_path(INDEX);

      readFileAsync(INDEX).then( (array_chars) => {
        const spices = JSON.parse(array_chars);
        for (let spice of Object.keys(spices)) {
          let _uuid = (type!="themes") ? ""+spices[spice]["uuid"] : ""+spices[spice]["name"];

          if (this.uuids.indexOf(_uuid) > -1 || this.authors.indexOf(spices[spice]["author_user"]) > -1) {
            let _nb_translations = 0;
            if (type!="themes") { // No translations for themes.
              var list_translations = [];
              let _nb_translations_keys = Object.keys(spices[spice]["translations"]);
              for (let tKey of _nb_translations_keys) {
                let t = tKey.slice(tKey.indexOf("_")+1);
                if (list_translations.indexOf(t) < 0)
                  list_translations.push(t);
              }
              _nb_translations = list_translations.length;
            }
            _spices_to_spy[type][_uuid] = {
              "type": type,
              "uuid": _uuid,
              "name": spices[spice]["name"],
              "score": spices[spice]["score"],
              "translations": _nb_translations,
              "url": "https://cinnamon-spices.linuxmint.com/"+type+"/view/"+spices[spice]["spices-id"],
              "comments": ( this.spices_to_spy[type] &&
                            this.spices_to_spy[type][""+spices[spice]["uuid"]] &&
                            this.spices_to_spy[type][""+spices[spice]["uuid"]]["comments"]
                          ) ? this.spices_to_spy[type][""+spices[spice]["uuid"]]["comments"] : 0,
              "issues": ( this.spices_to_spy[type] &&
                            this.spices_to_spy[type][""+spices[spice]["uuid"]] &&
                            this.spices_to_spy[type][""+spices[spice]["uuid"]]["issues"] != null
                          ) ? this.spices_to_spy[type][""+spices[spice]["uuid"]]["issues"] : 0,
              "last_commit": spices[spice]["last_commit"],
              "numbers": ( this.spices_to_spy[type] &&
                            this.spices_to_spy[type][""+spices[spice]["uuid"]] &&
                            this.spices_to_spy[type][""+spices[spice]["uuid"]]["numbers"] != null
                          ) ? this.spices_to_spy[type][""+spices[spice]["uuid"]]["numbers"] : [],
              "html_urls": ( this.spices_to_spy[type] &&
                            this.spices_to_spy[type][""+spices[spice]["uuid"]] &&
                            this.spices_to_spy[type][""+spices[spice]["uuid"]]["html_urls"] != null
                          ) ? this.spices_to_spy[type][""+spices[spice]["uuid"]]["html_urls"] : [],
            }
          }
        }
        let sto = setTimeout(() => {
            clearTimeout(sto);
            this.spices_to_spy = _spices_to_spy;
          },
          2000
        );
      }).catch( e => logError("get_spices_to_spy - Unable to read json: " + e));
    }
  } // End of get_spices_to_spy

  update_comments() {
    for (let type of TYPES) {
      let spices = this.spices_to_spy[type];
      for (let spice of Object.keys(spices)) {
        const page = spices[spice]['url']+`#${HTML_COUNT_ID}`;
        this.commentsJobsList.push([type, spice, page]);
      }
    }
  } // End of update_comments

  update_issues_json() {
    const GET_ISSUES_JSON_SCRIPT = SCRIPTS_DIR + "/get_issues_json.sh";
    Util.spawnCommandLineAsync(GET_ISSUES_JSON_SCRIPT);
    const interval = 1200; // 1200 s = 20 min.
    this.issuesJsonLoopId = timeout_add_seconds(interval, () => { Util.spawnCommandLineAsync(GET_ISSUES_JSON_SCRIPT) ; return this.is_looping; });
  } // End of update_issues_json

  update_issues() {
    for (let type of TYPES) {
      let spices = this.spices_to_spy[type];
      for (let uuid of Object.keys(spices)) {
        this.issuesJobsList.push([type, uuid]);
      }
    }
  } // End of update_issues

  reset_issue_numbers() {
    for (let type of TYPES) {
      let spices = this.spices_to_spy[type];
      for (let uuid of Object.keys(spices)) {
        this.spices_to_spy[type][uuid]["issues"] = 0;
        try {
          this.old_spices_to_spy[type][uuid]["issues"] = 0;
        } catch(e) {}
      }
    }
  } // End of reset_issue_numbers

  make_menu() {
    var total_diff_score = 0;
    var total_diff_comments = 0;
    var total_diff_translations = 0;
    var total_diff_issues = 0;
    var total_diff_commits  = 0;

    if (this.menu) {
      this.menu.removeAll();
    } else {
      this.menu = new Applet.AppletPopupMenu(this, this.orientation);
      this.menuManager.addMenu(this.menu);
    }

    this.spicesSection = new SpiceSpyPopupSubMenuMenuItem(_("Spices"));
    this.spicesSection.menu.actor.vscrollbar_policy = St.PolicyType.ALLWAYS;
    this.spicesSection.menu.actor.hscrollbar_policy = St.PolicyType.NEVER;
    this.spicesSection.menu._needsScrollbar = function() {
      return true;
    }
    this.spicesSection.actor.style = "width: %spx;spacing: 0px;padding:0px;expand: false;".format((560+this.icon_size-24).toString());

    this.menu.addMenuItem(this.spicesSection);

    if (this.spices_to_spy) {
      for (let type of TYPES) {
        var menuItems = [];
        const uuids = (this.spices_to_spy[type]) ? Object.keys(this.spices_to_spy[type]) : [];
        if (uuids.length > 0) {
          let title = type[0].toUpperCase() + type.substring(1);
          this.spicesSection.menu.addMenuItem(new TitleSeparatorMenuItem(type, _(title), `spices-${type}-symbolic`));
          for (let uuid of uuids) {
            let spice = this.spices_to_spy[type][uuid];
            let diff_comments = 0;
            let diff_stars = 0;
            let diff_translations = 0;
            let diff_issues = 0;
            let diff_commits = 0;
            if (this.old_spices_to_spy[type][uuid]) {
              if (this.old_spices_to_spy[type][uuid]["last_commit"] != null && this.old_spices_to_spy[type][uuid]["last_commit"].length > 0) {
                if (this.old_spices_to_spy[type][uuid]["last_commit"] != spice["last_commit"])
                  diff_commits = 1;
              } else {
                this.old_spices_to_spy[type][uuid]["last_commit"] = spice["last_commit"];
              }
              diff_comments = this.spices_to_spy[type][uuid]["comments"] - this.old_spices_to_spy[type][uuid]["comments"];
              if (diff_comments < 0) {
                diff_comments = 0;
                this.spices_to_spy[type][uuid]["comments"] = this.old_spices_to_spy[type][uuid]["comments"];
              }
              diff_stars = this.spices_to_spy[type][uuid]["score"] - this.old_spices_to_spy[type][uuid]["score"];
              diff_translations = this.spices_to_spy[type][uuid]["translations"] - this.old_spices_to_spy[type][uuid]["translations"];
              if (isNaN(diff_translations))
                diff_translations = this.spices_to_spy[type][uuid]["translations"];
              diff_issues = this.spices_to_spy[type][uuid]["issues"] - this.old_spices_to_spy[type][uuid]["issues"];;
              if (isNaN(diff_issues))
                diff_issues = this.spices_to_spy[type][uuid]["issues"];
            }
            else {
              diff_comments = this.spices_to_spy[type][uuid]["comments"];
              diff_stars = this.spices_to_spy[type][uuid]["score"];
              diff_translations = this.spices_to_spy[type][uuid]["translations"];
              diff_issues = this.spices_to_spy[type][uuid]["issues"];
            }
            total_diff_score += diff_stars;
            total_diff_comments += diff_comments;
            total_diff_translations += diff_translations;
            total_diff_issues += diff_issues;
            total_diff_commits += diff_commits;
            let menuItem = new SpiceMenuItem(this, spice, diff_stars != 0, diff_comments != 0, diff_translations != 0, diff_commits != 0, diff_issues != 0);
            menuItems.push(menuItem);
          }
          if (menuItems.length > 0) {
            switch (this.sort_by) {
              case "translated":
                menuItems.sort((a,b) => _(a.spice.name, a.spice.uuid) > _(b.spice.name, b.spice.uuid));
                break;
              case "untranslated":
                 menuItems.sort((a,b) => a.spice.name > b.spice.name);
                break;
              case "uuid":
                menuItems.sort((a,b) => a.spice.uuid > b.spice.uuid);
                break;
              case "score":
                menuItems.sort((a,b) => a.spice.score > b.spice.score);
                break;
              case "dscore":
                menuItems.sort((a,b) => a.spice.score < b.spice.score);
                break;
              case "comments":
                menuItems.sort((a,b) => a.spice.comments > b.spice.comments);
                break;
              case "dcomments":
                menuItems.sort((a,b) => a.spice.comments < b.spice.comments);
                break;
              case "issues":
                menuItems.sort((a,b) => a.spice.issues < b.spice.issues);
            }

            for(let item of menuItems)
              this.spicesSection.menu.addMenuItem(item);
          }
        }
      }

      let read_all = new PopupMenu.PopupIconMenuItem(_("Mark all as read"), "object-select", St.IconType.SYMBOLIC);
      read_all.connect("activate",
        () => {
          if (this.menu) this.menu.toggle(true);
          this.mark_all_as_read();
        }
      );
      this.menu.addMenuItem(read_all);
    }

    if (this.issuesJobsList.length === 0 && this.commentsJobsList.length === 0) {
      let refresh = new PopupMenu.PopupIconMenuItem(
        _("Refresh"),
        "view-refresh-symbolic",
        St.IconType.SYMBOLIC,
        { reactive: this.refresh_allowed }
      );
      refresh.connect("activate",
        () => {
          if (this.menu) this.menu.toggle(true);
          this.is_looping = true;
          this.fistTime = false;
          this.loop();
        }
      );
      this.menu.addMenuItem(refresh);
    } else {
      let refresh_in_progress;
      if (this.updateIsInterruptible && this.refresh_allowed) {
        refresh_in_progress = new PopupMenu.PopupIconMenuItem(
          _("Refreshing in progress - Click to stop"),
          "hand-open-symbolic",
          St.IconType.SYMBOLIC,
          { reactive: true }
        );
        refresh_in_progress.connect("activate",
        () => {
          if (this.menu) this.menu.toggle(true);
          this.issuesJobsList = [];
          this.commentsJobsList = [];
        }
      );
      } else {
        refresh_in_progress = new PopupMenu.PopupIconMenuItem(
          _("Refreshing in progress"),
          "hand-open-symbolic",
          St.IconType.SYMBOLIC,
          { reactive: false }
        );
      }
      this.menu.addMenuItem(refresh_in_progress);
    }

    this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());

    this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
    let config_button = new PopupMenu.PopupIconMenuItem(_("Configure..."), "system-run", St.IconType.SYMBOLIC);
    config_button.connect('activate',
      () => {
        if (this.menu) this.menu.toggle(true);
        this.configureApplet();
      }
    );
    this.menu.addMenuItem(config_button);

    this.spicesSection.menu.toggle();

    this.updateUI(total_diff_score, total_diff_comments, total_diff_issues, total_diff_translations, total_diff_commits);
  } // End of make_menu

  mark_all_as_read() {
    this.old_spices_to_spy = this.spices_to_spy;
    this.updateUI();
  } // End of mark_all_as_read

  mark_as_read(spice) {
    if (!spice) return;
    this.old_spices_to_spy[spice.type][spice.uuid] = this.spices_to_spy[spice.type][spice.uuid];
    this.make_menu();
    this.updateUI();
  } // End of mark_as_read

  on_applet_added_to_panel() {
    this.is_looping = true;
    this.get_user_settings();

    this.renew_caches();

    this.loopId = timeout_add_seconds(60, () => { this.loop() });
    this.commentsJobsLoopId = timeout_add_seconds(15, () => { this.commentsJobs_loop(); return this.is_looping; });
    this.iconColorLoopId = timeout_add_seconds(1, () => { this.setIconColorAndTooltip(); return this.is_looping; });

    this.update_issues_json();
    this.updateUI();
  } // End of on_applet_added_to_panel

  on_applet_clicked() {
    let spices_to_spy = this.spices_to_spy;
    this.settings.setValue("spices_to_spy", spices_to_spy);
    if (!this.menu || (this.menu && !this.menu.isOpen))
      this.make_menu();
    if (this.menu) this.menu.toggle();
    spices_to_spy = null;
  } // End of on_applet_clicked

  on_applet_removed_from_panel() {
    this.is_looping = false;
    remove_all_sources();
    if (this.menu) this.menu.removeAll();
    this.loopId = null;
    this.commentsJobsLoopId = null;
    this.issuesLoopId = null;
    this.issuesJsonLoopId = null;
  } // End of on_applet_removed_from_panel

  on_panel_height_changed() {
    this.make_menu();
  }

  _reload_this_applet(event=null) {
    Extension.reloadExtension(MODULE_UUID, Extension.Type.APPLET)
  } // End of _reload_this_applet

  get is_vertical() {
    return (this.orientation == St.Side.LEFT || this.orientation == St.Side.RIGHT);
  }
}

function main(metadata, orientation, panel_height, instance_id) {
  MODULE_UUID = metadata.uuid;
  APPLET_DIR = USER_DATA_DIR + "/cinnamon/applets/" + MODULE_UUID;
  SPICES_ICONS_DIR = GLib.get_user_config_dir() + "/cinnamon/spices/" + MODULE_UUID + "/icons";
  SCRIPTS_DIR = APPLET_DIR + "/scripts";
  CACHE_UPDATER = SCRIPTS_DIR + "/spices-cache-updater.py";
  CACHE_INIT = SCRIPTS_DIR + "/spices-cache-init.sh";
  COPY_PNG_SCRIPT = `${SCRIPTS_DIR}/copy-png-files.sh`;

  Gettext.bindtextdomain(MODULE_UUID, USER_DATA_DIR + "/locale");
  let spicespy = new SpiceSpy(metadata, orientation, panel_height, instance_id);
  return spicespy;
}
