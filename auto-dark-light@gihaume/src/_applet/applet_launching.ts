import GLib from "gi://GLib";

import * as mobx from "mobx";

import { _ } from "@platform/gettext.js";
import * as logger from "@platform/logger.js";
import { Applet_settings } from "@platform/applet_settings.js";
import * as cinnamon_version from "@platform/cinnamon_version.js";
import { convert_unix_to_local_datetime } from "@platform/datetime.js";
import * as keybinding from "@platform/keybinding.js";
import { create_session_lock } from "@platform/session_lock.js";
import { create_system_backgrounds } from "@platform/system_backgrounds.js";
import { create_system_themes } from "@platform/system_themes.js";
import * as system_timezone from "@platform/system_timezone.js";
import * as wall_clock from "@platform/wall_clock.js";

import { App } from "./_app/app.js";
import { create_settings_store } from "./_mobx_settings_store.js";
import { run_commands } from "./_commands_running/commands_running.js";
import { get_datetime_as_fancy_locale_string } from "./_datetime.js";
import { shorten_applet_paths } from "./_stack_logs_formatting.js";

const Util = imports.misc.util;

/** As the default value of the read-only fields in `settings-schema.json` */
const _DISPLAY_FIELD_NULL_PLACEHOLDER = "unknown";

/** As the default value of the `*_last_save` read-only fields in `settings-schema.json` */
const _LAST_SAVE_NEVER_PLACEHOLDER = "never";

// As the indexes in `layout.pages` of `settings-schema.json`
const _CONTROL_SETTINGS_PAGE = 0;
const _THEMES_SETTINGS_PAGE = 1;
const _BACKGROUNDS_SETTINGS_PAGE = 2;

// Before Cinnamon 6.8, the lock screen can crash when the themes change right at a wake-up (https://github.com/linuxmint/cinnamon-desktop/pull/276)
const _MUST_DEFER_APPLY_WHEN_LOCKED = !cinnamon_version.is_at_least(6, 8, 0);

export function launch(
    applet: imports.ui.applet.IconApplet,
    metadata: Readonly<imports.ui.applet.AppletMetadata>,
) {
    const disposers: (() => void)[] = [];
    const dispose = () => {
        while (disposers.length > 0) disposers.pop()!();
    };
    applet.on_applet_removed_from_panel = dispose;

    // Terminal: writes the panel only after everything else is disposed
    const fail = (failure: string, error: unknown) => {
        logger.exception(failure, error, shorten_applet_paths);
        dispose(); // So that nothing keeps running halfway
        applet.set_applet_icon_symbolic_name("on-error-symbolic");
        applet.on_applet_clicked = () =>
            // @ts-expect-error: Cinnamon ignores the return value
            void Util.spawn(["cinnamon-looking-glass"]);
        // @ts-expect-error: Cinnamon ignores the return value
        applet.on_applet_middle_clicked = () => {};
        applet.set_applet_tooltip(
            `${failure}\n${_("Click to open the error log…")}`,
        );
    };

    // MobX only logs the errors thrown in reactions to the console. During the launch, they are kept for its end, so that `fail` comes after every writer of the panel.
    let is_launched = false;
    const launch_reaction_errors: unknown[] = [];
    disposers.push(
        mobx.onReactionError(error => {
            if (is_launched) fail(_("Failed to react to a change"), error);
            else launch_reaction_errors.push(error);
        }),
    );

    try {
        _launch(applet, metadata, disposers, fail);
        is_launched = true;
        if (launch_reaction_errors.length > 0) throw launch_reaction_errors[0];
    } catch (error) {
        fail(_("Failed to start the applet"), error);
    }
}

function _launch(
    applet: imports.ui.applet.IconApplet,
    metadata: Readonly<imports.ui.applet.AppletMetadata>,
    disposers: (() => void)[],
    fail: (failure: string, error: unknown) => void,
) {
    const settings = new Applet_settings(applet, metadata.uuid);
    disposers.push(() => void settings.dispose());
    const { store: ui, dispose: dispose_ui } = create_settings_store(settings);
    disposers.push(dispose_ui);

    const system_themes = create_system_themes();
    disposers.push(() => void system_themes.dispose());
    const { store: themes, dispose: dispose_themes } =
        create_settings_store(system_themes);
    disposers.push(dispose_themes);

    const system_backgrounds = create_system_backgrounds();
    disposers.push(() => void system_backgrounds.dispose());
    const { store: backgrounds, dispose: dispose_backgrounds } =
        create_settings_store(system_backgrounds);
    disposers.push(dispose_backgrounds);

    const format_as_local_datetime = (time: number) => {
        const datetime = convert_unix_to_local_datetime(
            time,
            system_timezone.get(),
        );
        return datetime === null
            ? _DISPLAY_FIELD_NULL_PLACEHOLDER
            : get_datetime_as_fancy_locale_string(datetime);
    };

    const save_themes = mobx.action((mode: "light" | "dark") => {
        ui[`${mode}_themes_color_scheme`] = themes.color_scheme;
        ui[`${mode}_themes_mouse_pointer`] = themes.mouse_pointer;
        ui[`${mode}_themes_applications`] = themes.applications;
        ui[`${mode}_themes_icons`] = themes.icons;
        ui[`${mode}_themes_desktop`] = themes.desktop;
        ui[`${mode}_themes_last_save`] = format_as_local_datetime(
            Math.floor(wall_clock.get()),
        );
    });
    const save_backgrounds = mobx.action((mode: "light" | "dark") => {
        ui[`${mode}_backgrounds_is_slideshow`] = backgrounds.is_slideshow;
        ui[`${mode}_backgrounds_slideshow_source`] =
            backgrounds.slideshow_source;
        ui[`${mode}_backgrounds_slideshow_delay`] = backgrounds.slideshow_delay;
        ui[`${mode}_backgrounds_is_slideshow_random`] =
            backgrounds.is_slideshow_random;
        ui[`${mode}_backgrounds_picture_file`] = backgrounds.picture_file;
        ui[`${mode}_backgrounds_picture_aspect`] = backgrounds.picture_aspect;
        ui[`${mode}_backgrounds_color_shading`] = backgrounds.color_shading;
        ui[`${mode}_backgrounds_primary_color`] = backgrounds.primary_color;
        ui[`${mode}_backgrounds_secondary_color`] = backgrounds.secondary_color;
        ui[`${mode}_backgrounds_last_save`] = format_as_local_datetime(
            Math.floor(wall_clock.get()),
        );
    });

    const apply_themes = mobx.action((mode: "light" | "dark") => {
        if (ui[`${mode}_themes_last_save`] === _LAST_SAVE_NEVER_PLACEHOLDER) {
            if (ui.are_themes_saved_on_change) {
                save_themes(mode); // As the look stays as it is
                logger.info(
                    _(
                        "The themes preset was empty: set up the look you want in the system, it is saved automatically.",
                    ),
                    [
                        {
                            label: _("Open system settings"),
                            on_click: () =>
                                void Util.spawn([
                                    "cinnamon-settings",
                                    "themes",
                                ]),
                        },
                    ],
                );
            } else
                logger.warn(
                    _(
                        "Failed to apply the themes preset: it is empty. Set up the look you want in the system, then save it in the applet's settings.",
                    ),
                    [
                        {
                            label: _("Open settings"),
                            on_click: () =>
                                void applet.configureApplet(
                                    _THEMES_SETTINGS_PAGE,
                                ),
                        },
                    ],
                );
            return;
        }
        themes.color_scheme = ui[`${mode}_themes_color_scheme`];
        themes.mouse_pointer = ui[`${mode}_themes_mouse_pointer`];
        themes.applications = ui[`${mode}_themes_applications`];
        themes.icons = ui[`${mode}_themes_icons`];
        themes.desktop = ui[`${mode}_themes_desktop`];
    });
    const apply_backgrounds = mobx.action((mode: "light" | "dark") => {
        if (
            ui[`${mode}_backgrounds_last_save`] === _LAST_SAVE_NEVER_PLACEHOLDER
        ) {
            if (ui.are_backgrounds_saved_on_change) {
                save_backgrounds(mode); // As the backgrounds stay as they are
                logger.info(
                    _(
                        "The backgrounds preset was empty: set up the backgrounds you want in the system, they are saved automatically.",
                    ),
                    [
                        {
                            label: _("Open system settings"),
                            on_click: () =>
                                void Util.spawn([
                                    "cinnamon-settings",
                                    "backgrounds",
                                ]),
                        },
                    ],
                );
            } else
                logger.warn(
                    _(
                        "Failed to apply the backgrounds preset: it is empty. Save it from the system in the applet's settings.",
                    ),
                    [
                        {
                            label: _("Open settings"),
                            on_click: () =>
                                void applet.configureApplet(
                                    _BACKGROUNDS_SETTINGS_PAGE,
                                ),
                        },
                    ],
                );
            return;
        }
        backgrounds.is_slideshow = ui[`${mode}_backgrounds_is_slideshow`];
        backgrounds.slideshow_source =
            ui[`${mode}_backgrounds_slideshow_source`];
        backgrounds.slideshow_delay = ui[`${mode}_backgrounds_slideshow_delay`];
        backgrounds.is_slideshow_random =
            ui[`${mode}_backgrounds_is_slideshow_random`];
        backgrounds.picture_file = ui[`${mode}_backgrounds_picture_file`];
        backgrounds.picture_aspect = ui[`${mode}_backgrounds_picture_aspect`];
        backgrounds.color_shading = ui[`${mode}_backgrounds_color_shading`];
        backgrounds.primary_color = ui[`${mode}_backgrounds_primary_color`];
        backgrounds.secondary_color = ui[`${mode}_backgrounds_secondary_color`];
    });

    /** @returns Whether it changed */
    const set_if_changed = <K extends keyof typeof ui>(
        key: K,
        value: (typeof ui)[K],
    ) => {
        if (ui[key] === value) return false;
        ui[key] = value;
        return true;
    };

    // Into the current appearance's preset, read when saving so that changing it alone saves nothing.
    // Dated only if something changed, so not right after applying it.
    const auto_save_themes = (save: (mode: "light" | "dark") => boolean) => {
        if (!ui.are_themes_applied_on_change || !ui.are_themes_saved_on_change)
            return;
        const mode = ui.is_appearance_dark ? "dark" : "light";
        mobx.runInAction(() => {
            if (save(mode))
                ui[`${mode}_themes_last_save`] = format_as_local_datetime(
                    Math.floor(wall_clock.get()),
                );
        });
    };
    // Before `App` exists, so that at launch the look is saved into the mode it is displayed for, not into the one auto may switch to
    disposers.push(
        mobx.reaction(
            () =>
                ui.are_themes_applied_on_change
                && ui.are_themes_saved_on_change,
            () =>
                void auto_save_themes(mode =>
                    [
                        set_if_changed(
                            `${mode}_themes_color_scheme`,
                            themes.color_scheme,
                        ),
                        set_if_changed(
                            `${mode}_themes_mouse_pointer`,
                            themes.mouse_pointer,
                        ),
                        set_if_changed(
                            `${mode}_themes_applications`,
                            themes.applications,
                        ),
                        set_if_changed(`${mode}_themes_icons`, themes.icons),
                        set_if_changed(
                            `${mode}_themes_desktop`,
                            themes.desktop,
                        ),
                    ].includes(true),
                ),
            { fireImmediately: true },
        ),
    );
    disposers.push(
        mobx.reaction(
            () => themes.color_scheme,
            value =>
                void auto_save_themes(mode =>
                    set_if_changed(`${mode}_themes_color_scheme`, value),
                ),
        ),
    );
    disposers.push(
        mobx.reaction(
            () => themes.mouse_pointer,
            value =>
                void auto_save_themes(mode =>
                    set_if_changed(`${mode}_themes_mouse_pointer`, value),
                ),
        ),
    );
    disposers.push(
        mobx.reaction(
            () => themes.applications,
            value =>
                void auto_save_themes(mode =>
                    set_if_changed(`${mode}_themes_applications`, value),
                ),
        ),
    );
    disposers.push(
        mobx.reaction(
            () => themes.icons,
            value =>
                void auto_save_themes(mode =>
                    set_if_changed(`${mode}_themes_icons`, value),
                ),
        ),
    );
    disposers.push(
        mobx.reaction(
            () => themes.desktop,
            value =>
                void auto_save_themes(mode =>
                    set_if_changed(`${mode}_themes_desktop`, value),
                ),
        ),
    );

    // Same as for the themes
    const auto_save_backgrounds = (
        save: (mode: "light" | "dark") => boolean,
    ) => {
        if (
            !ui.are_backgrounds_applied_on_change
            || !ui.are_backgrounds_saved_on_change
        )
            return;
        const mode = ui.is_appearance_dark ? "dark" : "light";
        mobx.runInAction(() => {
            if (save(mode))
                ui[`${mode}_backgrounds_last_save`] = format_as_local_datetime(
                    Math.floor(wall_clock.get()),
                );
        });
    };
    disposers.push(
        mobx.reaction(
            () =>
                ui.are_backgrounds_applied_on_change
                && ui.are_backgrounds_saved_on_change,
            () =>
                void auto_save_backgrounds(mode =>
                    [
                        set_if_changed(
                            `${mode}_backgrounds_is_slideshow`,
                            backgrounds.is_slideshow,
                        ),
                        set_if_changed(
                            `${mode}_backgrounds_slideshow_source`,
                            backgrounds.slideshow_source,
                        ),
                        set_if_changed(
                            `${mode}_backgrounds_slideshow_delay`,
                            backgrounds.slideshow_delay,
                        ),
                        set_if_changed(
                            `${mode}_backgrounds_is_slideshow_random`,
                            backgrounds.is_slideshow_random,
                        ),
                        set_if_changed(
                            `${mode}_backgrounds_picture_file`,
                            backgrounds.picture_file,
                        ),
                        set_if_changed(
                            `${mode}_backgrounds_picture_aspect`,
                            backgrounds.picture_aspect,
                        ),
                        set_if_changed(
                            `${mode}_backgrounds_color_shading`,
                            backgrounds.color_shading,
                        ),
                        set_if_changed(
                            `${mode}_backgrounds_primary_color`,
                            backgrounds.primary_color,
                        ),
                        set_if_changed(
                            `${mode}_backgrounds_secondary_color`,
                            backgrounds.secondary_color,
                        ),
                    ].includes(true),
                ),
            { fireImmediately: true },
        ),
    );
    disposers.push(
        mobx.reaction(
            () => backgrounds.is_slideshow,
            value =>
                void auto_save_backgrounds(mode =>
                    set_if_changed(`${mode}_backgrounds_is_slideshow`, value),
                ),
        ),
    );
    disposers.push(
        mobx.reaction(
            () => backgrounds.slideshow_source,
            value =>
                void auto_save_backgrounds(mode =>
                    set_if_changed(
                        `${mode}_backgrounds_slideshow_source`,
                        value,
                    ),
                ),
        ),
    );
    disposers.push(
        mobx.reaction(
            () => backgrounds.slideshow_delay,
            value =>
                void auto_save_backgrounds(mode =>
                    set_if_changed(
                        `${mode}_backgrounds_slideshow_delay`,
                        value,
                    ),
                ),
        ),
    );
    disposers.push(
        mobx.reaction(
            () => backgrounds.is_slideshow_random,
            value =>
                void auto_save_backgrounds(mode =>
                    set_if_changed(
                        `${mode}_backgrounds_is_slideshow_random`,
                        value,
                    ),
                ),
        ),
    );
    disposers.push(
        mobx.reaction(
            () => backgrounds.picture_file,
            value =>
                void auto_save_backgrounds(mode =>
                    set_if_changed(`${mode}_backgrounds_picture_file`, value),
                ),
        ),
    );
    disposers.push(
        mobx.reaction(
            () => backgrounds.picture_aspect,
            value =>
                void auto_save_backgrounds(mode =>
                    set_if_changed(`${mode}_backgrounds_picture_aspect`, value),
                ),
        ),
    );
    disposers.push(
        mobx.reaction(
            () => backgrounds.color_shading,
            value =>
                void auto_save_backgrounds(mode =>
                    set_if_changed(`${mode}_backgrounds_color_shading`, value),
                ),
        ),
    );
    disposers.push(
        mobx.reaction(
            () => backgrounds.primary_color,
            value =>
                void auto_save_backgrounds(mode =>
                    set_if_changed(`${mode}_backgrounds_primary_color`, value),
                ),
        ),
    );
    disposers.push(
        mobx.reaction(
            () => backgrounds.secondary_color,
            value =>
                void auto_save_backgrounds(mode =>
                    set_if_changed(
                        `${mode}_backgrounds_secondary_color`,
                        value,
                    ),
                ),
        ),
    );

    const app_settings = {
        get is_appearance_dark() {
            return ui.is_appearance_dark;
        },
        get is_appearance_auto() {
            return ui.is_appearance_auto;
        },
        get manual_location() {
            return ui.is_location_auto
                ? null
                : {
                      latitude: ui.manual_latitude,
                      longitude: ui.manual_longitude,
                  };
        },
        get auto_twilights_level() {
            return ui.auto_twilights_level;
        },
        get manual_sunrise() {
            if (ui.is_sunrise_auto) return null;
            const { h, m, s } = ui.manual_sunrise;
            return { hour: h, minute: m, second: s };
        },
        get manual_sunset() {
            if (ui.is_sunset_auto) return null;
            const { h, m, s } = ui.manual_sunset;
            return { hour: h, minute: m, second: s };
        },
    };
    const app = new App(app_settings);
    disposers.push(() => void app.dispose());

    disposers.push(
        mobx.reaction(
            () => app_settings.is_appearance_auto,
            value => void (app.is_appearance_auto = value),
        ),
    );
    disposers.push(
        mobx.reaction(
            () => app_settings.manual_location,
            value => void (app.manual_location = value),
        ),
    );
    disposers.push(
        mobx.reaction(
            () => app_settings.auto_twilights_level,
            value => void (app.auto_twilights_level = value),
        ),
    );
    disposers.push(
        mobx.reaction(
            () => app_settings.manual_sunrise,
            value => void (app.manual_sunrise = value),
        ),
    );
    disposers.push(
        mobx.reaction(
            () => app_settings.manual_sunset,
            value => void (app.manual_sunset = value),
        ),
    );

    // An autorun, as the app can already change it while being created
    disposers.push(
        mobx.autorun(() => {
            const value = app.is_appearance_dark;
            mobx.runInAction(() => void (ui.is_appearance_dark = value));
        }),
    );
    disposers.push(
        mobx.reaction(
            () => ui.is_appearance_dark,
            value => void (app.is_appearance_dark = value),
        ),
    );

    const wait_until_allowed = _MUST_DEFER_APPLY_WHEN_LOCKED
        ? create_session_lock().wait_if_locked
        : () => Promise.resolve();
    // After `App` exists, so that at launch the mode is already aligned with the twilights and applied only once.
    // Asynchronous, so its errors are caught here, as MobX no longer sees them
    const apply_when_allowed = (apply: () => void | Promise<void>) =>
        void wait_until_allowed()
            .then(apply)
            .catch(error => void fail(_("Failed to react to a change"), error));
    disposers.push(
        mobx.reaction(
            () => ui.is_appearance_dark,
            is_dark => {
                if (ui.are_themes_applied_on_change)
                    apply_when_allowed(
                        () => void apply_themes(is_dark ? "dark" : "light"),
                    );
            },
            { fireImmediately: true },
        ),
    );
    disposers.push(
        mobx.reaction(
            () => ui.is_appearance_dark,
            is_dark => {
                if (ui.are_backgrounds_applied_on_change)
                    apply_when_allowed(
                        () =>
                            void apply_backgrounds(is_dark ? "dark" : "light"),
                    );
            },
            { fireImmediately: true },
        ),
    );
    disposers.push(
        mobx.reaction(
            () => ui.is_appearance_dark,
            is_dark => {
                if (ui.are_commands_run_on_change)
                    apply_when_allowed(() =>
                        run_commands(
                            ui[is_dark ? "dark_commands" : "light_commands"],
                        ),
                    );
            },
            { fireImmediately: true },
        ),
    );

    // For a field computed by the applet. Reads it too, so that the calling reaction writes it again when something else overwrites it: the settings window (https://github.com/linuxmint/cinnamon/issues/14178) and its "Reset to defaults"
    const enforce_computed_field = <
        K extends keyof Pick<
            typeof ui,
            | "is_appearance_unsynced"
            | "auto_latitude"
            | "auto_longitude"
            | "auto_sunrise"
            | "auto_sunset"
            | "next_update"
            | "is_any_twilight_auto"
            | "can_copy_light_themes"
            | "can_copy_dark_themes"
            | "can_copy_light_backgrounds"
            | "can_copy_dark_backgrounds"
        >,
    >(
        key: K,
        value: (typeof ui)[K],
    ) => {
        if (ui[key] !== value)
            // Read outside the action, to be tracked
            mobx.runInAction(() => void (ui[key] = value));
    };

    disposers.push(
        mobx.autorun(() => {
            if (app.is_appearance_unsynced !== null)
                enforce_computed_field(
                    "is_appearance_unsynced",
                    app.is_appearance_unsynced,
                );
        }),
    );

    disposers.push(
        mobx.autorun(
            () =>
                void enforce_computed_field(
                    "auto_latitude",
                    app.auto_location === null
                        ? _DISPLAY_FIELD_NULL_PLACEHOLDER
                        : String(app.auto_location.latitude),
                ),
        ),
    );
    disposers.push(
        mobx.autorun(
            () =>
                void enforce_computed_field(
                    "auto_longitude",
                    app.auto_location === null
                        ? _DISPLAY_FIELD_NULL_PLACEHOLDER
                        : String(app.auto_location.longitude),
                ),
        ),
    );

    disposers.push(
        mobx.autorun(
            () =>
                void enforce_computed_field(
                    "auto_sunrise",
                    app.auto_sunrise === null
                        ? _DISPLAY_FIELD_NULL_PLACEHOLDER
                        : get_datetime_as_fancy_locale_string(app.auto_sunrise),
                ),
        ),
    );
    disposers.push(
        mobx.autorun(
            () =>
                void enforce_computed_field(
                    "auto_sunset",
                    app.auto_sunset === null
                        ? _DISPLAY_FIELD_NULL_PLACEHOLDER
                        : get_datetime_as_fancy_locale_string(app.auto_sunset),
                ),
        ),
    );
    disposers.push(
        mobx.autorun(
            () =>
                void enforce_computed_field(
                    "next_update",
                    app.next_update === null
                        ? _DISPLAY_FIELD_NULL_PLACEHOLDER
                        : get_datetime_as_fancy_locale_string(app.next_update),
                ),
        ),
    );

    // A dependency of the settings window takes a single key or its negation, so a combined condition is computed into a hidden field
    disposers.push(
        mobx.autorun(
            () =>
                void enforce_computed_field(
                    "is_any_twilight_auto",
                    ui.is_sunrise_auto || ui.is_sunset_auto,
                ),
        ),
    );
    // Copying applies the other preset, which the auto save then records into the current one, so not when the other preset is empty
    disposers.push(
        mobx.autorun(
            () =>
                void enforce_computed_field(
                    "can_copy_light_themes",
                    ui.are_themes_saved_on_change
                        && ui.is_appearance_dark
                        && ui.light_themes_last_save
                            !== _LAST_SAVE_NEVER_PLACEHOLDER,
                ),
        ),
    );
    disposers.push(
        mobx.autorun(
            () =>
                void enforce_computed_field(
                    "can_copy_dark_themes",
                    ui.are_themes_saved_on_change
                        && !ui.is_appearance_dark
                        && ui.dark_themes_last_save
                            !== _LAST_SAVE_NEVER_PLACEHOLDER,
                ),
        ),
    );
    disposers.push(
        mobx.autorun(
            () =>
                void enforce_computed_field(
                    "can_copy_light_backgrounds",
                    ui.are_backgrounds_saved_on_change
                        && ui.is_appearance_dark
                        && ui.light_backgrounds_last_save
                            !== _LAST_SAVE_NEVER_PLACEHOLDER,
                ),
        ),
    );
    disposers.push(
        mobx.autorun(
            () =>
                void enforce_computed_field(
                    "can_copy_dark_backgrounds",
                    ui.are_backgrounds_saved_on_change
                        && !ui.is_appearance_dark
                        && ui.dark_backgrounds_last_save
                            !== _LAST_SAVE_NEVER_PLACEHOLDER,
                ),
        ),
    );

    const open_location_system_settings_button = {
        label: _("Open system settings"),
        on_click: () => void Util.spawn(["cinnamon-settings", "calendar"]),
    };
    const open_applet_settings_button = {
        label: _("Open applet settings"),
        on_click: () => void applet.configureApplet(_CONTROL_SETTINGS_PAGE),
    };
    const FAILURE_REPORTS = {
        unknown_location: {
            message: _(
                "Failed to compute the twilights: the system's timezone has no known location. Set the region and city in the system settings, or set the location manually in the applet settings.",
            ),
            buttons: [
                open_location_system_settings_button,
                open_applet_settings_button,
            ],
        },
        no_twilights: {
            message: _(
                "Failed to compute the twilights: none occurs within a year at the location. Set the location or the twilights manually in the applet settings.",
            ),
            buttons: [open_applet_settings_button],
        },
        unknown_timezone: {
            message: _(
                "Failed to compute the twilights: the system's timezone is unknown. Set the region and city in the system settings.",
            ),
            buttons: [open_location_system_settings_button],
        },
    } satisfies Record<NonNullable<typeof app.failure>, unknown>;

    disposers.push(
        mobx.autorun(() => {
            if (app.failure !== null) {
                const { message, buttons } = FAILURE_REPORTS[app.failure];
                logger.warn(message, buttons);
            }
        }),
    );
    disposers.push(
        mobx.autorun(
            () =>
                void applet.set_applet_icon_symbolic_name(
                    ui.is_appearance_auto
                        ? app.failure !== null
                            ? "on-warning-symbolic"
                            : app.is_appearance_unsynced
                              ? "auto-inverted-symbolic"
                              : "auto-symbolic"
                        : app.is_appearance_dark
                          ? "dark-symbolic"
                          : "light-symbolic",
                ),
        ),
    );
    const CONTROLS_TOOLTIP =
        `<b>${_("Click")}</b>${_(":")} ${_("toggle light/dark appearance")}\n`
        + `<b>${_("Middle-click")}</b>${_(":")} ${_("toggle auto mode")}`;
    disposers.push(
        mobx.autorun(() => {
            const status = ui.is_appearance_auto
                ? app.failure !== null
                    ? FAILURE_REPORTS[app.failure].message
                    : app.is_appearance_unsynced
                      ? _("Auto mode overridden")
                      : _("Auto mode")
                : app.is_appearance_dark
                  ? _("Manual dark")
                  : _("Manual light");
            applet.set_applet_tooltip(
                `${GLib.markup_escape_text(status, -1)}\n\n${CONTROLS_TOOLTIP}`,
                true,
            );
        }),
    );
    // Bound by the panel click and the keyboard shortcut, at too deep a nesting for the call to read there
    const toggle_appearance_dark = () =>
        void mobx.runInAction(
            () => void (ui.is_appearance_dark = !ui.is_appearance_dark),
        );
    // @ts-expect-error: Cinnamon ignores the return value
    applet.on_applet_clicked = toggle_appearance_dark;
    applet.on_applet_middle_clicked = () =>
        // @ts-expect-error: Cinnamon ignores the return value
        void mobx.runInAction(
            () => void (ui.is_appearance_auto = !ui.is_appearance_auto),
        );
    let unbind_keybinding: (() => void) | null = null;
    disposers.push(() => void unbind_keybinding?.());
    disposers.push(
        mobx.autorun(() => {
            unbind_keybinding?.();
            unbind_keybinding = null;
            const value = ui.appearance_keybinding;
            if (value !== "")
                // No shortcut set
                try {
                    unbind_keybinding = keybinding.bind(
                        value,
                        toggle_appearance_dark,
                    );
                } catch (error) {
                    logger.exception(
                        _("Failed to set the keyboard shortcut"),
                        error,
                        shorten_applet_paths,
                    );
                }
        }),
    );

    settings.subscribe_to_button(
        "on_open_location_system_settings",
        () => void Util.spawn(["cinnamon-settings", "calendar"]),
    );
    settings.subscribe_to_button(
        "on_open_themes_system_settings",
        () => void Util.spawn(["cinnamon-settings", "themes"]),
    );
    settings.subscribe_to_button(
        "on_open_backgrounds_system_settings",
        () => void Util.spawn(["cinnamon-settings", "backgrounds"]),
    );

    settings.subscribe_to_button(
        "on_save_light_themes_from_system",
        () => void save_themes("light"),
    );
    settings.subscribe_to_button(
        "on_save_dark_themes_from_system",
        () => void save_themes("dark"),
    );
    settings.subscribe_to_button(
        "on_apply_light_themes",
        () => void apply_themes("light"),
    );
    settings.subscribe_to_button(
        "on_apply_dark_themes",
        () => void apply_themes("dark"),
    );
    settings.subscribe_to_button(
        "on_copy_light_themes_to_dark",
        () => void apply_themes("light"),
    );
    settings.subscribe_to_button(
        "on_copy_dark_themes_to_light",
        () => void apply_themes("dark"),
    );

    settings.subscribe_to_button(
        "on_save_light_backgrounds_from_system",
        () => void save_backgrounds("light"),
    );
    settings.subscribe_to_button(
        "on_save_dark_backgrounds_from_system",
        () => void save_backgrounds("dark"),
    );
    settings.subscribe_to_button(
        "on_apply_light_backgrounds",
        () => void apply_backgrounds("light"),
    );
    settings.subscribe_to_button(
        "on_apply_dark_backgrounds",
        () => void apply_backgrounds("dark"),
    );
    settings.subscribe_to_button(
        "on_copy_light_backgrounds_to_dark",
        () => void apply_backgrounds("light"),
    );
    settings.subscribe_to_button(
        "on_copy_dark_backgrounds_to_light",
        () => void apply_backgrounds("dark"),
    );

    settings.subscribe_to_button(
        "on_run_light_commands",
        () => void run_commands(ui.light_commands),
    );
    settings.subscribe_to_button(
        "on_run_dark_commands",
        () => void run_commands(ui.dark_commands),
    );
}
