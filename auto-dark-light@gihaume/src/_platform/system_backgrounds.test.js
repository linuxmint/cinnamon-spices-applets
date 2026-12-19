/**
 * To be launched manually with `cjs -m <this file path>`.
 *
 * The console log must write the current system backgrounds settings, and each GVariant type must match the system schema.
 */

import Gio from "gi://Gio";

import { assert_equal } from "./_testing_framework.js";
import { create_system_backgrounds } from "./system_backgrounds.js";

const backgrounds = create_system_backgrounds();
const schemas = Gio.SettingsSchemaSource.get_default();

for (const key of backgrounds.keys) {
    console.log(`${key}: ${JSON.stringify(backgrounds.get(key))}`);

    const [schema_id, gsettings_key, variant_type] =
        backgrounds["_keys_mapping"][key];
    assert_equal(
        schemas
            ?.lookup(schema_id, true)
            ?.get_key(gsettings_key)
            .get_value_type()
            .dup_string(),
        variant_type,
        `${key}: GVariant type`,
    );
}
