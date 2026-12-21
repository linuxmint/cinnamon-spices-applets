// Funções puras: cores, calculadora, normalização de texto.
// Parte do Metro Menu (Cinnamon). Módulo carregado por applet.js via imports.ui.appletManager.applets.
const { Gio, GLib } = imports.gi;
const AppletDir = imports.ui.appletManager.applets["metro-menu@marcos"];
const { _, fmt } = AppletDir.i18n;

function rgb2hsl(r, g, b) {
    r /= 255; g /= 255; b /= 255;
    const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
    const l = (mx + mn) / 2;
    let h = 0, s = 0;
    if (mx !== mn) {
        const d = mx - mn;
        s = l > 0.5 ? d / (2 - mx - mn) : d / (mx + mn);
        if (mx === r) h = (g - b) / d + (g < b ? 6 : 0);
        else if (mx === g) h = (b - r) / d + 2;
        else h = (r - g) / d + 4;
        h /= 6;
    }
    return [h, s, l];
}

function hsl2rgb(h, s, l) {
    h = ((h % 1) + 1) % 1;
    const a = s * Math.min(l, 1 - l);
    const f = (n) => {
        const k = (n + h * 12) % 12;
        return Math.round(255 * (l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1))));
    };
    return [f(0), f(8), f(4)];
}

function isLight(c) {   // cor clara => texto escuro no tile
    let m, r, g, b;
    if ((m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(c || ""))) { r = parseInt(m[1], 16); g = parseInt(m[2], 16); b = parseInt(m[3], 16); }
    else if ((m = /rgb\((\d+),\s*(\d+),\s*(\d+)\)/.exec(c || ""))) { r = +m[1]; g = +m[2]; b = +m[3]; }
    else return false;
    return (0.299 * r + 0.587 * g + 0.114 * b) > 160;
}

var clamp = (v, a, b) => Math.max(a, Math.min(b, v));

function calc(expr) {
    const s = String(expr).replace(/,/g, ".").replace(/×/g, "*").replace(/÷/g, "/").replace(/\s+/g, "");
    if (!/^[\d+\-*\/^().]+$/.test(s) || !/[\d)][+\-*\/^]/.test(s)) return null;
    const out = [], ops = [];
    const prec = { "+": 1, "-": 1, "*": 2, "/": 2, "u": 2.5, "^": 3 };
    const right = { "^": true, "u": true };
    let i = 0, prev = null;
    while (i < s.length) {
        const c = s[i];
        if (/[\d.]/.test(c)) {
            let j = i;
            while (j < s.length && /[\d.]/.test(s[j])) j++;
            const n = parseFloat(s.slice(i, j));
            if (isNaN(n)) return null;
            out.push(n); i = j; prev = "num"; continue;
        }
        if (c === "(") { ops.push(c); prev = "("; i++; continue; }
        if (c === ")") {
            while (ops.length && ops[ops.length - 1] !== "(") out.push(ops.pop());
            if (!ops.length) return null;
            ops.pop(); prev = ")"; i++; continue;
        }
        let op = c;
        if ((c === "-" || c === "+") && (prev === null || prev === "op" || prev === "(")) {
            if (c === "+") { i++; continue; }
            op = "u";
        }
        while (ops.length) {
            const t = ops[ops.length - 1];
            if (t === "(") break;
            if (prec[t] > prec[op] || (prec[t] === prec[op] && !right[op])) out.push(ops.pop()); else break;
        }
        ops.push(op); prev = "op"; i++;
    }
    while (ops.length) { const t = ops.pop(); if (t === "(") return null; out.push(t); }
    const st = [];
    for (const t of out) {
        if (typeof t === "number") { st.push(t); continue; }
        if (t === "u") { if (!st.length) return null; st.push(-st.pop()); continue; }
        if (st.length < 2) return null;
        const b = st.pop(), a = st.pop();
        st.push(t === "+" ? a + b : t === "-" ? a - b : t === "*" ? a * b : t === "/" ? a / b : Math.pow(a, b));
    }
    if (st.length !== 1 || !isFinite(st[0])) return null;
    return st[0];
}

var norm = (t) => String(t).normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();   // sem acentos, minúsculo

var themed = (n) => new Gio.ThemedIcon({ name: n });

// ---------- datas sem Intl (criar um Intl.DateTimeFormat no GJS custa caro e o menu o fazia a cada desenho) ----------
var WEEKDAYS = [_("Sunday"), _("Monday"), _("Tuesday"), _("Wednesday"), _("Thursday"), _("Friday"), _("Saturday")];
var WEEKDAYS_SHORT = WEEKDAYS.map(w => w.slice(0, 3));                      // 3 primeiras letras do nome (dom, seg... / Sun, Mon...)
var WEEKDAYS_NARROW = WEEKDAYS.map(w => w.charAt(0).toUpperCase());         // inicial (D S T Q Q S S / S M T W T F S)
var MONTHS = [_("January"), _("February"), _("March"), _("April"), _("May"), _("June"), _("July"), _("August"), _("September"), _("October"), _("November"), _("December")];
var MONTHS_SHORT = MONTHS.map(m => m.slice(0, 3));
var pad2 = (n) => (n < 10 ? "0" : "") + n;
var timeText = (d) => pad2(d.getHours()) + ":" + pad2(d.getMinutes());
var dateLong = (d) => fmt(_("%1$s, %2$s %3$d"), WEEKDAYS[d.getDay()], MONTHS[d.getMonth()], d.getDate());
var dateShort = (d) => fmt(_("%1$s %2$s %3$d"), WEEKDAYS_SHORT[d.getDay()], MONTHS_SHORT[d.getMonth()], d.getDate());
var monthYear = (d) => fmt(_("%1$s %2$d"), MONTHS[d.getMonth()], d.getFullYear());


// ---------- disco sem travar o menu ----------
// consulta um arquivo de forma assíncrona: cb(info) ou cb(null) se não existe/der erro
var statAsync = (file, attrs, cb) => {
    try {
        file.query_info_async(attrs, Gio.FileQueryInfoFlags.NONE, GLib.PRIORITY_DEFAULT, null, (f, res) => {
            try { cb(f.query_info_finish(res)); } catch (e) { cb(null); }
        });
    } catch (e) { cb(null); }
};

// onde está um programa: cb(caminho) ou cb(null). No Cinnamon 6.8+ é assíncrono; antes, o GLib (uma consulta rápida, uma vez por programa)
var findProgram = (name, cb) => {
    try {
        const C = imports.gi.Cinnamon;
        if (C && typeof C.find_program_in_path === "function") { C.find_program_in_path(name, (p) => cb(p || null)); return; }
    } catch (e) { /* usa o GLib */ }
    cb(GLib.find_program_in_path(name) || null);
};
