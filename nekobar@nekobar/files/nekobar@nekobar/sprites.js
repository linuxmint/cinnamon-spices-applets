// Pixel art di Nekobar: tutto è testo, un carattere = un pixel.
//
//   .  trasparente      o  contorno        b  pelo          s  striature
//   w  pelo chiaro      p  rosa            e  occhi         h  riflesso occhi
//   q  pupille         d  occhi chiusi/bocca
//   m  "maschera" (muso/orecchie, per siamesi e tricolore)

// Marcatore per l'estrazione dei testi (xgettext): qui restituisce la stringa così
// com'è, la traduzione vera avviene in applet.js al momento di mostrarla.
function _(text) {
    return text;
}

var COATS = {
    orange:  { name: _('Orange tabby'),  q: '#3a1c0c', o: '#5b2e12', b: '#f5a04c', s: '#d9742a', w: '#fff1dc', m: '#f5a04c', p: '#ff9aa8', e: '#6b8f3a', h: '#ffffff', d: '#5b2e12' },
    grey:    { name: _('Grey tabby'), q: '#23252e', o: '#31343f', b: '#a3abb8', s: '#747d8f', w: '#f1f4f8', m: '#a3abb8', p: '#ffa5b5', e: '#6fa84a', h: '#ffffff', d: '#31343f' },
    black:   { name: _('Black'),           q: '#ffd84a', o: '#75759a', b: '#33334a', s: '#33334a', w: '#45455f', m: '#33334a', p: '#e58aa0', e: '#ffd84a', h: '#1a1a26', d: '#b9b9da' },
    white:   { name: _('White'),         q: '#2c3550', o: '#6f6a80', b: '#ffffff', s: '#eef0f7', w: '#ffffff', m: '#ffffff', p: '#ffa9bb', e: '#3b7fd1', h: '#ffffff', d: '#6f6a80' },
    siamese: { name: _('Siamese'),        q: '#1f3f78', o: '#3d2a22', b: '#f3e4cd', s: '#ecd8bb', w: '#fff8ec', m: '#8a6450', p: '#e79a9a', e: '#2f8fe0', h: '#ffffff', d: '#3d2a22' },
    calico:  { name: _('Calico'),      q: '#3a251c', o: '#4a3024', b: '#fff6ea', s: '#ee9142', w: '#ffffff', m: '#54443f', p: '#ff9fae', e: '#6fa04a', h: '#ffffff', d: '#4a3024' },
    tuxedo:  { name: _('Tuxedo'),        q: '#a5ec6a', o: '#77779a', b: '#363648', s: '#363648', w: '#fbfbff', m: '#363648', p: '#ff9fb2', e: '#8fdc5a', h: '#1a1a26', d: '#a5a5c4' }
};

// Colori fissi degli oggetti (maiuscole/cifre, per non scontrarsi col pelo).
var PROP_COLORS = {
    R: '#ff5d7a', L: '#ffb3c0', K: '#8d1f3a',           // cuore, gomitolo
    Z: '#bcd4ff', Y: '#ffd75e', G: '#ffffff',           // zzz, stelle, bianco
    B: '#4f9be8', C: '#2c5f9e', F: '#b5713a', D: '#6e4020',   // ciotola, croccantini, cacca
    N: '#8fe3ff', A: '#7ed67a', V: '#3f8f48', S: '#c9ced8', T: '#8b93a3',
    X: '#e23c3c', O: '#a81f2c'
};

var HEAD = [
    '.o.........o.',
    'omo.......omo',
    'ompo.....opmo',
    'ommmooooobbbo',
    'ommbsbsbsbbbo',
    'obqqbbsbbqqbo',
    'obhqbbbbbhqbo',
    'obeebbpbbeebo',
    'owwwwdwdwwwwo',
    '.owwwwwwwwwo.',
    '..ooooooooo..'
];

// Varianti del viso: [colonna, riga, pixel]
var FACES = {
    open:   [],
    blink:  [[2, 5, 'bb'], [9, 5, 'bb'], [2, 6, 'bb'], [9, 6, 'bb'], [2, 7, 'dd'], [9, 7, 'dd']],
    happy:  [[2, 5, 'bb'], [9, 5, 'bb'], [1, 6, 'bdb'], [9, 6, 'bdb'], [1, 7, 'dbd'], [9, 7, 'dbd'], [1, 8, 'p'], [11, 8, 'p']],
    sleep:  [[2, 5, 'bb'], [9, 5, 'bb'], [1, 6, 'dbd'], [9, 6, 'dbd'], [1, 7, 'bdb'], [9, 7, 'bdb']],
    sad:    [[2, 5, 'bq'], [9, 5, 'qb'], [5, 8, 'wdw'], [5, 9, 'dwd']],
    eat:    [[2, 5, 'bb'], [9, 5, 'bb'], [1, 6, 'bdb'], [9, 6, 'bdb'], [1, 7, 'dbd'], [9, 7, 'dbd'], [5, 8, 'dpd'], [5, 9, 'wdw']],
    lick:   [[2, 5, 'bb'], [9, 5, 'bb'], [1, 6, 'dbd'], [9, 6, 'dbd'], [1, 7, 'bdb'], [9, 7, 'bdb'], [5, 9, 'wpp']],
    wow:    [[2, 4, 'qq'], [9, 4, 'qq'], [2, 5, 'hq'], [9, 5, 'hq'], [2, 6, 'qq'], [9, 6, 'qq'], [5, 8, 'wdw'], [5, 9, 'wdw']]
};

var BODY_STAND = [
    '.ooooooooooooooo',
    'obbsbbsbbsbbbbbo',
    'obbsbbsbbsbbbbbo',
    'obbbbbbbbbbbbbbo',
    'obbwwwwwwwwwbbbo',
    '.oooooooooooooo.'
];

// Quattro fasi della camminata: per ogni zampa [x, sollevata]
var LEGS = [
    [[1, 0], [5, 0], [9, 0], [12, 0]],
    [[2, 0], [4, 1], [10, 0], [11, 1]],
    [[1, 0], [5, 0], [9, 0], [12, 0]],
    [[0, 1], [6, 0], [8, 1], [13, 0]]
];
var LEG = ['bbo', 'bbo', 'wwo', 'ooo'];

var BODY_SIT = [
    '..obbbbbbbo..',
    '..obbwwwbbo..',
    '.obbbwwwbbbo.',
    '.obbbwwwbbbo.',
    '.obbbwowbbbo.',
    '.obwwwowwwbo.',
    '..ooooooooo..'
];

var BODY_SLEEP = [
    [
        '....oooooooooo......',
        '..oobbsbbsbbsboo....',
        '.obbbbsbbsbbsbbbo...',
        'obbbbbsbbsbbsbbbbo..',
        'obbbbbbbbbbbbbbbbo..',
        'obsbbbbbbbbbbbbbbo..',
        'obbssmmoooowwwwbbo..',
        '.oooooooooooooooo...'
    ],
    [
        '....................',
        '....oooooooooo......',
        '..oobbsbbsbbsboo....',
        '.obbbbsbbsbbsbbbbo..',
        'obbbbbbbbbbbbbbbbo..',
        'obsbbbbbbbbbbbbbbo..',
        'obbssmmoooowwwwbbo..',
        '.oooooooooooooooo...'
    ]
];

// Coda in piedi (sinistra del corpo) e da seduto (destra)
var TAIL_UP = [
    ['.oo..', 'omo..', 'omo..', 'obbo.', '.obbo', '..obb'],
    ['..oo.', '.omo.', '.omo.', '.obbo', '..obb', '...ob'],
    ['.....', 'oo...', 'omoo.', 'obbbo', '.oobb', '...ob']
];
var TAIL_SIT = [
    ['...oo.', '..omo.', '..omo.', '.obbo.', 'bbbo..', 'ooo...'],
    ['......', '...ooo', '..ommo', '.obbo.', 'bbbo..', 'ooo...'],
    ['......', '......', '..oooo', 'oobmmo', 'bbbboo', 'oooo..']
];
var PAW = ['.oo.', 'owwo', 'obbo', 'obbo'];

var PROPS = {
    heart:   ['.RR.RR.', 'RLRRRRR', 'RRRRRRR', '.RRRRR.', '..RRR..', '...R...'],
    heartS:  ['R.R', 'RRR', '.R.'],
    zBig:    ['ZZZZ', '..Z.', '.Z..', 'ZZZZ'],
    zSmall:  ['ZZZ', '.Z.', 'ZZZ'],
    yarn0:   ['.KKKK.', 'KRLRRK', 'KLRRLK', 'KRRLRK', 'KRLRRK', '.KKKK.'],
    yarn1:   ['.KKKK.', 'KRRLRK', 'KRLRRK', 'KLRRLK', 'KRRLRK', '.KKKK.'],
    bowl:    ['..FFFFF..', '.FDFFDFF.', 'CCCCCCCCC', 'CBBBGBBBC', '.CBBBBBC.', '..CCCCC..'],
    bowlLow: ['.........', '...FDF...', 'CCCCCCCCC', 'CBBBGBBBC', '.CBBBBBC.', '..CCCCC..'],
    bowlNo:  ['.........', '.........', 'CCCCCCCCC', 'CBBBGBBBC', '.CBBBBBC.', '..CCCCC..'],
    poop:    ['...D...', '..DFD..', '.DFFFD.', '.DDDDD.', 'DFFFFFD', '.DDDDD.'],
    sparkle: ['..Y..', '..Y..', 'YYGYY', '..Y..', '..Y..'],
    sparkS:  ['.Y.', 'YGY', '.Y.'],
    fish:    ['..BBBB..B', '.BNNNNBBB', 'BNCNNNNB.', '.BNNNNBBB', '..BBBB..B'],
    note:    ['.AAA', '.A.A', '.A.A', 'AA.A', 'A.AA'],
    flyA:    ['YY.YY', 'YYTYY', '.YTY.', 'Y.T.Y'],
    flyB:    ['.Y.Y.', '.YTY.', '.YTY.', '..T..'],
    broom:   ['.....FF', '....FF.', '...FF..', '.YYF...', 'YYYY...', 'YYY....', 'YY.....'],
    moon:    ['.YYY', 'YYY.', 'YY..', 'YYY.', '.YYY'],
    sun:     ['.YYY.', 'YYYYY', 'YYYYY', 'YYYYY', '.YYY.'],
    trophy:  ['YYYYY', 'YGYYY', '.YYY.', '..Y..', '.YYY.']
};

// Accessori: [dx, dy] rispetto alla testa. "level" = livello che li sblocca.
var ACCESSORIES = {
    none:   { name: _('None'),            level: 1, dx: 0, dy: 0, art: [] },
    santa:  { name: _('Santa hat'), level: 1, dx: 2, dy: -3, art: ['...XXX...', '..XXXXXGG', '.XXXXXXGG', 'GGGGGGGG.', 'GGGGGGGG.'] },
    bell:   { name: _('Little bell'),      level: 2, dx: 2, dy: 9, art: ['XXXXXXXXX', '...YYY...', '....Y....'] },
    bow:    { name: _('Bow'),            level: 3, dx: 7, dy: 0, art: ['RR.RR', 'RLKLR', 'RR.RR'] },
    flower: { name: _('Little flower'),        level: 4, dx: 7, dy: 0, art: ['.GG..', 'GYYG.', 'GYYG.', '.GG..'] },
    party:  { name: _('Party hat'),  level: 5, dx: 4, dy: -3, art: ['..R..', '..B..', '.BYB.', '.YBY.', 'BBYBB', 'YBBYB'] },
    crown:  { name: _('Crown'),            level: 7, dx: 3, dy: -1, art: ['Y..Y..Y', 'YY.Y.YY', 'YYYYYYY', 'YRYBYRY'] }
};

// Una "tela" è una mappa di caratteri: comporre qui e non in cairo permette
// di sovrapporre le parti e di confrontare/testare i fotogrammi.
function makeCanvas(w, h) {
    let rows = [];
    for (let y = 0; y < h; y++) rows.push(new Array(w).fill('.'));
    return rows;
}

function stamp(canvas, art, x, y) {
    for (let j = 0; j < art.length; j++) {
        let row = canvas[y + j];
        if (!row) continue;
        for (let i = 0; i < art[j].length; i++) {
            let c = art[j][i];
            if (c !== '.' && x + i >= 0 && x + i < row.length) row[x + i] = c;
        }
    }
}

var CAT_W = 26;
var CAT_H = 20;   // 17 di gatto + 3 di spazio per i cappelli
var TOP = 3;

function _head(canvas, x, y, face, accessory) {
    stamp(canvas, HEAD, x, y);
    for (let [fx, fy, px] of (FACES[face] || [])) stamp(canvas, [px], x + fx, y + fy);
    let acc = ACCESSORIES[accessory];
    if (acc) stamp(canvas, acc.art, x + acc.dx, y + acc.dy);
}

// pose: stand | walk | sit | sleep | groom | play
// Restituisce sempre una tela CAT_W x CAT_H col gatto rivolto a destra.
function composeCat(pose, frame, face, accessory) {
    let c = makeCanvas(CAT_W, CAT_H);
    let T = TOP;
    if (pose === 'walk' || pose === 'stand') {
        let f = pose === 'walk' ? frame % 4 : 0;
        let bob = pose === 'walk' && f % 2 ? 1 : 0;
        stamp(c, TAIL_UP[pose === 'walk' ? [0, 1, 0, 2][f] : [0, 0, 1, 1, 0, 2][frame % 6]], 0, T + 4);
        stamp(c, BODY_STAND, 4, T + 8);
        for (let [lx, up] of LEGS[f]) {
            for (let j = 0; j < LEG.length - up; j++) {
                let art = up ? LEG[j + (j > 0 ? 1 : 0)] : LEG[j];
                stamp(c, ['o' + art.slice(0, 2) + 'o'], 4 + lx, T + 12 + j);
            }
        }
        _head(c, 13, T + bob, face, accessory);
    } else if (pose === 'sleep') {
        stamp(c, BODY_SLEEP[frame % 2], 0, T + 9);
        _head(c, 10, T + 6, face, accessory);
    } else {
        // seduto: groom e play aggiungono solo una zampa
        stamp(c, TAIL_SIT[[0, 0, 1, 2, 2, 1][frame % 6]], 16, T + 11);
        stamp(c, BODY_SIT, 5, T + 10);
        _head(c, 5, T, face, accessory);
        if (pose === 'groom') stamp(c, PAW, 13, T + 7 + (frame % 2));
        if (pose === 'play') stamp(c, PAW, 16, T + (frame % 2 ? 5 : 8));
    }
    return c;
}

function hex(c) {
    return [parseInt(c.slice(1, 3), 16) / 255, parseInt(c.slice(3, 5), 16) / 255, parseInt(c.slice(5, 7), 16) / 255];
}

// Disegna una tela/sprite. x, y in celle; scale = pixel per cella.
function drawArt(cr, art, colors, x, y, scale, flip, alpha) {
    let runs = {};
    for (let j = 0; j < art.length; j++) {
        let row = art[j], w = row.length;
        for (let i = 0; i < w;) {
            let c = row[i], start = i;
            while (i < w && row[i] === c) i++;
            if (c === '.') continue;
            (runs[c] = runs[c] || []).push([flip ? w - i : start, j, i - start]);
        }
    }
    let ox = Math.round(x) * scale, oy = Math.round(y) * scale;
    for (let c in runs) {
        let col = colors[c] || PROP_COLORS[c];
        if (!col) continue;
        let [r, g, b] = hex(col);
        cr.setSourceRGBA(r, g, b, alpha === undefined ? 1 : alpha);
        for (let [i, j, n] of runs[c]) cr.rectangle(ox + i * scale, oy + j * scale, n * scale, scale);
        cr.fill();
    }
}
