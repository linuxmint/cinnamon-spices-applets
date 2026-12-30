import * as subprocess from "@platform/subprocess.js";

const _GNU_TIMEOUT_EXIT_STATUS_WHEN_SIGTERM = 124;
const _GNU_TIMEOUT_EXIT_STATUS_WHEN_SIGKILL = 137;
const _MILLISECONDS_PER_SECOND = 1e3;

/** Belongs to the `run_command` function. */
export type Result =
    | { case: "OK" }
    | { case: "Failed to launch"; message: string }
    | { case: "Exited with non-zero"; exit_status: number; stderr: string }
    | { case: "Timed out by SIGTERM" }
    | { case: "Timed out by SIGKILL"; stderr: string }
    | { case: "Unknown exit status" };

/**
 * Launches a command line with a timeout and reports `stderr` on non-zero exit status. The timeout expiration sends a SIGTERM, then a SIGKILL `kill_delay` seconds later if the command is still running.
 * @param timeout - In positive seconds (s), or 0 for infinite.
 * @param kill_delay - In positive seconds (s), or 0 for infinite.
 */
export async function run_command(
    command: string,
    timeout: number,
    kill_delay: number,
): Promise<Result> {
    const wrapped_command = [
        "timeout",
        `--kill-after=${kill_delay}s`,
        `${timeout}s`,
        "sh",
        "-c",
        command,
    ];

    const start_time = Date.now(); // milliseconds (ms)
    let result: Awaited<ReturnType<typeof subprocess.run>>;
    try {
        result = await subprocess.run(wrapped_command);
    } catch (error) {
        const message = (error as { message: string }).message;
        return { case: "Failed to launch", message };
    }
    /** In seconds (s) */ const elapsed_time =
        (Date.now() - start_time) / _MILLISECONDS_PER_SECOND;
    const { exit_status, stdout: _stdout, stderr } = result;

    switch (exit_status) {
        case 0:
            return { case: "OK" };
        case _GNU_TIMEOUT_EXIT_STATUS_WHEN_SIGTERM:
            return { case: "Timed out by SIGTERM" };
        case _GNU_TIMEOUT_EXIT_STATUS_WHEN_SIGKILL:
            return { case: "Timed out by SIGKILL", stderr };
        case 1: // Workaround for SIGKILL not reported
            if (timeout > 0 && elapsed_time >= timeout + kill_delay)
                return { case: "Timed out by SIGKILL", stderr };
            break;
        case null:
            return { case: "Unknown exit status" };
    }
    return { case: "Exited with non-zero", exit_status, stderr };
}
