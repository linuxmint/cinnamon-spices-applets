import { execFile } from "node:child_process";

interface __ensure_interface<
    _ extends typeof import("./subprocess.js") =
        typeof import("./subprocess.node.js"),
> {}

export function run(
    argv: string[],
): Promise<{ exit_status: number | null; stdout: string; stderr: string }> {
    const [cmd, ...args] = argv;
    return new Promise(
        (resolve, reject) =>
            void execFile(cmd, args, (error, stdout, stderr) => {
                const code = error?.code;
                if (code !== undefined && typeof code === "string")
                    return reject(error);
                const exit_status =
                    error === null ? 0 : error.signal ? null : (code ?? null);
                resolve({ exit_status, stdout, stderr });
            }),
    );
}
