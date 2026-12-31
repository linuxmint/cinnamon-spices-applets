var UNKNOWN = "–";

function toFiniteNumber(value) {
    if (typeof value === "number" && isFinite(value)) return value;
    if (typeof value === "string" && value.trim() !== "") {
        var n = Number(value);
        if (isFinite(n)) return n;
    }
    return null;
}

function clamp(value, min, max) {
    if (typeof value !== "number" || !isFinite(value)) return min;
    return Math.max(min, Math.min(max, Math.round(value)));
}

function redact(text, secret) {
    var out = String(text === null || text === undefined ? "" : text);
    if (typeof secret === "string" && secret.length > 0) {
        out = out.split(secret).join("[redacted]");
    }
    return out;
}

function parseKeyText(text) {
    if (typeof text !== "string") {
        throw new Error("No API key found");
    }
    var key = text.trim();
    if (key === "") {
        throw new Error("The API key file is empty");
    }
    if (/\s/.test(key)) {
        throw new Error("The API key file should contain a single key");
    }
    return key;
}

function isKeyFilePermissive(mode) {
    if (typeof mode !== "number" || !isFinite(mode)) return false;
    return (mode & 0o077) !== 0;
}

function apiErrorMessage(json, status) {
    if (json && typeof json === "object" && json.error !== undefined && json.error !== null) {
        if (typeof json.error === "string" && json.error !== "") return json.error;
        if (typeof json.error.message === "string" && json.error.message !== "") return json.error.message;
    }
    if (typeof status === "number" && status > 0) {
        return "HTTP " + status;
    }
    return "Unknown API error";
}

function parseBudget(budget) {
    if (!budget || typeof budget !== "object") return null;
    var limit = toFiniteNumber(budget.limit_usd);
    var spend = toFiniteNumber(budget.spend_usd);
    var remaining = toFiniteNumber(budget.remaining_usd);
    if (limit === null && remaining === null) return null;
    return {
        scope: typeof budget.scope === "string" ? budget.scope : null,
        limit: limit,
        spend: spend,
        remaining: remaining,
        resetInterval: typeof budget.reset_interval === "string" ? budget.reset_interval : null,
        resetsAt: typeof budget.resets_at === "string" ? budget.resets_at : null,
    };
}

function parseKeyResponse(json) {
    if (!json || typeof json !== "object") {
        throw new Error("Invalid response from OpenRouter");
    }
    if (json.error) {
        throw new Error(apiErrorMessage(json, 0));
    }
    var data = json.data;
    if (!data || typeof data !== "object") {
        throw new Error("Unexpected response from OpenRouter (/key)");
    }
    return {
        today: toFiniteNumber(data.usage_daily),
        usage: toFiniteNumber(data.usage),
        usageWeekly: toFiniteNumber(data.usage_weekly),
        usageMonthly: toFiniteNumber(data.usage_monthly),
        limit: toFiniteNumber(data.limit),
        limitRemaining: toFiniteNumber(data.limit_remaining),
        limitReset: typeof data.limit_reset === "string" ? data.limit_reset : null,
        effectiveBudget: parseBudget(data.effective_budget),
    };
}

function parseCreditsResponse(json) {
    if (!json || typeof json !== "object") {
        throw new Error("Invalid response from OpenRouter");
    }
    if (json.error) {
        throw new Error(apiErrorMessage(json, 0));
    }
    var data = json.data;
    if (!data || typeof data !== "object") {
        throw new Error("Unexpected response from OpenRouter (/credits)");
    }
    var totalCredits = toFiniteNumber(data.total_credits);
    var totalUsage = toFiniteNumber(data.total_usage);
    return {
        totalCredits: totalCredits,
        totalUsage: totalUsage,
        remaining: (totalCredits !== null && totalUsage !== null) ? totalCredits - totalUsage : null,
    };
}

function buildSummary(keyInfo, creditsInfo) {
    var summary = {
        today: null,
        remaining: null,
        totalCredits: null,
        totalUsage: null,
        usage: null,
        usageWeekly: null,
        usageMonthly: null,
        limit: null,
        limitRemaining: null,
        limitReset: null,
        effectiveBudget: null,
        updatedAt: null,
    };
    if (keyInfo) {
        summary.today = keyInfo.today;
        summary.usage = keyInfo.usage;
        summary.usageWeekly = keyInfo.usageWeekly;
        summary.usageMonthly = keyInfo.usageMonthly;
        summary.limit = keyInfo.limit;
        summary.limitRemaining = keyInfo.limitRemaining;
        summary.limitReset = keyInfo.limitReset;
        summary.effectiveBudget = keyInfo.effectiveBudget;
    }
    if (creditsInfo) {
        summary.remaining = creditsInfo.remaining;
        summary.totalCredits = creditsInfo.totalCredits;
        summary.totalUsage = creditsInfo.totalUsage;
    }
    summary.updatedAt = Date.now();
    return summary;
}

function formatNumber(value, decimals) {
    var d = clamp(decimals, 0, 6);
    var negative = value < 0;
    var abs = Math.abs(value);
    var fixed = abs.toFixed(d);
    var parts = fixed.split(".");
    var whole = parts[0].replace(/\B(?=(\d{3})+(?!\d))/g, ",");
    var text = whole + (parts[1] !== undefined ? "." + parts[1] : "");
    return (negative ? "-" : "") + text;
}

function formatUsd(amount, decimals) {
    if (amount === null || amount === undefined || !isFinite(amount)) {
        return UNKNOWN;
    }
    var d = clamp(decimals, 0, 6);
    if (amount > 0 && Number(Math.abs(amount).toFixed(d)) === 0) {
        return "<$" + Math.pow(10, -d).toFixed(d);
    }
    if (amount < 0 && Number(Math.abs(amount).toFixed(d)) === 0) {
        return "-$" + Math.pow(10, -d).toFixed(d);
    }
    var sign = amount < 0 ? "-" : "";
    return sign + "$" + formatNumber(Math.abs(amount), d);
}

function formatLabel(summary, options) {
    var opts = options || {};
    var decimals = opts.decimals === undefined ? 2 : opts.decimals;
    var format = opts.labelFormat || "today, remaining";
    if (!summary) {
        return "OpenRouter: …";
    }
    if (format === "today") {
        return "OpenRouter: " + formatUsd(summary.today, decimals) + " today";
    }
    if (format === "remaining") {
        return "OpenRouter: " + formatUsd(summary.remaining, decimals) + " left";
    }
    return "OpenRouter: " + formatUsd(summary.today, decimals) + " · " + formatUsd(summary.remaining, decimals);
}

function formatLocalTime(timestamp, formatter) {
    if (!timestamp) return "";
    if (typeof formatter === "function") {
        var out = formatter(timestamp);
        if (typeof out === "string") return out;
    }
    var date = new Date(timestamp);
    var hh = String(date.getHours()).padStart(2, "0");
    var mm = String(date.getMinutes()).padStart(2, "0");
    return hh + ":" + mm;
}

function resetText(resetsAtIso, formatter) {
    if (!resetsAtIso) return "";
    var ms = Date.parse(resetsAtIso);
    if (!isFinite(ms)) return "";
    var time = formatLocalTime(ms, formatter);
    if (!time) return "";
    var date = new Date(ms);
    var day = String(date.getMonth() + 1).padStart(2, "0") + "-" + String(date.getDate()).padStart(2, "0");
    return " (resets " + day + " " + time + " local)";
}

function buildTooltip(summary, options) {
    var opts = options || {};
    var decimals = opts.decimals === undefined ? 2 : opts.decimals;
    var lines = [];
    if (!summary) {
        lines.push("OpenRouter");
        if (opts.error) lines.push("Error: " + opts.error);
        else lines.push("Loading…");
        return lines.join("\n");
    }
    lines.push("OpenRouter");
    lines.push("Spent today (UTC day): " + formatUsd(summary.today, decimals));
    lines.push("Remaining credits: " + formatUsd(summary.remaining, decimals));
    if (summary.totalCredits !== null) {
        lines.push("Total credits: " + formatUsd(summary.totalCredits, decimals) +
                   " · All-time used: " + formatUsd(summary.totalUsage, decimals));
    }
    if (summary.limitRemaining !== null) {
        lines.push("Key limit remaining: " + formatUsd(summary.limitRemaining, decimals) +
                   (summary.limit !== null ? " of " + formatUsd(summary.limit, decimals) : ""));
    }
    if (summary.usageMonthly !== null) {
        lines.push("This month: " + formatUsd(summary.usageMonthly, decimals));
    }
    if (summary.effectiveBudget && summary.effectiveBudget.remaining !== null) {
        var budget = summary.effectiveBudget;
        var name = budget.resetInterval ? (budget.resetInterval + " budget") : "budget";
        lines.push(name.charAt(0).toUpperCase() + name.slice(1) + " remaining: " +
                   formatUsd(budget.remaining, decimals) +
                   (budget.limit !== null ? " of " + formatUsd(budget.limit, decimals) : "") +
                   resetText(budget.resetsAt, opts.formatTime));
    }
    if (summary.updatedAt) {
        var when = formatLocalTime(summary.updatedAt, opts.formatTime);
        if (when) lines.push("Updated: " + when);
    }
    if (opts.error) {
        lines.push("Last refresh failed: " + opts.error);
    }
    if (opts.warning) {
        lines.push("Warning: " + opts.warning);
    }
    return lines.join("\n");
}
