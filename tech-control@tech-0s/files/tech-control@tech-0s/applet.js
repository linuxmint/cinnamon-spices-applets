const Applet = imports.ui.applet;
const ByteArray = imports.byteArray;
const Gettext = imports.gettext;
const Gio = imports.gi.Gio;
const GLib = imports.gi.GLib;
const Main = imports.ui.main;
const ModalDialog = imports.ui.modalDialog;
const PopupMenu = imports.ui.popupMenu;
const St = imports.gi.St;

const UUID = "tech-control@tech-0s";
const ESQUEMA_CINNAMON = "org.cinnamon.desktop.interface";
const CLAVE_ANIMACIONES = "enable-animations";
const INTERVALO_REFRESCO = 3;
const NOMBRES_HWMON = [
    "coretemp",
    "k10temp",
    "zenpower",
    "k8temp",
    "via_cputemp",
    "cpu_thermal",
    "cpu-thermal",
    "soc_thermal",
    "soc-thermal",
    "x86_pkg_temp",
];

Gettext.bindtextdomain(UUID, GLib.get_home_dir() + "/.local/share/locale");

function _(text) {
    return Gettext.dgettext(UUID, text);
}

function main(metadata, orientation, panel_height, instance_id) {
    return new TechControlApplet(metadata, orientation, panel_height, instance_id);
}

class TechControlApplet extends Applet.TextIconApplet {
    constructor(metadata, orientation, panel_height, instance_id) {
        super(orientation, panel_height, instance_id);

        this._metadata = metadata;
        this._orientation = orientation;
        this._activo = true;
        this._refrescando = false;
        this._operacionEnCurso = false;
        this._cancellable = new Gio.Cancellable();
        this._metricas = { ram: null, zram: null, disco: null, temp: null };
        this._refreshId = 0;
        this._ultimoIcono = "";
        this._menuConstruido = false;
        this._rutaIcono = GLib.build_filenamev([metadata.path, "icon.png"]);

        this.setAllowedLayout(Applet.AllowedLayout.BOTH);

        this.menuManager = new PopupMenu.PopupMenuManager(this);
        this.menu = new Applet.AppletPopupMenu(this, orientation);
        this.menuManager.addMenu(this.menu);

        this._set_icono("normal");
        this.set_applet_tooltip("Tech Control");
        this.set_applet_label(_("RAM %s").format("-- %"));

        this._construir_menu();
        this._actualizar_metricas();
        this._refreshId = GLib.timeout_add_seconds(
            GLib.PRIORITY_DEFAULT,
            INTERVALO_REFRESCO,
            () => {
                if (this._activo) {
                    this._actualizar_metricas();
                }
                return GLib.SOURCE_CONTINUE;
            }
        );
    }

    on_applet_clicked(event) {
        this.menu.toggle();
    }

    _construir_menu() {
        this.menu.removeAll();

        this._lbl_menu_ram = this._añadir_info(_("RAM: --"));
        this._lbl_menu_zram = this._añadir_info(_("ZRAM: --"));
        this._lbl_menu_disco = this._añadir_info(_("Disk /: --"));
        this._lbl_menu_temp = this._añadir_info(_("CPU: -- °C"));

        this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
        this.menu.addAction(_("Free page cache"), () =>
            this._accion_liberar_cache()
        );
        this.menu.addAction(_("Clean APT cache..."), () =>
            this._accion_limpiar_apt()
        );
        this.menu.addAction(
            _("Switch Performance / Aesthetic mode"),
            () => this._accion_animaciones()
        );
        this.menu.addAction(_("Create backup"), () => this._accion_respaldo());
        this._menuConstruido = true;
    }

    _añadir_info(texto) {
        let item = new PopupMenu.PopupBaseMenuItem({
            reactive: false,
            activate: false,
        });
        let etiqueta = new St.Label({
            text: texto,
            y_align: St.Align.MIDDLE,
        });
        item.addActor(etiqueta);
        this.menu.addMenuItem(item);
        return etiqueta;
    }

    _set_icono(estado) {
        if (estado === this._ultimoIcono) return;
        this._ultimoIcono = estado;
        if (estado === "warning") {
            this.set_applet_icon_name("dialog-warning");
        } else if (estado === "error") {
            this.set_applet_icon_name("dialog-error");
        } else {
            this.set_applet_icon_path(this._rutaIcono);
        }
    }

    _nombres_directorio_async(ruta, callback) {
        let dir = Gio.File.new_for_path(ruta);
        dir.enumerate_children_async(
            "standard::name",
            Gio.FileQueryInfoFlags.NONE,
            GLib.PRIORITY_DEFAULT,
            this._cancellable,
            (obj, res) => {
                let enumerador;
                try {
                    enumerador = obj.enumerate_children_finish(res);
                } catch (e) {
                    callback(null);
                    return;
                }
                let nombres = [];
                let leerSiguiente = () => {
                    enumerador.next_files_async(
                        100,
                        GLib.PRIORITY_DEFAULT,
                        this._cancellable,
                        (eobj, eres) => {
                            let archivos;
                            try {
                                archivos = eobj.next_files_finish(eres);
                            } catch (e) {
                                this._cerrar_enumerador(enumerador);
                                callback(null);
                                return;
                            }
                            if (!archivos || archivos.length === 0) {
                                this._cerrar_enumerador(enumerador);
                                callback(nombres);
                                return;
                            }
                            for (let info of archivos) {
                                nombres.push(info.get_name());
                            }
                            leerSiguiente();
                        }
                    );
                };
                leerSiguiente();
            }
        );
    }

    _cerrar_enumerador(enumerador) {
        try {
            enumerador.close(null);
        } catch (e) {
            // nada
        }
    }

    _leer_texto_async(ruta, callback) {
        let archivo = Gio.File.new_for_path(ruta);
        archivo.load_contents_async(this._cancellable, (obj, res) => {
            try {
                let [ok, contenido] = obj.load_contents_finish(res);
                callback(ok ? ByteArray.toString(contenido) : null);
            } catch (e) {
                callback(null);
            }
        });
    }

    _obtener_ram(callback) {
        this._leer_texto_async("/proc/meminfo", (texto) => {
            if (!texto) {
                callback(null);
                return;
            }
            let total_kb = 0;
            let disponible_kb = 0;
            let libre_kb = 0;
            let buffers_kb = 0;
            let cached_kb = 0;
            let sreclaim_kb = 0;
            for (let linea of texto.split("\n")) {
                let pos = linea.indexOf(":");
                if (pos < 0) continue;
                let clave = linea.substring(0, pos).trim();
                let partes = linea.substring(pos + 1).trim().split(/\s+/);
                let valor = parseInt(partes[0], 10);
                if (isNaN(valor)) continue;
                if (clave === "MemTotal") total_kb = valor;
                else if (clave === "MemAvailable") disponible_kb = valor;
                else if (clave === "MemFree") libre_kb = valor;
                else if (clave === "Buffers") buffers_kb = valor;
                else if (clave === "Cached") cached_kb = valor;
                else if (clave === "SReclaimable") sreclaim_kb = valor;
            }
            if (total_kb <= 0) {
                callback(null);
                return;
            }
            if (disponible_kb <= 0) {
                disponible_kb =
                    libre_kb + buffers_kb + cached_kb + sreclaim_kb;
            }
            disponible_kb = Math.min(
                Math.max(disponible_kb, 0),
                total_kb
            );
            let usado_kb = Math.max(total_kb - disponible_kb, 0);
            callback({
                total: total_kb * 1024,
                disponible: disponible_kb * 1024,
                usado: usado_kb * 1024,
                porcentaje: (usado_kb * 100) / total_kb,
            });
        });
    }

    _obtener_zram(callback) {
        this._leer_texto_async("/proc/swaps", (texto) => {
            if (!texto) {
                callback(null);
                return;
            }
            let total_kb = 0;
            let usado_kb = 0;
            for (let linea of texto.split("\n")) {
                let partes = linea.trim().split(/\s+/);
                if (
                    partes.length < 5 ||
                    partes[0].indexOf("zram") === -1
                ) {
                    continue;
                }
                total_kb += parseInt(partes[2], 10) || 0;
                usado_kb += parseInt(partes[3], 10) || 0;
            }
            if (total_kb <= 0) {
                callback({
                    activo: false,
                    capacidad: 0,
                    usado: 0,
                    porcentaje: 0,
                });
                return;
            }
            callback({
                activo: true,
                capacidad: total_kb * 1024,
                usado: usado_kb * 1024,
                porcentaje: Math.min(
                    Math.max((usado_kb * 100) / total_kb, 0),
                    100
                ),
            });
        });
    }

    _obtener_disco(callback) {
        let archivo = Gio.File.new_for_path("/");
        archivo.query_filesystem_info_async(
            "filesystem::size,filesystem::free",
            GLib.PRIORITY_DEFAULT,
            this._cancellable,
            (obj, res) => {
                try {
                    let info = obj.query_filesystem_info_finish(res);
                    let total = info.get_attribute_uint64(
                        "filesystem::size"
                    );
                    let libre = info.get_attribute_uint64(
                        "filesystem::free"
                    );
                    if (total <= 0) {
                        callback(null);
                        return;
                    }
                    libre = Math.min(Math.max(libre, 0), total);
                    callback({
                        total: total,
                        libre: libre,
                        porcentajeLibre: (libre * 100) / total,
                        porcentajeUso: ((total - libre) * 100) / total,
                    });
                } catch (e) {
                    callback(null);
                }
            }
        );
    }

    _leer_temp_hwmon(callback) {
        this._nombres_directorio_async("/sys/class/hwmon", (entradas) => {
            if (!entradas || entradas.length === 0) {
                callback(null);
                return;
            }
            let maxima = null;
            let indice = 0;
            let terminar = () => {
                callback(maxima);
            };
            let siguiente = () => {
                if (indice >= entradas.length) {
                    terminar();
                    return;
                }
                let nombre_entrada = entradas[indice];
                indice++;
                let base = "/sys/class/hwmon/" + nombre_entrada;
                this._leer_texto_async(base + "/name", (nombre) => {
                    let chip = (nombre || "").trim().toLowerCase();
                    if (NOMBRES_HWMON.indexOf(chip) === -1) {
                        siguiente();
                        return;
                    }
                    this._nombres_directorio_async(base, (archivos) => {
                        if (!archivos) {
                            siguiente();
                            return;
                        }
                        let temps = archivos.filter((archivo) =>
                            /^temp\d+_input$/.test(archivo)
                        );
                        if (temps.length === 0) {
                            siguiente();
                            return;
                        }
                        let pendientes = temps.length;
                        for (let archivo of temps) {
                            this._leer_texto_async(
                                base + "/" + archivo,
                                (valor_texto) => {
                                    let valor = parseInt(
                                        (valor_texto || "").trim(),
                                        10
                                    );
                                    if (!isNaN(valor)) {
                                        let celsius =
                                            valor > 200
                                                ? valor / 1000
                                                : valor;
                                        if (
                                            celsius > 0 &&
                                            celsius < 130 &&
                                            (maxima === null ||
                                                celsius > maxima)
                                        ) {
                                            maxima = celsius;
                                        }
                                    }
                                    pendientes--;
                                    if (pendientes === 0) {
                                        siguiente();
                                    }
                                }
                            );
                        }
                    });
                });
            };
            siguiente();
        });
    }

    _leer_temp_thermal(callback) {
        this._nombres_directorio_async("/sys/class/thermal", (entradas) => {
            if (!entradas) {
                callback(null);
                return;
            }
            let zonas = entradas.filter(
                (nombre) => nombre.indexOf("thermal_zone") === 0
            );
            if (zonas.length === 0) {
                callback(null);
                return;
            }
            let maxima = null;
            let indice = 0;
            let siguiente = () => {
                if (indice >= zonas.length) {
                    callback(maxima);
                    return;
                }
                let zona = zonas[indice];
                indice++;
                this._leer_texto_async(
                    "/sys/class/thermal/" + zona + "/temp",
                    (valor_texto) => {
                        let valor = parseInt(
                            (valor_texto || "").trim(),
                            10
                        );
                        if (!isNaN(valor)) {
                            let celsius =
                                valor > 200 ? valor / 1000 : valor;
                            if (
                                celsius > 0 &&
                                celsius < 130 &&
                                (maxima === null || celsius > maxima)
                            ) {
                                maxima = celsius;
                            }
                        }
                        siguiente();
                    }
                );
            };
            siguiente();
        });
    }

    _obtener_temperatura(callback) {
        this._leer_temp_hwmon((temp) => {
            if (temp !== null) {
                callback(temp);
            } else {
                this._leer_temp_thermal(callback);
            }
        });
    }

    _actualizar_metricas() {
        if (!this._activo || this._refrescando) return;
        this._refrescando = true;
        let resultado = { ram: null, zram: null, disco: null, temp: null };
        let pendientes = 4;
        let listo = (clave, valor) => {
            resultado[clave] = valor;
            pendientes--;
            if (pendientes === 0) {
                this._refrescando = false;
                if (this._activo) {
                    this._aplicar_metricas(resultado);
                }
            }
        };
        this._obtener_ram((valor) => listo("ram", valor));
        this._obtener_zram((valor) => listo("zram", valor));
        this._obtener_disco((valor) => listo("disco", valor));
        this._obtener_temperatura((valor) => listo("temp", valor));
    }

    _formato_bytes(cantidad) {
        if (cantidad === null || cantidad === undefined || isNaN(cantidad)) {
            return "—";
        }
        let valor = Number(cantidad);
        if (valor < 1024) {
            return Math.round(valor) + " B";
        }
        let unidades = ["KB", "MB", "GB", "TB", "PB"];
        let indice = -1;
        do {
            valor = valor / 1024;
            indice += 1;
        } while (valor >= 1024 && indice < unidades.length - 1);
        let decimales = valor < 10 ? 2 : valor < 100 ? 1 : 0;
        return valor.toFixed(decimales) + " " + unidades[indice];
    }

    _aplicar_metricas(metricas) {
        this._metricas = metricas;

        if (metricas.ram !== null) {
            let porcentaje = Math.round(metricas.ram.porcentaje);
            this.set_applet_label(_("RAM %s").format(porcentaje + " %"));
            if (porcentaje >= 88) {
                this._set_icono("error");
            } else if (porcentaje >= 75) {
                this._set_icono("warning");
            } else {
                this._set_icono("normal");
            }
        } else {
            this.set_applet_label(_("RAM %s").format("-- %"));
            this._set_icono("normal");
        }

        this._actualizar_menu();

        let resumen = "Tech Control";
        if (metricas.ram !== null) {
            resumen +=
                " · " +
                _("RAM %s").format(
                    Math.round(metricas.ram.porcentaje) + " %"
                );
        }
        if (metricas.temp !== null) {
            resumen += " · " + _("CPU %s").format(metricas.temp.toFixed(1) + " °C");
        }
        this.set_applet_tooltip(resumen);
    }

    _actualizar_menu() {
        if (!this._menuConstruido) return;
        let metricas = this._metricas;

        if (metricas.ram !== null) {
            this._lbl_menu_ram.set_text(
                _("RAM: %s (%s free of %s)").format(
                    Math.round(metricas.ram.porcentaje) + " %",
                    this._formato_bytes(metricas.ram.disponible),
                    this._formato_bytes(metricas.ram.total)
                )
            );
        } else {
            this._lbl_menu_ram.set_text(_("RAM: --"));
        }

        if (metricas.zram !== null && metricas.zram.activo) {
            this._lbl_menu_zram.set_text(
                _("ZRAM: %s (%s / %s)").format(
                    Math.round(metricas.zram.porcentaje) + " %",
                    this._formato_bytes(metricas.zram.usado),
                    this._formato_bytes(metricas.zram.capacidad)
                )
            );
        } else {
            this._lbl_menu_zram.set_text(_("ZRAM: inactive"));
        }

        if (metricas.disco !== null) {
            this._lbl_menu_disco.set_text(
                _("Disk /: %s free (%s of %s)").format(
                    Math.round(metricas.disco.porcentajeLibre) + " %",
                    this._formato_bytes(metricas.disco.libre),
                    this._formato_bytes(metricas.disco.total)
                )
            );
        } else {
            this._lbl_menu_disco.set_text(_("Disk /: --"));
        }

        if (metricas.temp !== null) {
            this._lbl_menu_temp.set_text(
                _("CPU: %s").format(metricas.temp.toFixed(1) + " °C")
            );
        } else {
            this._lbl_menu_temp.set_text(_("CPU: -- °C"));
        }
    }

    _ejecutar_async(argv, callback) {
        let proceso;
        try {
            proceso = Gio.Subprocess.new(
                argv,
                Gio.SubprocessFlags.STDOUT_PIPE |
                    Gio.SubprocessFlags.STDERR_PIPE
            );
        } catch (e) {
            callback(-1, "", e.message);
            return;
        }
        proceso.communicate_utf8_async(
            null,
            this._cancellable,
            (obj, res) => {
                let ok = false;
                let salida = "";
                let error = "";
                try {
                    [ok, salida, error] = obj.communicate_utf8_finish(res);
                } catch (e) {
                    error = e.message;
                }
                let codigo = ok ? obj.get_exit_status() : -1;
                callback(codigo, salida || "", error || "");
            }
        );
    }

    _notificar_error(titulo, codigo, detalle) {
        let texto = (detalle || "").trim();
        if (!texto && codigo > 0) {
            texto = _("Command exited with code %s").format(codigo);
        }
        if (codigo === 126 || codigo === 127) {
            texto = _("Authorization was cancelled or the program is unavailable");
        }
        global.logError(
            "Tech Control: " + titulo + " (" + codigo + "): " + texto
        );
        Main.notifyError(titulo, texto || _("Unknown error"));
    }

    _accion_liberar_cache() {
        if (this._operacionEnCurso) return;
        this._operacionEnCurso = true;
        Main.notify(_("Tech Control"), _("Freeing page cache..."));
        this._ejecutar_async(
            [
                "pkexec",
                "/bin/sh",
                "-c",
                "sync && echo 3 > /proc/sys/vm/drop_caches",
            ],
            (codigo, salida, error) => {
                this._operacionEnCurso = false;
                if (!this._activo) return;
                if (codigo === 0) {
                    Main.notify(
                        _("Tech Control"),
                        _("Page cache freed")
                    );
                } else {
                    this._notificar_error(
                        _("Could not free page cache"),
                        codigo,
                        error
                    );
                }
            }
        );
    }

    _accion_limpiar_apt() {
        let dialogo = new ModalDialog.ConfirmDialog(
            _(
                "This will clean the APT cache and remove packages that are no longer needed. Continue?"
            ),
            () => this._ejecutar_limpieza_apt()
        );
        dialogo.open();
    }

    _ejecutar_limpieza_apt() {
        if (this._operacionEnCurso) return;
        this._operacionEnCurso = true;
        Main.notify(_("Tech Control"), _("Cleaning APT cache..."));
        this._ejecutar_async(
            [
                "pkexec",
                "/bin/sh",
                "-c",
                "apt-get clean && DEBIAN_FRONTEND=noninteractive apt-get -y autoremove",
            ],
            (codigo, salida, error) => {
                this._operacionEnCurso = false;
                if (!this._activo) return;
                if (codigo === 0) {
                    Main.notify(
                        _("Tech Control"),
                        _("APT cache cleaned")
                    );
                } else {
                    this._notificar_error(
                        _("Could not clean APT cache"),
                        codigo,
                        error
                    );
                }
            }
        );
    }

    _accion_animaciones() {
        try {
            let fuente = Gio.SettingsSchemaSource.get_default();
            let esquema = fuente
                ? fuente.lookup(ESQUEMA_CINNAMON, true)
                : null;
            if (esquema === null || !esquema.has_key(CLAVE_ANIMACIONES)) {
                Main.notifyError(
                    _("Tech Control"),
                    _("Cinnamon interface schema is not available")
                );
                return;
            }
            let ajustes = new Gio.Settings({ schema_id: ESQUEMA_CINNAMON });
            let actual = ajustes.get_boolean(CLAVE_ANIMACIONES);
            ajustes.set_boolean(CLAVE_ANIMACIONES, !actual);
            if (typeof Gio.Settings.sync === "function") {
                Gio.Settings.sync();
            }
            Main.notify(
                _("Tech Control"),
                !actual
                    ? _("Performance mode enabled (animations off)")
                    : _("Aesthetic mode enabled (animations on)")
            );
        } catch (e) {
            global.logError("Tech Control: " + e.message);
            Main.notifyError(
                _("Tech Control"),
                _("Could not change the animation mode")
            );
        }
    }

    _ruta_respaldo() {
        let base =
            typeof GLib.get_user_state_dir === "function"
                ? GLib.get_user_state_dir()
                : GLib.get_user_data_dir();
        return GLib.build_filenamev([base, UUID, "backup.conf"]);
    }

    _asegurar_directorio_async(ruta, callback) {
        let dir = Gio.File.new_for_path(ruta);
        dir.make_directory_async(
            GLib.PRIORITY_DEFAULT,
            this._cancellable,
            (obj, res) => {
                try {
                    obj.make_directory_finish(res);
                    callback(true);
                } catch (e) {
                    if (
                        e.matches &&
                        e.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.EXISTS)
                    ) {
                        callback(true);
                        return;
                    }
                    if (
                        e.matches &&
                        e.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND)
                    ) {
                        let padre = dir.get_parent();
                        if (!padre) {
                            callback(false);
                            return;
                        }
                        this._asegurar_directorio_async(
                            padre.get_path(),
                            (ok) => {
                                if (!ok) {
                                    callback(false);
                                    return;
                                }
                                this._asegurar_directorio_async(
                                    ruta,
                                    callback
                                );
                            }
                        );
                        return;
                    }
                    callback(false);
                }
            }
        );
    }

    _accion_respaldo() {
        if (this._operacionEnCurso) return;
        this._operacionEnCurso = true;
        this._ejecutar_async(
            ["dconf", "dump", "/org/cinnamon/"],
            (codigo, salida, error) => {
                if (!this._activo) {
                    this._operacionEnCurso = false;
                    return;
                }
                if (codigo !== 0 || !salida) {
                    this._operacionEnCurso = false;
                    this._notificar_error(
                        _("Could not create the backup"),
                        codigo,
                        error
                    );
                    return;
                }
                let ruta = this._ruta_respaldo();
                let directorio = GLib.path_get_dirname(ruta);
                this._asegurar_directorio_async(directorio, (ok) => {
                    if (!this._activo) {
                        this._operacionEnCurso = false;
                        return;
                    }
                    if (!ok) {
                        this._operacionEnCurso = false;
                        this._notificar_error(
                            _("Could not create the backup"),
                            -1,
                            _("Could not create the backup folder")
                        );
                        return;
                    }
                    let archivo = Gio.File.new_for_path(ruta);
                    let contenido = GLib.Bytes.new(salida);
                    archivo.replace_contents_bytes_async(
                        contenido,
                        null,
                        false,
                        Gio.FileCreateFlags.REPLACE_DESTINATION |
                            Gio.FileCreateFlags.PRIVATE,
                        this._cancellable,
                        (obj, res) => {
                            this._operacionEnCurso = false;
                            if (!this._activo) return;
                            try {
                                obj.replace_contents_finish(res);
                                Main.notify(
                                    _("Tech Control"),
                                    _("Backup saved to %s").format(ruta)
                                );
                            } catch (e) {
                                this._notificar_error(
                                    _("Could not create the backup"),
                                    -1,
                                    e.message
                                );
                            }
                        }
                    );
                });
            }
        );
    }

    on_applet_removed_from_panel() {
        this._activo = false;
        if (this._refreshId) {
            try {
                GLib.source_remove(this._refreshId);
            } catch (e) {
                // nada
            }
            this._refreshId = 0;
        }
        if (this._cancellable) {
            try {
                this._cancellable.cancel();
            } catch (e) {
                // nada
            }
        }
    }
}
