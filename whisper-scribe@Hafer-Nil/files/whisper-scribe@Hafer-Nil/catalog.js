// Static catalogs: the whisper.cpp models and the engine package.
// Exported symbols are declared with `var` or `function`.

var UUID = "whisper-scribe@Hafer-Nil";
// The name of the applet's folders in the user's data and cache directories.
var FOLDER = "whisper-scribe";

// The files of the offered whisper.cpp models, at a fixed revision of the
// repository so that size (in bytes) and checksum always match. Only quantized
// models up to about 600 MB, which also fit in the memory of ordinary computers.
var MODELS_URL = "https://huggingface.co/ggerganov/whisper.cpp/resolve/5359861c739e955e79d9a303bcbc70fb988958b1";
var MODELS = {
    "tiny-q5_1": {
        name: "Tiny",
        size: 32152673,
        sha256: "818710568da3ca15689e31a743197b520007872ff9576237bda97bd1b469c3d7",
    },
    "base-q5_1": {
        name: "Base",
        size: 59707625,
        sha256: "422f1ae452ade6f30a004d7e5c6a43195e4433bc370bf23fac9cc591f01a8898",
    },
    "small-q5_1": {
        name: "Small",
        size: 190085487,
        sha256: "ae85e4a935d7a567bd102fe55afc16bb595bdb618e11b2fc7591bc08120411bb",
    },
    "medium-q5_0": {
        name: "Medium",
        size: 539212467,
        sha256: "19fea4b380c3a618ec4723c3eef2eb785ffba0d0538cf43f8f235e7b3b34220f",
    },
    "large-v3-turbo-q5_0": {
        name: "Large Turbo",
        size: 574041195,
        sha256: "394221709cd5ad1f40c46e6031ca61bce88931e6e088c188294c6d5a55ffa7e2",
    },
};

// Distribution package with whisper-server and whisper-cli (Ubuntu 26.04 and the Linux Mint releases based on it).
var ENGINE_PACKAGE = "whisper.cpp";
// Its Vulkan backend, for a graphics card of any make (see DESIGN.md).
var GPU_PACKAGE = "libggml0-backend-vulkan";

// The name shown to the user (the model list in settings-schema.json and
// MODEL_NAMES in settings_widgets.py use the same).
function modelName(id) {
    return MODELS[id] ? MODELS[id].name : id;
}

function modelFileName(id) {
    return `ggml-${id}.bin`;
}
