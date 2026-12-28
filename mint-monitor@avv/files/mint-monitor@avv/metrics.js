'use strict';

function parseCpu(text) {
    const cpus = new Map();
    for (const match of text.matchAll(/^(cpu\d*)\s+([^\n]+)/gm)) {
        const times = match[2].trim().split(/\s+/).slice(0, 8).map(Number);
        if (times.length >= 4 && times.every(Number.isFinite)) {
            cpus.set(match[1], {
                total: times.reduce((sum, time) => sum + time, 0),
                idle: times[3] + (times[4] ?? 0),
            });
        }
    }
    return cpus;
}

function cpuLoad(previous, current) {
    if (!previous || !current)
        return null;
    const total = current.total - previous.total;
    const idle = current.idle - previous.idle;
    if (total <= 0 || idle < -total || idle > total)
        return null;
    // Linux may revise iowait backwards between samples.
    return 100 * (1 - Math.max(0, idle) / total);
}

function cpuCoreLoads(previous, current) {
    const loads = new Map();
    for (const [name, counters] of current ?? []) {
        if (name !== 'cpu')
            loads.set(Number(name.slice(3)), cpuLoad(previous?.get(name), counters));
    }
    return loads;
}

function parseMemory(text) {
    const fields = Object.fromEntries([...text.matchAll(/^(\w+):\s+(\d+) kB$/gm)]
        .map(([, key, value]) => [key, Number(value) * 1024]));
    const total = fields.MemTotal;
    if (!total || fields.MemAvailable === undefined)
        return null;
    const available = Math.min(total, fields.MemAvailable);
    return {
        total,
        available,
        used: total - available,
        swapTotal: fields.SwapTotal ?? 0,
        swapUsed: Math.max(0, (fields.SwapTotal ?? 0) - (fields.SwapFree ?? 0)),
    };
}

function parseNetwork(text) {
    const interfaces = new Map();
    for (const [, name, counters] of text.matchAll(/^\s*([^:\s]+):[ \t]+([^\n]+)/gm)) {
        const fields = counters.trim().split(/\s+/).map(Number);
        if (Number.isFinite(fields[0]) && Number.isFinite(fields[8]))
            interfaces.set(name, [fields[0], fields[8]]);
    }
    return interfaces;
}

function parseDisks(text) {
    const disks = new Map();
    for (const line of text.trim().split('\n')) {
        const fields = line.trim().split(/\s+/);
        // Linux reports sectors of 512 bytes, regardless of the device block size.
        if (fields.length >= 14 && Number.isFinite(+fields[5]) && Number.isFinite(+fields[9]))
            disks.set(fields[2], [Number(fields[5]) * 512, Number(fields[9]) * 512]);
    }
    return disks;
}

async function selectDevices(devices, requested, cache, probe) {
    const selected = new Map();
    if (requested.size) {
        for (const name of requested) {
            if (devices.has(name))
                selected.set(name, devices.get(name));
        }
        return selected;
    }

    for (const name of cache.keys()) {
        if (!devices.has(name))
            cache.delete(name);
    }
    const missing = [...devices.keys()].filter(name => !cache.has(name));
    if (missing.length) {
        await Promise.all(missing.map(async name => {
            cache.set(name, await probe(name));
        }));
    }
    for (const [name, counters] of devices) {
        if (cache.get(name))
            selected.set(name, counters);
    }
    return selected;
}

function rates(previous, current, seconds) {
    if (!previous || !previous.size || previous.size !== current.size || !(seconds > 0))
        return null;
    const totals = [0, 0];
    for (const [name, counters] of current) {
        const before = previous.get(name);
        if (!before || counters.some((counter, index) => counter < before[index]))
            return null;
        totals[0] += (counters[0] - before[0]) / seconds;
        totals[1] += (counters[1] - before[1]) / seconds;
    }
    return totals;
}

function plotMaximum(samples, fixedMaximum, channels) {
    if (fixedMaximum)
        return fixedMaximum;
    let peak = 0;
    for (const { value } of samples) {
        if (channels) {
            for (const channel of channels)
                peak = Math.max(peak, value?.[channel] ?? 0);
        } else {
            peak = Math.max(peak, value ?? 0);
        }
    }
    if (!peak)
        return 1024;
    const magnitude = 10 ** Math.floor(Math.log10(peak));
    return magnitude * [1, 2, 5, 10].find(step => step * magnitude >= peak);
}

function activityColor(value, redAt, temperature = false) {
    if (!Number.isFinite(value) || !Number.isFinite(redAt) || redAt <= 0)
        return null;

    const greenAt = temperature ? redAt - 35 : redAt * 0.55;
    const yellowAt = temperature ? redAt - 20 : redAt * 0.8;
    const green = [101, 227, 178];
    const yellow = [244, 214, 106];
    const red = [255, 119, 110];
    if (value <= greenAt)
        return green;
    if (value >= redAt)
        return red;

    const lower = value < yellowAt;
    const [start, end] = lower ? [green, yellow] : [yellow, red];
    const progress = lower ? (value - greenAt) / (yellowAt - greenAt)
        : (value - yellowAt) / (redAt - yellowAt);
    return start.map((component, index) => Math.round(component + (end[index] - component) * progress));
}

function previewAlertState(previous, value, threshold, now) {
    if (!Number.isFinite(threshold) || threshold <= 0)
        return null;
    if (!Number.isFinite(value))
        return previous?.shown ? { ...previous, recoverySince: null } : null;
    if (value > threshold) {
        if (!previous)
            return { since: now, shown: false, recoverySince: null };
        return previous.recoverySince === null ? previous : { ...previous, recoverySince: null };
    }
    if (!previous?.shown)
        return null;

    const recoverySince = previous.recoverySince ?? now;
    return now - recoverySince >= 5 ? null : { ...previous, recoverySince };
}
