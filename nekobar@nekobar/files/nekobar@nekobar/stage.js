// Il "palcoscenico": fa vivere il gatto in una striscia larga W celle.
// Pannello e popup usano due Stage diversi sullo stesso Pet.
// S = modulo sprites (passato da fuori, così il file si carica anche con cjs).

var WALK = 11;          // celle al secondo
var RUN = 26;
var GRAVITY = 90;

function rnd(a, b) {
    return a + Math.random() * (b - a);
}

var Stage = class Stage {
    constructor(S, pet) {
        this.S = S;
        this.pet = pet;
        this.W = 60;
        this.H = S.CAT_H;
        this.floor = 0;
        this.x = 10;
        this.y = 0;             // altezza del salto
        this.vy = 0;
        this.dir = 1;
        this.pose = 'sit';
        this.face = 'open';
        this.time = 0;
        this.blinkAt = 3;
        this.wantAt = 6;
        this.particles = [];
        this.yarn = null;
        this.bowl = null;
        this.fly = null;
        this.broom = null;
        this.pointer = null;    // x del mouse in celle, se è sopra
        this.act = { name: 'idle', left: 2 };
        this._lastKey = '';
    }

    resize(W, H) {
        this.W = Math.max(1, Math.floor(W));
        this.H = Math.max(1, Math.floor(H));
        this.x = this._clampX(this.x);
    }

    get maxX() {
        return Math.max(0, this.W - this.S.CAT_W);
    }

    get roomy() {
        return this.maxX > 8;
    }

    _clampX(x) {
        return Math.max(0, Math.min(this.maxX, x));
    }

    _start(name, left, extra) {
        if (name !== 'eat') this.bowl = null;
        if (name !== 'play') this.yarn = null;
        if (name !== 'fly') this.fly = null;
        this.act = Object.assign({ name, left }, extra || {});
    }

    // --- comandi -------------------------------------------------------
    eat() {
        let side = this.x + this.S.CAT_W / 2 < this.W / 2 ? 1 : -1;
        let bx = side > 0 ? Math.min(this.W - 9, this.x + 28) : Math.max(0, this.x - 11);
        this.yarn = null;
        this.bowl = { x: bx, left: 1 };
        this._start('eat', 4.5, { target: this._clampX(side > 0 ? bx - 19 : bx + 2), side });
    }

    play(atX) {
        this.bowl = null;
        let fromLeft = this.x > this.maxX / 2;
        let x = atX === undefined ? (fromLeft ? 0 : this.W - 6) : Math.max(0, Math.min(this.W - 6, atX - 3));
        this.yarn = { x, y: Math.min(12, this.H - 8), vx: (fromLeft ? 1 : -1) * rnd(12, 22), vy: 0 };
        this._start('play', 9, { cooldown: 0 });
    }

    love() {
        // Se dorme fa le fusa nel sonno, senza alzarsi
        if (!this._engaged && !this.pet.asleep) this._start('love', 2.2);
        this._puff('heart', 1);
        this._puff('heartS', 2);
    }

    tidy() {
        this.broom = { x: -7 };
    }

    // Va a nanna subito, qualunque cosa stia facendo
    rest() {
        this._start('idle', 0);
    }

    get _engaged() {
        return this.act.name === 'eat' || this.act.name === 'play';
    }

    greet() {
        this._start('wow', 1);
        this._hop(28);
    }

    refuse() {
        this._start('refuse', 1.6);
    }

    celebrate() {
        if (!this._engaged) this._start('love', 3);
        this._hop(30);
        this._puff('trophy', 1);
        this._puff('sparkle', 3);
    }

    // --- simulazione ---------------------------------------------------
    _hop(v) {
        if (this.y === 0) this.vy = v;
    }

    _puff(kind, n) {
        let cx = this.x + this.S.CAT_W / 2;
        for (let i = 0; i < n && this.particles.length < 14; i++) {
            this.particles.push({
                kind,
                x: cx + rnd(-13, 9),
                y: this.floor + rnd(8, 13),
                vx: rnd(-2, 2),
                vy: rnd(4, 8),
                left: rnd(1.1, 1.8)
            });
        }
    }

    _moveTo(target, speed, dt) {
        target = this._clampX(target);
        let d = target - this.x;
        if (Math.abs(d) < 1) return true;
        this.dir = d > 0 ? 1 : -1;
        this.x += this.dir * Math.min(Math.abs(d), speed * dt);
        this.pose = 'walk';
        this.face = 'open';
        return false;
    }

    _nextIdle() {
        let r = Math.random();
        if (this.roomy && r < 0.4) return this._start('wander', 12, { target: rnd(0, this.maxX) });
        if (r < 0.58) return this._start('groom', rnd(2.5, 5));
        if (this.roomy && r < 0.66 && this.pet.mood() !== 'sad') {
            this.fly = { x: rnd(5, this.W - 5), y: 12, t: 0 };
            return this._start('fly', 7);
        }
        if (r < 0.75) return this._start('stand', rnd(1.5, 3));
        return this._start('idle', rnd(3, 8));
    }

    // Restituisce true se bisogna ridisegnare
    tick(dt) {
        dt = Math.min(dt, 0.5);
        this.time += dt;
        let a = this.act;
        a.left -= dt;

        if (this.vy !== 0 || this.y > 0) {
            this.y += this.vy * dt;
            this.vy -= GRAVITY * dt;
            if (this.y <= 0) { this.y = 0; this.vy = 0; }
        }

        let busy = ['eat', 'play', 'love', 'refuse', 'wow'].indexOf(a.name) >= 0 && a.left > 0;
        if (this.pet.asleep && !busy) {
            if (a.name !== 'sleep') {
                this._start('sleep', 0);
                this.zAt = this.time + 1;
            }
            this.pose = 'sleep';
            this.face = 'sleep';
            if (this.time > this.zAt) {
                this.zAt = this.time + 2.4;
                this.particles.push({
                    kind: Math.random() < 0.5 ? 'zBig' : 'zSmall',
                    x: this.x + (this.dir > 0 ? 21 : 2), y: this.floor + 11,
                    vx: this.dir * 0.8, vy: 2.6, left: 2.2
                });
            }
        } else {
            if (a.name === 'sleep') this._start('groom', 2);
            this._behave(this.act, dt);
        }

        this._props(dt);
        return this._changed();
    }

    _behave(a, dt) {
        let mood = this.pet.mood();
        let calm = mood === 'sad' ? 'sad' : 'open';
        let following = ['idle', 'wander', 'groom', 'stand', 'fly'].indexOf(a.name) >= 0;

        // Come il vecchio Neko: se il mouse è qui vicino, lo rincorre.
        if (following && this.pointer !== null && this.roomy) {
            this.fly = null;
            if (this._moveTo(this.pointer - this.S.CAT_W / 2, RUN, dt)) {
                this.pose = 'sit';
                this.face = mood === 'sad' ? 'sad' : 'wow';
            }
            return;
        }

        switch (a.name) {
        case 'eat':
            if (a.target !== undefined && !this._moveTo(a.target, RUN, dt)) {
                a.left += dt;
                return;
            }
            a.target = undefined;
            this.dir = a.side;
            this.pose = 'stand';
            this.face = Math.floor(this.time * 5) % 2 ? 'eat' : 'happy';
            if (this.bowl) this.bowl.left = a.left / 4.5;
            if (a.left <= 0) {
                this.bowl = null;
                this._puff('heartS', 2);
                this._start('groom', 3);
            }
            return;

        case 'play': {
            let ball = this.yarn;
            if (a.left <= 0 || !ball) {
                this.yarn = null;
                this._puff('sparkS', 3);
                this._start('love', 1.8);
                return;
            }
            a.cooldown -= dt;
            let cat = this.x + this.S.CAT_W / 2, gap = ball.x + 3 - cat;
            if (Math.abs(gap) > 11 && this.roomy) {
                this._moveTo(ball.x + 3 - this.S.CAT_W / 2, RUN, dt);
                this.face = 'wow';
                if (Math.abs(gap) < 18 && Math.random() < 0.15) this._hop(24);
            } else {
                this.dir = gap >= 0 ? 1 : -1;
                this.pose = 'play';
                this.face = 'wow';
                if (a.cooldown <= 0 && ball.y < 3) {
                    a.cooldown = 0.7;
                    // Colpisce il gomitolo, evitando di incastrarlo in un angolo
                    let push = gap >= 0 ? 1 : -1;
                    if (ball.x < 6) push = 1;
                    if (ball.x > this.W - 12) push = -1;
                    ball.vx = push * rnd(24, 42);
                    ball.vy = rnd(14, 28);
                }
            }
            return;
        }

        case 'fly': {
            let f = this.fly;
            if (!f || a.left <= 0) {
                this.fly = null;
                break;
            }
            this.face = 'wow';
            if (this._moveTo(f.x - this.S.CAT_W / 2, WALK * 1.3, dt)) {
                this.pose = 'play';
                this.face = 'wow';
                if (Math.random() < 0.06) this._hop(26);
            }
            return;
        }

        case 'wander':
            if (this._moveTo(a.target, WALK, dt) || a.left <= 0) break;
            this.face = calm;
            return;

        case 'groom':
            this.pose = 'groom';
            this.face = 'lick';
            if (a.left <= 0) break;
            return;

        case 'love':
            this.pose = 'sit';
            this.face = 'happy';
            if (a.left <= 0) break;
            return;

        case 'refuse':
            this.pose = 'sit';
            this.face = 'blink';
            this.dir = Math.floor(this.time * 4) % 2 ? 1 : -1;
            if (a.left <= 0) break;
            return;

        case 'wow':
            this.pose = 'sit';
            this.face = 'wow';
            if (a.left <= 0) break;
            return;

        default:
            this.pose = a.name === 'stand' ? 'stand' : 'sit';
            this.face = calm;
            if (a.left <= 0) break;
            return;
        }
        this._nextIdle();
    }

    _props(dt) {
        for (let p of this.particles) {
            p.x += p.vx * dt;
            p.y += p.vy * dt;
            p.left -= dt;
        }
        this.particles = this.particles.filter(p => p.left > 0);

        let b = this.yarn;
        if (b) {
            b.x += b.vx * dt;
            b.y += b.vy * dt;
            b.vy -= GRAVITY * dt;
            if (b.y <= 0) { b.y = 0; b.vy = b.vy < -15 ? -b.vy * 0.5 : 0; }
            if (b.x < 0) { b.x = 0; b.vx = Math.abs(b.vx) * 0.7; }
            if (b.x > this.W - 6) { b.x = Math.max(0, this.W - 6); b.vx = -Math.abs(b.vx) * 0.7; }
            b.vx *= Math.exp(-0.9 * dt);
        }

        let f = this.fly;
        if (f) {
            f.t += dt;
            f.x += Math.sin(f.t * 1.1) * 14 * dt;
            f.x = Math.max(2, Math.min(this.W - 7, f.x));
            f.y = 13 + Math.sin(f.t * 3.3) * 2.5;
        }

        if (this.broom) {
            this.broom.x += 45 * dt;
            if (this.broom.x > this.W) {
                this.broom = null;
                for (let i = 0; i < 4; i++) {
                    this.particles.push({ kind: i % 2 ? 'sparkle' : 'sparkS', x: rnd(0, this.W - 5), y: this.floor + rnd(0, 9), vx: 0, vy: 2, left: rnd(0.6, 1.5) });
                }
            }
        }

        // Ogni tanto "pensa" a ciò di cui ha bisogno
        if (this.time > this.wantAt) {
            this.wantAt = this.time + 12;
            let need = this.pet.asleep ? null : this.pet.urgentNeed();
            if (need) this.want = { need, until: this.time + 4 };
        }
        if (this.want && (this.time > this.want.until || this.pet.asleep || this.pet.urgentNeed() !== this.want.need)) this.want = null;

        if (this.time > this.blinkAt + 0.18) this.blinkAt = this.time + rnd(2, 6);
    }

    get _shownFace() {
        return this.face === 'open' && this.time > this.blinkAt ? 'blink' : this.face;
    }

    get _frame() {
        let fps = { walk: 9, stand: 2, sit: 1.6, sleep: 0.7, groom: 4, play: 5 }[this.pose] || 2;
        return Math.floor(this.time * fps);
    }

    _changed() {
        let moving = this.particles.length || this.yarn || this.fly || this.broom || this.bowl;
        let key = [this.pose, this._frame % 12, this._shownFace, Math.round(this.x), Math.round(this.y), this.dir,
            this.pet.poops, this.pet.accessory, this.want ? this.want.need : ''].join('|');
        if (!moving && !this._wasMoving && key === this._lastKey) return false;
        this._wasMoving = !!moving;
        this._lastKey = key;
        return true;
    }

    // --- disegno -------------------------------------------------------
    draw(cr, coat, scale) {
        let S = this.S, colors = S.COATS[coat] || S.COATS.orange;
        let ground = this.H - this.floor;
        let put = (name, x, y, flip) => {
            let art = S.PROPS[name];
            S.drawArt(cr, art, {}, x, ground - art.length - Math.round(y), scale, flip);
        };

        for (let i = 0; i < this.pet.poops; i++) {
            let px = [this.W - 8, 1, this.W - 17][i];
            if (!this.broom || this.broom.x < px) put('poop', px, 0);
        }

        let cat = S.composeCat(this.pose, this._frame, this._shownFace, this.pet.accessory);
        S.drawArt(cr, cat, colors, this.x, ground - S.CAT_H - Math.round(this.y), scale, this.dir < 0);

        if (this.bowl) put(this.bowl.left > 0.6 ? 'bowl' : this.bowl.left > 0.15 ? 'bowlLow' : 'bowlNo', this.bowl.x, 0);
        if (this.yarn) put(Math.floor(this.yarn.x / 3) % 2 ? 'yarn1' : 'yarn0', this.yarn.x, this.yarn.y);
        if (this.fly) put(Math.floor(this.time * 7) % 2 ? 'flyA' : 'flyB', this.fly.x, this.fly.y);
        if (this.broom) put('broom', this.broom.x, Math.floor(this.time * 8) % 2);

        if (this.want) {
            let art = S.PROPS[this.wantIcon];
            let right = this.x + S.CAT_W + art[0].length < this.W;
            put(this.wantIcon, right ? this.x + S.CAT_W : this.x - art[0].length, 9 + Math.floor(this.time * 2) % 2);
        }
        for (let p of this.particles) put(p.kind, p.x, p.y - this.floor);
    }

    get wantIcon() {
        return { food: 'fish', fun: 'yarn0', love: 'heart', clean: 'broom', energy: 'zBig' }[this.want.need];
    }

    // Il punto (in celle) è sul gatto?
    hitsCat(cx, cy) {
        let top = this.H - this.floor - 18 - this.y;
        return cx >= this.x && cx <= this.x + this.S.CAT_W && cy >= top && cy <= this.H - this.floor;
    }
};
