export let passed = 0;
export let failed = 0;

/**
 * @template T
 * @param {T} actual
 * @param {T} expected
 * @param {string} label
 */
export function assert_equal(actual, expected, label) {
    const a = JSON.stringify(actual);
    const e = JSON.stringify(expected);
    if (a === e) {
        passed++;
        console.log(`✅ ${label}`);
    } else {
        failed++;
        console.log(`❌ ${label}`);
        console.log(`   expected: ${e}`);
        console.log(`   actual:   ${a}`);
    }
}
