const { Gio, GLib } = imports.gi;
const { IconApplet } = imports.ui.applet;
const Util = imports.misc.util;

/** Entry point called by Cinnamon */
function main(
    metadata: imports.ui.applet.AppletMetadata,
    orientation: imports.gi.St.Side,
    panel_height: number,
    instance_id: number,
): imports.ui.applet.Applet {
    const applet = new IconApplet(orientation, panel_height, instance_id);
    const { uuid, path } = metadata;
    applet.set_applet_tooltip(`Loading ${uuid}…`);
    applet.set_applet_icon_symbolic_name("content-loading");

    // Cinnamon loads this file as a script: ES modules need a dynamic import
    const bundle_uri = Gio.File.new_for_path(`${path}/_applet.js`).get_uri();
    import(
        // A new URL on each Spices update, or each load of a development install, as an ES module stays cached until Cinnamon restarts
        `${bundle_uri}?last-edited=${metadata["last-edited"] ?? Date.now()}`
    )
        .then(
            ({ launch }: typeof import("./_applet/applet_launching.js")) =>
                void launch(applet, metadata),
        )
        .catch((error: unknown) => {
            applet.set_applet_icon_symbolic_name("emblem-important-symbolic");
            if (error instanceof Error || error instanceof GLib.Error)
                // @ts-expect-error: `GLib.Error` has `stack` at runtime
                global.logError(`${uuid}: ${error.message}\n${error.stack}`);
            else global.logError(`${uuid}:\n${String(error)}`);
            applet.on_applet_clicked = () =>
                // @ts-expect-error: Cinnamon ignores the return value
                void Util.spawn(["cinnamon-looking-glass"]);
            applet.set_applet_tooltip(
                `Error loading '${uuid}', click to open error log…`,
            );
        });

    return applet;
}
