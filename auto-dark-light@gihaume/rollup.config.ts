import { readFileSync } from "node:fs";

import { defineConfig, type RollupOptions } from "rollup";
import { dts as plugin_dts } from "rollup-plugin-dts";

import mobx_package_json from "mobx/package.json" with { type: "json" };
import suncalc_package_json from "./node_modules/suncalc/package.json" with { type: "json" };

const CODE_OUT_PATH = "./files/auto-dark-light@gihaume/5.8/_vendor";
const TYPES_OUT_PATH = "./src/_vendor";

function make_banner(package_json: { name: string; version: string }): string {
    return `// ${package_json.name} v${package_json.version}, automatically derived from NPM package by Rollup\n`;
}

/** Required by the license itself in every copy of the code */
function make_license_comment(package_json: { name: string }): string {
    const license = readFileSync(
        `./node_modules/${package_json.name}/LICENSE`,
        "utf8",
    ).trimEnd();
    return `/*\n${license}\n*/\n`;
}

export default defineConfig([
    {
        input: "./node_modules/mobx/dist/mobx.esm.development.js",
        treeshake: false,
        output: {
            file: `${CODE_OUT_PATH}/${mobx_package_json.name}.js`,
            format: "es",
            banner: `// @ts-nocheck\n${make_banner(mobx_package_json)}${make_license_comment(mobx_package_json)}`,
            outro: "configure({ isolateGlobalState: true });", // Cinnamon shares one `globalThis` across everything
        },
    },
    {
        input: "./node_modules/mobx/dist/mobx.d.ts",
        plugins: [plugin_dts({ respectExternal: true })],
        output: {
            file: `${TYPES_OUT_PATH}/${mobx_package_json.name}.d.ts`,
            format: "es",
            banner: `${make_banner(mobx_package_json)}${make_license_comment(mobx_package_json)}`,
        },
    },
    {
        input: "suncalc_entry.js",
        plugins: [
            {
                name: "suncalc_entry",
                resolveId(source) {
                    if (source === "suncalc_entry.js") return source;
                },
                load(id) {
                    if (id === "suncalc_entry.js")
                        return "export { getTimes } from './node_modules/suncalc/index.js';";
                },
            },
        ],
        output: {
            file: `${CODE_OUT_PATH}/${suncalc_package_json.name}.js`,
            format: "es",
            banner: `// @ts-nocheck\n${make_banner(suncalc_package_json)}${make_license_comment(suncalc_package_json)}`,
        },
    },
    {
        input: "suncalc_entry.d.ts",
        plugins: [
            {
                name: "suncalc_entry",
                resolveId(source) {
                    if (source === "suncalc_entry.d.ts") return source;
                },
                load(id) {
                    if (id === "suncalc_entry.d.ts")
                        return "export { getTimes, type SunTimeName } from './node_modules/suncalc/index.d.ts';";
                },
            },
            plugin_dts({ respectExternal: true }),
        ],
        output: {
            file: `${TYPES_OUT_PATH}/${suncalc_package_json.name}.d.ts`,
            format: "es",
            banner: `${make_banner(suncalc_package_json)}${make_license_comment(suncalc_package_json)}`,
        },
    },
] satisfies RollupOptions[]);
