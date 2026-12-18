// gettext：Cinnamon 安裝 Spices 時會把 po/*.po 編譯成 ~/.local/share/locale/<語系>/LC_MESSAGES/<UUID>.mo
//
// 語言可由設定覆寫（config 鍵 ui_language）：'system'（預設）走標準 gettext，依系統語系；
// 其他值（'en'、'zh_TW'…）改由本檔直接讀對應的 .mo 查表。不去改 Cinnamon 行程的 LANGUAGE 環境變數，
// 因為那會連帶影響所有其他 applet 的翻譯。
const GLib = imports.gi.GLib;
const Gio = imports.gi.Gio;
const Gettext = imports.gettext;

var UUID = 'healthtick-cinnamon@KanTakahiro';
const LOCALE_DIR = GLib.get_home_dir() + '/.local/share/locale';

Gettext.bindtextdomain(UUID, LOCALE_DIR);

// null：用標準 gettext；物件：覆寫語言的 msgid → 譯文（空物件即英文原文）
let _catalog = null;

var _ = function(text) {
    if (_catalog) {
        const t = _catalog[text];
        return t ? t : text;
    }
    return Gettext.dgettext(UUID, text);
};

/** 解析 .mo（GNU gettext 二進位格式）為 {msgid: msgstr}。不處理複數與 msgctxt（本專案不用）。 */
var parseMo = function(bytes) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let le;
    const magic = view.getUint32(0, true);
    if (magic === 0x950412de) le = true;
    else if (magic === 0xde120495) le = false;
    else throw new Error('not a .mo file');
    const count = view.getUint32(8, le);
    const origTable = view.getUint32(12, le);
    const transTable = view.getUint32(16, le);
    const dec = new TextDecoder('utf-8');
    const str = (table, i) => {
        const len = view.getUint32(table + i * 8, le);
        const off = view.getUint32(table + i * 8 + 4, le);
        return dec.decode(new Uint8Array(bytes.buffer, bytes.byteOffset + off, len));
    };
    const out = {};
    for (let i = 0; i < count; i++) {
        const id = str(origTable, i);
        if (id === '' || id.includes('\0') || id.includes('\x04')) continue;   // 檔頭、複數、msgctxt
        out[id] = str(transTable, i);
    }
    return out;
};

/**
 * 切換語言。'system' 立即生效；其他語言非同步載入 .mo，載入完成才切換並呼叫 done()
 * （找不到 .mo 時，指定 'en' 仍為英文原文，其餘語言退回系統語系）。
 */
var setLanguage = function(code, done) {
    if (!code || code === 'system') {
        _catalog = null;
        if (done) done();
        return;
    }
    if (code === 'en') {
        _catalog = {};
        if (done) done();
        return;
    }
    const file = Gio.File.new_for_path(`${LOCALE_DIR}/${code}/LC_MESSAGES/${UUID}.mo`);
    file.load_contents_async(null, (f, res) => {
        try {
            const [ok, contents] = f.load_contents_finish(res);
            _catalog = ok ? parseMo(contents) : null;
        } catch (e) {
            _catalog = null;
            log(`[HealthTick] cannot load ${code} translation: ${e}`);
        }
        if (done) done();
    });
};
