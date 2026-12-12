// whisper.cpp engine: the distribution package, model downloads, a persistent
// whisper-server that keeps the model loaded, and transcription through
// whisper-server or whisper-cli.

const Gio = imports.gi.Gio;
const GLib = imports.gi.GLib;

// Loads a sibling module: Cinnamon 6.8+ has a native importer; older versions
// only offer the CommonJS loader, which is the fallback.
function _module(name) {
    const Extension = imports.ui.extension;
    return Extension.getCurrentExtension ? Extension.getCurrentExtension().imports[name] : require(`./${name}`);
}

const {
    delay, findProgram, waitProcess, run, runChecked, lastLines, loadBytes, saveBytes, deleteFile, fileSize,
    ensureDir,
} = _module("util");
const net = _module("net");
const { silentWav } = _module("recorder");
const { MODELS, MODELS_URL, ENGINE_PACKAGE, modelFileName } = _module("catalog");

const SERVER_START_TIMEOUT_S = 90;
// The languages every model knows: the first ones of whisper.cpp's language table,
// and offered while the number of a model's languages is not known.
var COMMON_LANGUAGES = 99;

function autoThreads() {
    return Math.min(16, Math.max(1, Math.round(GLib.get_num_processors() * 0.8)));
}

// Whisper marks silence and noise with tags such as [BLANK_AUDIO] or (music).
// Every segment of the text ends with a line break. A segment that starts a
// word begins with a space of its own, one that continues a word cut in two
// does not: so the line breaks go without a replacement.
function cleanTranscript(text) {
    return text
        .replace(/\[[^\]\n]*\]|\((?:music|musik|applause|silence|noise)[^)\n]*\)/gi, " ")
        .replace(/\r?\n/g, "")
        .replace(/\s+/g, " ")
        .trim();
}

// Like `promise`, but rejects as soon as `cancellable` fires.
function unlessCancelled(promise, cancellable) {
    let handlerId = 0;
    const cancelled = new Promise((resolve, reject) => {
        handlerId = cancellable.connect(() => {
            try {
                cancellable.set_error_if_cancelled();
            } catch (e) {
                reject(e);
            }
        });
    });
    return Promise.race([promise, cancelled]).finally(() => cancellable.disconnect(handlerId));
}

var WhisperEngine = class WhisperEngine {
    constructor(dataDir, cacheDir) {
        this._modelsDir = ensureDir(GLib.build_filenamev([dataDir, "models"]));
        this._serverLog = GLib.build_filenamev([cacheDir, "whisper-server.log"]);
        this._probeWav = GLib.build_filenamev([cacheDir, "gpu-probe.wav"]);
        this._server = null;     // { key, proc, url }; url: a promise, resolved once the model is loaded
    }

    // ---- Engine ---------------------------------------------------------

    // Resolves to { server, cli }: the whisper.cpp programs on the PATH, or null.
    async findBinaries() {
        const [server, cli] = await Promise.all([findProgram("whisper-server"), findProgram("whisper-cli")]);
        return { server, cli };
    }

    // Installs the distribution package; pkexec asks for the administrator password.
    async installPackage() {
        await runChecked(["pkexec", "apt-get", "install", "-y", ENGINE_PACKAGE]);
    }

    // Resolves to the smallest installed model, or null.
    async smallestModel() {
        for (const id of Object.keys(MODELS)) {
            if (await this.hasModel(id))
                return id;
        }
        return null;
    }

    // How many languages a model knows: whisper.cpp reckons it from the size
    // of the vocabulary (n_vocab), which follows the magic number at the start
    // of the model file, and the languages are the first ones of its table. So
    // this is all it takes to tell them for any model. Resolves to null if
    // that cannot be told: the model is not downloaded, cannot be read or is
    // not a multilingual one.
    async languageCount(id) {
        const MAGIC = 0x67676d6c;     // "ggml"
        const FIRST_MULTILINGUAL = 51865;
        let stream = null;
        try {
            stream = Gio.File.new_for_path(this.modelPath(id)).read(null);
            const bytes = stream.read_bytes(8, null).get_data();
            const header = new DataView(bytes.buffer, bytes.byteOffset, 8);
            const vocabulary = header.getInt32(4, true);
            return header.getInt32(0, true) === MAGIC && vocabulary >= FIRST_MULTILINGUAL
                ? COMMON_LANGUAGES + vocabulary - FIRST_MULTILINGUAL : null;
        } catch (e) {
            return null;
        } finally {
            if (stream)
                stream.close(null);
        }
    }

    // Resolves to whether whisper.cpp can compute on a graphics card, that is
    // whether it takes one up when it loads `model`. Distributions build it
    // with or without GPU support, so the only reliable test is to try it, on
    // a second of silence. Needs whisper-cli; rejects if the test itself failed.
    async canUseGpu(binaries, model, cancellable) {
        if (!binaries.cli)
            return false;
        await saveBytes(this._probeWav, silentWav(1));
        try {
            const { ok, stderr } = await run([binaries.cli, "-m", this.modelPath(model), "-f", this._probeWav,
                "-nt", "-t", "1"], { cancellable });
            if (!ok)
                throw new Error(lastLines(stderr) || "whisper-cli failed");
            // Logged by whisper.cpp 1.9 as "whisper_backend_init_gpu: using
            // CUDA0 backend"; a CPU-only build prints no such line. (-np would
            // hide it.)
            return /whisper_backend_init_gpu: using \S+ backend/.test(stderr);
        } finally {
            await deleteFile(this._probeWav);
        }
    }

    // ---- Models ----------------------------------------------------------

    modelPath(id) {
        return GLib.build_filenamev([this._modelsDir, modelFileName(id)]);
    }

    async hasModel(id) {
        return await fileSize(this.modelPath(id)) > 0;
    }

    async downloadModel(id, onProgress, cancellable) {
        const { size, sha256 } = MODELS[id];
        await net.download(`${MODELS_URL}/${modelFileName(id)}`, this.modelPath(id),
            { size, sha256, onProgress, cancellable });
    }

    // ---- Persistent server -------------------------------------------------

    // Stops the server, also while it is still loading the model.
    stopServer() {
        if (this._server) {
            this._server.proc.force_exit();
            this._server = null;
        }
    }

    // Resolves to the URL of a server that has loaded the model.
    ensureServer({ binaries, model, threads, gpu }) {
        const key = `${binaries.server}|${model}|${threads}|${gpu}`;
        if (!this._server || this._server.key !== key) {
            this.stopServer();
            this._server = this._startServer(binaries.server, model, threads, gpu, key);
        }
        return this._server.url;
    }

    _startServer(binary, model, threads, gpu, key) {
        const listener = new Gio.SocketListener();
        const port = listener.add_any_inet_port(null);
        listener.close();

        const launcher = new Gio.SubprocessLauncher({ flags: Gio.SubprocessFlags.STDOUT_SILENCE });
        launcher.set_stderr_file_path(this._serverLog);
        const argv = [binary, "-m", this.modelPath(model), "-t", String(threads),
            "--host", "127.0.0.1", "--port", String(port)];
        if (!gpu)
            argv.push("--no-gpu");
        const proc = launcher.spawnv(argv);
        const server = { key, proc, url: this._whenReady(proc, `http://127.0.0.1:${port}`) };
        waitProcess(proc).then(() => {
            if (this._server === server)
                this._server = null;
        });
        return server;
    }

    async _whenReady(proc, url) {
        const deadline = GLib.get_monotonic_time() + SERVER_START_TIMEOUT_S * 1e6;
        while (proc.get_identifier()) {     // null once the process has ended
            if (GLib.get_monotonic_time() > deadline) {
                proc.force_exit();
                throw new Error("whisper-server did not start in time");
            }
            try {
                await net.fetchText(`${url}/health`, { timeout: 2 });
                return url;
            } catch (e) {
                await delay(250);
            }
        }
        throw new Error(`whisper-server stopped: ${await this._serverLogTail()}`);
    }

    async _serverLogTail() {
        try {
            return lastLines(net.bytesToText(await loadBytes(this._serverLog)));
        } catch (e) {
            return "see the log";
        }
    }

    // ---- Transcription -----------------------------------------------------

    // options: { binaries, model, threads, gpu, keepLoaded, language, beamSize, prompt }
    async transcribe(wav, options, cancellable) {
        const { binaries, model, threads, gpu, language, beamSize, prompt } = options;
        if (!await this.hasModel(model))
            throw new Error("NO_MODEL");
        // Cancelled already (the applet was removed): start no server.
        cancellable.set_error_if_cancelled();
        if (options.keepLoaded || (binaries.server && !binaries.cli)) {
            const url = await unlessCancelled(this.ensureServer(options), cancellable);
            const response = await net.postWav(`${url}/inference`, {
                response_format: "json",
                temperature: "0.0",
                // Unless told otherwise the server cuts segments at about 60 characters, even inside a word.
                max_len: "1000",
                beam_size: String(beamSize),
                language,
                prompt,
            }, await loadBytes(wav, cancellable), { cancellable, timeout: 600 });
            return cleanTranscript(JSON.parse(response).text || "");
        }
        if (!binaries.cli)
            throw new Error("NO_ENGINE");
        const argv = [binaries.cli, "-m", this.modelPath(model), "-f", wav, "-l", language,
            "-t", String(threads), "-nt", "-np", "-bs", String(beamSize)];
        if (!gpu)
            argv.push("--no-gpu");
        if (prompt)
            argv.push("--prompt", prompt);
        return cleanTranscript(await runChecked(argv, { cancellable }));
    }
};

// Natural-language glossary prompt that biases Whisper toward the terms.
//
// Adapted from normalizeTerms()/buildWhisperPrompt() in opencode-voice-dictation
// (src/terms.ts), https://github.com/evious/opencode-voice-dictation
// Copyright (c) 2026 Fran Carlos. Licensed under the MIT License;
// see LICENSE-opencode-voice-dictation in this folder.
function buildPrompt(termsText) {
    const seen = new Set();
    const terms = [];
    for (const raw of (termsText || "").split(/[,;\n]+/)) {
        const term = raw.trim().replace(/\s+/g, " ");
        if (!term || seen.has(term.toLowerCase()))
            continue;
        if (terms.length === 60 || [...terms, term].join(", ").length > 900)
            break;
        seen.add(term.toLowerCase());
        terms.push(term);
    }
    return terms.length > 0 ? `Glossary: ${terms.join(", ")}.` : "";
}
