/**
 * To be launched manually with `cjs -m <this file path>`.
 *
 * The content of this file must be printed to the console.
 */

import { read_text_file } from "./_file_reading.js";

const THIS_FILE_DIR_URI = `${import.meta.url}/..`;

const file_contents = await read_text_file(
    `${THIS_FILE_DIR_URI}/_file_reading.js`,
);
console.log(`\n${file_contents}`);
