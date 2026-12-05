// Céu animado do clima: cores, partículas (chuva, neve, nuvens, sol, lua, estrelas, folhas) e estação do ano.
// Usado no tile do clima e na janela do clima. Parte do Metro Menu (Cinnamon).
const { St } = imports.gi;
const AppletDir = imports.ui.appletManager.applets["metro-menu@marcos"];
const { _ } = AppletDir.i18n;

// estação do ano pelo hemisfério; perto da linha do equador (|lat| < 12) não há estação marcada
var seasonFor = (date, lat) => {
    if (!Number.isFinite(lat) || Math.abs(lat) < 12) return null;
    const m = date.getMonth(), north = [["inverno", [11, 0, 1]], ["primavera", [2, 3, 4]], ["verao", [5, 6, 7]], ["outono", [8, 9, 10]]];
    const swap = { inverno: "verao", verao: "inverno", primavera: "outono", outono: "primavera" };
    const s = north.filter(x => x[1].indexOf(m) >= 0)[0][0];
    return lat < 0 ? swap[s] : s;
};

var SEASON_NAMES = { verao: _("Summer"), outono: _("Autumn"), inverno: _("Winter"), primavera: _("Spring") };

var mixHex = (a, b, t) => {
    const p = (h) => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16));
    const x = p(a), y = p(b);
    return "#" + x.map((v, i) => ("0" + Math.round(v + (y[i] - v) * t).toString(16)).slice(-2)).join("");
};

// "#rrggbb" ou "rgb(r,g,b)" -> "#rrggbb" (a lua precisa da cor do fundo para desenhar a sombra da fase)
var toHex = (c) => {
    const s = String(c || ""), m = s.match(/^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/);
    if (m) return "#" + [m[1], m[2], m[3]].map(v => ("0" + Math.min(255, +v).toString(16)).slice(-2)).join("");
    return /^#[0-9a-fA-F]{6}$/.test(s) ? s.toLowerCase() : "#3d4a5c";
};

var SKY = {   // [dia: topo, base], [noite: topo, base]
    clear: [["#2e86de", "#8ecbff"], ["#0b1a3a", "#24407a"]], partly: [["#4a90d9", "#a9cdee"], ["#10203f", "#2f4a7a"]],
    cloudy: [["#6b7b8c", "#a8b4c0"], ["#222a35", "#434f5e"]], fog: [["#8d9aa5", "#c3ccd3"], ["#303840", "#555f69"]],
    drizzle: [["#4b5d70", "#7f94a8"], ["#1c2531", "#37465a"]], rain: [["#4b5d70", "#7f94a8"], ["#1c2531", "#37465a"]],
    snow: [["#8fa5b8", "#dfe8f0"], ["#2a3646", "#56687e"]], storm: [["#2d3640", "#56626f"], ["#12161d", "#2a313b"]],
};

var SEASON_TINT = { verao: ["#ffb347", 0.14], outono: ["#d2691e", 0.14], inverno: ["#9ec8ff", 0.12], primavera: ["#8fd18f", 0.12] };

var skyColors = (kind, isDay, season) => {
    const c = (SKY[kind] || SKY.cloudy)[isDay ? 0 : 1], t = SEASON_TINT[season];
    return t ? [mixHex(c[0], t[0], t[1]), mixHex(c[1], t[0], t[1])] : c.slice();
};

// fase da lua: 0 = nova, 0,25 = quarto crescente, 0,5 = cheia, 0,75 = quarto minguante (média; erro de até ~0,6 dia)
var moonPhase = (date) => {
    const days = (date.getTime() / 1000 - 947182440) / 86400;   // desde a lua nova de 6/1/2000 18:14 UTC
    const f = (days / 29.530588853) % 1;
    return f < 0 ? f + 1 : f;
};

// quanto a sombra se desloca para formar o crescente (0 = cobre a lua inteira, ±2r = some)
var moonShadowDx = (f, r) => (f <= 0.5 ? -f * 4 * r : (1 - f) * 4 * r);

// ---------- partículas (dados puros; quem desenha é o tile ou a janela) ----------
// opt.density: quantidade (1 = janela, ~0,3 = tile); opt.scale: tamanho do sol e da lua; opt.phase: fase da lua
var makeParticles = (kind, season, isDay, w, h, rnd, opt) => {
    const o = opt || {}, dens = o.density || 1, sc = o.scale || 1, phase = o.phase === undefined ? 0.5 : o.phase;
    const P = [], r = (a, b) => a + rnd() * (b - a);
    const add = (n, f) => { const c = Math.max(2, Math.round(n * dens)); for (let i = 0; i < c; i++) P.push(f(i)); };
    const precip = kind === "rain" || kind === "drizzle" || kind === "storm" || kind === "snow";
    if (kind === "rain" || kind === "drizzle" || kind === "storm")
        add(kind === "drizzle" ? 24 : kind === "storm" ? 50 : 40, () => ({ k: "rain", x: r(0, w), y: r(0, h), vx: -30, vy: r(420, 600) * sc, len: r(10, 18) * sc }));
    if (kind === "snow") add(40, () => ({ k: "snow", x: r(0, w), y: r(0, h), vx: 0, vy: r(30, 70) * sc, ph: r(0, 6), rad: r(2, 5) * Math.max(0.6, sc) }));
    if (kind === "partly" || kind === "cloudy" || kind === "fog" || kind === "storm")
        add(kind === "cloudy" ? 5 : kind === "partly" ? 3 : 4, () => ({ k: "cloud", x: r(-100, w), y: r(0, h * 0.55), vx: r(8, 22) * sc, w: r(100, 210) * sc, h: r(26, 46) * sc, a: kind === "fog" ? 0.3 : 0.45 }));
    if (!precip && kind !== "storm") {
        if (isDay && (kind === "clear" || kind === "partly")) P.push({ k: "sun", x: w * 0.78, y: h * 0.1, rad: 34 * sc, ph: 0 });
        if (!isDay && (kind === "clear" || kind === "partly")) P.push({ k: "moon", x: w * 0.78, y: h * 0.1, rad: 26 * sc, f: phase, w: w, h: h });
        if (!isDay) add(26, () => ({ k: "star", x: r(0, w), y: r(0, h * 0.7), ph: r(0, 6) }));
    }
    if ((season === "outono" || season === "primavera") && (kind === "clear" || kind === "partly" || kind === "cloudy"))
        add(10, () => ({ k: "leaf", x: r(0, w), y: r(0, h), vx: r(8, 22), vy: r(25, 50), ph: r(0, 6), rad: 3,
                         color: season === "outono" ? ["#d2691e", "#e0a030", "#a0522d"][Math.floor(r(0, 3))] : "#f7b6cf" }));
    return P;
};

var tickParticles = (P, dt, w, h, rnd) => {
    P.forEach(p => {
        if (p.k === "rain") { p.x += p.vx * dt; p.y += p.vy * dt; if (p.y > h) { p.y = -p.len; p.x = rnd() * (w + 40); } }
        else if (p.k === "snow" || p.k === "leaf") {
            p.ph += dt; p.y += p.vy * dt; p.x += (p.vx || 0) * dt + Math.sin(p.ph * 1.5) * 14 * dt;
            if (p.y > h) { p.y = -8; p.x = rnd() * w; } if (p.x > w + 10) p.x = -10;
        } else if (p.k === "cloud") { p.x += p.vx * dt; if (p.x > w) p.x = -p.w; }
        else if (p.k === "sun" || p.k === "star") p.ph = (p.ph || 0) + dt;
    });
};

var particleStyle = (p, isDay, shadowColor) => {
    if (p.k === "rain") return "width: 1px; height:" + Math.round(p.len) + "px; background-color: rgba(255,255,255,0.55);";
    if (p.k === "snow") return "width:" + Math.round(p.rad * 2) + "px; height:" + Math.round(p.rad * 2) + "px; border-radius:" + Math.round(p.rad) + "px; background-color: rgba(255,255,255,0.85);";
    if (p.k === "leaf") return "width: 6px; height: 4px; border-radius: 2px; background-color:" + p.color + ";";
    if (p.k === "star") return "width: 2px; height: 2px; background-color: white;";
    const d = Math.round(p.rad * 2);
    if (p.k === "sun") return "width:" + d + "px; height:" + d + "px; border-radius:" + Math.round(p.rad) + "px; background-color: rgba(255,236,150,0.95); box-shadow: 0 0 30px 10px rgba(255,220,120,0.55);";
    if (p.k === "moon") return "width:" + d + "px; height:" + d + "px; border-radius:" + Math.round(p.rad) + "px; background-color: #f4f1de;";
    if (p.k === "moonshade") return "width:" + d + "px; height:" + d + "px; border-radius:" + Math.round(p.rad) + "px; background-color:" + (shadowColor || "#10203f") + ";";
    return "width:" + Math.round(p.w) + "px; height:" + Math.round(p.h) + "px; border-radius:" + Math.round(p.h / 2) + "px; background-color:" +
        (isDay ? "rgba(255,255,255," : "rgba(190,200,225,") + p.a + ");";
};

// cria os atores das partículas dentro de `stage`; a lua ganha um segundo ator (a sombra que forma a fase)
var buildScene = (stage, parts, isDay, sky) => parts.map(p => {
    const e = { p: p, a: new St.Widget({ style: particleStyle(p, isDay) }), a2: null };
    stage.add_actor(e.a);
    if (p.k === "moon") {
        const mid = mixHex(sky[0], sky[1], Math.min(1, (p.y + p.rad) / p.h));
        e.a2 = new St.Widget({ style: particleStyle({ k: "moonshade", rad: p.rad }, isDay, mid) });
        stage.add_actor(e.a2);
    }
    return e;
});

var moveScene = (entries) => entries.forEach(e => {
    const p = e.p;
    e.a.set_position(Math.round(p.x), Math.round(p.y));
    if (e.a2) e.a2.set_position(Math.round(p.x + moonShadowDx(p.f, p.rad)), Math.round(p.y));
    if (p.k === "star") e.a.set_opacity(Math.round(140 + 100 * Math.sin(p.ph * 2)));
    if (p.k === "sun") e.a.set_opacity(Math.round(215 + 40 * Math.sin(p.ph)));
});
