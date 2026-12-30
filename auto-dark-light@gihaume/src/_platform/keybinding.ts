import { metadata } from "@platform/_applet_metadata.js";

const { keybindingManager } = imports.ui.main;

let names_count = 0;

/**
 * @param keybinding - Format of Cinnamon's keybinding setting (e.g. `<Super>F1`), several separated by `::`.
 * @returns Disposer
 * @throws {Error} If Cinnamon could not bind it, e.g. empty or already in use.
 */
export function bind(keybinding: string, callback: () => void): () => void {
    const name = `${metadata.uuid}-${names_count++}`;
    if (!keybindingManager.addHotKey(name, keybinding, callback))
        throw new Error(`Keybinding "${keybinding}" could not be bound`);
    return () => void keybindingManager.removeHotKey(name);
}
