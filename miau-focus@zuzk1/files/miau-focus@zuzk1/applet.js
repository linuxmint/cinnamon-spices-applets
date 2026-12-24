const Applet = imports.ui.applet;
const Clutter = imports.gi.Clutter;
const Extension = imports.ui.extension;
const Gettext = imports.gettext;
const Gio = imports.gi.Gio;
const GLib = imports.gi.GLib;
const Main = imports.ui.main;
const MessageTray = imports.ui.messageTray;
const Pango = imports.gi.Pango;
const PopupMenu = imports.ui.popupMenu;
const Settings = imports.ui.settings;
const St = imports.gi.St;

const Logica = Extension.getCurrentExtension().imports.logica;

const UUID = 'miau-focus@zuzk1';
const MINUTOS_POR_DIA = 1440;
const TAMANO_GATO = 96;
const TAMANO_ARO = 150;
const MARGEN_X = 12;
const MARGEN_Y = 6;
const MS_EN_GESTO = 16;
const MS_EN_CALMA = 42;
const GESTOS_DEL_GATO = {
    espera: ['orejas', 'ladear', 'colear', 'estirar'],
    enfoque: ['orejas', 'ladear', 'colear'],
    descanso: ['orejas', 'ladear', 'colear', 'estirar']
};
const PAUSAS_DEL_GATO = { espera: [2500, 3000], enfoque: [9000, 8000], descanso: [2500, 3000] };
const VERDE_DESCANSO = [0.3, 0.78, 0.33];

Gettext.bindtextdomain(UUID, GLib.get_home_dir() + '/.local/share/locale');

function _(texto) {
    return Gettext.dgettext(UUID, texto);
}

class AnchoFijo {
    constructor(etiqueta) {
        this._etiqueta = etiqueta;
        this._clave = '';
        etiqueta.add_style_class_name('miau-digitos');
    }

    poner(texto) {
        let etiqueta = this._etiqueta;
        if (texto && etiqueta.get_stage()) {
            etiqueta.ensure_style();
            let patron = texto.replace(/[0-9]/g, '0');
            let clave = patron + '|' + etiqueta.clutter_text.get_font_name();
            if (clave !== this._clave) {
                etiqueta.set_width(-1);
                let ancho = 0;
                for (let n = 0; n < 10; n++) {
                    etiqueta.set_text(patron.replace(/0/g, String(n)));
                    ancho = Math.max(ancho, etiqueta.get_preferred_width(-1)[1]);
                }
                etiqueta.set_width(Math.ceil(ancho));
                this._clave = clave;
            }
        }
        etiqueta.set_text(texto);
    }
}

class NumeroEditable {
    constructor(maximo, alEscribir) {
        this._maximo = maximo;
        this._alEscribir = alEscribir;
        this._ultimoClic = 0;
        this._editando = false;
        this.actor = new St.Widget({ layout_manager: new Clutter.BinLayout(), reactive: true, track_hover: true, style_class: 'miau-cifra' });
        let centrado = { x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER, x_expand: true, y_expand: true };
        this._numero = new St.Label(Object.assign({ style_class: 'miau-numero' }, centrado));
        this._campo = new St.Entry(Object.assign({ style_class: 'miau-numero miau-campo' }, centrado));
        this.actor.add_child(this._numero);
        this.actor.add_child(this._campo);
        let texto = this._campo.clutter_text;
        texto.max_length = 2;
        texto.x_align = Clutter.ActorAlign.CENTER;
        texto.connect('activate', () => this._terminar(true, this.alSoltar));
        texto.connect('key-focus-out', () => this._terminar(true, null));
        texto.connect('key-press-event', (actor, evento) => this._alTeclear(evento));
        this.actor.connect('button-press-event', (actor, evento) => this._alPulsar(evento));
        this._mostrarCampo(false);
    }

    _mostrarCampo(visible) {
        this._campo.opacity = visible ? 255 : 0;
        this._numero.opacity = visible ? 0 : 255;
        this._campo.reactive = this._campo.can_focus = visible;
        this._campo.clutter_text.reactive = visible;
    }

    _alPulsar(evento) {
        if (this._editando || evento.get_button() !== 1) return Clutter.EVENT_PROPAGATE;
        let ahora = evento.get_time();
        let doble = ahora - this._ultimoClic <= Clutter.Settings.get_default().double_click_time;
        this._ultimoClic = doble ? 0 : ahora;
        if (doble) this.editar();
        return Clutter.EVENT_STOP;
    }

    _alTeclear(evento) {
        let tecla = evento.get_key_symbol();
        if (tecla === Clutter.KEY_Escape) {
            this._terminar(false, this.alSoltar);
            return Clutter.EVENT_STOP;
        }
        if (tecla === Clutter.KEY_Tab && this.siguiente) {
            this._terminar(true, () => this.siguiente.editar());
            return Clutter.EVENT_STOP;
        }
        let letra = evento.get_key_unicode();
        let escrita = typeof letra === 'string' ? letra : String.fromCodePoint(letra || 0);
        return /^[^0-9\x00-\x1f\x7f]$/.test(escrita) ? Clutter.EVENT_STOP : Clutter.EVENT_PROPAGATE;
    }

    editar() {
        this._editando = true;
        this._campo.set_text(this._numero.get_text());
        this._mostrarCampo(true);
        this._campo.grab_key_focus();
        this._campo.clutter_text.set_selection(0, -1);
    }

    _terminar(guardar, moverFoco) {
        if (!this._editando) return;
        this._editando = false;
        let escrito = this._campo.get_text().trim();
        if (guardar && /^[0-9]{1,2}$/.test(escrito)) this._alEscribir(Math.min(parseInt(escrito, 10), this._maximo));
        if (moverFoco) moverFoco();
        this._mostrarCampo(false);
    }

    confirmar() {
        this._terminar(true, null);
    }

    poner(valor) {
        this._numero.set_text(String(valor).padStart(2, '0'));
    }
}

class SelectorHora {
    constructor(titulo, alCambiar) {
        this.minutos = 0;
        this._alCambiar = alCambiar;
        this.actor = new St.BoxLayout({ vertical: true, style_class: 'miau-columna' });
        this.actor.add(new St.Label({ text: titulo, style_class: 'miau-nota' }), { x_align: St.Align.MIDDLE, x_fill: false });
        let fila = new St.BoxLayout({ style_class: 'miau-selector' });
        this._hora = this._columna(fila, 60, 60);
        fila.add(new St.Label({ text: ':', style_class: 'miau-numero', style: 'min-width: 0;' }), { y_align: St.Align.MIDDLE, y_fill: false });
        this._minuto = this._columna(fila, 5, 1);
        this._hora.siguiente = this._minuto;
        this.actor.add(fila, { x_align: St.Align.MIDDLE, x_fill: false });
    }

    _columna(fila, paso, pasoRueda) {
        let caja = new St.BoxLayout({ vertical: true, reactive: true });
        let numero = new NumeroEditable(paso === 60 ? 23 : 59, valor => this._alCambiar(paso === 60
            ? valor * 60 + this.minutos % 60
            : Math.floor(this.minutos / 60) * 60 + valor));
        caja.add_actor(this._flecha('pan-up-symbolic', 1, paso));
        caja.add(numero.actor, { x_align: St.Align.MIDDLE, x_fill: false });
        caja.add_actor(this._flecha('pan-down-symbolic', -1, paso));
        caja.connect('scroll-event', (actor, event) => {
            let direccion = event.get_scroll_direction();
            if (direccion === Clutter.ScrollDirection.UP) this._mover(1, pasoRueda);
            else if (direccion === Clutter.ScrollDirection.DOWN) this._mover(-1, pasoRueda);
            return Clutter.EVENT_STOP;
        });
        fila.add_actor(caja);
        return numero;
    }

    _flecha(icono, sentido, paso) {
        let boton = new St.Button({ style_class: 'miau-flecha', can_focus: true });
        boton.set_child(new St.Icon({ icon_name: icono, icon_type: St.IconType.SYMBOLIC, icon_size: 14 }));
        boton.connect('clicked', () => this._mover(sentido, paso));
        return boton;
    }

    _mover(sentido, paso) {
        let total = this.minutos;
        if (paso === 60) total += sentido * 60;
        else total = sentido > 0 ? (Math.floor(total / paso) + 1) * paso : (Math.ceil(total / paso) - 1) * paso;
        this._alCambiar((total + MINUTOS_POR_DIA) % MINUTOS_POR_DIA);
    }

    poner(minutos) {
        this.minutos = minutos;
        this._hora.poner(Math.floor(minutos / 60));
        this._minuto.poner(minutos % 60);
    }

    alSoltar(accion) {
        this._hora.alSoltar = this._minuto.alSoltar = accion;
    }

    confirmar() {
        this._hora.confirmar();
        this._minuto.confirmar();
    }
}

const SOMBREADOR = `
uniform sampler2D tex;
uniform float cabeza;
uniform float oreja_izq;
uniform float oreja_der;
uniform float cola;
uniform float punta;
uniform float estirar;
uniform float aire;
uniform float marco_ancho;
uniform float marco_alto;
uniform float borde;

vec2 girar(vec2 p, vec2 centro, float angulo) {
    vec2 d = p - centro;
    float c = cos(angulo);
    float s = sin(angulo);
    return centro + vec2(c * d.x + s * d.y, c * d.y - s * d.x);
}

vec4 leer(vec2 p) {
    vec2 px = (p * LADO + (vec2(MARGEN_X, MARGEN_Y) + borde)) - 0.5;
    vec2 base = floor(px);
    vec2 f = px - base;
    vec2 paso = 1.0 / vec2(marco_ancho, marco_alto);
    vec2 uv = (base + 0.5) * paso;
    vec4 arriba = mix(texture2D(tex, uv), texture2D(tex, uv + vec2(paso.x, 0.0)), f.x);
    vec4 abajo = mix(texture2D(tex, uv + vec2(0.0, paso.y)), texture2D(tex, uv + paso), f.x);
    return mix(arriba, abajo, f.y);
}

float frontera(float y) {
    return mix(0.70, 0.76, smoothstep(0.58, 0.76, y));
}

void main() {
    vec2 p = (cogl_tex_coord_in[0].st * vec2(marco_ancho, marco_alto) - (vec2(MARGEN_X, MARGEN_Y) + borde)) / LADO;

    float altura = clamp(1.0 - p.y, 0.0, 1.1);
    float crece = estirar + aire * smoothstep(0.05, 0.6, altura);
    p.y = 1.0 - (1.0 - p.y) / (1.0 + crece);
    p.x = 0.445 + (p.x - 0.445) * (1.0 + 0.55 * estirar - 0.8 * aire * smoothstep(0.35, 0.7, p.y));

    float largo = 1.0 - smoothstep(0.30, 0.82, p.y);
    vec2 q = girar(p, vec2(0.76, 0.82), cola * largo + punta * largo * largo);
    vec4 rabo = vec4(0.0);
    if (q.y > 0.28 && q.x > frontera(q.y)) rabo = leer(q);

    float cuello = 1.0 - smoothstep(0.22, 0.66, p.y);
    p = girar(p, vec2(0.445, 0.46), cabeza * cuello);
    float alto = 1.0 - smoothstep(0.02, 0.17, p.y);
    float izq = alto * (1.0 - smoothstep(0.36, 0.44, p.x));
    float der = alto * smoothstep(0.45, 0.53, p.x);
    p = girar(p, vec2(0.30, 0.15), oreja_izq * izq);
    p = girar(p, vec2(0.59, 0.15), oreja_der * der);
    vec4 cuerpo = vec4(0.0);
    if (p.x < frontera(p.y) || p.y > 0.80) cuerpo = leer(p);

    cogl_color_out = cogl_color_in * (cuerpo + rabo * (1.0 - cuerpo.a));
}
`;

class Resorte {
    constructor(rigidez, freno) {
        this._rigidez = rigidez;
        this._freno = freno;
        this.soltar();
    }

    soltar() {
        this.valor = 0;
        this.meta = 0;
        this._velocidad = 0;
    }

    quieto() {
        if (this.meta !== 0 || Math.abs(this.valor) > 0.0005 || Math.abs(this._velocidad) > 0.005) return false;
        this.valor = this._velocidad = 0;
        return true;
    }

    avanzar(dt) {
        let pasos = Math.ceil(dt / 0.008);
        let h = dt / pasos;
        for (let i = 0; i < pasos; i++) {
            this._velocidad += (this._rigidez * (this.meta - this.valor) - this._freno * this._velocidad) * h;
            this.valor += this._velocidad * h;
        }
    }
}

class Gato {
    constructor(ruta) {
        this._ruta = ruta;
        this._reloj = 0;
        this._ritmo = 0;
        this._enviados = {};
        this._espera = 0;
        this._tema = '';
        this._quieto = null;
        this._ultimo = '';
        this.modo = 'espera';
        this._resortes = {
            cabeza: new Resorte(38, 11),
            oreja_izq: new Resorte(420, 26),
            oreja_der: new Resorte(420, 26),
            vaiven: new Resorte(14, 7),
            estirar: new Resorte(34, 10)
        };
        this._listaResortes = Object.values(this._resortes);

        let ancho = TAMANO_GATO + 2 * MARGEN_X;
        let alto = TAMANO_GATO + MARGEN_Y;
        this.actor = new St.Widget({ layout_manager: new Clutter.BinLayout(), width: ancho, height: alto });
        this._lienzo = new St.Widget({ layout_manager: new Clutter.FixedLayout(), width: ancho, height: alto });
        this._dibujo = new St.Icon({ icon_type: St.IconType.FULLCOLOR, icon_size: TAMANO_GATO, x: MARGEN_X, y: MARGEN_Y });
        this._lienzo.add_child(this._dibujo);
        this.actor.add_child(this._lienzo);

        let medidas = { MARGEN_X, MARGEN_Y, LADO: TAMANO_GATO };
        let codigo = SOMBREADOR;
        for (let nombre in medidas) codigo = codigo.replace(new RegExp(nombre, 'g'), medidas[nombre].toFixed(1));
        this._efecto = new Clutter.ShaderEffect({ shader_type: Clutter.ShaderType.FRAGMENT_SHADER });
        this._efecto.set_shader_source(codigo);
        this._efecto.set_uniform_value('tex', 0);
        this._efecto.set_enabled(false);
        this._lienzo.add_effect(this._efecto);
    }

    icono(nombre) {
        return new Gio.FileIcon({ file: Gio.file_new_for_path(this._ruta + '/' + nombre + '.png') });
    }

    ponerTema(tema) {
        if (tema === this._tema) return;
        this._tema = tema;
        this._dibujo.set_gicon(this.icono(tema));
    }

    atenuar(quieto) {
        if (quieto === this._quieto) return;
        this._quieto = quieto;
        this.actor.ease({ opacity: quieto ? 110 : 255, duration: 350, mode: Clutter.AnimationMode.EASE_IN_OUT_QUAD });
    }

    brincar() {
        this.actor.ease({
            translation_y: -12,
            duration: 160,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            onComplete: () => this.actor.ease({ translation_y: 0, duration: 260, mode: Clutter.AnimationMode.EASE_OUT_BOUNCE })
        });
    }

    animar(activo) {
        if (activo && !this._reloj) {
            this._inicio = this._previo = GLib.get_monotonic_time();
            this._enviados = {};
            this._efecto.set_enabled(true);
            this._ponerValores(0);
            this._latir(MS_EN_CALMA);
            this._programar(1200);
        } else if (!activo && this._reloj) {
            GLib.source_remove(this._reloj);
            this._reloj = 0;
            this._cancelarEspera();
            this._soltar();
            this._efecto.set_enabled(false);
        }
    }

    _latir(ms) {
        if (this._reloj) {
            if (ms === this._ritmo) return;
            GLib.source_remove(this._reloj);
        }
        this._ritmo = ms;
        this._reloj = GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => this._cuadro());
    }

    _cuadro() {
        let ahora = GLib.get_monotonic_time();
        let dt = Math.min((ahora - this._previo) / 1000000, 0.05);
        this._previo = ahora;
        let enGesto = false;
        for (let resorte of this._listaResortes) {
            if (resorte.quieto()) continue;
            resorte.avanzar(dt);
            enGesto = true;
        }
        this._ponerValores((ahora - this._inicio) / 1000000);
        if (enGesto || this._ritmo === MS_EN_CALMA) return GLib.SOURCE_CONTINUE;
        this._reloj = 0;
        this._latir(MS_EN_CALMA);
        return GLib.SOURCE_REMOVE;
    }

    _enviar(nombre, valor) {
        if (this._enviados[nombre] === valor) return;
        this._enviados[nombre] = valor;
        this._efecto.set_uniform_value(nombre, valor + 1e-7);
    }

    _ponerValores(t) {
        let r = this._resortes;
        let entrada = Math.min(t / 1.5, 1);
        let amplitud = (0.06 + r.vaiven.valor) * entrada;
        this._enviar('cabeza', r.cabeza.valor + 0.008 * Math.sin(t * 0.9) * entrada);
        this._enviar('oreja_izq', r.oreja_izq.valor);
        this._enviar('oreja_der', r.oreja_der.valor);
        this._enviar('cola', amplitud * Math.sin(t * 1.9));
        this._enviar('punta', amplitud * 1.7 * Math.sin(t * 1.9 - 1.1));
        this._enviar('estirar', r.estirar.valor);
        this._enviar('aire', 0.011 * Math.sin(t * 1.9) * entrada);
        let [listo, ancho, alto] = this._efecto.get_target_size();
        this._enviar('marco_ancho', listo ? ancho : this._lienzo.width);
        this._enviar('marco_alto', listo ? alto : this._lienzo.height);
        this._enviar('borde', listo ? Math.floor((ancho - this._lienzo.width) / 2) : 0);
        this._efecto.queue_repaint();
    }

    _soltar() {
        for (let resorte of this._listaResortes) resorte.soltar();
    }

    _cancelarEspera() {
        if (this._espera) GLib.source_remove(this._espera);
        this._espera = 0;
    }

    _tras(ms, accion) {
        this._cancelarEspera();
        this._espera = GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
            this._espera = 0;
            accion();
            return GLib.SOURCE_REMOVE;
        });
    }

    _programar(ms) {
        this._tras(ms, () => this.hacer(this._elegir()));
    }

    _elegir() {
        let opciones = GESTOS_DEL_GATO[this.modo].filter(gesto => gesto !== this._ultimo);
        return opciones[Math.floor(Math.random() * opciones.length)];
    }

    hacer(gesto) {
        this._ultimo = gesto;
        this._pasos(this['_' + gesto](), 0);
    }

    _pasos(pasos, i) {
        if (i === pasos.length) {
            let [minimo, extra] = PAUSAS_DEL_GATO[this.modo];
            this._programar(minimo + Math.random() * extra);
            return;
        }
        let [ms, metas] = pasos[i];
        for (let nombre in metas) this._resortes[nombre].meta = metas[nombre];
        if (this._reloj) this._latir(MS_EN_GESTO);
        this._tras(ms, () => this._pasos(pasos, i + 1));
    }

    _orejas() {
        let cual = Math.floor(Math.random() * 3);
        let mover = angulo => {
            let metas = {};
            if (cual !== 1) metas.oreja_izq = -angulo;
            if (cual !== 0) metas.oreja_der = angulo;
            return metas;
        };
        return [[130, mover(0.34)], [150, mover(0)], [130, mover(0.28)], [350, mover(0)]];
    }

    _ladear() {
        let lado = Math.random() < 0.5 ? -1 : 1;
        return [[1900, { cabeza: lado * 0.13 }], [900, { cabeza: 0 }]];
    }

    _colear() {
        return [[3200, { vaiven: 0.085 }], [900, { vaiven: 0 }]];
    }

    _estirar() {
        return [
            [480, { estirar: -0.045 }],
            [1300, { estirar: 0.055, oreja_izq: -0.16, oreja_der: 0.16 }],
            [900, { estirar: 0, oreja_izq: 0, oreja_der: 0 }]
        ];
    }

    destruir() {
        this.animar(false);
        this.actor.remove_all_transitions();
    }
}

class MiauFocusApplet extends Applet.TextIconApplet {
    constructor(metadata, orientation, panelHeight, instanceId) {
        super(orientation, panelHeight, instanceId);
        this.setAllowedLayout(Applet.AllowedLayout.BOTH);
        this.set_show_label_in_vertical_panels(false);
        this.set_applet_icon_symbolic_path(metadata.path + '/icons/miau-focus-symbolic.svg');

        this._metadata = metadata;
        this._digitosPanel = new AnchoFijo(this._applet_label);
        this._layoutBin.add_style_class_name('miau-panel');
        this._timer = 0;
        this._sesion = null;
        this._inicioTocado = false;

        this.settings = new Settings.AppletSettings(this, UUID, instanceId);
        for (let clave of ['mostrar-tiempo', 'mostrar-gato', 'color'])
            this.settings.connect('changed::' + clave, () => this._pintar());
        this.settings.connect('changed::animar-gato', () => this._ajustarAnimacion());
        this._ajustesPanel = new Gio.Settings({ schema_id: 'org.cinnamon.desktop.interface' });

        this.menuManager = new PopupMenu.PopupMenuManager(this);
        this.menu = new Applet.AppletPopupMenu(this, orientation);
        this.menuManager.addMenu(this.menu);
        this.menu.actor.important = false;
        this._construirMenu();
        this.menu.connect('open-state-changed', (menu, abierto) => {
            if (abierto) this._alAbrir();
            else this._alCerrar();
        });

        this._restaurar();
        this._pintar();
    }

    _construirMenu() {
        let seccion = new PopupMenu.PopupMenuSection();
        this.menu.addMenuItem(seccion);
        let caja = new St.BoxLayout({ vertical: true, style_class: 'miau-caja' });
        seccion.actor.add_actor(caja);
        let centro = { x_align: St.Align.MIDDLE, x_fill: false };

        this._gato = new Gato(this._metadata.path + '/gatos');
        caja.add(this._gato.actor, centro);

        this._fase = new St.Label({ style_class: 'miau-fase' });
        caja.add(this._fase, centro);
        this._fase.connect('style-changed', () => this._alCambiarTema());

        this._enfocadoEn = new St.Label({ style_class: 'miau-enfocado' });
        this._enfocadoEn.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        caja.add(this._enfocadoEn, centro);

        this._vistaElegir = new St.BoxLayout({ vertical: true, style_class: 'miau-elegir' });
        this._tarea = new St.Entry({
            style_class: 'miau-tarea', hint_text: _("What are you going to study?"), can_focus: true, track_hover: true
        });
        this._tarea.clutter_text.max_length = 60;
        this._tarea.set_text(this.settings.getValue('tarea'));
        this._tarea.clutter_text.connect('activate', () => {
            if (!this._enSesion()) this._alPrincipal();
        });
        this._vistaElegir.add_actor(this._tarea);
        let horas = new St.BoxLayout({ style_class: 'miau-horas' });
        this._selectorInicio = new SelectorHora(_("Start"), minutos => this._cambiarInicio(minutos));
        this._selectorFin = new SelectorHora(_("End"), minutos => this._cambiarFin(minutos));
        horas.add_actor(this._selectorInicio.actor);
        horas.add_actor(this._selectorFin.actor);
        this._vistaElegir.add_actor(horas);
        for (let selector of [this._selectorInicio, this._selectorFin]) selector.alSoltar(() => this._enfocarMenu());
        this._plan = new St.Widget({ layout_manager: new Clutter.BoxLayout({ homogeneous: true, spacing: 12 }) });
        this._planEnfoque = this._ficha(_("Focus"));
        this._planDescanso = this._ficha(_("Break"));
        this._planDescanso.punto.set_style('background-color: rgb(' + VERDE_DESCANSO.map(c => Math.round(c * 255)).join(',') + ');');
        this._vistaElegir.add_actor(this._plan);
        caja.add(this._vistaElegir, centro);

        this._vistaSesion = new St.BoxLayout({ vertical: true, style_class: 'miau-sesion' });
        let reloj = new St.Widget({ layout_manager: new Clutter.BinLayout(), width: TAMANO_ARO, height: TAMANO_ARO });
        this._aro = new St.DrawingArea({ width: TAMANO_ARO, height: TAMANO_ARO });
        this._aro.connect('repaint', area => this._dibujarAro(area));
        this._tiempo = new St.Label({
            style_class: 'miau-tiempo', x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER,
            x_expand: true, y_expand: true
        });
        this._digitosMenu = new AnchoFijo(this._tiempo);
        reloj.add_child(this._aro);
        reloj.add_child(this._tiempo);
        this._vistaSesion.add(reloj, centro);
        this._ciclos = new St.BoxLayout({ style_class: 'miau-ciclos' });
        this._vistaSesion.add(this._ciclos, centro);
        caja.add(this._vistaSesion, centro);

        this._nota = new St.Label({ style_class: 'miau-nota' });
        caja.add(this._nota, centro);

        let botones = new St.BoxLayout({ style_class: 'miau-botones' });
        this._principal = new St.Button({ style_class: 'miau-boton miau-boton-principal', label: _("Start session"), can_focus: true });
        this._principal.connect('clicked', () => this._alPrincipal());
        this._secundario = new St.Button({ style_class: 'miau-boton', label: _("Reset"), can_focus: true });
        this._secundario.connect('clicked', () => this._alSecundario());
        botones.add_actor(this._principal);
        botones.add_actor(this._secundario);
        caja.add(botones, centro);
    }

    _ficha(titulo) {
        let ficha = new St.BoxLayout({ vertical: true, style_class: 'miau-ficha', x_expand: true });
        let encabezado = new St.BoxLayout({ style_class: 'miau-ficha-titulo' });
        let punto = new St.Widget({ style_class: 'miau-punto' });
        encabezado.add(punto, { y_align: St.Align.MIDDLE, y_fill: false });
        encabezado.add_actor(new St.Label({ text: titulo, style_class: 'miau-nota' }));
        let detalle = new St.Label({ style_class: 'miau-ficha-detalle' });
        ficha.add(encabezado, { x_align: St.Align.MIDDLE, x_fill: false });
        ficha.add(detalle, { x_align: St.Align.MIDDLE, x_fill: false });
        this._plan.add_child(ficha);
        return { punto, detalle };
    }

    _cambiarInicio(minutos) {
        let duracion = this._selectorFin.minutos - this._selectorInicio.minutos;
        let ahora = Date.now();
        let inicio = Logica.limitarInicio(ahora, minutos);
        this._inicioTocado = inicio !== Logica.minutosDelDia(ahora);
        this._selectorInicio.poner(inicio);
        this._selectorFin.poner(Logica.limitarFin(inicio, (inicio + duracion + MINUTOS_POR_DIA) % MINUTOS_POR_DIA));
        this._pintar();
    }

    _cambiarFin(minutos) {
        this._selectorFin.poner(Logica.limitarFin(this._selectorInicio.minutos, minutos));
        this._pintar();
    }

    _enSesion() {
        return this._sesion !== null && this._sesion.estado !== 'terminada';
    }

    _inicioElegido() {
        return this._inicioTocado ? this._selectorInicio.minutos : null;
    }

    _esquinas() {
        switch (this._orientation) {
            case St.Side.TOP: return '0 0 24px 24px';
            case St.Side.LEFT: return '0 24px 24px 0';
            case St.Side.RIGHT: return '24px 0 0 24px';
            default: return '24px 24px 0 0';
        }
    }

    _alAbrir() {
        this.menu.actor.set_style((this.menu.actor.get_style() || '') + ' border-radius: ' + this._esquinas() + ';');
        this._ajustarAnimacion();
        this._pintar();
    }

    _confirmarHoras() {
        this._selectorInicio.confirmar();
        this._selectorFin.confirmar();
    }

    _alCerrar() {
        this._confirmarHoras();
        this._gato.animar(false);
        this._guardarTarea();
    }

    _guardarTarea() {
        let tarea = this._tarea.get_text().trim();
        if (tarea !== this.settings.getValue('tarea')) this.settings.setValue('tarea', tarea);
    }

    _ajustarAnimacion() {
        this._gato.modo = this._modoDelGato();
        let pausada = this._sesion !== null && this._sesion.estado === 'pausa';
        this._gato.animar(this.menu.isOpen && !pausada && this._gato.actor.visible && this._animacionesActivas());
    }

    _modoDelGato() {
        if (!this._enSesion() || this._sesion.estado === 'espera') return 'espera';
        return this._sesion.bloques[this._sesion.actual].tipo === Logica.ENFOQUE ? 'enfoque' : 'descanso';
    }

    _animacionesActivas() {
        return this.settings.getValue('animar-gato') && Main.animations_enabled;
    }

    _proponerHoras() {
        let ahora = Logica.minutosDelDia(Date.now());
        let fin = Math.round((ahora + this.settings.getValue('duracion')) / 5) * 5;
        this._inicioTocado = false;
        this._selectorInicio.poner(ahora);
        this._selectorFin.poner(Logica.limitarFin(ahora, fin % MINUTOS_POR_DIA));
    }

    _enfocarMenu() {
        if (this.menu.isOpen) this.menu.actor.grab_key_focus();
    }

    _alPrincipal() {
        this._enfocarMenu();
        this._confirmarHoras();
        let ahora = Date.now();
        if (!this._enSesion()) {
            let sesion = Logica.crearSesion(ahora, this._inicioElegido(), this._selectorFin.minutos);
            if (!sesion) {
                this._proponerHoras();
                this._pintar();
                return;
            }
            this._sesion = sesion;
            this._guardarTarea();
            this.settings.setValue('duracion', Math.round((sesion.fin - sesion.inicio) / Logica.MINUTO));
        } else if (this._sesion.estado === 'corriendo') {
            this._avanzar();
            Logica.pausar(this._sesion, ahora);
        } else if (this._sesion.estado === 'pausa') {
            this._avisar(Logica.reanudar(this._sesion, ahora));
        }
        this._guardar();
        this._ajustarTimer();
        this._pintar();
        this._ajustarAnimacion();
    }

    _alSecundario() {
        this._enfocarMenu();
        if (this._enSesion()) {
            this._sesion = null;
            this._guardar();
            this._ajustarTimer();
        }
        this._proponerHoras();
        this._pintar();
        this._ajustarAnimacion();
    }

    _avanzar() {
        let evento = Logica.avanzar(this._sesion, Date.now());
        if (!evento) return;
        this._guardar();
        this._ajustarTimer();
        this._avisar(evento);
        if (this.menu.isOpen && this._animacionesActivas()) this._gato.brincar();
        if (evento === 'terminada') this._proponerHoras();
    }

    _avisar(evento) {
        if (evento === 'terminada') {
            this._notificar(_("Session finished"), _("Focus blocks completed: %d").format(this._hechos()));
            return;
        }
        if (evento !== 'bloque') return;
        let bloque = this._sesion.bloques[this._sesion.actual];
        let enfoque = bloque.tipo === Logica.ENFOQUE;
        this._notificar(enfoque ? _("Time to focus") : _("Time for a break"),
            _("Until %s").format(this._hora(bloque.fin)));
    }

    _notificar(titulo, texto) {
        if (this.settings.getValue('sonido')) this._sonar();
        if (!this.settings.getValue('avisos')) return;
        let fuente = new MessageTray.SystemNotificationSource();
        Main.messageTray.add(fuente);
        let icono = new St.Icon({ gicon: this._gato.icono(this._gatoDelTema()), icon_type: St.IconType.FULLCOLOR, icon_size: 48 });
        let aviso = new MessageTray.Notification(fuente, titulo, texto, { icon: icono });
        aviso.setTransient(true);
        fuente.notify(aviso);
    }

    _sonar() {
        let ruta = this.settings.getValue('archivo-sonido');
        if (ruta.startsWith('file://')) ruta = Gio.File.new_for_uri(ruta).get_path();
        if (ruta) Main.soundManager.playSoundFile(0, ruta);
    }

    _colorTexto() {
        let c = this._fase.get_stage() ? this._fase.get_theme_node().get_foreground_color() : null;
        return c ? [c.red / 255, c.green / 255, c.blue / 255] : [1, 1, 1];
    }

    _gatoDelTema() {
        let [r, g, b] = this._colorTexto();
        return r * 0.3 + g * 0.59 + b * 0.11 > 0.5 ? 'claro' : 'oscuro';
    }

    _alCambiarTema() {
        this._gato.ponerTema(this._gatoDelTema());
        this._claveCiclos = null;
        if (this._enSesion() && this.menu.isOpen) this._pintarCiclos();
    }

    _pintarGato() {
        this._gato.modo = this._modoDelGato();
        this._gato.actor.visible = this.settings.getValue('mostrar-gato');
        this._gato.ponerTema(this._gatoDelTema());
        this._gato.atenuar(this._sesion !== null && this._sesion.estado === 'pausa');
    }

    _dibujarAro(area) {
        let cr = area.get_context();
        let [ancho, alto] = area.get_surface_size();
        let grosor = ancho * 0.065;
        let radio = Math.min(ancho, alto) / 2 - grosor;
        cr.setLineWidth(grosor);
        cr.setSourceRGBA(0.5, 0.5, 0.5, 0.25);
        cr.arc(ancho / 2, alto / 2, radio, 0, 2 * Math.PI);
        cr.stroke();
        if (this._enSesion()) {
            let progreso = Logica.progresoDe(this._sesion, Date.now());
            let descanso = this._sesion.bloques[this._sesion.actual].tipo === Logica.DESCANSO;
            let [r, g, b] = descanso ? VERDE_DESCANSO : this._colorTexto();
            cr.setSourceRGBA(r, g, b, this._sesion.estado === 'corriendo' ? 1 : 0.45);
            cr.setLineCap(1);
            if (progreso > 0) {
                cr.arc(ancho / 2, alto / 2, radio, -Math.PI / 2, -Math.PI / 2 + 2 * Math.PI * progreso);
                cr.stroke();
            }
        }
        cr.$dispose();
    }

    _hechos() {
        return this._sesion.bloques.filter(b => b.tipo === Logica.ENFOQUE && b.hecho).length;
    }

    _hora(instante) {
        let formato = this._ajustesPanel.get_boolean('clock-use-24h') ? '%H:%M' : '%-I:%M %p';
        return GLib.DateTime.new_from_unix_local(Math.round(instante / 1000)).format(formato);
    }

    _guardar() {
        this.settings.setValue('sesion', this._enSesion() ? this._sesion : {});
    }

    _restaurar() {
        let guardada = this.settings.getValue('sesion');
        if (!guardada || !Array.isArray(guardada.bloques)) return;
        this._sesion = JSON.parse(JSON.stringify(guardada));
        Logica.avanzar(this._sesion, Date.now());
        if (this._sesion.estado === 'terminada') this._sesion = null;
        this._guardar();
        this._ajustarTimer();
    }

    _ajustarTimer() {
        let haceFalta = this._enSesion() && this._sesion.estado !== 'pausa';
        if (haceFalta && !this._timer) {
            this._timer = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 1, () => this._tic());
        } else if (!haceFalta && this._timer) {
            GLib.source_remove(this._timer);
            this._timer = 0;
        }
    }

    _tic() {
        this._avanzar();
        this._pintar();
        return this._timer ? GLib.SOURCE_CONTINUE : GLib.SOURCE_REMOVE;
    }

    _pintar() {
        this._pintarPanel();
        if (!this.menu.isOpen) return;
        this._pintarGato();
        this._vistaElegir.visible = !this._enSesion();
        this._vistaSesion.visible = this._enSesion();
        if (this._enSesion()) this._pintarSesion();
        else this._pintarElegir();
    }

    _nombreFase() {
        let sesion = this._sesion;
        if (sesion.estado === 'espera') return _("Starts at %s").format(this._hora(sesion.inicio));
        if (sesion.estado === 'pausa') return _("Paused");
        return sesion.bloques[sesion.actual].tipo === Logica.ENFOQUE ? _("Focus") : _("Break");
    }

    _pintarPanel() {
        if (!this._enSesion()) {
            this.set_applet_label('');
            this.set_applet_tooltip('Miau Focus');
            return;
        }
        let restante = Logica.formatoRestante(Logica.restanteDe(this._sesion, Date.now()));
        this.set_applet_tooltip(this._nombreFase() + '\n' + restante);
        if (this.settings.getValue('mostrar-tiempo')) {
            this.hide_applet_label(this._orientation === St.Side.LEFT || this._orientation === St.Side.RIGHT);
            this._digitosPanel.poner(restante);
        } else {
            this.set_applet_label('');
        }
    }

    _pintarElegir() {
        this._fase.set_text(_("Study schedule"));
        this._enfocadoEn.hide();
        let plan = Logica.planear(Date.now(), this._inicioElegido(), this._selectorFin.minutos);
        let minutos = ms => Math.floor(ms / Logica.MINUTO);
        this._plan.visible = !plan.error;
        if (!plan.error) {
            this._planEnfoque.detalle.set_text('4 × ' + _("%d min").format(minutos(plan.reparto.enfoque)));
            this._planDescanso.detalle.set_text('3 × ' + _("%d min").format(minutos(plan.reparto.descanso)));
        }
        this._planEnfoque.punto.set_style('background-color: ' + this.settings.getValue('color') + ';');
        this._nota.hide();
        this._colorear();
        this._principal.set_label(_("Start session"));
        this._principal.show();
        this._secundario.set_label(_("Now"));
        this._secundario.visible = this._inicioTocado;
    }

    _pintarSesion() {
        let sesion = this._sesion;
        let restante = Logica.formatoRestante(Logica.restanteDe(sesion, Date.now()));
        let tarea = this.settings.getValue('tarea');
        this._fase.set_text(this._nombreFase());
        this._enfocadoEn.set_text(_("Focusing on: %s").format(tarea));
        this._enfocadoEn.visible = tarea !== '';
        this._tiempo.set_style(restante.length > 5 ? 'font-size: 1.7em;' : null);
        this._digitosMenu.poner(restante);
        this._aro.queue_repaint();
        this._nota.show();
        this._nota.set_text(_("Ends at %s").format(this._hora(sesion.fin)));
        this._pintarCiclos();
        this._colorear();
        this._principal.visible = sesion.estado !== 'espera';
        this._principal.set_label(sesion.estado === 'pausa' ? _("Resume") : _("Pause"));
        this._secundario.set_label(sesion.estado === 'espera' ? _("Cancel") : _("Reset"));
        this._secundario.show();
    }

    _pintarCiclos() {
        let sesion = this._sesion;
        let texto = this._colorTexto().map(c => Math.round(c * 255));
        let contraste = this._gatoDelTema() === 'claro' ? '#1F1F24' : '#FFFFFF';
        let estilos = [];
        sesion.bloques.forEach((bloque, i) => {
            if (bloque.tipo !== Logica.ENFOQUE) return;
            if (bloque.hecho) estilos.push(this._estiloAcento());
            else if (i === sesion.actual && sesion.estado !== 'espera')
                estilos.push('background-color: rgb(' + texto.join(',') + '); color: ' + contraste + ';');
            else estilos.push(null);
        });
        let clave = estilos.join('|');
        if (clave === this._claveCiclos) return;
        this._claveCiclos = clave;
        this._ciclos.destroy_all_children();
        estilos.forEach((estilo, i) => {
            let circulo = new St.Bin({ style_class: 'miau-ciclo', style: estilo });
            circulo.set_child(new St.Label({ text: String(i + 1) }));
            this._ciclos.add_actor(circulo);
        });
    }

    _estiloAcento() {
        let color = this.settings.getValue('color');
        let [valido, c] = Clutter.Color.from_string(color);
        let claro = valido && c.red * 0.299 + c.green * 0.587 + c.blue * 0.114 > 175;
        return 'background-color: ' + color + '; color: ' + (claro ? '#1F1F24' : '#FFFFFF') + ';';
    }

    _colorear() {
        this._principal.set_style(this._estiloAcento());
    }

    on_applet_clicked() {
        if (!this.menu.isOpen) {
            if (this._enSesion()) this._avanzar();
            else this._proponerHoras();
        }
        this.menu.toggle();
    }

    on_orientation_changed() {
        this._pintar();
    }

    on_applet_removed_from_panel() {
        if (this.menu.isOpen) this.menu.close(false);
        if (this._timer) {
            GLib.source_remove(this._timer);
            this._timer = 0;
        }
        this._gato.destruir();
        this.settings.finalize();
        this.menu.destroy();
    }
}

function main(metadata, orientation, panelHeight, instanceId) {
    return new MiauFocusApplet(metadata, orientation, panelHeight, instanceId);
}
