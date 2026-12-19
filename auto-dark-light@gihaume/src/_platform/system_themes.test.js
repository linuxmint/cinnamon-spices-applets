/**
 * To be launched manually with `cjs -m <this file path>`.
 *
 * The console log must write the current system themes settings, and each GVariant type must match the system schema.
 */

import Gio from "gi://Gio";

import { assert_equal } from "./_testing_framework.js";
import { create_system_themes } from "./system_themes.js";

const themes = create_system_themes();
const schemas = Gio.SettingsSchemaSource.get_default();

for (const key of themes.keys) {
    console.log(`${key}: ${JSON.stringify(themes.get(key))}`);

    const [schema_id, gsettings_key, variant_type] =
        themes["_keys_mapping"][key];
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
