// La cameretta disegnata dietro al gatto nel popup. Unità: celle.

function rect(cr, s, color, x, y, w, h) {
    let n = parseInt(color.slice(1), 16);
    cr.setSourceRGB((n >> 16 & 255) / 255, (n >> 8 & 255) / 255, (n & 255) / 255);
    cr.rectangle(x * s, y * s, w * s, h * s);
    cr.fill();
}

function skyFor(hour) {
    if (hour < 6 || hour >= 21) return { top: '#141a3c', low: '#263064', night: true };
    if (hour < 8) return { top: '#f7a58b', low: '#ffd9a8', night: false };
    if (hour >= 18) return { top: '#6a4c93', low: '#ff9a76', night: false };
    return { top: '#7cc8f5', low: '#c9ecff', night: false };
}

// opts: { hour, month (0-11), time (s), dark }
function drawRoom(cr, S, W, H, floor, s, opts) {
    let ground = H - floor;
    let sky = skyFor(opts.hour);

    rect(cr, s, '#f6d9d5', 0, 0, W, H);
    for (let x = 3; x < W; x += 8) rect(cr, s, '#f2cdc9', x, 0, 3, ground - 4);
    rect(cr, s, '#fff4ea', 0, ground - 5, W, 2);

    // pavimento
    rect(cr, s, '#c98f63', 0, ground - 3, W, H - ground + 3);
    rect(cr, s, '#b57c52', 0, ground - 3, W, 1);
    for (let x = 6; x < W; x += 16) rect(cr, s, '#b57c52', x, ground - 2, 1, 3);
    for (let x = 14; x < W; x += 16) rect(cr, s, '#b57c52', x, ground + 1, 1, H - ground);

    // tappeto
    let rw = Math.min(50, W - 12), rx = Math.floor((W - rw) / 2);
    rect(cr, s, '#7fb8ad', rx, ground - 1, rw, 4);
    rect(cr, s, '#a8d8cc', rx + 1, ground, rw - 2, 1);
    for (let x = rx; x < rx + rw; x += 2) rect(cr, s, '#dff3ec', x, ground + 3, 1, 1);

    // finestra
    let wx = 8, wy = 4, ww = 22, wh = 15;
    rect(cr, s, '#8a5a3c', wx - 1, wy - 1, ww + 2, wh + 2);
    rect(cr, s, sky.top, wx, wy, ww, wh);
    rect(cr, s, sky.low, wx, wy + 9, ww, wh - 9);
    if (sky.night) {
        for (let [i, [sx, sy]] of [[2, 2], [7, 5], [5, 10], [13, 8], [18, 12], [10, 2]].entries()) {
            if ((Math.floor(opts.time) + i) % 5) rect(cr, s, '#ffffff', wx + sx, wy + sy, 1, 1);
        }
        S.drawArt(cr, S.PROPS.moon, {}, wx + 16, wy + 2, s);
    } else {
        S.drawArt(cr, S.PROPS.sun, {}, wx + 15, wy + 2, s);
        let cx = Math.floor(opts.time * 0.6) % (ww - 7);
        rect(cr, s, '#ffffff', wx + cx + 1, wy + 7, 4, 1);
        rect(cr, s, '#ffffff', wx + cx, wy + 8, 7, 1);
    }
    if (opts.month === 11 || opts.month <= 1) {
        for (let i = 0; i < 9; i++) {
            let fx = (i * 7 + Math.floor(opts.time * 0.7 + i)) % ww;
            let fy = Math.floor(opts.time * (2 + i % 3) + i * i * 4 + i) % wh;
            rect(cr, s, '#ffffff', wx + fx, wy + fy, 1, 1);
        }
        rect(cr, s, '#ffffff', wx, wy + wh - 1, ww, 1);
    }
    rect(cr, s, '#8a5a3c', wx + ww / 2, wy, 1, wh);
    rect(cr, s, '#8a5a3c', wx, wy + 7, ww, 1);
    rect(cr, s, '#a56f4c', wx - 2, wy + wh, ww + 4, 1);

    // quadretto col pesce
    let qx = W - 24;
    rect(cr, s, '#8a5a3c', qx, 5, 15, 10);
    rect(cr, s, '#fff8ec', qx + 1, 6, 13, 8);
    S.drawArt(cr, S.PROPS.fish, {}, qx + 3, 8, s);
}

function drawDark(cr, W, H, s) {
    cr.setSourceRGBA(0.06, 0.07, 0.22, 0.45);
    cr.rectangle(0, 0, W * s, H * s);
    cr.fill();
}
