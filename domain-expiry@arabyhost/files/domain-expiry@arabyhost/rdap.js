// Reads what a registry publishes about a domain. No Cinnamon code in this file, so it can be tested on its own.
// RDAP is the public service that replaced WHOIS. IANA keeps the list of who answers for each ending.

const LIST_URL = 'https://data.iana.org/rdap/dns.json';
const DAY = 86400000;

function list(value) {
    return Array.isArray(value) ? value : [];
}

// "https://www.Example.com/page" -> "www.example.com"
function cleanName(text) {
    return String(text || '')
        .trim()
        .toLowerCase()
        .replace(/^[a-z][a-z0-9+.-]*:\/\//, '')
        .replace(/^[^@/]*@/, '')
        .replace(/[/?#:].*$/, '')
        .replace(/^\*\./, '')
        .replace(/\.+$/, '');
}

function isName(name) {
    return name.length <= 253 && /^([a-z0-9_]([a-z0-9-]{0,61}[a-z0-9])?\.)+(xn--[a-z0-9-]{1,59}|[a-z]{2,63})$/.test(name);
}

// { com: "https://rdap.verisign.com/com/v1/", ... }
function readServers(answer) {
    const servers = {};
    for (const service of list(answer && answer.services)) {
        const addresses = list(service && service[1]).filter(address => typeof address === 'string');
        const address = addresses.find(item => item.startsWith('https://'));
        if (!address)
            continue;
        for (const ending of list(service[0]))
            servers[String(ending).toLowerCase()] = address.replace(/\/*$/, '/');
    }
    return servers;
}

// shop.example.co.uk -> ["co.uk", "example.co.uk", "shop.example.co.uk"]
function candidates(name) {
    const labels = name.split('.');
    const names = [];
    for (let take = 2; take <= Math.min(labels.length, 4); take++)
        names.push(labels.slice(-take).join('.'));
    return names;
}

function readDomain(answer) {
    if (!answer || answer.objectClassName !== 'domain')
        return null;
    const event = list(answer.events).find(item => item && item.eventAction === 'expiration');
    const time = Date.parse(event ? event.eventDate : '');
    return { expires: Number.isNaN(time) ? null : time, registrar: readRegistrar(answer) };
}

function readRegistrar(answer) {
    for (const entity of list(answer.entities)) {
        if (!entity || !list(entity.roles).includes('registrar'))
            continue;
        const line = list(list(entity.vcardArray)[1]).find(item => item && item[0] === 'fn');
        if (line && typeof line[3] === 'string')
            return line[3].trim().slice(0, 80);
    }
    return null;
}

// A date the user typed. It counts until the end of that day.
function readDate(text) {
    const match = /^\s*(\d{4})-(\d{1,2})-(\d{1,2})\s*$/.exec(text || '');
    if (!match)
        return null;
    const [year, month, day] = match.slice(1).map(Number);
    const date = new Date(year, month - 1, day, 23, 59, 59);
    return date.getMonth() === month - 1 && date.getDate() === day ? date.getTime() : null;
}

function daysLeft(expires, now) {
    return Math.floor((expires - now) / DAY);
}

// The next step a warning belongs to: the user's own number of days, then 14, 7, 1 and the day it expired.
function warningStep(days, warnDays) {
    if (days < 0)
        return -1;
    const steps = [1, 7, 14, warnDays].filter(step => step <= warnDays);
    const reached = steps.filter(step => days <= step);
    return reached.length ? Math.min(...reached) : null;
}

module.exports = {
    LIST_URL, DAY, cleanName, isName, readServers, candidates, readDomain, readDate, daysLeft, warningStep,
};
