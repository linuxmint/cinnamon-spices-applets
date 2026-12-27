/*
 * Paymos Monitor for Cinnamon (paymos-monitor@paymos.io)
 * Pure zero-dependency Paymos Merchant API v1 core module (GJS / SpiderMonkey + Node.js).
 *
 * Copyright (c) 2026 Paymos Labs
 * SPDX-License-Identifier: MIT
 */

'use strict';

// ── Canonical Paymos Merchant API v1 Constants & Catalog ──

var PLUGIN_UUID = 'paymos-monitor@paymos.io';
var PLUGIN_VERSION = '1.0.0';
var PAYMOS_USER_AGENT = 'paymos-cinnamon-applet/' + PLUGIN_VERSION;

var PAYMOS_API_ORIGIN = 'https://api.paymos.io';
var PAYMOS_CHECKOUT_ORIGIN = 'https://checkout.paymos.io';
var PAYMOS_SHORT_CHECKOUT_ORIGIN = 'https://pay.paymos.io';
var PAYMOS_DASHBOARD_URL = 'https://app.paymos.io';
var PAYMOS_PROBLEM_TYPE_BASE = 'https://paymos.io/docs/errors/codes';

var PAYMOS_AUTH_SCHEME = 'HMAC-SHA256';
var PAYMOS_TIMESTAMP_HEADER = 'X-Request-Timestamp';
var PAYMOS_WEBHOOK_SIGNATURE_HEADER = 'X-Webhook-Signature';

var PAYMOS_STABLECOINS = Object.freeze(['USDT', 'USDC', 'USD1', 'DAI']);
var PAYMOS_GOLD_BACKED_ASSETS = Object.freeze(['XAUT']);
var PAYMOS_CRYPTO_ASSETS = Object.freeze(['USDT', 'USDC', 'USD1', 'DAI', 'XAUT']);

var CRYPTO_INVOICE_DECIMALS = Object.freeze({
    USDT: 2,
    USDC: 2,
    USD1: 2,
    DAI: 2,
    XAUT: 6,
});

var PAYMOS_DEPOSIT_NETWORKS = Object.freeze([
    'TRC20',
    'ERC20',
    'BEP20',
    'POLYGON',
    'ARBITRUM',
    'OPTIMISM',
    'BASE',
    'TON',
    'AVAX',
    'SOL',
    'NEAR',
    'SUI',
    'PLASMA',
]);

var PAYMOS_WITHDRAWAL_NETWORKS = Object.freeze([
    'TRC20',
    'ERC20',
    'BEP20',
    'POLYGON',
    'ARBITRUM',
    'OPTIMISM',
    'BASE',
    'TON',
    'AVAX',
    'SOL',
    'PLASMA',
]);

var PAYMOS_DEPOSIT_ONLY_NETWORKS = Object.freeze(['NEAR', 'SUI']);

var FIAT_MINOR_UNITS = Object.freeze({
    USD: 2, EUR: 2, GBP: 2, CHF: 2, CAD: 2, AUD: 2, NZD: 2, JPY: 0,
    PLN: 2, CZK: 2, DKK: 2, SEK: 2, NOK: 2, HUF: 2, RUB: 2, UAH: 2,
    GEL: 2, CNY: 2, HKD: 2, KRW: 0, INR: 2, IDR: 2, MYR: 2, PHP: 2,
    THB: 2, VND: 0, PKR: 2, SGD: 2, BRL: 2, MXN: 2, ARS: 2, CLP: 0,
    TRY: 2, AED: 2, ILS: 2, NGN: 2, ZAR: 2, BDT: 2, BHD: 3, BMD: 2,
    KWD: 3, LKR: 2, MMK: 2, SAR: 2, TWD: 2,
});

var PAYMOS_FIAT_CURRENCIES = Object.freeze(Object.keys(FIAT_MINOR_UNITS));

var PAYMOS_WEBHOOK_EVENTS = Object.freeze([
    'invoice.awaiting_payment',
    'invoice.confirming',
    'invoice.underpaid_waiting',
    'invoice.paid',
    'invoice.paid_over',
    'invoice.underpaid',
    'invoice.expired',
    'invoice.cancelled',
    'invoice.paid_late',
    'withdrawal.created',
    'withdrawal.processing',
    'withdrawal.completed',
    'withdrawal.failed',
    'withdrawal.cancelled',
    'withdrawal.completion_rewound',
    'payment_channel.deposit.confirming',
    'payment_channel.deposit.reorged',
    'payment_channel.deposit.confirmed',
]);

var PAYMOS_FEE_SUMMARY = Object.freeze({
    standardIncomingPercent: '1.0',
    onRequestIncomingMinPercent: '0.3',
    withdrawalCommissionPercent: '0',
});

var ALLOWED_EXTERNAL_URLS = Object.freeze([
    'https://paymos.io',
    'https://paymos.io/docs/overview',
    'https://paymos.io/docs/webhooks',
    'https://paymos.io/docs/webhooks/verify',
    'https://paymos.io/docs/errors/codes',
    'https://paymos.io/docs/supported-currencies',
    'https://paymos.io/docs/testing',
    'https://paymos.io/pricing',
    'https://paymos.io/privacy',
    'https://paymos.io/terms',
    'https://app.paymos.io',
]);

var SERVER_TIME_MIN_UNIX = 1577836800; // 2020-01-01T00:00:00Z
var SERVER_TIME_MAX_UNIX = 4102444800; // 2100-01-01T00:00:00Z
var MAX_UNIX_TIMESTAMP = 999999999999;

var DEFAULT_POLL_INTERVAL_SECONDS = 300;
var MIN_POLL_INTERVAL_SECONDS = 60;
var MAX_POLL_INTERVAL_SECONDS = 3600;
var MAX_RESPONSE_BYTES = 1048576; // 1 MiB
var DEFAULT_MAX_JSON_DEPTH = 64;
var MAX_PROBLEM_ERRORS = 50;
var MAX_BALANCE_ENTRIES = 64;
var MAX_REDACTION_PROJECTION_PASSES = 4;
var MAX_REDACTION_VERIFY_PASSES = 16;

var DEFAULT_WEBHOOK_TOLERANCE_SECONDS = 300;
var MIN_WEBHOOK_TOLERANCE_SECONDS = 0;
var MAX_WEBHOOK_TOLERANCE_SECONDS = 86400;
var DEFAULT_WEBHOOK_MAX_BODY_BYTES = 1048576;
var MAX_WEBHOOK_HEADER_LENGTH = 4096;
var MAX_WEBHOOK_SIGNATURES = 16;
var MAX_ROTATION_SECRETS = 8;

var SKEW_WARN_SECONDS = 30;
var SKEW_CRITICAL_SECONDS = 240;

var REDACTED = '[REDACTED]';

// ── Internal Constants & Regular Expressions ──

const MIN_EXPLICIT_SECRET_LENGTH = 6;
const FORBIDDEN_OBJECT_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const ALLOWED_EXTERNAL_URL_SET = new Set(ALLOWED_EXTERNAL_URLS);
const WEBHOOK_EVENT_SET = new Set(PAYMOS_WEBHOOK_EVENTS);
const CRYPTO_ASSET_SET = new Set(PAYMOS_CRYPTO_ASSETS);

const POSITIVE_UNIX_TS_RE = /^[1-9][0-9]{0,11}$/;
const HEX_64_LOWER_RE = /^[0-9a-f]{64}$/;
const ASCII_METHOD_RE = /^[A-Za-z]+$/;
const CONTROL_OR_C1_RE = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/;
const CONTROL_AND_LINE_SEP_RE = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g;
const NON_PRINTABLE_ASCII_RE = /[^\x21-\x7e]/;
const NON_PRINTABLE_OR_CRLF_HEADER_RE = /[^\x20-\x7e]/;
const BAD_PERCENT_ESCAPE_RE = /%(?![0-9A-Fa-f]{2})/;
const FORBIDDEN_PATH_ENCODED_RE = /%(?:2e|2f|25|5c|00|0a|0d|3f|23)/i;
const FORBIDDEN_PATH_CHARS_RE = /[?#\\"<>{}|^`]/;
const DOT_SEGMENT_RE = /(?:^|\/)\.\.?(?:\/|$)/;
const RFC7230_TOKEN_RE = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;

const PAYMENT_API_KEY_RE = /^pk_(test|live)_[\x21-\x39\x3b-\x7e]+$/;
const PAYOUT_API_KEY_RE = /^rk_(test|live)_[\x21-\x39\x3b-\x7e]+$/;
const API_SECRET_RE = /^sk_(test|live)_[\x21-\x7e]+$/;
const CURRENCY_CODE_RE = /^[A-Z0-9]{2,16}$/;
const SIGNED_DECIMAL_RE = /^-?(?:0|[1-9][0-9]{0,19})(?:\.[0-9]{1,18})?$/;

const PROBLEM_CODE_RE = /^[a-z0-9_.-]{1,64}$/;
const PROBLEM_TYPE_DOC_RE = /^https:\/\/paymos\.io\/docs\/errors\/codes#[a-z0-9_.-]{1,64}$/;

const RAW_HTTPS_PREFIX_RE = /^https:\/\//i;
const CHECKOUT_INVOICE_PATH_RE = /^\/invoice\/[A-Za-z0-9_-]{1,128}$/;
const PAY_SHORT_PATH_RE = /^\/i\/[A-Za-z0-9_-]{1,128}$/;
const CHECKOUT_ID_START_SECRET_RE = /^(?:(?:pk|rk|sk|rs|wgt)_(?:live|test)_|whsec_|(?:pk|rk|sk|rs|wgt)_)/i;
const CHECKOUT_ID_EMBEDDED_SECRET_RE = /(?:^|[_-])(?:(?:pk|rk|sk|rs|wgt)_(?:live|test)_|whsec_)/i;

// Strictly linear O(n) secret pattern (no nested quantifiers, ReDoS-safe)
const SECRET_REDACT_RE =
    /(\[REDACTED\])|(HMAC-SHA256[ \t]{1,8}(?:\[REDACTED\]|[^\s:,;"'\\}\])<>]+):[^\s,;"'\\}\])<>]+)|((?<![A-Za-z0-9_])v1[ \t]*=[ \t]*[0-9a-fA-F]{64}(?![0-9a-fA-F]))|((?<![A-Za-z0-9_])(?:(?:pk|rk|sk|rs|wgt)_(?:live|test)_|whsec_|(?:pk|rk|sk|rs|wgt)_)(?:[^\s,;"'\\}\])<>]+))/gi;

const TOKEN_PREFIX_ONLY_RE = /^(?:(?:pk|rk|sk|rs|wgt)_(?:live|test)_|whsec_|(?:pk|rk|sk|rs|wgt)_)/i;
const TRAILING_SENTENCE_PUNCT_RE = /([.!?:]+)$/;
const HAS_ALNUM_RE = /[A-Za-z0-9]/;

const BASE64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const HEX_CHARS = '0123456789abcdef';

// FIPS 180-4 SHA-256 initial hash values and round constants
const SHA256_H = new Uint32Array([
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
    0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
]);

const SHA256_K = new Uint32Array([
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

// ── UTF-8, Binary, Base64, Hex, SHA-256, HMAC-SHA256 (Pure JS, Zero Dependencies) ──

function isWellFormedUtf8String(value) {
    if (typeof value !== 'string') return false;
    for (let i = 0; i < value.length; i += 1) {
        const code = value.charCodeAt(i);
        if (code >= 0xd800 && code <= 0xdbff) {
            const next = value.charCodeAt(i + 1);
            if (next >= 0xdc00 && next <= 0xdfff) {
                i += 1;
            } else {
                return false;
            }
        } else if (code >= 0xdc00 && code <= 0xdfff) {
            return false;
        }
    }
    return true;
}

function utf8ToBytes(str) {
    if (typeof str !== 'string') {
        throw new TypeError('Input must be a string.');
    }
    if (!isWellFormedUtf8String(str)) {
        throw new TypeError('String contains invalid UTF-8 (unpaired surrogate code units).');
    }
    const out = [];
    for (let i = 0; i < str.length; i += 1) {
        let code = str.charCodeAt(i);
        if (code < 0x80) {
            out.push(code);
        } else if (code < 0x800) {
            out.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
        } else if (code >= 0xd800 && code <= 0xdbff) {
            const low = str.charCodeAt(i + 1);
            i += 1;
            const cp = ((code - 0xd800) << 10) + (low - 0xdc00) + 0x10000;
            out.push(
                0xf0 | (cp >> 18),
                0x80 | ((cp >> 12) & 0x3f),
                0x80 | ((cp >> 6) & 0x3f),
                0x80 | (cp & 0x3f)
            );
        } else {
            out.push(
                0xe0 | (code >> 12),
                0x80 | ((code >> 6) & 0x3f),
                0x80 | (code & 0x3f)
            );
        }
    }
    return new Uint8Array(out);
}

function bytesToUtf8Strict(input) {
    const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
    let out = '';
    let i = 0;
    const len = bytes.length;
    while (i < len) {
        const b0 = bytes[i];
        if (b0 < 0x80) {
            out += String.fromCharCode(b0);
            i += 1;
        } else if ((b0 & 0xe0) === 0xc0) {
            if (i + 1 >= len) throw new TypeError('Truncated 2-byte UTF-8 sequence.');
            const b1 = bytes[i + 1];
            if ((b1 & 0xc0) !== 0x80) throw new TypeError('Invalid UTF-8 continuation byte.');
            const cp = ((b0 & 0x1f) << 6) | (b1 & 0x3f);
            if (cp < 0x80) throw new TypeError('Overlong 2-byte UTF-8 sequence.');
            out += String.fromCharCode(cp);
            i += 2;
        } else if ((b0 & 0xf0) === 0xe0) {
            if (i + 2 >= len) throw new TypeError('Truncated 3-byte UTF-8 sequence.');
            const b1 = bytes[i + 1];
            const b2 = bytes[i + 2];
            if ((b1 & 0xc0) !== 0x80 || (b2 & 0xc0) !== 0x80) {
                throw new TypeError('Invalid UTF-8 continuation byte.');
            }
            const cp = ((b0 & 0x0f) << 12) | ((b1 & 0x3f) << 6) | (b2 & 0x3f);
            if (cp < 0x800 || (cp >= 0xd800 && cp <= 0xdfff)) {
                throw new TypeError('Overlong or surrogate 3-byte UTF-8 sequence.');
            }
            out += String.fromCharCode(cp);
            i += 3;
        } else if ((b0 & 0xf8) === 0xf0) {
            if (i + 3 >= len) throw new TypeError('Truncated 4-byte UTF-8 sequence.');
            const b1 = bytes[i + 1];
            const b2 = bytes[i + 2];
            const b3 = bytes[i + 3];
            if ((b1 & 0xc0) !== 0x80 || (b2 & 0xc0) !== 0x80 || (b3 & 0xc0) !== 0x80) {
                throw new TypeError('Invalid UTF-8 continuation byte.');
            }
            const cp = ((b0 & 0x07) << 18) | ((b1 & 0x3f) << 12) | ((b2 & 0x3f) << 6) | (b3 & 0x3f);
            if (cp < 0x10000 || cp > 0x10ffff) {
                throw new TypeError('Out-of-range 4-byte UTF-8 sequence.');
            }
            const adj = cp - 0x10000;
            out += String.fromCharCode(0xd800 + (adj >> 10), 0xdc00 + (adj & 0x3ff));
            i += 4;
        } else {
            throw new TypeError('Invalid UTF-8 leading byte.');
        }
    }
    return out;
}

function toBytes(input) {
    if (typeof input === 'string') {
        return utf8ToBytes(input);
    }
    if (input instanceof Uint8Array) {
        const copy = new Uint8Array(input.byteLength);
        copy.set(input);
        return copy;
    }
    throw new TypeError('Input must be a string or Uint8Array.');
}

function bytesToHex(bytes) {
    let out = '';
    for (let i = 0; i < bytes.length; i += 1) {
        const b = bytes[i];
        out += HEX_CHARS[(b >>> 4) & 0x0f] + HEX_CHARS[b & 0x0f];
    }
    return out;
}

function hexToBytes(hex) {
    if (typeof hex !== 'string' || hex.length % 2 !== 0 || !/^[0-9a-fA-F]*$/.test(hex)) {
        throw new TypeError('Invalid hexadecimal string.');
    }
    const out = new Uint8Array(hex.length / 2);
    for (let i = 0; i < out.length; i += 1) {
        out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
    }
    return out;
}

function bytesToBase64(bytes) {
    let out = '';
    const len = bytes.length;
    for (let i = 0; i < len; i += 3) {
        const b0 = bytes[i];
        const has1 = i + 1 < len;
        const has2 = i + 2 < len;
        const b1 = has1 ? bytes[i + 1] : 0;
        const b2 = has2 ? bytes[i + 2] : 0;
        const triplet = (b0 << 16) | (b1 << 8) | b2;
        out += BASE64_ALPHABET[(triplet >>> 18) & 0x3f];
        out += BASE64_ALPHABET[(triplet >>> 12) & 0x3f];
        out += has1 ? BASE64_ALPHABET[(triplet >>> 6) & 0x3f] : '=';
        out += has2 ? BASE64_ALPHABET[triplet & 0x3f] : '=';
    }
    return out;
}

function sha256Bytes(input) {
    const msg = toBytes(input);
    const msgLen = msg.length;
    const bitLenHigh = Math.floor(msgLen / 0x20000000);
    const bitLenLow = (msgLen << 3) >>> 0;

    // Pad with 0x80, zeros, and 64-bit big-endian bit length
    const paddedLen = Math.ceil((msgLen + 9) / 64) * 64;
    const padded = new Uint8Array(paddedLen);
    padded.set(msg);
    padded[msgLen] = 0x80;

    const view = new DataView(padded.buffer);
    view.setUint32(paddedLen - 8, bitLenHigh >>> 0, false);
    view.setUint32(paddedLen - 4, bitLenLow >>> 0, false);

    let h0 = SHA256_H[0];
    let h1 = SHA256_H[1];
    let h2 = SHA256_H[2];
    let h3 = SHA256_H[3];
    let h4 = SHA256_H[4];
    let h5 = SHA256_H[5];
    let h6 = SHA256_H[6];
    let h7 = SHA256_H[7];

    const w = new Uint32Array(64);

    for (let offset = 0; offset < paddedLen; offset += 64) {
        for (let i = 0; i < 16; i += 1) {
            w[i] = view.getUint32(offset + i * 4, false);
        }
        for (let i = 16; i < 64; i += 1) {
            const w15 = w[i - 15];
            const s0 = ((w15 >>> 7) | (w15 << 25)) ^ ((w15 >>> 18) | (w15 << 14)) ^ (w15 >>> 3);
            const w2 = w[i - 2];
            const s1 = ((w2 >>> 17) | (w2 << 15)) ^ ((w2 >>> 19) | (w2 << 13)) ^ (w2 >>> 10);
            w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
        }

        let a = h0;
        let b = h1;
        let c = h2;
        let d = h3;
        let e = h4;
        let f = h5;
        let g = h6;
        let h = h7;

        for (let i = 0; i < 64; i += 1) {
            const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
            const ch = (e & f) ^ ((~e) & g);
            const temp1 = (h + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
            const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
            const maj = (a & b) ^ (a & c) ^ (b & c);
            const temp2 = (S0 + maj) >>> 0;

            h = g;
            g = f;
            f = e;
            e = (d + temp1) >>> 0;
            d = c;
            c = b;
            b = a;
            a = (temp1 + temp2) >>> 0;
        }

        h0 = (h0 + a) >>> 0;
        h1 = (h1 + b) >>> 0;
        h2 = (h2 + c) >>> 0;
        h3 = (h3 + d) >>> 0;
        h4 = (h4 + e) >>> 0;
        h5 = (h5 + f) >>> 0;
        h6 = (h6 + g) >>> 0;
        h7 = (h7 + h) >>> 0;
    }

    const digest = new Uint8Array(32);
    const outView = new DataView(digest.buffer);
    outView.setUint32(0, h0, false);
    outView.setUint32(4, h1, false);
    outView.setUint32(8, h2, false);
    outView.setUint32(12, h3, false);
    outView.setUint32(16, h4, false);
    outView.setUint32(20, h5, false);
    outView.setUint32(24, h6, false);
    outView.setUint32(28, h7, false);
    return digest;
}

function sha256Hex(input) {
    return bytesToHex(sha256Bytes(input));
}

function hmacSha256Bytes(keyInput, messageInput) {
    let key = toBytes(keyInput);
    const message = toBytes(messageInput);
    const blockSize = 64;

    if (key.length > blockSize) {
        key = sha256Bytes(key);
    }

    const keyBlock = new Uint8Array(blockSize);
    keyBlock.set(key);

    const ipad = new Uint8Array(blockSize + message.length);
    const opad = new Uint8Array(blockSize + 32);
    for (let i = 0; i < blockSize; i += 1) {
        ipad[i] = keyBlock[i] ^ 0x36;
        opad[i] = keyBlock[i] ^ 0x5c;
    }
    ipad.set(message, blockSize);

    const innerHash = sha256Bytes(ipad);
    opad.set(innerHash, blockSize);
    return sha256Bytes(opad);
}

function hmacSha256Hex(keyInput, messageInput) {
    return bytesToHex(hmacSha256Bytes(keyInput, messageInput));
}

function hmacSha256Base64(keyInput, messageInput) {
    return bytesToBase64(hmacSha256Bytes(keyInput, messageInput));
}

function constantTimeEqualBytes(a, b) {
    if (!(a instanceof Uint8Array) || !(b instanceof Uint8Array)) {
        return false;
    }
    const maxLen = Math.max(a.length, b.length);
    let diff = a.length ^ b.length;
    for (let i = 0; i < maxLen; i += 1) {
        const av = i < a.length ? a[i] : 0;
        const bv = i < b.length ? b[i] : 0;
        diff |= av ^ bv;
    }
    return diff === 0;
}

function constantTimeEqualStrings(a, b) {
    if (typeof a !== 'string' || typeof b !== 'string') {
        return false;
    }
    return constantTimeEqualBytes(utf8ToBytes(a), utf8ToBytes(b));
}

// ── String Helpers & Fail-Closed Secret Redaction ──

function toAsciiLowerCase(input) {
    let out = '';
    let last = 0;
    for (let i = 0; i < input.length; i += 1) {
        const code = input.charCodeAt(i);
        if (code >= 0x41 && code <= 0x5a) {
            if (i > last) out += input.slice(last, i);
            out += String.fromCharCode(code + 0x20);
            last = i + 1;
        }
    }
    if (last === 0) return input;
    if (last < input.length) out += input.slice(last);
    return out;
}

function scrubControlChars(input) {
    if (typeof input !== 'string' || input.length === 0) return '';
    return input.replace(CONTROL_AND_LINE_SEP_RE, ' ').trim();
}

function _parseHexNibble(code) {
    if (code >= 0x30 && code <= 0x39) return code - 0x30;
    if (code >= 0x41 && code <= 0x46) return code - 0x41 + 10;
    if (code >= 0x61 && code <= 0x66) return code - 0x61 + 10;
    return -1;
}

function _decodeAsciiByteToProjectedChar(byteVal) {
    if (byteVal === 0x09) return '\t';
    if (byteVal <= 0x1f || byteVal === 0x7f) return ' ';
    if (byteVal >= 0x20 && byteVal <= 0x7e) return String.fromCharCode(byteVal);
    return null;
}

function _buildDecodedAsciiProjection(input) {
    // Decodes all ASCII (0x00..0x7f) %XX and \u00XX/\U00XX escapes while mapping each
    // projected character back to its exact [start, end) span in the input string.
    // 0x09 maps to '\t'; other C0/DEL control bytes map to ' ' (word-boundary delimiter).
    let text = '';
    const starts = [];
    const ends = [];
    const len = input.length;
    let i = 0;
    while (i < len) {
        const ch = input.charCodeAt(i);
        if (ch === 0x25 && i + 2 < len) {
            const hi = _parseHexNibble(input.charCodeAt(i + 1));
            const lo = _parseHexNibble(input.charCodeAt(i + 2));
            if (hi !== -1 && lo !== -1) {
                const decodedChar = _decodeAsciiByteToProjectedChar((hi << 4) | lo);
                if (decodedChar !== null) {
                    text += decodedChar;
                    starts.push(i);
                    ends.push(i + 3);
                    i += 3;
                    continue;
                }
            }
        } else if (
            ch === 0x5c &&
            i + 5 < len &&
            (input.charCodeAt(i + 1) === 0x75 || input.charCodeAt(i + 1) === 0x55) &&
            input.charCodeAt(i + 2) === 0x30 &&
            input.charCodeAt(i + 3) === 0x30
        ) {
            const hi = _parseHexNibble(input.charCodeAt(i + 4));
            const lo = _parseHexNibble(input.charCodeAt(i + 5));
            if (hi !== -1 && lo !== -1) {
                const decodedChar = _decodeAsciiByteToProjectedChar((hi << 4) | lo);
                if (decodedChar !== null) {
                    text += decodedChar;
                    starts.push(i);
                    ends.push(i + 6);
                    i += 6;
                    continue;
                }
            }
        }
        text += input[i];
        starts.push(i);
        ends.push(i + 1);
        i += 1;
    }
    return { text: text, starts: starts, ends: ends };
}

function _collectPatternRedactionSpans(text) {
    const spans = [];
    SECRET_REDACT_RE.lastIndex = 0;
    let match;
    while ((match = SECRET_REDACT_RE.exec(text)) !== null) {
        const fullMatch = match[0];
        const start = match.index;
        const placeholder = match[1];
        const authHeader = match[2];
        const v1Sig = match[3];
        const prefixedToken = match[4];

        if (placeholder !== undefined) {
            continue;
        }
        if (authHeader !== undefined) {
            const trailingMatch = TRAILING_SENTENCE_PUNCT_RE.exec(authHeader);
            const trailingLen = trailingMatch ? trailingMatch[1].length : 0;
            spans.push({
                start: start,
                end: start + fullMatch.length - trailingLen,
                replacement: 'HMAC-SHA256 ' + REDACTED,
            });
        } else if (v1Sig !== undefined) {
            spans.push({
                start: start,
                end: start + fullMatch.length,
                replacement: 'v1=' + REDACTED,
            });
        } else if (prefixedToken !== undefined) {
            const trailingMatch = TRAILING_SENTENCE_PUNCT_RE.exec(prefixedToken);
            const trailingLen = trailingMatch ? trailingMatch[1].length : 0;
            const core = trailingLen ? prefixedToken.slice(0, -trailingLen) : prefixedToken;
            const suffix = core.replace(TOKEN_PREFIX_ONLY_RE, '');
            if (HAS_ALNUM_RE.test(suffix)) {
                spans.push({
                    start: start,
                    end: start + fullMatch.length - trailingLen,
                    replacement: REDACTED,
                });
            }
        }
    }
    return spans;
}

function _collectExplicitSecretSpans(text, secrets) {
    if (!Array.isArray(secrets) || secrets.length === 0) return [];
    const variants = new Set();
    for (let i = 0; i < secrets.length; i += 1) {
        const raw = secrets[i];
        if (typeof raw !== 'string') continue;
        const trimmed = raw.trim();
        if (trimmed.length < MIN_EXPLICIT_SECRET_LENGTH) continue;
        if (raw.length >= MIN_EXPLICIT_SECRET_LENGTH) variants.add(raw);
        variants.add(trimmed);
        const jsonEscaped = JSON.stringify(trimmed).slice(1, -1);
        if (jsonEscaped !== trimmed) variants.add(jsonEscaped);
        if (isWellFormedUtf8String(trimmed)) {
            try {
                const urlEnc = encodeURIComponent(trimmed);
                if (urlEnc !== trimmed) variants.add(urlEnc);
            } catch (_e) {
                // Ignore unencodable characters
            }
        }
    }
    if (variants.size === 0) return [];

    const sorted = Array.from(variants).sort(function (a, b) {
        return b.length - a.length;
    });
    const lowerText = toAsciiLowerCase(text);
    const spans = [];

    for (let i = 0; i < sorted.length; i += 1) {
        const needle = sorted[i];
        if (needle.length > text.length) continue;
        const lowerNeedle = toAsciiLowerCase(needle);
        let pos = 0;
        while (pos <= lowerText.length - lowerNeedle.length) {
            const idx = lowerText.indexOf(lowerNeedle, pos);
            if (idx === -1) break;
            spans.push({ start: idx, end: idx + lowerNeedle.length, replacement: REDACTED });
            pos = idx + lowerNeedle.length;
        }
    }
    return spans;
}

function _applyRedactionSpans(input, spans) {
    if (spans.length === 0) return input;
    spans.sort(function (a, b) {
        if (a.start !== b.start) return a.start - b.start;
        return b.end - a.end;
    });

    const merged = [{ start: spans[0].start, end: spans[0].end, replacement: spans[0].replacement }];
    for (let i = 1; i < spans.length; i += 1) {
        const cur = spans[i];
        const last = merged[merged.length - 1];
        if (cur.start <= last.end) {
            if (cur.end > last.end) {
                last.end = cur.end;
                if (last.replacement !== REDACTED && cur.replacement === REDACTED) {
                    last.replacement = REDACTED;
                }
            }
        } else {
            merged.push({ start: cur.start, end: cur.end, replacement: cur.replacement });
        }
    }

    let out = '';
    let cursor = 0;
    for (let i = 0; i < merged.length; i += 1) {
        const sp = merged[i];
        if (sp.start > cursor) out += input.slice(cursor, sp.start);
        out += sp.replacement;
        cursor = sp.end;
    }
    if (cursor < input.length) out += input.slice(cursor);
    return out;
}

function _hasEncodedEscapeMarkers(text) {
    return text.indexOf('%') !== -1 || text.indexOf('\\u') !== -1 || text.indexOf('\\U') !== -1;
}

function redactSecrets(input, secrets) {
    if (typeof input !== 'string' || input.length === 0) return '';
    const secretList = Array.isArray(secrets) ? secrets : [];

    const allSpans = [];
    const rawExplicit = _collectExplicitSecretSpans(input, secretList);
    for (let i = 0; i < rawExplicit.length; i += 1) allSpans.push(rawExplicit[i]);

    const rawPatterns = _collectPatternRedactionSpans(input);
    for (let i = 0; i < rawPatterns.length; i += 1) allSpans.push(rawPatterns[i]);

    // Iteratively project multi-layer %XX and \u00XX/\U00XX encodings (up to 4 mapped passes),
    // composing [starts, ends] spans back to the original input at each layer.
    let curText = input;
    let curStarts = null;
    let curEnds = null;
    for (let pass = 0; pass < MAX_REDACTION_PROJECTION_PASSES; pass += 1) {
        if (!_hasEncodedEscapeMarkers(curText)) break;
        const next = _buildDecodedAsciiProjection(curText);
        if (next.text === curText) break;

        let compStarts;
        let compEnds;
        if (curStarts === null) {
            compStarts = next.starts;
            compEnds = next.ends;
        } else {
            const len = next.starts.length;
            compStarts = new Array(len);
            compEnds = new Array(len);
            for (let m = 0; m < len; m += 1) {
                compStarts[m] = curStarts[next.starts[m]];
                compEnds[m] = curEnds[next.ends[m] - 1];
            }
        }

        const projExplicit = _collectExplicitSecretSpans(next.text, secretList);
        const projPatterns = _collectPatternRedactionSpans(next.text);
        const combinedProj = projExplicit.concat(projPatterns);
        for (let i = 0; i < combinedProj.length; i += 1) {
            const sp = combinedProj[i];
            if (sp.start >= 0 && sp.end > sp.start && sp.end <= compEnds.length) {
                allSpans.push({
                    start: compStarts[sp.start],
                    end: compEnds[sp.end - 1],
                    replacement: sp.replacement,
                });
            }
        }

        curText = next.text;
        curStarts = compStarts;
        curEnds = compEnds;
    }

    const redacted = _applyRedactionSpans(input, allSpans);

    // Fail-closed post-verify pass: if deeper nesting (> 4 layers) or residual encoding still
    // conceals any secret pattern or explicit secret, collapse the entire output to [REDACTED].
    if (_collectExplicitSecretSpans(redacted, secretList).length > 0 || _collectPatternRedactionSpans(redacted).length > 0) {
        return REDACTED;
    }
    let probeText = redacted;
    for (let vPass = 0; vPass < MAX_REDACTION_VERIFY_PASSES; vPass += 1) {
        if (!_hasEncodedEscapeMarkers(probeText)) break;
        const nextProbe = _buildDecodedAsciiProjection(probeText);
        if (nextProbe.text === probeText) break;
        probeText = nextProbe.text;
        if (
            _collectExplicitSecretSpans(probeText, secretList).length > 0 ||
            _collectPatternRedactionSpans(probeText).length > 0
        ) {
            return REDACTED;
        }
    }

    return redacted;
}

function redactAndTruncate(input, maxLength, secrets) {
    const limit =
        typeof maxLength === 'number' && Number.isSafeInteger(maxLength) && maxLength >= 0
            ? maxLength
            : 200;
    const cleaned = scrubControlChars(redactSecrets(typeof input === 'string' ? input : '', secrets));
    if (limit === 0) return '';
    if (cleaned.length <= limit) return cleaned;

    const ellipsis = limit >= 13 ? '...' : '';
    let cut = limit - ellipsis.length;

    // Never split a [REDACTED] token at the truncation boundary.
    let searchPos = 0;
    while (searchPos < cleaned.length) {
        const idx = cleaned.indexOf(REDACTED, searchPos);
        if (idx === -1 || idx >= cut) break;
        const end = idx + REDACTED.length;
        if (cut > idx && cut < end) {
            if (idx === 0) {
                return limit >= REDACTED.length ? REDACTED : '';
            }
            cut = idx;
            break;
        }
        searchPos = end;
    }

    // Never split a UTF-16 surrogate pair.
    if (cut > 0 && cut < cleaned.length) {
        const prevCode = cleaned.charCodeAt(cut - 1);
        if (prevCode >= 0xd800 && prevCode <= 0xdbff) {
            cut -= 1;
        }
    }

    const prefix = cleaned.slice(0, cut).replace(/\s+$/, '');
    if (prefix.length === 0) {
        return limit >= REDACTED.length && cleaned.indexOf(REDACTED) === 0 ? REDACTED : '';
    }
    if (ellipsis && prefix.length + ellipsis.length <= limit) {
        return prefix + ellipsis;
    }
    return prefix;
}

function maskKeyId(apiKey) {
    if (typeof apiKey !== 'string' || apiKey.length === 0) return '****';
    const prefixes = ['pk_live_', 'pk_test_', 'rk_live_', 'rk_test_'];
    for (let i = 0; i < prefixes.length; i += 1) {
        if (apiKey.indexOf(prefixes[i]) === 0) {
            return prefixes[i] + '****';
        }
    }
    return '****';
}

function escapePangoMarkup(input) {
    if (typeof input !== 'string' || input.length === 0) return '';
    return input
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

// ── Depth-Bounded, Prototype-Pollution-Safe JSON Parsing ──

function assertSafeJsonNestingDepth(jsonText, maxDepth) {
    const limit = typeof maxDepth === 'number' ? maxDepth : DEFAULT_MAX_JSON_DEPTH;
    let depth = 0;
    let inString = false;
    let escaped = false;

    for (let i = 0; i < jsonText.length; i += 1) {
        const code = jsonText.charCodeAt(i);
        if (inString) {
            if (escaped) {
                escaped = false;
            } else if (code === 0x5c) {
                escaped = true;
            } else if (code === 0x22) {
                inString = false;
            }
            continue;
        }
        if (code === 0x22) {
            inString = true;
            continue;
        }
        if (code === 0x7b || code === 0x5b) {
            depth += 1;
            if (depth > limit) {
                const err = new Error('JSON nesting depth exceeds maximum allowed depth (' + limit + ').');
                err.name = 'JsonNestingDepthError';
                err.code = 'json_depth_exceeded';
                throw err;
            }
        } else if (code === 0x7d || code === 0x5d) {
            if (depth > 0) depth -= 1;
        }
    }
}

function safeJsonParse(jsonText, maxDepth) {
    if (typeof jsonText !== 'string') {
        throw new TypeError('JSON input must be a string.');
    }
    assertSafeJsonNestingDepth(jsonText, maxDepth);
    return JSON.parse(jsonText, function (key, value) {
        if (key !== '' && FORBIDDEN_OBJECT_KEYS.has(key)) {
            const err = new Error('Forbidden prototype-polluting key is not allowed in JSON payloads.');
            err.name = 'UnsafeJsonKeyError';
            err.code = 'unsafe_json_payload';
            throw err;
        }
        return value;
    });
}

function hasUnsafeOwnKeys(value, maxDepth) {
    const limit = typeof maxDepth === 'number' ? maxDepth : DEFAULT_MAX_JSON_DEPTH;
    const seen = new WeakSet();

    function walk(node, depth) {
        if (node === null || typeof node !== 'object') return false;
        if (depth > limit) return true;
        if (seen.has(node)) return false;
        seen.add(node);

        const keys = Object.getOwnPropertyNames(node);
        for (let i = 0; i < keys.length; i += 1) {
            const k = keys[i];
            if (FORBIDDEN_OBJECT_KEYS.has(k)) return true;
            if (Array.isArray(node) && k === 'length') continue;
            if (walk(node[k], depth + 1)) return true;
        }
        return false;
    }

    return walk(value, 0);
}

// ── RFC 3986 Encoding, Path/Query & URL Allowlist Validators ──

function rfc3986Encode(value) {
    if (typeof value !== 'string' || !isWellFormedUtf8String(value)) {
        throw new TypeError('Input contains invalid UTF-8.');
    }
    return encodeURIComponent(value).replace(/[!'()*]/g, function (ch) {
        return '%' + ch.charCodeAt(0).toString(16).toUpperCase();
    });
}

function validateRequestPath(path) {
    if (
        typeof path !== 'string' ||
        path.indexOf('/') !== 0 ||
        path.indexOf('//') !== -1 ||
        NON_PRINTABLE_ASCII_RE.test(path) ||
        FORBIDDEN_PATH_CHARS_RE.test(path) ||
        BAD_PERCENT_ESCAPE_RE.test(path) ||
        DOT_SEGMENT_RE.test(path) ||
        FORBIDDEN_PATH_ENCODED_RE.test(path)
    ) {
        throw new TypeError('Request path must start with "/" and contain safe printable ASCII.');
    }
    const segments = path.split('/');
    for (let i = 0; i < segments.length; i += 1) {
        let decoded;
        try {
            decoded = decodeURIComponent(segments[i]);
        } catch (_e) {
            throw new TypeError('Request path contains invalid UTF-8 percent-encoding.');
        }
        if (
            decoded === '.' ||
            decoded === '..' ||
            decoded.indexOf('/') !== -1 ||
            decoded.indexOf('\\') !== -1 ||
            CONTROL_OR_C1_RE.test(decoded)
        ) {
            throw new TypeError('Request path contains disallowed traversal or control characters.');
        }
    }
    return path;
}

function buildCanonicalQuery(params) {
    if (params === undefined || params === null) return '';
    if (typeof params !== 'object' || Array.isArray(params)) {
        throw new TypeError('Query parameters must be a plain object.');
    }
    const pairs = [];
    const keys = Object.keys(params);
    for (let i = 0; i < keys.length; i += 1) {
        const key = keys[i];
        const raw = params[key];
        if (raw === undefined || raw === null) continue;
        if (key === '' || CONTROL_OR_C1_RE.test(key)) {
            throw new TypeError('Query parameter key cannot be empty or contain control characters.');
        }
        const encKey = rfc3986Encode(key);
        const list = Array.isArray(raw) ? raw : [raw];
        if (list.length === 0) {
            throw new TypeError('Query filter list cannot be empty.');
        }
        for (let j = 0; j < list.length; j += 1) {
            const item = list[j];
            let strVal;
            if (typeof item === 'number') {
                if (!Number.isFinite(item)) {
                    throw new TypeError('Query parameter number must be finite.');
                }
                strVal = String(item);
            } else if (typeof item === 'string') {
                if (item === '' || CONTROL_OR_C1_RE.test(item)) {
                    throw new TypeError('Query parameter value cannot be empty or contain control characters.');
                }
                strVal = item;
            } else {
                throw new TypeError('Query parameter values must be strings or finite numbers.');
            }
            pairs.push([encKey, rfc3986Encode(strVal)]);
        }
    }

    pairs.sort(function (a, b) {
        if (a[0] < b[0]) return -1;
        if (a[0] > b[0]) return 1;
        if (a[1] < b[1]) return -1;
        if (a[1] > b[1]) return 1;
        return 0;
    });

    if (pairs.length === 0) return '';
    return '?' + pairs.map(function (p) { return p[0] + '=' + p[1]; }).join('&');
}

function normalizeQueryForSigning(query) {
    if (query === undefined || query === null || query === '' || query === '?') {
        return '';
    }
    if (typeof query === 'object' && !Array.isArray(query)) {
        return buildCanonicalQuery(query);
    }
    if (typeof query !== 'string') {
        throw new TypeError('Query must be a string or parameter object.');
    }
    if (
        NON_PRINTABLE_ASCII_RE.test(query) ||
        query.indexOf('#') !== -1 ||
        query.indexOf('??') === 0 ||
        BAD_PERCENT_ESCAPE_RE.test(query)
    ) {
        throw new TypeError('Query contains invalid characters or malformed percent-encoding.');
    }
    const body = query.indexOf('?') === 0 ? query.slice(1) : query;
    if (body.length === 0 || body.indexOf('?') !== -1) {
        throw new TypeError('Query must not contain extra "?" characters.');
    }
    return '?' + body;
}

function isAllowedApiOrigin(rawUrl) {
    if (typeof rawUrl !== 'string' || rawUrl.length === 0 || rawUrl.length > 256) {
        return false;
    }
    if (!isWellFormedUtf8String(rawUrl) || NON_PRINTABLE_ASCII_RE.test(rawUrl)) {
        return false;
    }
    return /^https:\/\/api\.paymos\.io\/?$/i.test(rawUrl);
}

function validateApiRequestUrl(rawUrl) {
    if (
        typeof rawUrl !== 'string' ||
        rawUrl.length === 0 ||
        rawUrl.length > 2048 ||
        !isWellFormedUtf8String(rawUrl) ||
        NON_PRINTABLE_ASCII_RE.test(rawUrl) ||
        rawUrl.indexOf('#') !== -1 ||
        rawUrl.indexOf('\\') !== -1 ||
        !RAW_HTTPS_PREFIX_RE.test(rawUrl)
    ) {
        return null;
    }
    const schemeEnd = 'https://'.length;
    const slashIdx = rawUrl.indexOf('/', schemeEnd);
    if (slashIdx <= schemeEnd) {
        return null;
    }
    const origin = rawUrl.slice(0, slashIdx);
    if (!isAllowedApiOrigin(origin)) {
        return null;
    }
    const rest = rawUrl.slice(slashIdx);
    const qIdx = rest.indexOf('?');
    const pathPart = qIdx === -1 ? rest : rest.slice(0, qIdx);
    const queryPart = qIdx === -1 ? '' : rest.slice(qIdx);
    try {
        const cleanPath = validateRequestPath(pathPart);
        const cleanQuery = normalizeQueryForSigning(queryPart);
        return {
            origin: PAYMOS_API_ORIGIN,
            path: cleanPath,
            query: cleanQuery,
            url: PAYMOS_API_ORIGIN + cleanPath + cleanQuery,
        };
    } catch (_e) {
        return null;
    }
}

function isSafePaymosCheckoutUrl(rawUrl) {
    if (typeof rawUrl !== 'string' || rawUrl.length === 0 || rawUrl.length > 2048) {
        return false;
    }
    if (rawUrl !== rawUrl.trim() || !isWellFormedUtf8String(rawUrl)) {
        return false;
    }
    if (
        NON_PRINTABLE_ASCII_RE.test(rawUrl) ||
        CONTROL_OR_C1_RE.test(rawUrl) ||
        rawUrl.indexOf('\\') !== -1 ||
        rawUrl.indexOf('?') !== -1 ||
        rawUrl.indexOf('#') !== -1 ||
        rawUrl.indexOf('@') !== -1 ||
        rawUrl.indexOf('%') !== -1
    ) {
        return false;
    }
    if (!RAW_HTTPS_PREFIX_RE.test(rawUrl)) {
        return false;
    }

    const afterScheme = rawUrl.slice('https://'.length);
    const slashIdx = afterScheme.indexOf('/');
    if (slashIdx <= 0) {
        return false;
    }

    const rawAuthority = afterScheme.slice(0, slashIdx);
    const rawPath = afterScheme.slice(slashIdx);

    if (
        rawAuthority.indexOf(':') !== -1 ||
        rawAuthority.indexOf('@') !== -1 ||
        rawAuthority.indexOf('[') !== -1 ||
        rawAuthority.indexOf(']') !== -1 ||
        rawAuthority.charAt(rawAuthority.length - 1) === '.'
    ) {
        return false;
    }

    if (rawPath.indexOf('//') !== -1 || DOT_SEGMENT_RE.test(rawPath)) {
        return false;
    }

    const host = toAsciiLowerCase(rawAuthority);
    const idSegment = rawPath.slice(rawPath.lastIndexOf('/') + 1);
    if (
        CHECKOUT_ID_START_SECRET_RE.test(idSegment) ||
        CHECKOUT_ID_EMBEDDED_SECRET_RE.test(idSegment)
    ) {
        return false;
    }

    if (host === 'checkout.paymos.io') {
        return CHECKOUT_INVOICE_PATH_RE.test(rawPath);
    }
    if (host === 'pay.paymos.io') {
        return PAY_SHORT_PATH_RE.test(rawPath);
    }
    return false;
}

function isSafeExternalPaymosUrl(rawUrl) {
    if (typeof rawUrl !== 'string') return false;
    return ALLOWED_EXTERNAL_URL_SET.has(rawUrl);
}

// ── Credential Validation & Request Signing (HMAC-SHA256) ──

function validateApiKey(apiKey, options) {
    const opts = options || {};
    const allowPayment = opts.allowPayment !== false;
    const allowPayout = opts.allowPayout !== false;

    if (typeof apiKey !== 'string' || apiKey.length === 0) {
        const err = new Error('Paymos API key is required.');
        err.code = 'invalid_credentials';
        throw err;
    }
    const trimmed = apiKey.trim();
    if (trimmed !== apiKey || NON_PRINTABLE_ASCII_RE.test(apiKey) || apiKey.indexOf(':') !== -1) {
        const err = new Error('Paymos API key contains invalid whitespace, colon, or control characters.');
        err.code = 'invalid_credentials';
        throw err;
    }

    const payMatch = PAYMENT_API_KEY_RE.exec(apiKey);
    if (payMatch) {
        if (!allowPayment) {
            const err = new Error(
                'GET /v1/balances requires a Payout API key (rk_live_* or rk_test_*); Payment keys (pk_*) are rejected (HTTP 403 payout_key_required).'
            );
            err.code = 'payout_key_required';
            throw err;
        }
        return { apiKey: apiKey, keyType: 'payment', env: payMatch[1] };
    }

    const payoutMatch = PAYOUT_API_KEY_RE.exec(apiKey);
    if (payoutMatch) {
        if (!allowPayout) {
            const err = new Error('This endpoint requires a Payment API key (pk_live_* or pk_test_*).');
            err.code = 'invalid_key_scope';
            throw err;
        }
        return { apiKey: apiKey, keyType: 'payout', env: payoutMatch[1] };
    }

    const err = new Error(
        'Invalid Paymos API key format. Expected lowercase prefix pk_live_*, pk_test_*, rk_live_*, or rk_test_*.'
    );
    err.code = 'invalid_credentials';
    throw err;
}

function validateApiSecret(apiSecret, expectedEnv) {
    if (typeof apiSecret !== 'string' || apiSecret.length === 0) {
        const err = new Error('Paymos API signing secret is required.');
        err.code = 'invalid_credentials';
        throw err;
    }
    if (apiSecret.trim() !== apiSecret || NON_PRINTABLE_ASCII_RE.test(apiSecret)) {
        const err = new Error('Paymos API signing secret contains invalid whitespace or control characters.');
        err.code = 'invalid_credentials';
        throw err;
    }

    const match = API_SECRET_RE.exec(apiSecret);
    if (!match) {
        const err = new Error('Invalid Paymos API signing secret. Expected lowercase prefix sk_live_* or sk_test_*.');
        err.code = 'invalid_credentials';
        throw err;
    }

    if (expectedEnv && match[1] !== expectedEnv) {
        const err = new Error(
            'API key environment (' + expectedEnv + ') does not match API signing secret environment (' + match[1] + ').'
        );
        err.code = 'environment_mismatch';
        throw err;
    }

    return { apiSecret: apiSecret, env: match[1] };
}

function validatePayoutCredentials(apiKey, apiSecret) {
    const parsedKey = validateApiKey(apiKey, { allowPayment: false, allowPayout: true });
    const parsedSecret = validateApiSecret(apiSecret, parsedKey.env);
    return {
        apiKey: parsedKey.apiKey,
        apiSecret: parsedSecret.apiSecret,
        keyType: 'payout',
        env: parsedKey.env,
        isSandbox: parsedKey.env === 'test',
    };
}

function signPaymosRequest(input) {
    if (!input || typeof input !== 'object') {
        throw new TypeError('Signing input object is required.');
    }

    const parsedKey = validateApiKey(input.apiKey, { allowPayment: true, allowPayout: true });
    validateApiSecret(input.apiSecret, parsedKey.env);

    const upperMethod = String(input.method || '').toUpperCase();
    if (!ASCII_METHOD_RE.test(upperMethod)) {
        throw new TypeError('Invalid HTTP method.');
    }

    const cleanPath = validateRequestPath(input.path);
    const normalizedQuery = normalizeQueryForSigning(input.query);

    let ts;
    if (typeof input.timestamp === 'number') {
        ts = input.timestamp;
    } else if (typeof input.timestamp === 'string' && POSITIVE_UNIX_TS_RE.test(input.timestamp)) {
        ts = Number(input.timestamp);
    } else {
        throw new TypeError('Request timestamp must be a positive Unix integer (seconds).');
    }
    if (!Number.isSafeInteger(ts) || ts < 1 || ts > MAX_UNIX_TIMESTAMP) {
        throw new TypeError('Request timestamp must be a valid positive Unix timestamp.');
    }
    const timestampStr = String(ts);

    let bodyHash = '';
    if (input.body !== undefined && input.body !== null && input.body !== '') {
        const bodyBytes = toBytes(input.body);
        if (bodyBytes.length > 0) {
            bodyHash = sha256Hex(bodyBytes);
        }
    }

    const canonical =
        timestampStr + '\n' +
        upperMethod + '\n' +
        cleanPath + '\n' +
        normalizedQuery + '\n' +
        bodyHash;

    const signature = hmacSha256Base64(input.apiSecret, canonical);
    const authorization = PAYMOS_AUTH_SCHEME + ' ' + parsedKey.apiKey + ':' + signature;

    return {
        timestamp: timestampStr,
        method: upperMethod,
        path: cleanPath,
        query: normalizedQuery,
        bodyHash: bodyHash,
        canonical: canonical,
        signature: signature,
        authorization: authorization,
        headers: {
            Authorization: authorization,
            'X-Request-Timestamp': timestampStr,
        },
    };
}

function buildServerTimeRequest() {
    // GET /v1/time is .AllowAnonymous(): NEVER attach Authorization or X-Request-Timestamp.
    return {
        method: 'GET',
        path: '/v1/time',
        url: PAYMOS_API_ORIGIN + '/v1/time',
        headers: {
            Accept: 'application/json',
            'User-Agent': PAYMOS_USER_AGENT,
        },
    };
}

function buildBalancesRequest(input) {
    const creds = validatePayoutCredentials(input.apiKey, input.apiSecret);
    const timestamp =
        input.timestamp !== undefined ? input.timestamp : Math.floor(Date.now() / 1000);
    const signed = signPaymosRequest({
        apiKey: creds.apiKey,
        apiSecret: creds.apiSecret,
        timestamp: timestamp,
        method: 'GET',
        path: '/v1/balances',
        query: '',
        body: '',
    });
    return {
        method: 'GET',
        path: '/v1/balances',
        url: PAYMOS_API_ORIGIN + '/v1/balances',
        env: creds.env,
        isSandbox: creds.isSandbox,
        headers: {
            Authorization: signed.authorization,
            'X-Request-Timestamp': signed.timestamp,
            Accept: 'application/json',
            'User-Agent': PAYMOS_USER_AGENT,
        },
    };
}

// ── Webhook Signature Verification (X-Webhook-Signature, Constant-Time) ──

function parseWebhookSignatureHeader(header) {
    if (
        typeof header !== 'string' ||
        header.length === 0 ||
        header.length > MAX_WEBHOOK_HEADER_LENGTH ||
        NON_PRINTABLE_OR_CRLF_HEADER_RE.test(header) ||
        header.trim() === ''
    ) {
        return null;
    }

    let timestamp = undefined;
    let timestampCount = 0;
    const signatures = [];
    const parts = header.split(',');

    for (let i = 0; i < parts.length; i += 1) {
        const rawPart = parts[i];
        if (rawPart.length === 0 || rawPart !== rawPart.trim()) return null;
        const sep = rawPart.indexOf('=');
        if (sep < 1) return null;

        const key = rawPart.slice(0, sep);
        const value = rawPart.slice(sep + 1);
        if (key === '' || value === '' || value.indexOf('=') !== -1 || /\s/.test(key) || /\s/.test(value)) {
            return null;
        }

        if (key === 't') {
            timestampCount += 1;
            if (timestampCount > 1 || !POSITIVE_UNIX_TS_RE.test(value)) return null;
            const parsedTs = Number(value);
            if (!Number.isSafeInteger(parsedTs) || parsedTs < 1 || parsedTs > MAX_UNIX_TIMESTAMP) {
                return null;
            }
            timestamp = parsedTs;
        } else if (key === 'v1') {
            if (!HEX_64_LOWER_RE.test(value) || signatures.length >= MAX_WEBHOOK_SIGNATURES) {
                return null;
            }
            signatures.push(value);
        } else {
            return null;
        }
    }

    if (timestamp === undefined || timestampCount !== 1 || signatures.length === 0) {
        return null;
    }

    return { timestamp: timestamp, signatures: signatures };
}

function _normalizeWebhookSecrets(secret, previousSecret) {
    const entries = [];
    const seen = new Set();

    if (typeof secret === 'string') {
        if (secret.trim() === '' || !isWellFormedUtf8String(secret)) return null;
        seen.add(secret);
        entries.push({ value: secret, label: 'primary' });
    } else if (Array.isArray(secret)) {
        if (secret.length === 0 || secret.length > MAX_ROTATION_SECRETS) return null;
        for (let i = 0; i < secret.length; i += 1) {
            const item = secret[i];
            if (typeof item !== 'string' || item.trim() === '' || !isWellFormedUtf8String(item)) {
                return null;
            }
            if (!seen.has(item)) {
                seen.add(item);
                entries.push({ value: item, label: i === 0 ? 'primary' : 'previous' });
            }
        }
    } else {
        return null;
    }

    if (previousSecret !== undefined && previousSecret !== null && previousSecret !== '') {
        if (
            typeof previousSecret !== 'string' ||
            previousSecret.trim() === '' ||
            !isWellFormedUtf8String(previousSecret)
        ) {
            return null;
        }
        if (!seen.has(previousSecret)) {
            if (entries.length >= MAX_ROTATION_SECRETS) return null;
            seen.add(previousSecret);
            entries.push({ value: previousSecret, label: 'previous' });
        }
    }

    return entries.length > 0 ? entries : null;
}

function _resolveWebhookSignatureHeader(input) {
    const headerName = input.headerName !== undefined ? input.headerName : PAYMOS_WEBHOOK_SIGNATURE_HEADER;
    if (
        typeof headerName !== 'string' ||
        !RFC7230_TOKEN_RE.test(headerName) ||
        toAsciiLowerCase(headerName) !== 'x-webhook-signature'
    ) {
        return { ok: false, reason: 'malformed_header' };
    }

    if (input.signatureHeader !== undefined) {
        if (typeof input.signatureHeader !== 'string' || input.signatureHeader.trim() === '') {
            return { ok: false, reason: 'missing_signature' };
        }
        return { ok: true, value: input.signatureHeader };
    }

    const headers = input.headers;
    if (headers === undefined || headers === null) {
        return { ok: false, reason: 'missing_signature' };
    }
    if (typeof headers !== 'object' || Array.isArray(headers)) {
        return { ok: false, reason: 'malformed_header' };
    }

    const keys = Object.keys(headers);
    let matchCount = 0;
    let foundVal = undefined;
    for (let i = 0; i < keys.length; i += 1) {
        if (toAsciiLowerCase(keys[i]) === 'x-webhook-signature') {
            matchCount += 1;
            if (matchCount > 1) return { ok: false, reason: 'malformed_header' };
            foundVal = headers[keys[i]];
        }
    }
    if (matchCount === 0 || foundVal === undefined) {
        return { ok: false, reason: 'missing_signature' };
    }
    if (Array.isArray(foundVal)) {
        if (foundVal.length === 0) return { ok: false, reason: 'missing_signature' };
        if (foundVal.length > 1) return { ok: false, reason: 'malformed_header' };
        foundVal = foundVal[0];
    }
    if (typeof foundVal !== 'string' || foundVal.trim() === '') {
        return { ok: false, reason: 'missing_signature' };
    }
    return { ok: true, value: foundVal };
}

function signWebhookPayload(secret, timestamp, rawBody) {
    if (typeof secret !== 'string' || secret.trim() === '') {
        throw new TypeError('Webhook secret must be a non-empty string.');
    }
    if (!Number.isSafeInteger(timestamp) || timestamp < 1 || timestamp > MAX_UNIX_TIMESTAMP) {
        throw new TypeError('Webhook timestamp must be a valid positive Unix timestamp.');
    }
    const bodyBytes = toBytes(rawBody);
    const prefixBytes = utf8ToBytes(String(timestamp) + '.');
    const signedBytes = new Uint8Array(prefixBytes.length + bodyBytes.length);
    signedBytes.set(prefixBytes, 0);
    signedBytes.set(bodyBytes, prefixBytes.length);
    return hmacSha256Hex(utf8ToBytes(secret), signedBytes);
}

function verifyWebhookSignature(input) {
    if (!input || (typeof input.rawBody !== 'string' && !(input.rawBody instanceof Uint8Array))) {
        return { valid: false, reason: 'invalid_body', message: 'Webhook rawBody must be a string or Uint8Array.' };
    }
    if (typeof input.rawBody === 'string' && !isWellFormedUtf8String(input.rawBody)) {
        return { valid: false, reason: 'invalid_body', message: 'Webhook rawBody contains invalid UTF-8.' };
    }

    const maxBodyBytes =
        input.maxBodyBytes !== undefined ? input.maxBodyBytes : DEFAULT_WEBHOOK_MAX_BODY_BYTES;
    if (!Number.isSafeInteger(maxBodyBytes) || maxBodyBytes < 1) {
        return { valid: false, reason: 'invalid_body', message: 'maxBodyBytes must be a positive safe integer.' };
    }

    const bodyBytes = toBytes(input.rawBody);
    if (bodyBytes.length > maxBodyBytes) {
        return {
            valid: false,
            reason: 'payload_too_large',
            message: 'Webhook rawBody exceeds maximum allowed size (' + maxBodyBytes + ' bytes).',
        };
    }

    const toleranceSeconds =
        input.toleranceSeconds !== undefined ? input.toleranceSeconds : DEFAULT_WEBHOOK_TOLERANCE_SECONDS;
    if (
        !Number.isSafeInteger(toleranceSeconds) ||
        toleranceSeconds < MIN_WEBHOOK_TOLERANCE_SECONDS ||
        toleranceSeconds > MAX_WEBHOOK_TOLERANCE_SECONDS
    ) {
        return {
            valid: false,
            reason: 'invalid_tolerance',
            message: 'Replay tolerance must be an integer between 0 and 86400 seconds.',
        };
    }

    const nowSeconds =
        input.nowSeconds !== undefined ? input.nowSeconds : Math.floor(Date.now() / 1000);
    if (!Number.isSafeInteger(nowSeconds) || nowSeconds < 1 || nowSeconds > MAX_UNIX_TIMESTAMP) {
        return { valid: false, reason: 'invalid_timestamp', message: 'Reference Unix timestamp must be positive.' };
    }

    const headerRes = _resolveWebhookSignatureHeader(input);
    if (!headerRes.ok) {
        return {
            valid: false,
            reason: headerRes.reason,
            message:
                headerRes.reason === 'missing_signature'
                    ? 'Missing X-Webhook-Signature header.'
                    : 'Malformed X-Webhook-Signature header.',
        };
    }

    const parsed = parseWebhookSignatureHeader(headerRes.value);
    if (!parsed) {
        return { valid: false, reason: 'malformed_header', message: 'Malformed X-Webhook-Signature header.' };
    }

    const deltaSeconds = nowSeconds - parsed.timestamp;
    const skewSeconds = Math.abs(deltaSeconds);
    if (skewSeconds > toleranceSeconds) {
        const isFuture = deltaSeconds < 0;
        return {
            valid: false,
            reason: isFuture ? 'timestamp_future' : 'timestamp_expired',
            message: isFuture
                ? 'Webhook timestamp is ' + skewSeconds + 's in the future (exceeds ' + toleranceSeconds + 's tolerance).'
                : 'Webhook timestamp is ' + skewSeconds + 's old (exceeds ' + toleranceSeconds + 's replay window).',
            timestamp: parsed.timestamp,
            signatureCount: parsed.signatures.length,
            skewSeconds: skewSeconds,
            deltaSeconds: deltaSeconds,
        };
    }

    const prefixBytes = utf8ToBytes(String(parsed.timestamp) + '.');
    const signedBytes = new Uint8Array(prefixBytes.length + bodyBytes.length);
    signedBytes.set(prefixBytes, 0);
    signedBytes.set(bodyBytes, prefixBytes.length);

    const candidateBytesList = parsed.signatures.map(function (hex) {
        return hexToBytes(hex);
    });

    const secretEntries = _normalizeWebhookSecrets(input.secret, input.previousSecret);
    if (!secretEntries) {
        const dummyDigest = hmacSha256Bytes(utf8ToBytes('paymos_dummy_constant_time_key_00'), signedBytes);
        for (let i = 0; i < candidateBytesList.length; i += 1) {
            constantTimeEqualBytes(dummyDigest, candidateBytesList[i]);
        }
        return {
            valid: false,
            reason: 'empty_secret',
            message: 'Webhook signing secret is required.',
            timestamp: parsed.timestamp,
            signatureCount: parsed.signatures.length,
            skewSeconds: skewSeconds,
            deltaSeconds: deltaSeconds,
        };
    }

    // Constant-time evaluation across ALL (secret, v1) pairs with zero early exit.
    let matchedIndex = -1;
    let matchedSecretIndex = -1;
    let matchedSecret = 'primary';
    let matchedSignature = '';
    let evaluatedPairs = 0;

    for (let sIdx = 0; sIdx < secretEntries.length; sIdx += 1) {
        const entry = secretEntries[sIdx];
        const expectedDigest = hmacSha256Bytes(utf8ToBytes(entry.value), signedBytes);
        for (let cIdx = 0; cIdx < candidateBytesList.length; cIdx += 1) {
            evaluatedPairs += 1;
            const isMatch = constantTimeEqualBytes(expectedDigest, candidateBytesList[cIdx]);
            if (isMatch && matchedIndex === -1) {
                matchedIndex = cIdx;
                matchedSecretIndex = sIdx;
                matchedSecret = entry.label;
                matchedSignature = parsed.signatures[cIdx];
            }
        }
    }

    if (matchedIndex !== -1) {
        return {
            valid: true,
            timestamp: parsed.timestamp,
            matchedSignature: matchedSignature,
            matchedIndex: matchedIndex,
            matchedSecretIndex: matchedSecretIndex,
            matchedSecret: matchedSecret,
            signatureCount: parsed.signatures.length,
            evaluatedPairs: evaluatedPairs,
            skewSeconds: skewSeconds,
            deltaSeconds: deltaSeconds,
        };
    }

    return {
        valid: false,
        reason: 'signature_mismatch',
        message: 'Webhook signature did not match payload bytes.',
        timestamp: parsed.timestamp,
        signatureCount: parsed.signatures.length,
        evaluatedPairs: evaluatedPairs,
        skewSeconds: skewSeconds,
        deltaSeconds: deltaSeconds,
    };
}

function verifyAndInspectWebhook(input) {
    const secretList = [];
    if (typeof input.secret === 'string') secretList.push(input.secret);
    else if (Array.isArray(input.secret)) {
        for (let i = 0; i < input.secret.length; i += 1) {
            if (typeof input.secret[i] === 'string') secretList.push(input.secret[i]);
        }
    }
    if (typeof input.previousSecret === 'string') secretList.push(input.previousSecret);

    const verification = verifyWebhookSignature(input);
    if (!verification.valid) {
        return {
            ok: false,
            stage: 'signature',
            reason: verification.reason,
            message: scrubControlChars(redactSecrets(verification.message, secretList)),
            verification: verification,
        };
    }

    let jsonText;
    if (typeof input.rawBody === 'string') {
        jsonText = input.rawBody;
    } else {
        try {
            jsonText = bytesToUtf8Strict(input.rawBody);
        } catch (_e) {
            return {
                ok: false,
                stage: 'payload',
                reason: 'invalid_utf8',
                message: 'Webhook body contains invalid UTF-8 byte sequences.',
                verification: verification,
            };
        }
    }

    let parsed;
    try {
        parsed = safeJsonParse(jsonText);
    } catch (err) {
        const reason = err && err.name === 'UnsafeJsonKeyError' ? 'unsafe_json_payload' : 'invalid_json';
        return {
            ok: false,
            stage: 'payload',
            reason: reason,
            message:
                reason === 'unsafe_json_payload'
                    ? 'Webhook JSON payload contains forbidden prototype-polluting keys.'
                    : 'Webhook body is not valid JSON.',
            verification: verification,
        };
    }

    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed) || hasUnsafeOwnKeys(parsed)) {
        return {
            ok: false,
            stage: 'payload',
            reason: 'validation_error',
            message: 'Webhook JSON payload must be a safe JSON object.',
            verification: verification,
        };
    }

    const eventId = typeof parsed.event_id === 'string' ? parsed.event_id : '';
    const eventType = typeof parsed.event_type === 'string' ? parsed.event_type : '';
    const version = typeof parsed.version === 'number' && Number.isSafeInteger(parsed.version) ? parsed.version : -1;
    const occurredAt =
        typeof parsed.occurred_at === 'number' &&
        Number.isSafeInteger(parsed.occurred_at) &&
        parsed.occurred_at >= 0 &&
        parsed.occurred_at <= MAX_UNIX_TIMESTAMP
            ? parsed.occurred_at
            : -1;
    const data = parsed.data;

    if (
        eventId === '' ||
        eventType === '' ||
        version < 1 ||
        occurredAt < 0 ||
        data === null ||
        typeof data !== 'object' ||
        Array.isArray(data)
    ) {
        return {
            ok: false,
            stage: 'payload',
            reason: 'validation_error',
            message: 'Webhook payload must include event_id, event_type, version, occurred_at, and data object.',
            verification: verification,
        };
    }

    return {
        ok: true,
        verification: verification,
        eventId: scrubControlChars(redactSecrets(eventId, secretList)),
        eventType: scrubControlChars(redactSecrets(eventType, secretList)),
        knownEventType: WEBHOOK_EVENT_SET.has(eventType),
        version: version,
        occurredAt: occurredAt,
        data: data,
    };
}

// ── RFC 9457 ProblemDetails Parser ──

function isAllowedProblemTypeUri(typeUri) {
    if (typeof typeUri !== 'string') return false;
    if (typeUri === 'about:blank') return true;
    return PROBLEM_TYPE_DOC_RE.test(typeUri);
}

function mapStatusToCode(status) {
    switch (status) {
        case 400: return 'validation';
        case 401: return 'authentication';
        case 403: return 'permission';
        case 404: return 'not_found';
        case 409: return 'conflict';
        case 410: return 'gone';
        case 429: return 'rate_limit';
        case 503: return 'unavailable';
        default: return status >= 500 ? 'server' : 'api_error';
    }
}

function parseProblemDetails(rawBody, options) {
    const opts = options || {};
    const secrets = Array.isArray(opts.secrets) ? opts.secrets : [];
    const requireErrorStatus = Boolean(opts.requireErrorStatus);

    if (typeof rawBody !== 'string' || rawBody.trim() === '') return null;
    let parsed;
    try {
        parsed = safeJsonParse(rawBody);
    } catch (_e) {
        return null;
    }
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed) || hasUnsafeOwnKeys(parsed)) {
        return null;
    }

    const problem = {};
    if (typeof parsed.type === 'string' && isAllowedProblemTypeUri(parsed.type)) {
        problem.type = parsed.type;
    }
    if (typeof parsed.title === 'string') {
        problem.title = scrubControlChars(redactSecrets(parsed.title, secrets));
    }
    if (typeof parsed.status === 'number' && Number.isInteger(parsed.status)) {
        const minStatus = requireErrorStatus ? 400 : 100;
        if (parsed.status >= minStatus && parsed.status <= 599) {
            problem.status = parsed.status;
        }
    }
    if (typeof parsed.detail === 'string') {
        problem.detail = scrubControlChars(redactSecrets(parsed.detail, secrets));
    }
    if (typeof parsed.code === 'string' && PROBLEM_CODE_RE.test(parsed.code)) {
        problem.code = parsed.code;
    }
    if (typeof parsed.field === 'string') {
        problem.field = scrubControlChars(redactSecrets(parsed.field, secrets));
    } else if (parsed.field === null) {
        problem.field = null;
    }
    if (typeof parsed.trace_id === 'string') {
        problem.trace_id = scrubControlChars(redactSecrets(parsed.trace_id, secrets));
    } else if (parsed.trace_id === null) {
        problem.trace_id = null;
    }
    if (Array.isArray(parsed.errors)) {
        const validErrors = [];
        const lim = Math.min(parsed.errors.length, MAX_PROBLEM_ERRORS);
        for (let i = 0; i < lim; i += 1) {
            const item = parsed.errors[i];
            if (item === null || typeof item !== 'object' || Array.isArray(item)) continue;
            const rawCode = typeof item.code === 'string' ? item.code : '';
            const code = PROBLEM_CODE_RE.test(rawCode) ? rawCode : '';
            const message =
                typeof item.message === 'string' ? scrubControlChars(redactSecrets(item.message, secrets)) : '';
            const field =
                typeof item.field === 'string'
                    ? scrubControlChars(redactSecrets(item.field, secrets))
                    : item.field === null
                        ? null
                        : undefined;
            if (code !== '' || message !== '') {
                const entry = { code: code, message: message };
                if (field !== undefined) entry.field = field;
                validErrors.push(entry);
            }
        }
        problem.errors = validErrors;
    } else if (parsed.errors === null) {
        problem.errors = null;
    }

    return Object.keys(problem).length > 0 ? problem : null;
}

function createProblemDetails(input) {
    const secrets = Array.isArray(input.secrets) ? input.secrets : [];
    const safeCode = typeof input.code === 'string' && PROBLEM_CODE_RE.test(input.code)
        ? input.code
        : 'internal_error';
    const safeStatus =
        Number.isInteger(input.status) && input.status >= 400 && input.status <= 599
            ? input.status
            : 500;
    const result = {
        type: PAYMOS_PROBLEM_TYPE_BASE + '#' + safeCode,
        title: scrubControlChars(redactSecrets(String(input.title || 'Error'), secrets)),
        status: safeStatus,
        detail: scrubControlChars(redactSecrets(String(input.detail || ''), secrets)),
        code: safeCode,
    };
    if (input.field !== undefined) {
        result.field =
            typeof input.field === 'string'
                ? scrubControlChars(redactSecrets(input.field, secrets))
                : null;
    }
    return result;
}

// ── Response Parsers (/v1/time & /v1/balances) ──

function parseServerTimeResponse(rawBody, localNowSeconds) {
    if (typeof rawBody !== 'string' || rawBody.trim() === '') {
        const err = new Error('Paymos GET /v1/time returned an empty response.');
        err.code = 'invalid_response';
        throw err;
    }
    let parsed;
    try {
        parsed = safeJsonParse(rawBody);
    } catch (_e) {
        const err = new Error('Paymos GET /v1/time returned invalid JSON.');
        err.code = 'invalid_json';
        throw err;
    }
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed) || hasUnsafeOwnKeys(parsed)) {
        const err = new Error('Paymos GET /v1/time returned an unexpected payload.');
        err.code = 'invalid_response';
        throw err;
    }
    const serverTime = parsed.server_time;
    if (
        typeof serverTime !== 'number' ||
        !Number.isSafeInteger(serverTime) ||
        serverTime < SERVER_TIME_MIN_UNIX ||
        serverTime > SERVER_TIME_MAX_UNIX
    ) {
        const err = new Error(
            'Paymos GET /v1/time server_time is missing or outside plausible Unix bounds (1577836800..4102444800).'
        );
        err.code = 'invalid_server_time';
        throw err;
    }

    const localTime =
        typeof localNowSeconds === 'number' && Number.isSafeInteger(localNowSeconds)
            ? localNowSeconds
            : Math.floor(Date.now() / 1000);
    const skewSeconds = localTime - serverTime;
    const absSkewSeconds = Math.abs(skewSeconds);
    let skewStatus = 'ok';
    if (absSkewSeconds > SKEW_CRITICAL_SECONDS) {
        skewStatus = 'critical';
    } else if (absSkewSeconds > SKEW_WARN_SECONDS) {
        skewStatus = 'warn';
    }

    return {
        origin: PAYMOS_API_ORIGIN,
        serverTime: serverTime,
        localTime: localTime,
        skewSeconds: skewSeconds,
        absSkewSeconds: absSkewSeconds,
        skewStatus: skewStatus,
    };
}

function parseBalancesResponse(rawBody) {
    if (typeof rawBody !== 'string' || rawBody.trim() === '') {
        const err = new Error('Paymos GET /v1/balances returned an empty response.');
        err.code = 'invalid_response';
        throw err;
    }
    let parsed;
    try {
        parsed = safeJsonParse(rawBody);
    } catch (_e) {
        const err = new Error('Paymos GET /v1/balances returned invalid JSON.');
        err.code = 'invalid_json';
        throw err;
    }
    if (!Array.isArray(parsed) || hasUnsafeOwnKeys(parsed)) {
        const err = new Error('Paymos GET /v1/balances must return a top-level JSON array.');
        err.code = 'invalid_balances_payload';
        throw err;
    }
    if (parsed.length > MAX_BALANCE_ENTRIES) {
        const err = new Error(
            'Paymos GET /v1/balances exceeded maximum allowed entries (' + MAX_BALANCE_ENTRIES + ').'
        );
        err.code = 'invalid_balances_payload';
        throw err;
    }

    const seen = new Set();
    const balances = [];
    for (let i = 0; i < parsed.length; i += 1) {
        const item = parsed[i];
        if (item === null || typeof item !== 'object' || Array.isArray(item)) {
            const err = new Error('Paymos GET /v1/balances entry must be a JSON object.');
            err.code = 'invalid_balances_payload';
            throw err;
        }
        const rawCurrency = item.currency;
        const rawAvailable = item.available;
        if (typeof rawCurrency !== 'string' || !CURRENCY_CODE_RE.test(rawCurrency)) {
            const err = new Error('Paymos GET /v1/balances entry has an invalid currency code.');
            err.code = 'invalid_balances_payload';
            throw err;
        }
        if (typeof rawAvailable !== 'string' || !SIGNED_DECIMAL_RE.test(rawAvailable)) {
            const err = new Error('Paymos GET /v1/balances entry has an invalid available decimal string.');
            err.code = 'invalid_balances_payload';
            throw err;
        }
        if (seen.has(rawCurrency)) {
            const err = new Error('Paymos GET /v1/balances returned a duplicate currency entry.');
            err.code = 'invalid_balances_payload';
            throw err;
        }
        seen.add(rawCurrency);
        // Strictly expose ONLY canonical wire fields { currency, available }
        balances.push({
            currency: rawCurrency,
            available: rawAvailable,
        });
    }

    return balances;
}

// ── Safe Panel, Tooltip & Menu Formatters ──

function clampPollIntervalSeconds(value) {
    const n = typeof value === 'number' ? Math.round(value) : parseInt(String(value), 10);
    if (!Number.isSafeInteger(n)) return DEFAULT_POLL_INTERVAL_SECONDS;
    if (n < MIN_POLL_INTERVAL_SECONDS) return MIN_POLL_INTERVAL_SECONDS;
    if (n > MAX_POLL_INTERVAL_SECONDS) return MAX_POLL_INTERVAL_SECONDS;
    return n;
}

function normalizeDisplayCurrency(value) {
    if (typeof value !== 'string') return 'USDT';
    const upper = value.trim().toUpperCase();
    return CRYPTO_ASSET_SET.has(upper) ? upper : 'USDT';
}

function formatDecimalAmount(decimalStr, decimals) {
    if (typeof decimalStr !== 'string' || !SIGNED_DECIMAL_RE.test(decimalStr)) {
        return '0.00';
    }
    const isNeg = decimalStr.charAt(0) === '-';
    const unsigned = isNeg ? decimalStr.slice(1) : decimalStr;
    const dotIdx = unsigned.indexOf('.');
    const intPart = dotIdx === -1 ? unsigned : unsigned.slice(0, dotIdx);
    let fracPart = dotIdx === -1 ? '' : unsigned.slice(dotIdx + 1);

    // Group integer digits with commas (pure string logic, no float rounding loss)
    let grouped = '';
    for (let i = 0; i < intPart.length; i += 1) {
        if (i > 0 && (intPart.length - i) % 3 === 0) {
            grouped += ',';
        }
        grouped += intPart.charAt(i);
    }

    if (decimals > 0) {
        if (fracPart.length < decimals) {
            while (fracPart.length < decimals) fracPart += '0';
        } else if (fracPart.length > decimals) {
            fracPart = fracPart.slice(0, decimals);
        }
        return (isNeg ? '-' : '') + grouped + '.' + fracPart;
    }
    return (isNeg ? '-' : '') + grouped;
}

function formatBalanceValue(currency, available) {
    const decimals = Object.prototype.hasOwnProperty.call(CRYPTO_INVOICE_DECIMALS, currency)
        ? CRYPTO_INVOICE_DECIMALS[currency]
        : 2;
    return formatDecimalAmount(available, decimals);
}

function formatSkewSigned(skewSeconds) {
    if (typeof skewSeconds !== 'number' || !Number.isSafeInteger(skewSeconds)) return '--';
    return (skewSeconds >= 0 ? '+' : '') + String(skewSeconds) + 's';
}

function formatUtcIsoFromUnix(unixSeconds) {
    if (typeof unixSeconds !== 'number' || !Number.isSafeInteger(unixSeconds)) return '--';
    const d = new Date(unixSeconds * 1000);
    if (Number.isNaN(d.getTime())) return '--';
    return d.toISOString().replace('.000Z', 'Z');
}

function classifyHttpErrorBadge(status, code) {
    if (code === 'payout_key_required' || code === 'invalid_credentials' || code === 'environment_mismatch') {
        return 'Key Err';
    }
    if (status === 401 || status === 403) return 'Auth Err';
    if (status === 429) return 'Rate Lim';
    if (status >= 500) return 'API Err';
    if (code === 'redirect_refused' || code === 'response_too_large') return 'Sec Err';
    if (code === 'timeout' || code === 'network_error') return 'Offline';
    return 'Err';
}

function formatSafeErrorMessage(status, rawBody, fallbackCode, secrets) {
    const secretList = Array.isArray(secrets) ? secrets : [];
    const problem = typeof rawBody === 'string' ? parseProblemDetails(rawBody, { secrets: secretList, requireErrorStatus: true }) : null;
    const code = (problem && problem.code) || fallbackCode || (status >= 400 ? mapStatusToCode(status) : 'network_error');

    if (code === 'payout_key_required') {
        return 'Payout API key (rk_live_* or rk_test_*) required for /v1/balances.';
    }
    if (code === 'environment_mismatch') {
        return 'API key and signing secret must use the same environment (live or test).';
    }
    if (code === 'invalid_credentials') {
        return 'Check Payout API key (rk_*) and signing secret (sk_*) format.';
    }
    if (code === 'redirect_refused') {
        return 'Redirect refused by strict https://api.paymos.io policy.';
    }
    if (code === 'response_too_large') {
        return 'API response exceeded the 1 MiB safety limit.';
    }
    if (status === 401) {
        return 'Authentication failed (HTTP 401). Verify rk_* key, sk_* secret, and system clock.';
    }
    if (status === 403) {
        return 'Forbidden (HTTP 403). GET /v1/balances requires a Payout key (rk_*).';
    }
    if (status === 429) {
        return 'Rate limited (HTTP 429). Increase poll interval in settings.';
    }
    if (problem && (problem.detail || problem.title)) {
        return redactAndTruncate(
            'HTTP ' + status + ' (' + code + '): ' + (problem.detail || problem.title),
            160,
            secretList
        );
    }
    if (typeof status === 'number' && status >= 400) {
        return 'Paymos API error (HTTP ' + status + ', ' + code + ').';
    }
    return redactAndTruncate('Unable to reach https://api.paymos.io (' + code + ').', 160, secretList);
}

function formatPanelLabel(state, options) {
    const opts = options || {};
    const secrets = Array.isArray(opts.secrets) ? opts.secrets : [];
    const showBalances = Boolean(opts.showBalances);
    const displayCurrency = normalizeDisplayCurrency(opts.displayCurrency);

    if (!state || state.loading) {
        return 'Paymos: ...';
    }

    if (state.timeError) {
        const badge = classifyHttpErrorBadge(state.timeError.status || 0, state.timeError.code || 'network_error');
        return redactAndTruncate('Paymos: ' + badge, 32, secrets);
    }

    if (showBalances) {
        if (state.balanceError) {
            const badge = classifyHttpErrorBadge(state.balanceError.status || 0, state.balanceError.code || 'api_error');
            return redactAndTruncate('Paymos: ' + badge, 32, secrets);
        }
        if (Array.isArray(state.balances)) {
            let entry = null;
            for (let i = 0; i < state.balances.length; i += 1) {
                if (state.balances[i].currency === displayCurrency) {
                    entry = state.balances[i];
                    break;
                }
            }
            const formattedAmt = entry ? formatBalanceValue(entry.currency, entry.available) : formatBalanceValue(displayCurrency, '0');
            const envTag = state.isSandbox ? ' [TEST]' : '';
            return redactAndTruncate(displayCurrency + ' ' + formattedAmt + envTag, 40, secrets);
        }
    }

    if (state.serverTime) {
        const signedSkew = formatSkewSigned(state.serverTime.skewSeconds);
        if (state.serverTime.skewStatus === 'critical') {
            return redactAndTruncate('Paymos: SKEW! ' + signedSkew, 32, secrets);
        }
        if (state.serverTime.skewStatus === 'warn') {
            return redactAndTruncate('Paymos: SKEW ' + signedSkew, 32, secrets);
        }
        return redactAndTruncate('Paymos: OK (' + signedSkew + ')', 32, secrets);
    }

    return 'Paymos';
}

function formatTooltipText(state, options) {
    const opts = options || {};
    const secrets = Array.isArray(opts.secrets) ? opts.secrets : [];
    const rawLines = ['Paymos Monitor (https://api.paymos.io)'];

    if (!state || state.loading) {
        rawLines.push('Status: Checking API v1...');
    } else if (state.timeError) {
        rawLines.push('API Status: Error (' + redactAndTruncate(state.timeError.message || 'Unreachable', 120, secrets) + ')');
    } else if (state.serverTime) {
        rawLines.push('API Status: Online');
        rawLines.push('Server Time (UTC): ' + formatUtcIsoFromUnix(state.serverTime.serverTime));
        rawLines.push('Clock Skew: ' + formatSkewSigned(state.serverTime.skewSeconds));
    }

    if (opts.showBalances) {
        const keyLabel = opts.apiKey ? maskKeyId(opts.apiKey) : 'not configured';
        rawLines.push('Mode: Read-Only Balances (' + keyLabel + ')');
        if (state && state.balanceError) {
            rawLines.push('Balances: ' + redactAndTruncate(state.balanceError.message || 'Error', 120, secrets));
        } else if (state && Array.isArray(state.balances)) {
            if (state.balances.length === 0) {
                rawLines.push('Balances: None reported');
            } else {
                for (let i = 0; i < state.balances.length; i += 1) {
                    const b = state.balances[i];
                    const suffix = b.currency === 'XAUT' ? ' (gold-backed)' : '';
                    rawLines.push(b.currency + suffix + ': ' + formatBalanceValue(b.currency, b.available));
                }
            }
        }
    } else {
        rawLines.push('Mode: Unsigned Health Only (GET /v1/time)');
    }

    const safeLines = [];
    let totalLen = 0;
    const maxTotal = 800;
    for (let i = 0; i < rawLines.length; i += 1) {
        const safeLine = redactAndTruncate(rawLines[i], 160, secrets);
        const added = (safeLines.length > 0 ? 1 : 0) + safeLine.length;
        if (totalLen + added > maxTotal) break;
        safeLines.push(safeLine);
        totalLen += added;
    }
    return safeLines.join('\n');
}

// ── Export Namespace (GJS top-level var + Node.js CommonJS compatibility) ──

var PaymosCore = {
    PLUGIN_UUID: PLUGIN_UUID,
    PLUGIN_VERSION: PLUGIN_VERSION,
    PAYMOS_USER_AGENT: PAYMOS_USER_AGENT,
    PAYMOS_API_ORIGIN: PAYMOS_API_ORIGIN,
    PAYMOS_CHECKOUT_ORIGIN: PAYMOS_CHECKOUT_ORIGIN,
    PAYMOS_SHORT_CHECKOUT_ORIGIN: PAYMOS_SHORT_CHECKOUT_ORIGIN,
    PAYMOS_DASHBOARD_URL: PAYMOS_DASHBOARD_URL,
    PAYMOS_PROBLEM_TYPE_BASE: PAYMOS_PROBLEM_TYPE_BASE,
    PAYMOS_AUTH_SCHEME: PAYMOS_AUTH_SCHEME,
    PAYMOS_TIMESTAMP_HEADER: PAYMOS_TIMESTAMP_HEADER,
    PAYMOS_WEBHOOK_SIGNATURE_HEADER: PAYMOS_WEBHOOK_SIGNATURE_HEADER,
    PAYMOS_STABLECOINS: PAYMOS_STABLECOINS,
    PAYMOS_GOLD_BACKED_ASSETS: PAYMOS_GOLD_BACKED_ASSETS,
    PAYMOS_CRYPTO_ASSETS: PAYMOS_CRYPTO_ASSETS,
    CRYPTO_INVOICE_DECIMALS: CRYPTO_INVOICE_DECIMALS,
    PAYMOS_DEPOSIT_NETWORKS: PAYMOS_DEPOSIT_NETWORKS,
    PAYMOS_WITHDRAWAL_NETWORKS: PAYMOS_WITHDRAWAL_NETWORKS,
    PAYMOS_DEPOSIT_ONLY_NETWORKS: PAYMOS_DEPOSIT_ONLY_NETWORKS,
    FIAT_MINOR_UNITS: FIAT_MINOR_UNITS,
    PAYMOS_FIAT_CURRENCIES: PAYMOS_FIAT_CURRENCIES,
    PAYMOS_WEBHOOK_EVENTS: PAYMOS_WEBHOOK_EVENTS,
    PAYMOS_FEE_SUMMARY: PAYMOS_FEE_SUMMARY,
    ALLOWED_EXTERNAL_URLS: ALLOWED_EXTERNAL_URLS,
    SERVER_TIME_MIN_UNIX: SERVER_TIME_MIN_UNIX,
    SERVER_TIME_MAX_UNIX: SERVER_TIME_MAX_UNIX,
    MAX_UNIX_TIMESTAMP: MAX_UNIX_TIMESTAMP,
    DEFAULT_POLL_INTERVAL_SECONDS: DEFAULT_POLL_INTERVAL_SECONDS,
    MIN_POLL_INTERVAL_SECONDS: MIN_POLL_INTERVAL_SECONDS,
    MAX_POLL_INTERVAL_SECONDS: MAX_POLL_INTERVAL_SECONDS,
    MAX_RESPONSE_BYTES: MAX_RESPONSE_BYTES,
    DEFAULT_MAX_JSON_DEPTH: DEFAULT_MAX_JSON_DEPTH,
    MAX_BALANCE_ENTRIES: MAX_BALANCE_ENTRIES,
    REDACTED: REDACTED,

    isWellFormedUtf8String: isWellFormedUtf8String,
    utf8ToBytes: utf8ToBytes,
    bytesToUtf8Strict: bytesToUtf8Strict,
    toBytes: toBytes,
    bytesToHex: bytesToHex,
    hexToBytes: hexToBytes,
    bytesToBase64: bytesToBase64,
    sha256Bytes: sha256Bytes,
    sha256Hex: sha256Hex,
    hmacSha256Bytes: hmacSha256Bytes,
    hmacSha256Hex: hmacSha256Hex,
    hmacSha256Base64: hmacSha256Base64,
    constantTimeEqualBytes: constantTimeEqualBytes,
    constantTimeEqualStrings: constantTimeEqualStrings,

    toAsciiLowerCase: toAsciiLowerCase,
    scrubControlChars: scrubControlChars,
    redactSecrets: redactSecrets,
    redactAndTruncate: redactAndTruncate,
    maskKeyId: maskKeyId,
    escapePangoMarkup: escapePangoMarkup,

    assertSafeJsonNestingDepth: assertSafeJsonNestingDepth,
    safeJsonParse: safeJsonParse,
    hasUnsafeOwnKeys: hasUnsafeOwnKeys,

    rfc3986Encode: rfc3986Encode,
    validateRequestPath: validateRequestPath,
    buildCanonicalQuery: buildCanonicalQuery,
    normalizeQueryForSigning: normalizeQueryForSigning,
    isAllowedApiOrigin: isAllowedApiOrigin,
    validateApiRequestUrl: validateApiRequestUrl,
    isSafePaymosCheckoutUrl: isSafePaymosCheckoutUrl,
    isSafeExternalPaymosUrl: isSafeExternalPaymosUrl,

    validateApiKey: validateApiKey,
    validateApiSecret: validateApiSecret,
    validatePayoutCredentials: validatePayoutCredentials,
    signPaymosRequest: signPaymosRequest,
    buildServerTimeRequest: buildServerTimeRequest,
    buildBalancesRequest: buildBalancesRequest,

    parseWebhookSignatureHeader: parseWebhookSignatureHeader,
    signWebhookPayload: signWebhookPayload,
    verifyWebhookSignature: verifyWebhookSignature,
    verifyAndInspectWebhook: verifyAndInspectWebhook,

    isAllowedProblemTypeUri: isAllowedProblemTypeUri,
    mapStatusToCode: mapStatusToCode,
    parseProblemDetails: parseProblemDetails,
    createProblemDetails: createProblemDetails,

    parseServerTimeResponse: parseServerTimeResponse,
    parseBalancesResponse: parseBalancesResponse,

    clampPollIntervalSeconds: clampPollIntervalSeconds,
    normalizeDisplayCurrency: normalizeDisplayCurrency,
    formatDecimalAmount: formatDecimalAmount,
    formatBalanceValue: formatBalanceValue,
    formatSkewSigned: formatSkewSigned,
    formatUtcIsoFromUnix: formatUtcIsoFromUnix,
    classifyHttpErrorBadge: classifyHttpErrorBadge,
    formatSafeErrorMessage: formatSafeErrorMessage,
    formatPanelLabel: formatPanelLabel,
    formatTooltipText: formatTooltipText,
};

if (typeof module !== 'undefined' && module !== null && typeof module['exports'] === 'object') {
    module['exports'] = PaymosCore;
}
