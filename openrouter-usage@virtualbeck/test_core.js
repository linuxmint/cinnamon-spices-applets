// Run from this directory with: TZ=UTC cjs test_core.js
const GLib = imports.gi.GLib;

imports.searchPath.unshift(GLib.get_current_dir() + "/files/openrouter-usage@virtualbeck");
const Core = imports.core;

let passed = 0;
let failed = 0;

function check(name, actual, expected) {
    const a = JSON.stringify(actual);
    const e = JSON.stringify(expected);
    if (a === e) {
        passed++;
        print("PASS " + name);
    } else {
        failed++;
        print("FAIL " + name + "\n  expected: " + e + "\n  actual:   " + a);
    }
}

function throws(name, fn, pattern) {
    try {
        fn();
        failed++;
        print("FAIL " + name + " (expected error)");
    } catch (e) {
        if (pattern.test(e.message)) {
            passed++;
            print("PASS " + name);
        } else {
            failed++;
            print("FAIL " + name + "\n  error: " + e.message);
        }
    }
}

check("parseKeyText trims whitespace", Core.parseKeyText("  sk-or-v1-abc\n"), "sk-or-v1-abc");
throws("parseKeyText rejects empty", () => Core.parseKeyText("  \n"), /empty/);
throws("parseKeyText rejects multiple lines", () => Core.parseKeyText("sk-or-v1-a\nsk-or-v1-b"), /single key/);
throws("parseKeyText rejects non-string", () => Core.parseKeyText(null), /No API key/);

check("mode 0600 is private", Core.isKeyFilePermissive(0o100600), false);
check("mode 0644 is permissive", Core.isKeyFilePermissive(0o100644), true);
check("mode 0600 & 0o077 == 0", (0o600 & 0o077) === 0, true);

check("redact hides the key", Core.redact("bad key sk-or-v1-secret here", "sk-or-v1-secret"), "bad key [redacted] here");
check("redact keeps text without key", Core.redact("HTTP 401"), "HTTP 401");

check("formatUsd 2 decimals", Core.formatUsd(0.1262, 2), "$0.13");
check("formatUsd zero", Core.formatUsd(0, 2), "$0.00");
check("formatUsd tiny positive", Core.formatUsd(0.001, 2), "<$0.01");
check("formatUsd tiny negative", Core.formatUsd(-0.001, 2), "-$0.01");
check("formatUsd negative", Core.formatUsd(-1.5, 2), "-$1.50");
check("formatUsd large groups", Core.formatUsd(1234567.891, 2), "$1,234,567.89");
check("formatUsd 4 decimals", Core.formatUsd(0.1262, 4), "$0.1262");
check("formatUsd null", Core.formatUsd(null, 2), Core.UNKNOWN);
check("formatUsd NaN", Core.formatUsd(NaN, 2), Core.UNKNOWN);
check("formatUsd clamps decimals", Core.formatUsd(1.5, 99), "$1.500000");
check("formatNumber 0 decimals", Core.formatNumber(1234, 0), "1,234");

const keyJson = {
    data: {
        label: "sk-or-v1-abc...xyz",
        limit: 200,
        limit_remaining: 150,
        limit_reset: null,
        usage: 50,
        usage_daily: 0.1262,
        usage_weekly: 5,
        usage_monthly: 20,
        effective_budget: {
            scope: "api_key",
            limit_usd: 10,
            spend_usd: 0.1262,
            remaining_usd: 9.8738,
            reset_interval: "daily",
            resets_at: "2026-12-24T00:00:00.000Z",
            include_byok: false,
        },
    },
};
const creditsJson = { data: { total_credits: 40, total_usage: 10 } };

const keyInfo = Core.parseKeyResponse(keyJson);
check("parseKeyResponse today", keyInfo.today, 0.1262);
check("parseKeyResponse limitRemaining", keyInfo.limitRemaining, 150);
check("parseKeyResponse budget", keyInfo.effectiveBudget.remaining, 9.8738);
check("parseKeyResponse budget interval", keyInfo.effectiveBudget.resetInterval, "daily");
check("parseKeyResponse no label exposed", Object.keys(keyInfo).indexOf("label"), -1);

const creditsInfo = Core.parseCreditsResponse(creditsJson);
check("parseCreditsResponse remaining", Math.round(creditsInfo.remaining * 1e6) / 1e6, 30);

throws("parseKeyResponse error object", () => Core.parseKeyResponse({ error: { message: "Only management keys", code: 403 } }), /Only management keys/);
throws("parseKeyResponse bad shape", () => Core.parseKeyResponse({}), /Unexpected response/);
throws("parseCreditsResponse bad shape", () => Core.parseCreditsResponse(null), /Invalid response/);
check("apiErrorMessage from status", Core.apiErrorMessage(null, 429), "HTTP 429");
check("apiErrorMessage from string error", Core.apiErrorMessage({ error: "nope" }, 400), "nope");
check("parseCreditsResponse missing fields", Core.parseCreditsResponse({ data: { total_credits: 5 } }).remaining, null);
check("parseKeyResponse null limit", Core.parseKeyResponse({ data: { limit: null, limit_remaining: null, usage_daily: 1 } }).limit, null);

const summary = Core.buildSummary(keyInfo, creditsInfo);
check("summary today", summary.today, 0.1262);
check("summary remaining", Math.round(summary.remaining * 1e6) / 1e6, 30);
check("summary has updatedAt", typeof summary.updatedAt, "number");

check("formatLabel default", Core.formatLabel(summary, { decimals: 2 }), "OpenRouter: $0.13 · $30.00");
check("formatLabel today only", Core.formatLabel(summary, { decimals: 2, labelFormat: "today" }), "OpenRouter: $0.13 today");
check("formatLabel remaining only", Core.formatLabel(summary, { decimals: 2, labelFormat: "remaining" }), "OpenRouter: $30.00 left");
check("formatLabel loading", Core.formatLabel(null, {}), "OpenRouter: …");
check("formatLabel missing remaining", Core.formatLabel(Core.buildSummary(keyInfo, null), { decimals: 2 }), "OpenRouter: $0.13 · –");

const tip = Core.buildTooltip(summary, { decimals: 2, formatTime: () => "10:30" });
check("tooltip has today", tip.indexOf("Spent today (UTC day): $0.13") !== -1, true);
check("tooltip has remaining", tip.indexOf("Remaining credits: $30.00") !== -1, true);
check("tooltip has total credits", tip.indexOf("Total credits: $40.00") !== -1, true);
check("tooltip has key limit", tip.indexOf("Key limit remaining: $150.00 of $200.00") !== -1, true);
check("tooltip has budget reset", tip.indexOf("resets") !== -1 || tip.indexOf("Daily budget remaining: $9.87 of $10.00") !== -1, true);
check("tooltip never contains key label", tip.indexOf("sk-or") !== -1, false);
check("tooltip error", Core.buildTooltip(null, { error: "HTTP 401" }).indexOf("Error: HTTP 401") !== -1, true);
check("tooltip failure keeps data", Core.buildTooltip(summary, { error: "HTTP 500" }).indexOf("Last refresh failed: HTTP 500") !== -1, true);
check("tooltip warning", Core.buildTooltip(summary, { warning: "chmod 600" }).indexOf("Warning: chmod 600") !== -1, true);

print("\n" + passed + " passed, " + failed + " failed");
if (failed > 0) {
    imports.system.exit(1);
}
