import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { nodeResolve as plugin_node_resolve } from "@rollup/plugin-node-resolve";
import { defineConfig } from "rollup";

import package_json from "./package.json" with { type: "json" };

/** The only MobX build patched, and free of `process.env` */
const MOBX_PATH = resolve("node_modules/mobx/dist/mobx.esm.development.js");

function read_license(package_name: string): string {
    return readFileSync(
        `./node_modules/${package_name}/LICENSE`,
        "utf8",
    ).trimEnd();
}

export default defineConfig({
    input: "./build/_applet/applet_launching.js",
    external: [/^gi:\/\//],
    plugins: [
        {
            name: "mobx",
            resolveId(source) {
                if (source === "mobx") return MOBX_PATH;
            },
            transform(code, id) {
                if (id === MOBX_PATH)
                    // Cinnamon shares one `globalThis` across everything
                    return `${code}\nconfigure({ isolateGlobalState: true });\n`;
            },
        },
        plugin_node_resolve(),
    ],
    output: {
        file: "./files/auto-dark-light@gihaume/_applet.js",
        format: "es",
        // Required by the licenses themselves in every copy of the code
        banner: Object.keys(package_json.dependencies)
            .map(name => `/*\n${name}\n\n${read_license(name)}\n*/\n`)
            .join(""),
    },
});
