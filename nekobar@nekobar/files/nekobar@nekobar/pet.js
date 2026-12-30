// Logica del tamagotchi: nessuna dipendenza da Cinnamon, così si può testare con cjs.
// Il gattino non muore mai: se trascurato mette solo il broncio.

// Marcatore per l'estrazione dei testi (xgettext): qui restituisce la stringa così
// com'è, la traduzione vera avviene in applet.js al momento di mostrarla.
function _(text) {
    return text;
}

var NEEDS = {
    food:   { label: _('Food'),   perHour: 9,  want: 'fish' },
    fun:    { label: _('Fun'),   perHour: 12, want: 'yarn0' },
    love:   { label: _('Cuddles'), perHour: 8,  want: 'heart' },
    clean:  { label: _('Hygiene'), perHour: 4,  want: 'broom' },
    energy: { label: _('Energy'), perHour: 7,  want: 'zBig' }
};

var HOUR = 3600;
var AWAY_AFTER = 600;        // oltre 10 minuti senza aggiornamenti il PC era spento/sospeso
var AWAY_RATE = 0.3;         // mentre sei via i bisogni calano piano...
var AWAY_FLOOR = 25;         // ...e mai sotto questa soglia
var SLEEP_PER_HOUR = 60;
var POOP_EVERY = 4 * HOUR;
var MAX_POOPS = 3;
var LOW = 25;

function clamp(v) {
    return Math.max(0, Math.min(100, v));
}

function levelForXp(xp) {
    return Math.floor((1 + Math.sqrt(1 + xp / 5)) / 2);
}

function xpForLevel(level) {
    return 20 * level * (level - 1);
}

var Pet = class Pet {
    constructor(saved, now) {
        this.pace = 1;
        this.restore(saved, now);
    }

    // Riparte da un salvataggio (o da zero se saved è null)
    restore(saved, now) {
        let s = saved && typeof saved === 'object' ? saved : {};
        let num = (v, def) => (typeof v === 'number' && isFinite(v) ? v : def);
        this.born = num(s.born, now);
        this.last = num(s.last, now);
        this.food = clamp(num(s.food, 70));
        this.fun = clamp(num(s.fun, 70));
        this.love = clamp(num(s.love, 60));
        this.clean = clamp(num(s.clean, 100));
        this.energy = clamp(num(s.energy, 90));
        this.xp = Math.max(0, num(s.xp, 0));
        this.poops = Math.max(0, Math.min(MAX_POOPS, Math.floor(num(s.poops, 0))));
        this.digest = Math.max(0, num(s.digest, 0));
        this.asleep = s.asleep === true;
        this.awakeUntil = num(s.awakeUntil, 0);
        this.accessory = typeof s.accessory === 'string' ? s.accessory : 'none';
    }

    serialize() {
        let { born, last, food, fun, love, clean, energy, xp, poops, digest, asleep, awakeUntil, accessory } = this;
        return { version: 1, born, last, food, fun, love, clean, energy, xp, poops, digest, asleep, awakeUntil, accessory };
    }

    get level() {
        return levelForXp(this.xp);
    }

    // Progresso 0..1 verso il livello successivo
    get levelProgress() {
        let a = xpForLevel(this.level), b = xpForLevel(this.level + 1);
        return (this.xp - a) / (b - a);
    }

    ageDays(now) {
        return Math.max(0, Math.floor((now - this.born) / (24 * HOUR)));
    }

    // Fa passare il tempo. "hour" è l'ora locale (0-23), per le abitudini notturne.
    advance(now, hour) {
        let dt = now - this.last;
        this.last = now;
        if (!(dt > 0)) return;

        let away = dt > AWAY_AFTER;
        let hours = dt / HOUR;
        let rate = this.pace * (away ? AWAY_RATE : 1);

        for (let key in NEEDS) {
            if (key === 'energy') continue;
            let slow = this.asleep ? 0.5 : 1;
            let next = this[key] - NEEDS[key].perHour * rate * slow * hours;
            if (away) next = Math.max(next, Math.min(this[key], AWAY_FLOOR));
            this[key] = clamp(next);
        }

        if (this.asleep || away) this.energy = clamp(this.energy + SLEEP_PER_HOUR * hours);
        else this.energy = clamp(this.energy - NEEDS.energy.perHour * rate * hours);

        this.digest += dt * rate * (this.asleep ? 0.5 : 1);
        if (this.digest >= POOP_EVERY) {
            this.digest = 0;
            if (this.poops < MAX_POOPS) {
                this.poops++;
                this.clean = clamp(this.clean - 25);
            }
        }

        let night = hour >= 23 || hour < 7;
        if (this.asleep) {
            if (this.energy >= 100) this.asleep = false;
        } else if (now >= this.awakeUntil && this.energy < (night ? 70 : 12)) {
            this.asleep = true;
        }
    }

    _gain(key, amount) {
        let before = this[key];
        this[key] = clamp(before + amount);
        // L'esperienza dipende dal bisogno soddisfatto: cliccare a vuoto non serve.
        this.xp += (this[key] - before) / 6;
        return this[key] - before;
    }

    _wake(now) {
        this.asleep = false;
        this.awakeUntil = now + 15 * 60;
    }

    // Ogni azione restituisce { ok, text }
    feed(now) {
        if (this.food > 92) return { ok: false, text: _("I'm completely full, thank you!") };
        this._wake(now);
        this._gain('food', 35);
        return { ok: true, text: _('Nom nom nom!') };
    }

    play(now) {
        if (this.energy < 12) return { ok: false, text: _('Too tired to play… *yawn*') };
        this._wake(now);
        this._gain('fun', 25);
        this.energy = clamp(this.energy - 5);
        return { ok: true, text: _('The yarn ball! Get it!') };
    }

    pet() {
        this._gain('love', 12);
        return { ok: true, text: this.asleep ? _('Zzz… purr… zzz…') : _('Purrrrr…') };
    }

    tidy() {
        if (this.poops === 0 && this.clean > 92) return { ok: false, text: _("It's already sparkling clean!") };
        this.poops = 0;
        this._gain('clean', 100);
        return { ok: true, text: _('Mmm, it smells so fresh!') };
    }

    toggleSleep(now) {
        if (this.asleep) {
            this._wake(now);
            return { ok: true, text: _('*stretches* Good morning!') };
        }
        if (this.energy > 95) return { ok: false, text: _("I'm not sleepy at all!") };
        this.asleep = true;
        return { ok: true, text: _('Good night…') };
    }

    // Il bisogno più urgente sotto soglia, o null
    urgentNeed(threshold) {
        let worst = null;
        for (let key in NEEDS) {
            if (key === 'energy' && this.asleep) continue;
            if (this[key] < (threshold === undefined ? LOW : threshold) && (!worst || this[key] < this[worst])) worst = key;
        }
        return worst;
    }

    mood() {
        if (this.asleep) return 'sleep';
        if (this.urgentNeed()) return 'sad';
        let avg = (this.food + this.fun + this.love + this.clean + this.energy) / 5;
        return avg > 70 ? 'happy' : 'ok';
    }

    statusText() {
        if (this.asleep) return _('Sleeping… zzz');
        switch (this.urgentNeed()) {
        case 'food': return _("I'm hungry as a wolf. Well, as a cat!");
        case 'fun': return _("I'm bored… shall we play?");
        case 'love': return _('Can I have a cuddle?');
        case 'clean': return _("There's a funny smell in here…");
        case 'energy': return _("I can't keep my eyes open…");
        }
        return this.mood() === 'happy' ? _("I'm a happy kitty!") : _('Meow!');
    }
};
