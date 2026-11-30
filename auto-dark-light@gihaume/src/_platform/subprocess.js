import Gio from "gi://Gio";

/**
 * @param {string[]} argv
 * @returns {Promise<{exit_status: number | null, stdout: string, stderr: string}>} `exit_status` is `null` if the process has not exited normally, for example if it was killed by a signal.
 * @throws {GLib.Error} If the process fails to launch or communicate.
 */
export async function run(argv) {
    const process = Gio.Subprocess.new(
        argv,
        Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_PIPE,
    );
    return new Promise(
        (resolve, reject) =>
            void process.communicate_utf8_async(null, null, (_, result) => {
                const exit_status = process.get_if_exited()
                    ? process.get_exit_status()
                    : null;
                try {
                    const [_success, stdout, stderr] =
                        process.communicate_utf8_finish(result);
                    resolve({ exit_status, stdout, stderr });
                } catch (error) {
                    reject(error);
                }
            }),
    );
}
