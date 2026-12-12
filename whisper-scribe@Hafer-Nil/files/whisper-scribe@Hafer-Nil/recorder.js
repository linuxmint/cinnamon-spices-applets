// Microphone recording to 16 kHz mono WAV, the format whisper.cpp expects.

// Loads a sibling module: Cinnamon 6.8+ has a native importer; older versions
// only offer the CommonJS loader, which is the fallback.
function _module(name) {
    const Extension = imports.ui.extension;
    return Extension.getCurrentExtension ? Extension.getCurrentExtension().imports[name] : require(`./${name}`);
}

const { SIGINT, delay, findProgram, spawn, waitProcess, loadBytes, saveBytes, fileSize, deleteFile } = _module("util");

const MIN_BYTES = 4096;          // A WAV header plus a few milliseconds of audio.
const START_GRACE_MS = 700;      // A recorder that cannot open the device exits at once.
const STOP_TIMEOUT_MS = 5000;

// Recorder candidates, tried in order until one opens the system's default
// microphone (chosen in the Cinnamon sound settings).
var candidates = async function (file) {
    const commands = [
        ["pw-record", "--rate", "16000", "--channels", "1", "--format", "s16", file],
        // A low latency, or parecord drops the last second when it is stopped.
        ["parecord", "--latency-msec=100", "--rate=16000", "--channels=1", "--format=s16le", "--file-format=wav", file],
    ];
    const found = await Promise.all(commands.map(argv => findProgram(argv[0])));
    return commands.filter((argv, i) => found[i]);
};

// Whether any recording program is installed.
var hasRecorder = async function () {
    return (await candidates("")).length > 0;
};

class Recording {
    // `exited` resolves once the recorder ends, also on its own (device lost, etc.).
    constructor(proc, file, exited) {
        this.file = file;
        this.exited = exited;
        this._proc = proc;
    }

    async _end() {
        this._proc.send_signal(SIGINT);
        await Promise.race([this.exited, delay(STOP_TIMEOUT_MS)]);
        this._proc.force_exit();     // Without effect once it has ended.
        await this.exited;
    }

    // Stops recording and resolves to the WAV path; throws if nothing was recorded.
    async stop() {
        await this._end();
        if (await fileSize(this.file) < MIN_BYTES) {
            await deleteFile(this.file);
            throw new Error("NO_AUDIO");
        }
        return this.file;
    }

    async cancel() {
        await this._end();
        await deleteFile(this.file);
    }
}

// Starts recording into `file` from the system's default microphone.
var startRecording = async function (file) {
    const list = await candidates(file);
    if (list.length === 0)
        throw new Error("NO_RECORDER");
    let lastError = "";
    for (const argv of list) {
        let proc;
        try {
            proc = spawn(argv, { capture: false });
        } catch (e) {
            lastError = e.message;
            continue;
        }
        const exited = waitProcess(proc);
        if (await Promise.race([exited.then(() => false), delay(START_GRACE_MS).then(() => true)]))
            return new Recording(proc, file, exited);
        lastError = `${argv[0]} could not open the microphone`;
        await deleteFile(file);
    }
    throw new Error(lastError);
};

// A 16 kHz, 16-bit, mono WAV file of silence, as bytes.
var silentWav = function (seconds) {
    const dataSize = 16000 * 2 * seconds;
    const wav = new Uint8Array(44 + dataSize);
    const view = new DataView(wav.buffer);
    const text = (offset, string) => wav.set(new TextEncoder().encode(string), offset);
    text(0, "RIFF");
    view.setUint32(4, 36 + dataSize, true);
    text(8, "WAVEfmt ");
    view.setUint32(16, 16, true);       // Size of the format chunk.
    view.setUint16(20, 1, true);        // PCM.
    view.setUint16(22, 1, true);        // Mono.
    view.setUint32(24, 16000, true);    // Samples per second.
    view.setUint32(28, 32000, true);    // Bytes per second.
    view.setUint16(32, 2, true);        // Bytes per sample frame.
    view.setUint16(34, 16, true);       // Bits per sample.
    text(36, "data");
    view.setUint32(40, dataSize, true);
    return wav;
};

// Where the samples of a WAV file are: { start, length, sizeAt }, sizeAt
// being the offset of the size field (-1 without a "data" chunk). It finds
// the "data" chunk instead of assuming a 44-byte header.
function _dataChunk(data) {
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    let offset = 12;
    while (offset + 8 <= data.byteLength) {
        const id = String.fromCharCode(data[offset], data[offset + 1], data[offset + 2], data[offset + 3]);
        const size = view.getUint32(offset + 4, true);
        if (id === "data")
            return { start: offset + 8, length: Math.min(size, data.byteLength - offset - 8), sizeAt: offset + 4 };
        offset += 8 + size + (size % 2);
    }
    return { start: 44, length: Math.max(data.byteLength - 44, 0), sizeAt: -1 };
}

// A recorder killed before it ended leaves the sizes in the WAV header at 0,
// and whisper.cpp rejects such a file: fill them in. `data`: the file's content.
async function _repairHeader(file, data) {
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    const { start, sizeAt } = _dataChunk(data);
    if (sizeAt < 0 || view.getUint32(sizeAt, true) !== 0)
        return;
    view.setUint32(4, data.byteLength - 8, true);
    view.setUint32(sizeAt, data.byteLength - start, true);
    await saveBytes(file, data);
}

// The samples of a 16-bit mono WAV file with the content `data`, as an Int16Array.
function _samples(data) {
    const { start, length } = _dataChunk(data);
    return new Int16Array(data.buffer, data.byteOffset + start, Math.floor(length / 2));
}

function _toDb(value) {
    return value > 0 ? 20 * Math.log10(value) : -Infinity;
}

const FRAME_SAMPLES = 320;        // 20 ms at 16 kHz.
const SPEECH_ABOVE_NOISE_DB = 10;
const SPEECH_MIN_DB = -50;
const SPEECH_MIN_FRAMES = 6;      // 0.12 s of sound, so that a short word counts; a mouse click is far shorter.
const SILENT_PEAK = 2;            // In 16-bit steps: a muted microphone gives 0.

// What the samples of a 16 kHz recording contain: "speech" (enough 20 ms
// frames clearly louder than the background noise), "noise" or "silent" (no
// signal at all, as from a muted microphone). Whisper takes seconds for a recording without
// speech and then often makes up text.
//
// This runs in the Cinnamon process: a plain function with a tight loop takes
// milliseconds, the same loop in an async function froze the desktop noticeably.
function _classifySound(samples) {
    const levels = [];
    let peak = 0;
    for (let frame = 0; frame + FRAME_SAMPLES <= samples.length; frame += FRAME_SAMPLES) {
        let sumSquares = 0;
        for (let i = frame; i < frame + FRAME_SAMPLES; i++) {
            const value = samples[i];
            const level = value < 0 ? -value : value;
            if (level > peak)
                peak = level;
            sumSquares += value * value;
        }
        levels.push(_toDb(Math.sqrt(sumSquares / FRAME_SAMPLES) / 32768));
    }
    if (peak <= SILENT_PEAK)
        return "silent";
    const noise = [...levels].sort((x, y) => x - y)[Math.floor(levels.length * 0.2)];
    const threshold = Math.max(noise + SPEECH_ABOVE_NOISE_DB, SPEECH_MIN_DB);
    return levels.filter(level => level > threshold).length >= SPEECH_MIN_FRAMES ? "speech" : "noise";
}

// Makes a finished recording readable for whisper.cpp and resolves to what it
// contains: "speech", "noise" or "silent".
var checkRecording = async function (file) {
    const data = (await loadBytes(file)).get_data();
    await _repairHeader(file, data);
    return _classifySound(_samples(data));
};
