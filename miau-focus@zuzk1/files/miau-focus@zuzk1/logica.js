var MINUTO = 60000;
var DURACION_MINIMA = 30 * MINUTO;
var DURACION_MAXIMA = 230 * MINUTO;
var TOLERANCIA = 5 * MINUTO;
var ENFOQUE_MINIMO = 5 * MINUTO;
var HUECO_SUSPENSION = 2 * MINUTO;
var MINUTOS_POR_DIA = 1440;

var ENFOQUE = 'enfoque';
var DESCANSO = 'descanso';

function fechaConMinutos(base, minutosDelDia, dias) {
    let f = new Date(base);
    return new Date(f.getFullYear(), f.getMonth(), f.getDate() + dias,
        Math.floor(minutosDelDia / 60), minutosDelDia % 60, 0, 0).getTime();
}

function minutosDelDia(instante) {
    let f = new Date(instante);
    return f.getHours() * 60 + f.getMinutes();
}

function limitar(base, propuesto, minimo, maximo) {
    let distancia = (propuesto - base + MINUTOS_POR_DIA) % MINUTOS_POR_DIA;
    if (distancia > maximo) distancia = distancia > (maximo + MINUTOS_POR_DIA) / 2 ? minimo : maximo;
    return (base + Math.max(minimo, distancia)) % MINUTOS_POR_DIA;
}

function limitarInicio(ahora, propuesto) {
    return limitar(minutosDelDia(ahora), propuesto, 0, DURACION_MAXIMA / MINUTO);
}

function limitarFin(inicio, propuesto) {
    return limitar(inicio, propuesto, DURACION_MINIMA / MINUTO, DURACION_MAXIMA / MINUTO);
}

function resolverInicio(ahora, inicio) {
    if (inicio === null) return ahora;
    let espera = (inicio - minutosDelDia(ahora) + MINUTOS_POR_DIA) % MINUTOS_POR_DIA;
    if (espera === 0 || espera > DURACION_MAXIMA / MINUTO) return ahora;
    let hoy = fechaConMinutos(ahora, inicio, 0);
    return hoy > ahora ? hoy : fechaConMinutos(ahora, inicio, 1);
}

function resolverFin(desde, fin) {
    let hoy = fechaConMinutos(desde, fin, 0);
    return hoy > desde ? hoy : fechaConMinutos(desde, fin, 1);
}

function calcularReparto(duracion) {
    if (duracion < DURACION_MINIMA - TOLERANCIA || duracion > DURACION_MAXIMA) return null;
    let descanso = Math.max(1, Math.round(duracion / MINUTO / 23)) * MINUTO;
    return { enfoque: Math.floor((duracion - descanso * 3) / 4), descanso: descanso };
}

function planear(ahora, inicio, fin) {
    let desde = resolverInicio(ahora, inicio);
    let hasta = resolverFin(desde, fin);
    let duracion = hasta - desde;
    let reparto = calcularReparto(duracion);
    let error = null;
    if (!reparto) error = duracion < DURACION_MINIMA - TOLERANCIA ? 'corto' : 'largo';
    return { desde: desde, hasta: hasta, reparto: reparto, error: error };
}

function colocar(bloques, primero, desde, hasta) {
    let instante = desde;
    for (let i = primero; i < bloques.length; i++) {
        bloques[i].inicio = instante;
        instante += bloques[i].duracion;
        bloques[i].fin = instante;
    }
    bloques[bloques.length - 1].fin = hasta;
}

function crearSesion(ahora, inicio, fin) {
    let plan = planear(ahora, inicio, fin);
    if (plan.error) return null;
    let bloques = [];
    for (let i = 0; i < 7; i++) {
        let tipo = i % 2 === 0 ? ENFOQUE : DESCANSO;
        bloques.push({ tipo: tipo, duracion: plan.reparto[tipo], hecho: false });
    }
    colocar(bloques, 0, plan.desde, plan.hasta);
    return {
        estado: plan.desde > ahora ? 'espera' : 'corriendo',
        inicio: plan.desde,
        fin: plan.hasta,
        actual: 0,
        restante: 0,
        ultimo: ahora,
        bloques: bloques
    };
}

function avanzar(sesion, ahora) {
    let evento = null;
    let hueco = ahora - sesion.ultimo > HUECO_SUSPENSION;

    if (sesion.estado === 'pausa') {
        if (ahora >= sesion.fin) {
            sesion.estado = 'terminada';
            evento = 'terminada';
        }
        return evento;
    }

    if (sesion.estado === 'espera' && ahora >= sesion.inicio) {
        sesion.estado = 'corriendo';
        evento = 'bloque';
    }

    if (sesion.estado === 'corriendo') {
        while (ahora >= sesion.bloques[sesion.actual].fin) {
            let bloque = sesion.bloques[sesion.actual];
            if (!hueco) bloque.hecho = true;
            if (sesion.actual === sesion.bloques.length - 1) {
                sesion.estado = 'terminada';
                evento = 'terminada';
                break;
            }
            sesion.actual++;
            evento = 'bloque';
        }
    }

    sesion.ultimo = ahora;
    return evento;
}

function pausar(sesion, ahora) {
    if (sesion.estado !== 'corriendo') return;
    sesion.restante = Math.max(0, sesion.bloques[sesion.actual].fin - ahora);
    sesion.estado = 'pausa';
}

function reanudar(sesion, ahora) {
    if (sesion.estado !== 'pausa') return null;
    let disponible = sesion.fin - ahora;
    if (disponible < MINUTO) {
        sesion.estado = 'terminada';
        return 'terminada';
    }

    let bloques = sesion.bloques;
    let i = sesion.actual;
    let avance = sesion.restante / (bloques[i].referencia || bloques[i].duracion);
    let total = () => Math.max(1, bloques.slice(i + 1).reduce((s, b) => s + b.duracion, sesion.restante));
    let enfoqueEscalado = () => {
        let ultimo = bloques[bloques.length - 1];
        return ultimo.duracion * Math.min(1, disponible / total());
    };
    let minimoBloques = bloques[i].tipo === ENFOQUE ? i + 1 : i + 2;
    while (bloques.length > minimoBloques && enfoqueEscalado() < ENFOQUE_MINIMO)
        bloques.splice(bloques.length - 2, 2);

    let escala = disponible / total();
    bloques[i].duracion = Math.floor(sesion.restante * escala);
    if (avance > 0) bloques[i].referencia = bloques[i].duracion / avance;
    for (let j = i + 1; j < bloques.length; j++)
        bloques[j].duracion = Math.floor(bloques[j].duracion * escala);

    colocar(bloques, i, ahora, sesion.fin);
    sesion.restante = 0;
    sesion.ultimo = ahora;
    sesion.estado = 'corriendo';
    return null;
}

function restanteDe(sesion, ahora) {
    if (sesion.estado === 'pausa') return sesion.restante;
    if (sesion.estado === 'espera') return Math.max(0, sesion.inicio - ahora);
    if (sesion.estado === 'corriendo') return Math.max(0, sesion.bloques[sesion.actual].fin - ahora);
    return 0;
}

function formatoRestante(ms) {
    let s = Math.ceil(ms / 1000);
    let dos = n => String(n).padStart(2, '0');
    let h = Math.floor(s / 3600);
    let m = Math.floor(s % 3600 / 60);
    return h > 0 ? h + ':' + dos(m) + ':' + dos(s % 60) : dos(m) + ':' + dos(s % 60);
}

function progresoDe(sesion, ahora) {
    if (sesion.estado === 'espera') return 1;
    let bloque = sesion.bloques[sesion.actual];
    let duracion = bloque.referencia || bloque.duracion;
    return duracion > 0 ? Math.min(1, restanteDe(sesion, ahora) / duracion) : 0;
}
