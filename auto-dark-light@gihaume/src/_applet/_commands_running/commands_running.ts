import { _ } from "@platform/gettext.js";
import * as logger from "@platform/logger.js";

import { run_command } from "./_command_running.js";

const _KILL_DELAY = 10; // In seconds (s)
const _RUN_FAILURE_MSG = _("Failed to run the command '%s'.");

export type Command_entry = {
    name: string;
    active: boolean;
    timeout: number;
    command: string;
};

async function _run_entry(entry: Command_entry): Promise<void> {
    const { command, timeout } = entry;
    const result = await run_command(command, timeout, _KILL_DELAY);
    if (result.case === "OK") return;

    const name = entry.name !== "" ? entry.name : command;
    let failure: string;
    let cause = "";
    switch (result.case) {
        case "Failed to launch": {
            failure = _RUN_FAILURE_MSG.format(name);
            cause = result.message;
            break;
        }
        case "Exited with non-zero": {
            failure = `${_RUN_FAILURE_MSG.format(name)}\n\n${_("It exited with status %d.").format(String(result.exit_status))}`;
            cause = result.stderr;
            break;
        }
        case "Timed out by SIGTERM": {
            failure = `${_RUN_FAILURE_MSG.format(name)}\n\n${_("It exceeded its timeout and was terminated (SIGTERM).")}`;
            break;
        }
        case "Timed out by SIGKILL": {
            failure = `${_RUN_FAILURE_MSG.format(name)}\n\n${_("It exceeded its timeout and was killed (SIGKILL), as it was still running %d seconds after the termination request (SIGTERM).").format(String(_KILL_DELAY))}`;
            cause = result.stderr;
            break;
        }
        case "Unknown exit status": {
            failure = `${_RUN_FAILURE_MSG.format(name)}\n\n${_("Its exit status is unknown.")}`;
            break;
        }
    }
    cause = cause.trim();
    logger.warn(cause !== "" ? `${failure}\n\n${cause}` : failure);
}

/** Runs the commands of the active entries simultaneously, each with its timeout then killed {@link _KILL_DELAY} seconds later if still running, and notifies each failure as a warning naming the entry, or its command if the name is empty. Resolves once all have ended. */
export async function run_commands(
    entries: readonly Command_entry[],
): Promise<void> {
    await Promise.all(entries.filter(entry => entry.active).map(_run_entry));
}
