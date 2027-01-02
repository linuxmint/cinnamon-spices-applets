// Turns the SMART data that UDisks2 reports into a verdict. No UI and no I/O here.

const Gettext = imports.gettext;
const GLib = imports.gi.GLib;

var UUID = "diskhealth@manager24.live";

Gettext.bindtextdomain(UUID, GLib.get_home_dir() + "/.local/share/locale");

function _(text) {
    return Gettext.dgettext(UUID, text);
}

function ngettext(singular, plural, n) {
    return Gettext.dngettext(UUID, singular, plural, n);
}

// Units of the "pretty" value of an ATA attribute, as defined by libatasmart
var Unit = { UNKNOWN: 0, NONE: 1, MSECONDS: 2, SECTORS: 3, MKELVIN: 4, SMALL_PERCENT: 5, PERCENT: 6, MB: 7 };

// Once a drive was too hot, it has to cool down by this many degrees before the warning ends
var TEMP_HYSTERESIS = 3;
// Everything else is not a temperature, but a drive without a sensor. libatasmart has the same limits.
const TEMP_MIN = -15;
const TEMP_MAX = 100;
const MAX_HOURS = 30 * 8766;

// The format of numbers belongs to the region, which can differ from the language: "de_DE.UTF-8" is "de-DE"
function numberLocale() {
    const region = GLib.getenv("LC_ALL") || GLib.getenv("LC_NUMERIC") || GLib.getenv("LANG") || "";
    const tag = region.replace(/[.@].*$/, "").replace("_", "-");
    try {
        return Intl.NumberFormat.supportedLocalesOf(tag)[0];
    } catch (e) {
        // "C" is not a language
        return undefined;
    }
}

// Creating a formatter takes much longer than using it
const numberFormats = {};
const pluralRules = new Intl.PluralRules();

function num(value, digits = 0) {
    if (!numberFormats[digits])
        numberFormats[digits] = new Intl.NumberFormat(numberLocale(), { maximumFractionDigits: digits });
    return numberFormats[digits].format(value);
}

// ngettext() only knows whole numbers. "0.8 years" is plural in English, but "0,8 an" is singular in French.
function pluralNumber(value) {
    if (Number.isInteger(value))
        return value;
    return pluralRules.select(value) === "one" ? 1 : 2;
}

// Everything is calculated in °C. This only changes what the user sees.
var display = { fahrenheit: false };

// Regions that use Fahrenheit: USA, its associated states, and some countries in the Caribbean and Africa
function regionUsesFahrenheit() {
    const region = GLib.getenv("LC_ALL") || GLib.getenv("LC_MEASUREMENT") || GLib.getenv("LANG") || "";
    return /_(US|PR|GU|VI|AS|MP|FM|MH|PW|BS|BZ|KY|LR)\b/.test(region);
}

function toFahrenheit(celsius) {
    return celsius * 9 / 5 + 32;
}

function toCelsius(fahrenheit) {
    return (fahrenheit - 32) * 5 / 9;
}

function temperatureText(celsius) {
    return display.fahrenheit ? _("%s °F").format(num(toFahrenheit(celsius))) : _("%s °C").format(num(celsius));
}

function hoursText(hours) {
    // From a tenth of a year on, years say more than days
    if (hours >= 877) {
        const years = Math.round(hours / 876.6) / 10;
        return ngettext("%s hours (about %s year)", "%s hours (about %s years)", pluralNumber(years)).format(num(hours), num(years, 1));
    }
    if (hours >= 48) {
        const days = Math.round(hours / 24);
        return ngettext("%s hours (about %s day)", "%s hours (about %s days)", days).format(num(hours), num(days));
    }
    return ngettext("%d hour", "%d hours", Math.floor(hours)).format(Math.floor(hours));
}

/**
 * What a self-test status means.
 * Returns { level, text }, where level is "running", "good", "aborted" or "bad".
 */
function testResult(status) {
    switch (status) {
        case "inprogress":
            return { level: "running", text: _("Running") };
        case "success":
            return { level: "good", text: _("No errors") };
        case "error_electrical":
            return { level: "bad", text: _("Failed: electrical error") };
        case "error_servo":
            return { level: "bad", text: _("Failed: mechanical error") };
        case "error_read":
            return { level: "bad", text: _("Failed: read error") };
        case "error_handling":
            return { level: "bad", text: _("Failed: handling damage suspected") };
        case "error_unknown":
        case "unknown_seg_fail":
        case "known_seg_fail":
            return { level: "bad", text: _("Failed") };
        case "fatal":
        case "fatal_error":
            return { level: "aborted", text: _("Could not be completed") };
        default:
            return { level: "aborted", text: _("Stopped before the end") };
    }
}

// The progress of a self-test
//
// Most drives only report steps of 10 %, and many already say "10 %" when they start. So what counts is
// when a step was reached. A test is { started, first, latest }, and the steps are { percent, time }.

// A step that is seen this early, as a part of the whole duration, is where the drive starts counting
var TEST_START_PART = 0.03;

// Only tests of this applet have a type. When the others were started is not known.
function isStart(test, time, duration) {
    return Boolean(test.type) && time - test.started <= duration * TEST_START_PART;
}

// Remembers when the drive has reached @percent
function followPercent(test, percent, time, duration) {
    // Versions before 1.6.2 did not store this
    if (test.first && test.fromStart === undefined)
        test.fromStart = isStart(test, test.first.time, duration);
    if (test.latest && test.latest.percent === percent)
        return;
    const isFirst = !test.first;
    test.latest = { percent, time };
    // If the start was missed, the time of the first step is unknown, but that of the next one is exact
    if (isFirst || isStart(test, time, duration) || (!test.fromStart && !test.fromStep)) {
        test.first = test.latest;
        test.fromStart = isStart(test, time, duration);
        test.fromStep = !isFirst && !test.fromStart;
    }
}

// How much is certainly done, if the drive started counting at more than 0 %
function testPercent(test, percent) {
    return percent !== null && test.first && test.fromStart ? Math.max(0, percent - test.first.percent) : percent;
}

function hasSpeed(test) {
    return Boolean(test.first && test.latest) && test.latest.percent > test.first.percent && Boolean(test.fromStart || test.fromStep);
}

/**
 * secondsLeft:
 * @options: { slowsDown, lastDuration }. Hard disks read from the outside to the inside, where they are
 *           only about half as fast. lastDuration is how long the same test took before, if that is known.
 *
 * Returns null if the test should already be over, because then nobody knows how long it still takes.
 */
function secondsLeft(test, time, { slowsDown, lastDuration }) {
    // The part of the time that is over when the part @x of the drive is read
    const timePart = x => slowsDown ? 2 * (1 - Math.sqrt(1 - 0.75 * x)) : x;
    const offset = test.fromStart ? test.first.percent : 0;
    const position = percent => Math.min(1, (percent - offset) / 100);
    const { first, latest } = test;

    const start = timePart(position(first.percent));
    const done = timePart(position(latest.percent)) - start;
    let duration = (latest.time - first.time) / done;
    if (lastDuration)
        duration = duration * done + lastDuration * (1 - done);
    // As long as the next step is not reached, the test cannot be faster than this
    const step = latest.percent % 10 === 0 && first.percent % 10 === 0 ? 10 : 1;
    const next = timePart(position(latest.percent + step)) - start;
    duration = Math.max(duration, (time - first.time) / next);

    const left = Math.round(first.time + duration * (1 - start) - time);
    return left >= 60 ? left : null;
}

function nvmeWarningText(warning) {
    switch (warning) {
        case "spare":
            return _("The reserve memory of the SSD is used up.");
        case "degraded":
            return _("The SSD reports that it is no longer reliable.");
        case "readonly":
            return _("The SSD has switched itself to read-only.");
        case "volatile_mem":
            return _("The backup of the SSD's cache memory has failed.");
        case "pmr_readonly":
            return _("The persistent memory region of the SSD is unreliable.");
        default:
            return _("The SSD reports a critical warning: %s").format(warning);
    }
}

const ATTRIBUTE_NAMES = {
    "raw-read-error-rate": _("Read error rate"),
    "throughput-performance": _("Throughput"),
    "spin-up-time": _("Spin-up time"),
    "start-stop-count": _("Start/stop count"),
    "reallocated-sector-count": _("Reallocated sectors"),
    "seek-error-rate": _("Seek error rate"),
    "seek-time-performance": _("Seek performance"),
    "power-on-hours": _("Power-on time"),
    "spin-retry-count": _("Spin-up retries"),
    "calibration-retry-count": _("Calibration retries"),
    "power-cycle-count": _("Power-on count"),
    "program-fail-count": _("Write failures (flash)"),
    "erase-fail-count": _("Erase failures (flash)"),
    "unused-reserved-blocks": _("Unused reserve blocks"),
    "erase-count-average": _("Average erase count"),
    "power-loss-count": _("Unexpected power losses"),
    "sata-downshift-count": _("SATA speed reductions"),
    "write-error-rate": _("Write error rate"),
    "raid-recovery-count": _("Errors repaired by parity"),
    "host-program-page-count": _("Pages written by the computer"),
    "ftl-program-page-count": _("Pages written by the SSD itself"),
    "program-fail-count-total": _("Write failures (flash)"),
    "erase-fail-count-total": _("Erase failures (flash)"),
    "wear-leveling-count": _("Flash wear"),
    "used-reserved-blocks-total": _("Used reserve blocks"),
    "runtime-bad-block-total": _("Bad blocks since start of use"),
    "end-to-end-error": _("Internal transfer errors"),
    "reported-uncorrect": _("Uncorrectable errors"),
    "command-timeout": _("Command timeouts"),
    "high-fly-writes": _("Writes at wrong head height"),
    "airflow-temperature-celsius": _("Airflow temperature"),
    "g-sense-error-rate": _("Shock count"),
    "power-off-retract-count": _("Emergency head parkings"),
    "load-cycle-count": _("Head parkings"),
    "temperature-celsius-2": _("Temperature"),
    "hardware-ecc-recovered": _("Corrected errors (ECC)"),
    "reallocated-event-count": _("Reallocation events"),
    "current-pending-sector": _("Unstable sectors"),
    "offline-uncorrectable": _("Unreadable sectors"),
    "udma-crc-error-count": _("Cable transfer errors (CRC)"),
    "multi-zone-error-rate": _("Write error rate by zone"),
    "media-wearout-indicator": _("Flash wear"),
    "total-lbas-written": _("Data written"),
    "total-lbas-read": _("Data read"),
};

function attributeName(name) {
    if (ATTRIBUTE_NAMES[name])
        return ATTRIBUTE_NAMES[name];
    const unnamed = name.match(/^attribute-(\d+)$/);
    if (unnamed)
        return _("Manufacturer-specific value %d").format(Number(unnamed[1]));
    const words = name.replace(/-/g, " ");
    return words.charAt(0).toUpperCase() + words.slice(1);
}

function prettyValue(attribute) {
    const value = attribute.pretty;
    switch (attribute.unit) {
        case Unit.NONE:
            return num(value);
        case Unit.SECTORS:
            return ngettext("%d sector", "%d sectors", value).format(value);
        case Unit.MSECONDS:
            if (value >= 3600000)
                return hoursText(value / 3600000);
            return _("%s ms").format(num(value));
        case Unit.MKELVIN:
            return temperatureText(value / 1000 - 273.15);
        case Unit.SMALL_PERCENT:
            return _("%s%%").format(num(value / 1000, 3));
        case Unit.PERCENT:
            return _("%s%%").format(num(value));
        case Unit.MB:
            return GLib.format_size(value * 1000000);
        default:
            return "–";
    }
}

/**
 * Corrects what libatasmart gets wrong for some manufacturers:
 * - Crucial and Micron use attribute 202 for the remaining life and have meanings of their own for others.
 * - The transferred data is assumed to be counted in blocks of 32 MiB, as Intel does. Samsung SSDs and
 *   hard disks count sectors of 512 bytes. For other SSDs the unit is not known.
 */
function fixAttributes(attributes, kind, model) {
    const isCrucial = /crucial|micron|^ct\d/i.test(model);
    const crucialNames = { 173: "erase-count-average", 174: "power-loss-count", 183: "sata-downshift-count",
        206: "write-error-rate", 210: "raid-recovery-count", 246: "total-lbas-written",
        247: "host-program-page-count", 248: "ftl-program-page-count" };
    const isIntel = /^intel/i.test(model);
    const isSamsung = /^samsung/i.test(model);
    const countsSectors = kind === "hdd" || isSamsung;
    const isKingston = /^kingston/i.test(model);
    return attributes.map(a => {
        // Some drives pack other counters into the upper part of the number
        if (a.unit === Unit.SECTORS && a.pretty > 0xffff)
            return Object.assign({}, a, { pretty: a.pretty % 0x10000 });
        // These drives always report 100, which is a percentage
        if (a.id === 5 && a.pretty === 100 && /^toshiba thnsnk/i.test(model))
            return Object.assign({}, a, { unit: Unit.UNKNOWN });
        // Some versions of the Kingston A400 store the used life as the value and the remaining life as the raw value
        if (isKingston && a.id === 231 && a.pretty > 0 && a.pretty <= 100)
            return Object.assign({}, a, { value: a.pretty });
        if (isSamsung && a.id === 235)
            return Object.assign({}, a, { name: "power-loss-count" });
        if (isCrucial && a.id === 202)
            return Object.assign({}, a, { name: "media-wearout-indicator", unit: Unit.UNKNOWN });
        if (isCrucial && crucialNames[a.id])
            return Object.assign({}, a, { name: crucialNames[a.id] });
        if (a.unit !== Unit.MB || isIntel)
            return a;
        if (!countsSectors)
            return Object.assign({}, a, { unit: Unit.UNKNOWN });
        const sectors = Math.round(a.pretty * 1000000 / (32 * 1024 * 1024));
        return Object.assign({}, a, { pretty: sectors * 512 / 1000000 });
    });
}

/**
 * fromSmartctl:
 * @json: the output of "smartctl --json -x"
 *
 * Brings the output of smartctl into the same form as the data of UDisks2.
 * Returns { type, smart, attributes }, or null if the output has no SMART data.
 */
function fromSmartctl(json, kind, model) {
    const updated = json.local_time ? json.local_time.time_t : Math.floor(Date.now() / 1000);
    const celsiusNow = json.temperature ? json.temperature.current : 0;
    const temperature = celsiusNow ? celsiusNow + 273.15 : 0;
    const hours = json.power_on_time && json.power_on_time.hours <= MAX_HOURS ? json.power_on_time.hours : 0;
    const size = json.user_capacity ? json.user_capacity.blocks : 0;

    const log = json.nvme_smart_health_information_log;
    if (log) {
        const bits = ["spare", "temperature", "degraded", "readonly", "volatile_mem", "pmr_readonly"];
        const testLog = json.nvme_self_test_log || {};
        const running = testLog.current_self_test_operation && testLog.current_self_test_operation.value > 0;
        const last = testLog.table && testLog.table.length ? testLog.table[0].self_test_result.value : 0;
        const results = { 0: "success", 1: "aborted", 5: "fatal_error", 6: "unknown_seg_fail", 7: "known_seg_fail" };
        return {
            type: "nvme",
            smart: {
                updated,
                criticalWarnings: bits.filter((name, bit) => log.critical_warning & (1 << bit)),
                temperature,
                powerOnHours: hours || log.power_on_hours || 0,
                testStatus: running ? "inprogress" : results[last] || "aborted_unknown",
                testRemaining: running ? 100 - (testLog.current_self_test_completion_percent || 0) : -1,
            },
            attributes: {
                avail_spare: log.available_spare || 0,
                spare_thresh: log.available_spare_threshold || 0,
                percent_used: log.percentage_used || 0,
                // NVMe counts in units of 1000 sectors
                total_data_written: (log.data_units_written || 0) * 512000,
                total_data_read: (log.data_units_read || 0) * 512000,
                ctrl_busy_time: log.controller_busy_time || 0,
                power_cycles: log.power_cycles || 0,
                unsafe_shutdowns: log.unsafe_shutdowns || 0,
                media_errors: log.media_errors || 0,
                num_err_log_entries: log.num_err_log_entries || 0,
                warning_temp_time: log.warning_temp_time || 0,
                critical_temp_time: log.critical_comp_time || 0,
                wctemp: 0,
                cctemp: 0,
                temp_sensors: (log.temperature_sensors || []).map(value => value + 273),
            },
        };
    }

    if (!json.ata_smart_attributes || !json.ata_smart_attributes.table)
        return null;

    const names = {
        1: "raw-read-error-rate", 2: "throughput-performance", 3: "spin-up-time", 4: "start-stop-count",
        5: "reallocated-sector-count", 7: "seek-error-rate", 8: "seek-time-performance", 9: "power-on-hours",
        10: "spin-retry-count", 11: "calibration-retry-count", 12: "power-cycle-count",
        171: "program-fail-count", 172: "erase-fail-count", 177: "wear-leveling-count",
        179: "used-reserved-blocks-total", 180: "unused-reserved-blocks", 181: "program-fail-count-total",
        182: "erase-fail-count-total", 183: "runtime-bad-block-total", 184: "end-to-end-error",
        187: "reported-uncorrect", 188: "command-timeout", 189: "high-fly-writes",
        190: "airflow-temperature-celsius", 191: "g-sense-error-rate", 192: "power-off-retract-count",
        193: "load-cycle-count", 194: "temperature-celsius-2", 195: "hardware-ecc-recovered",
        196: "reallocated-event-count", 197: "current-pending-sector", 198: "offline-uncorrectable",
        199: "udma-crc-error-count", 200: "multi-zone-error-rate", 241: "total-lbas-written",
        242: "total-lbas-read",
    };
    let attributes = json.ata_smart_attributes.table.map(a => {
        const result = {
            id: a.id,
            name: names[a.id] || "attribute-" + a.id,
            prefail: Boolean(a.flags && a.flags.prefailure),
            value: a.value,
            worst: a.worst,
            threshold: a.thresh === undefined ? 0 : a.thresh,
            pretty: a.raw ? a.raw.value : 0,
            unit: Unit.NONE,
        };
        if ([5, 187, 197, 198].includes(a.id)) {
            result.pretty %= 0x100000000;
            // More sectors than the drive has: not a number of sectors
            result.unit = result.pretty === 0xffffffff || (size > 0 && result.pretty > size) ? Unit.UNKNOWN : Unit.SECTORS;
        }
        else if (a.id === 3)
            Object.assign(result, { pretty: result.pretty % 0x10000, unit: Unit.MSECONDS });
        else if (a.id === 9 && hours)
            Object.assign(result, { pretty: hours * 3600000, unit: Unit.MSECONDS });
        else if ([190, 194].includes(a.id))
            Object.assign(result, { pretty: (result.pretty % 0x10000 + 273.15) * 1000, unit: Unit.MKELVIN });
        return result;
    });
    attributes = fixAttributes(attributes, kind, model).map(a => {
        // Here the raw value is at hand, so nothing has to be converted back
        if (a.name !== "total-lbas-written" && a.name !== "total-lbas-read")
            return a;
        const countsSectors = kind === "hdd" || a.id === 246 || /^samsung/i.test(model);
        return Object.assign({}, a, countsSectors
            ? { pretty: a.pretty * 512 / 1000000, unit: Unit.MB } : { unit: Unit.UNKNOWN });
    });

    const byte = json.ata_smart_data && json.ata_smart_data.self_test && json.ata_smart_data.self_test.status
        ? json.ata_smart_data.self_test.status.value : 0;
    const results = ["success", "aborted", "interrupted", "fatal", "error_unknown", "error_electrical",
        "error_servo", "error_read", "error_handling"];
    const running = byte >> 4 === 15;
    return {
        type: "ata",
        smart: {
            updated,
            failing: Boolean(json.smart_status) && json.smart_status.passed === false,
            temperature,
            powerOnSeconds: hours * 3600,
            attributesFailing: 0,
            badSectors: 0,
            testStatus: running ? "inprogress" : results[byte >> 4] || "fatal",
            testRemaining: running ? (byte & 15) * 10 : -1,
        },
        attributes,
    };
}

function attributeFailing(attribute) {
    // The temperature is judged on its own. The worst value can only be higher than the current one
    // if the drive does not maintain them.
    if ([190, 194].includes(attribute.id) || attribute.worst > attribute.value)
        return false;
    return attribute.threshold > 0 && attribute.value >= 0 && attribute.value <= attribute.threshold;
}

// Not every SSD reports its remaining life, and those that do use different attributes for it.
function ataLife(disk) {
    if (disk.kind !== "ssd")
        return null;
    for (const a of disk.attributes) {
        const isLife = a.name === "media-wearout-indicator" ||
            a.name === "wear-leveling-count" ||
            (a.id === 231 && !a.name.startsWith("temperature"));
        // Drives that do not maintain the value leave it at 0
        if (isLife && a.value > 0 && a.value <= 100)
            return a.value;
    }
    return null;
}

function validTemperature(kelvin) {
    const temp = kelvin - 273.15;
    return kelvin > 0 && temp >= TEMP_MIN && temp <= TEMP_MAX ? temp : null;
}

function assessAta(disk, limits, problems) {
    const p = disk.smart;
    const count = id => {
        const a = disk.attributes.find(x => x.id === id);
        return a && a.unit !== Unit.UNKNOWN && a.pretty > 0 ? a.pretty : 0;
    };

    if (p.failing)
        problems.push({ key: "failing", level: "bad", value: 1, text: _("The drive itself reports that it is about to fail.") });

    for (const a of disk.attributes) {
        if (!attributeFailing(a))
            continue;
        problems.push({
            key: "attribute-" + a.id,
            level: a.prefail ? "bad" : "caution",
            value: 1,
            text: _("The value “%s” is below the manufacturer's limit.").format(attributeName(a.name)),
        });
    }

    // The firmware of the Crucial MX500 reports a single pending sector now and then although there is none
    const isMx500 = /^CT\d+MX500/.test(disk.model);
    const pending = isMx500 && count(197) === 1 ? 0 : count(197);
    const unreadable = count(198), reallocated = count(5), uncorrected = count(187);
    if (pending)
        problems.push({ key: "pending", level: "caution", value: pending,
            text: ngettext("%d sector is unstable and may be unreadable.", "%d sectors are unstable and may be unreadable.", pending).format(pending) });
    if (unreadable)
        problems.push({ key: "unreadable", level: "caution", value: unreadable,
            text: ngettext("%d sector could not be read.", "%d sectors could not be read.", unreadable).format(unreadable) });
    if (reallocated)
        problems.push({ key: "reallocated", level: "caution", value: reallocated,
            text: ngettext("%d damaged sector was replaced by a spare one.", "%d damaged sectors were replaced by spare ones.", reallocated).format(reallocated) });
    if (uncorrected)
        problems.push({ key: "uncorrected", level: "caution", value: uncorrected,
            text: ngettext("%d error could not be corrected.", "%d errors could not be corrected.", uncorrected).format(uncorrected) });

    // Without the attribute list, the drive's own totals have to do
    if (!disk.attributes.length) {
        if (p.attributesFailing > 0)
            problems.push({ key: "attributes", level: "bad", value: p.attributesFailing,
                text: ngettext("%d value is below the manufacturer's limit.", "%d values are below the manufacturer's limit.", p.attributesFailing).format(p.attributesFailing) });
        if (p.badSectors > 0)
            problems.push({ key: "bad-sectors", level: "caution", value: p.badSectors,
                text: ngettext("%d bad sector was found.", "%d bad sectors were found.", p.badSectors).format(p.badSectors) });
    }

    return {
        temp: validTemperature(p.temperature),
        tempLimit: disk.kind === "hdd" ? limits.hdd : limits.ssd,
        hours: p.powerOnSeconds > 0 ? p.powerOnSeconds / 3600 : null,
        life: ataLife(disk),
        cableErrors: count(199),
    };
}

function assessNvme(disk, limits, problems) {
    const p = disk.smart;
    const a = disk.attributes;

    for (const warning of p.criticalWarnings) {
        // The temperature is judged below, with its actual value
        if (warning !== "temperature")
            problems.push({ key: "critical-" + warning, level: "bad", value: 1, text: nvmeWarningText(warning) });
    }

    if (a.media_errors > 0)
        problems.push({ key: "media", level: "caution", value: a.media_errors,
            text: ngettext("%d error could not be corrected.", "%d errors could not be corrected.", a.media_errors).format(a.media_errors) });

    return {
        temp: validTemperature(p.temperature),
        tempLimit: a.wctemp > 273 ? a.wctemp - 273.15 : limits.nvme,
        tempCritical: p.criticalWarnings.includes("temperature"),
        hours: p.powerOnHours > 0 ? p.powerOnHours : null,
        life: a.percent_used === undefined ? null : Math.max(0, 100 - a.percent_used),
        cableErrors: 0,
    };
}

/**
 * assess:
 * @disk: { type: "ata"|"nvme"|null, kind: "hdd"|"ssd", model, smart, attributes }
 * @limits: { hdd, ssd, nvme, life } in °C and percent
 * @known: { wasHot, acknowledged: { problem key: value } }
 *
 * Returns { status, problems, temp, hours, life, test, cableErrors }. The status is "good", "caution",
 * "bad" or "unknown". Problems the user has acknowledged do not count unless they got worse.
 */
function assess(disk, limits, known) {
    if (!disk.type || !disk.smart || !disk.smart.updated)
        return { status: "unknown", problems: [], temp: null, hours: null, life: null, test: null, cableErrors: 0 };

    const problems = [];
    const result = disk.type === "nvme" ? assessNvme(disk, limits, problems) : assessAta(disk, limits, problems);

    const limit = known.wasHot ? result.tempLimit - TEMP_HYSTERESIS : result.tempLimit;
    if (result.tempCritical || (result.temp !== null && result.temp >= limit))
        problems.push({ key: "temperature", level: "caution", value: 1,
            text: result.temp !== null && result.temp >= limit ? _("The drive is too hot: %s").format(temperatureText(result.temp))
                : _("The drive reports that its temperature is out of range.") });

    if (result.life !== null && result.life <= limits.life)
        problems.push({ key: "life", level: "caution", value: 100 - result.life,
            text: _("The SSD is almost worn out: %s%% of its life is left.").format(num(result.life)) });

    const test = testResult(disk.smart.testStatus);
    if (test.level === "bad")
        problems.push({ key: "selftest", level: "bad", value: 1, text: _("The last self-test found errors.") });

    for (const problem of problems) {
        problem.acknowledged = problem.level === "caution" && problem.key !== "temperature" &&
            known.acknowledged[problem.key] >= problem.value;
    }

    const open = problems.filter(x => !x.acknowledged);
    let status = "good";
    if (open.some(x => x.level === "bad"))
        status = "bad";
    else if (open.length)
        status = "caution";

    return {
        status,
        problems,
        temp: result.temp,
        hours: result.hours,
        life: result.life,
        cableErrors: result.cableErrors,
        test: {
            status: disk.smart.testStatus,
            level: test.level,
            text: test.text,
            percentDone: disk.smart.testRemaining >= 0 ? 100 - disk.smart.testRemaining : null,
        },
    };
}

function statusText(status) {
    switch (status) {
        case "good":
            return _("Good");
        case "caution":
            return _("Caution");
        case "bad":
            return _("Bad");
        default:
            return _("No data");
    }
}

function adviceFor(problems) {
    if (problems.some(x => x.level === "bad"))
        return _("Back up your data now and replace the drive.");
    if (problems.every(x => x.key === "temperature"))
        return _("Check the cooling of your computer.");
    return _("Make sure you have a current backup and keep an eye on this drive.");
}
