/** A global logger for Cinnamon Looking Glass, which also notifies, except `debug` */
import { metadata } from "./_applet_metadata.js";
import { _ } from "./gettext.js";
const Main = imports.ui.main;
const MessageTray = imports.ui.messageTray;
const { PACKAGE_VERSION } = imports.misc.config;
const { Gio, GLib, St } = imports.gi;
const _ICONS_SIZE = 24;
/**
 * As `Main.notify`, `Main.warningNotify` and `Main.criticalNotify`, except `info` kept in the history like the notifications of applications
 * Source: /usr/share/cinnamon/js/ui/main.js on v6.6.9
 */
const _LEVELS = {
    info: {
        icon_name: null,
        urgency: MessageTray.Urgency.NORMAL,
        is_transient: false,
    },
    warning: {
        icon_name: "dialog-warning",
        urgency: MessageTray.Urgency.HIGH,
        is_transient: false,
    },
    error: {
        icon_name: "dialog-error",
        urgency: MessageTray.Urgency.CRITICAL,
        is_transient: false,
    },
};
function _get_log_prefix() {
    return `${_(metadata.name)}${_(":")} `;
}
/** Built here, as not all of `Main.notify`, `Main.warningNotify` and `Main.criticalNotify` return the notification to add the buttons to */
function _notify(message, buttons, level) {
    const { icon_name, urgency, is_transient } = _LEVELS[level];
    // @ts-expect-error: `SystemNotificationSource` takes no argument
    const source = new MessageTray.SystemNotificationSource();
    Main.messageTray.add(source);
    const notification = new MessageTray.Notification(
        source,
        _(metadata.name),
        message,
        icon_name === null
            ? {}
            : {
                  icon: new St.Icon({
                      icon_name,
                      icon_type: St.IconType.SYMBOLIC,
                      icon_size: _ICONS_SIZE,
                  }),
              },
    );
    notification.setTransient(is_transient);
    notification.setUrgency(urgency);
    notification.setResident(buttons.length > 1); // So that one button does not dismiss the others
    for (const [index, { label }] of buttons.entries())
        notification.addButton(String(index), label);
    notification.connect(
        "action-invoked",
        (_notification, id) => void buttons[Number(id)].on_click(),
    );
    source.notify(notification);
}
export function debug(message) {
    global.log(_get_log_prefix() + message);
}
export function info(message, buttons = []) {
    global.log(_get_log_prefix() + message);
    _notify(message, buttons, "info");
}
export function warn(message, buttons = []) {
    global.logWarning(_get_log_prefix() + message);
    _notify(message, buttons, "warning");
}
export function error(message, buttons = []) {
    global.logError(_get_log_prefix() + message);
    _notify(message, buttons, "error");
}
export function exception(failure, error, format_stack = stack => stack) {
    const is_error = error instanceof Error || error instanceof GLib.Error;
    let cause;
    if (is_error) cause = error.message;
    else
        try {
            cause = String(error);
        } catch {
            cause = "Unknown error, whose value cannot be displayed.";
        }
    const message = `${failure}\n\n${cause}`;
    // @ts-expect-error: `GLib.Error` has `stack` at runtime
    const stack = is_error ? error.stack : undefined;
    global.logError(
        `${_get_log_prefix()}${failure}\n${cause}${stack === undefined ? "" : `\n${stack}`}`,
    );
    const issue_fields = {
        template: "01_bug_report.yml",
        title: `${metadata.uuid}: ${failure}`,
        applet_version: metadata.version,
        cinnamon_version: PACKAGE_VERSION,
        distribution: GLib.get_os_info("PRETTY_NAME") ?? "",
        "what-happened":
            stack === undefined
                ? message
                : `${message}\n\n\`\`\`\n${format_stack(stack)}\n\`\`\``,
    };
    const URL =
        "https://github.com/linuxmint/cinnamon-spices-applets/issues/new";
    const issue_query = Object.entries(issue_fields)
        .map(([key, value]) => `${key}=${encodeURIComponent(value)}`)
        .join("&");
    _notify(
        message,
        [
            {
                label: _("Report the issue"),
                on_click: () =>
                    void Gio.AppInfo.launch_default_for_uri(
                        `${URL}?${issue_query}`,
                        null,
                    ),
            },
            {
                label: _("Open error log"),
                on_click: () =>
                    void GLib.spawn_command_line_async(
                        "cinnamon-looking-glass",
                    ),
            },
        ],
        "error",
    );
}
