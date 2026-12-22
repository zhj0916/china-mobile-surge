/*
 * Surge compatibility layer for ChinaMobile (remove_ads.js).
 *
 * The upstream Loon script calls Loon's built-in $crypto.aes.encrypt/decrypt
 * (AES-CBC, PKCS#7). Surge 6.1.0 does not expose that synchronous API, so this
 * preamble provides the two methods the script uses. It is pure JavaScript and
 * works with both Surge's JavaScriptCore and WebView engines.
 *
 * The upstream script is MIT licensed:
 * Copyright (c) 2026 MyCookieCenter
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the "Software"), to deal
 * in the Software without restriction, including without limitation the rights
 * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 * copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions:
 *
 * The above copyright notice and this permission notice shall be included in all
 * copies or substantial portions of the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
 * SOFTWARE.
 */
(function (root) {
  "use strict";

  // ---------- GF(2^8) arithmetic and AES lookup tables ----------
  function gfMultiply(a, b) {
    var product = 0;
    for (var i = 0; i < 8; i++) {
      if (b & 1) product ^= a;
      var high = a & 0x80;
      a = (a << 1) & 0xff;
      if (high) a ^= 0x1b;
      b >>= 1;
    }
    return product;
  }

  function rotateLeft8(value, count) {
    return ((value << count) | (value >> (8 - count))) & 0xff;
  }

  var SBOX = new Uint8Array(256);
  var INV_SBOX = new Uint8Array(256);
  var MUL9 = new Uint8Array(256);
  var MUL11 = new Uint8Array(256);
  var MUL13 = new Uint8Array(256);
  var MUL14 = new Uint8Array(256);

  (function buildTables() {
    for (var value = 0; value < 256; value++) {
      // Multiplicative inverse in GF(2^8): value^254 (0 maps to 0).
      var base = value;
      var exponent = 254;
      var inverse = 1;
      while (exponent > 0) {
        if (exponent & 1) inverse = gfMultiply(inverse, base);
        base = gfMultiply(base, base);
        exponent >>= 1;
      }
      if (value === 0) inverse = 0;
      var substituted =
        inverse ^
        rotateLeft8(inverse, 1) ^
        rotateLeft8(inverse, 2) ^
        rotateLeft8(inverse, 3) ^
        rotateLeft8(inverse, 4) ^
        0x63;
      SBOX[value] = substituted;
      INV_SBOX[substituted] = value;

      MUL9[value] = gfMultiply(value, 9);
      MUL11[value] = gfMultiply(value, 11);
      MUL13[value] = gfMultiply(value, 13);
      MUL14[value] = gfMultiply(value, 14);
    }
  })();

  function xtime(value) {
    return ((value << 1) ^ (value & 0x80 ? 0x1b : 0)) & 0xff;
  }

  // ---------- Key schedule ----------
  function subWord(word) {
    return (
      (SBOX[(word >>> 24) & 0xff] << 24) |
      (SBOX[(word >>> 16) & 0xff] << 16) |
      (SBOX[(word >>> 8) & 0xff] << 8) |
      SBOX[word & 0xff]
    ) >>> 0;
  }

  function rotWord(word) {
    return ((word << 8) | (word >>> 24)) >>> 0;
  }

  function expandKey(key) {
    var nk = key.length / 4;
    var rounds = nk + 6;
    var words = new Uint32Array(4 * (rounds + 1));
    var i;
    for (i = 0; i < nk; i++) {
      words[i] =
        ((key[4 * i] << 24) |
          (key[4 * i + 1] << 16) |
          (key[4 * i + 2] << 8) |
          key[4 * i + 3]) >>>
        0;
    }
    var rcon = 1;
    for (i = nk; i < words.length; i++) {
      var temp = words[i - 1];
      if (i % nk === 0) {
        temp = subWord(rotWord(temp)) ^ (rcon << 24);
        rcon = xtime(rcon);
      } else if (nk > 6 && i % nk === 4) {
        temp = subWord(temp);
      }
      words[i] = (words[i - nk] ^ temp) >>> 0;
    }
    return { words: words, rounds: rounds };
  }

  function addRoundKey(state, words, round) {
    for (var column = 0; column < 4; column++) {
      var word = words[round * 4 + column];
      var offset = column * 4;
      state[offset] ^= (word >>> 24) & 0xff;
      state[offset + 1] ^= (word >>> 16) & 0xff;
      state[offset + 2] ^= (word >>> 8) & 0xff;
      state[offset + 3] ^= word & 0xff;
    }
  }

  // ---------- Block transforms ----------
  function shiftRows(state) {
    var temp = state[1];
    state[1] = state[5];
    state[5] = state[9];
    state[9] = state[13];
    state[13] = temp;

    temp = state[2];
    state[2] = state[10];
    state[10] = temp;
    temp = state[6];
    state[6] = state[14];
    state[14] = temp;

    temp = state[15];
    state[15] = state[11];
    state[11] = state[7];
    state[7] = state[3];
    state[3] = temp;
  }

  function invShiftRows(state) {
    var temp = state[13];
    state[13] = state[9];
    state[9] = state[5];
    state[5] = state[1];
    state[1] = temp;

    temp = state[2];
    state[2] = state[10];
    state[10] = temp;
    temp = state[6];
    state[6] = state[14];
    state[14] = temp;

    temp = state[3];
    state[3] = state[7];
    state[7] = state[11];
    state[11] = state[15];
    state[15] = temp;
  }

  function mixColumns(state) {
    for (var column = 0; column < 4; column++) {
      var offset = column * 4;
      var a0 = state[offset];
      var a1 = state[offset + 1];
      var a2 = state[offset + 2];
      var a3 = state[offset + 3];
      var all = a0 ^ a1 ^ a2 ^ a3;
      state[offset] = a0 ^ all ^ xtime(a0 ^ a1);
      state[offset + 1] = a1 ^ all ^ xtime(a1 ^ a2);
      state[offset + 2] = a2 ^ all ^ xtime(a2 ^ a3);
      state[offset + 3] = a3 ^ all ^ xtime(a3 ^ a0);
    }
  }

  function invMixColumns(state) {
    for (var column = 0; column < 4; column++) {
      var offset = column * 4;
      var a0 = state[offset];
      var a1 = state[offset + 1];
      var a2 = state[offset + 2];
      var a3 = state[offset + 3];
      state[offset] = MUL14[a0] ^ MUL11[a1] ^ MUL13[a2] ^ MUL9[a3];
      state[offset + 1] = MUL9[a0] ^ MUL14[a1] ^ MUL11[a2] ^ MUL13[a3];
      state[offset + 2] = MUL13[a0] ^ MUL9[a1] ^ MUL14[a2] ^ MUL11[a3];
      state[offset + 3] = MUL11[a0] ^ MUL13[a1] ^ MUL9[a2] ^ MUL14[a3];
    }
  }

  function encryptBlock(state, schedule) {
    var rounds = schedule.rounds;
    var words = schedule.words;
    var round;
    var i;
    addRoundKey(state, words, 0);
    for (round = 1; round < rounds; round++) {
      for (i = 0; i < 16; i++) state[i] = SBOX[state[i]];
      shiftRows(state);
      mixColumns(state);
      addRoundKey(state, words, round);
    }
    for (i = 0; i < 16; i++) state[i] = SBOX[state[i]];
    shiftRows(state);
    addRoundKey(state, words, rounds);
  }

  function decryptBlock(state, schedule) {
    var rounds = schedule.rounds;
    var words = schedule.words;
    var round;
    var i;
    addRoundKey(state, words, rounds);
    for (round = rounds - 1; round > 0; round--) {
      invShiftRows(state);
      for (i = 0; i < 16; i++) state[i] = INV_SBOX[state[i]];
      addRoundKey(state, words, round);
      invMixColumns(state);
    }
    invShiftRows(state);
    for (i = 0; i < 16; i++) state[i] = INV_SBOX[state[i]];
    addRoundKey(state, words, 0);
  }

  // ---------- Public adapter: $crypto.aes.encrypt / decrypt ----------
  function toBytes(data) {
    if (data instanceof Uint8Array) return new Uint8Array(data);
    if (data && typeof data.length === "number") return new Uint8Array(data);
    throw new TypeError("AES input must be a byte array");
  }

  function readOptions(options) {
    options = options || {};
    var mode = String(options.mode || "cbc").toLowerCase();
    var padding = String(options.padding || "pkcs7").toLowerCase();
    if (mode !== "cbc") throw new Error("Unsupported AES mode: " + mode);
    if (padding !== "pkcs7") throw new Error("Unsupported AES padding: " + padding);
    var key = toBytes(options.key);
    var iv = toBytes(options.iv);
    if (key.length !== 16 && key.length !== 24 && key.length !== 32) {
      throw new Error("Invalid AES key length: " + key.length);
    }
    if (iv.length !== 16) throw new Error("Invalid AES-CBC IV length: " + iv.length);
    return { key: key, iv: iv };
  }

  function aesEncrypt(data, options) {
    var input = toBytes(data);
    var config = readOptions(options);
    var schedule = expandKey(config.key);
    var padLength = 16 - (input.length % 16);
    var total = input.length + padLength;
    var output = new Uint8Array(total);
    var previous = config.iv;
    var state = new Uint8Array(16);
    var offset;
    var i;
    for (offset = 0; offset < total; offset += 16) {
      for (i = 0; i < 16; i++) {
        var plain = offset + i < input.length ? input[offset + i] : padLength;
        state[i] = plain ^ previous[i];
      }
      encryptBlock(state, schedule);
      output.set(state, offset);
      previous = output.subarray(offset, offset + 16);
    }
    return { ciphertext: output };
  }

  function aesDecrypt(data, options) {
    var input = toBytes(data);
    var config = readOptions(options);
    if (input.length === 0 || input.length % 16 !== 0) {
      throw new Error("Invalid AES-CBC ciphertext length: " + input.length);
    }
    var schedule = expandKey(config.key);
    var output = new Uint8Array(input.length);
    var previous = config.iv;
    var state = new Uint8Array(16);
    var offset;
    var i;
    for (offset = 0; offset < input.length; offset += 16) {
      for (i = 0; i < 16; i++) state[i] = input[offset + i];
      decryptBlock(state, schedule);
      for (i = 0; i < 16; i++) state[i] ^= previous[i];
      output.set(state, offset);
      previous = input.subarray(offset, offset + 16);
    }
    var padLength = output[output.length - 1];
    if (padLength < 1 || padLength > 16) throw new Error("Invalid PKCS#7 padding");
    for (i = output.length - padLength; i < output.length; i++) {
      if (output[i] !== padLength) throw new Error("Invalid PKCS#7 padding");
    }
    return output.subarray(0, output.length - padLength);
  }

  root.$crypto = root.$crypto || {};
  root.$crypto.aes = {
    encrypt: aesEncrypt,
    decrypt: aesDecrypt
  };
})(typeof globalThis !== "undefined" ? globalThis : this);

/* ==================== upstream remove_ads.js starts here ==================== */
/*
 * Surge build note: in addition to this preamble, the companion differs from
 * the upstream file at two small, documented places (applied by
 * build_companion.cjs):
 *   1. signedResult() also drops a stale Content-Encoding after changing the
 *      body, so the rewritten plaintext is not mislabeled as gzip/br.
 *   2. filterCanvasLayout() detects changes by comparing the actual layout
 *      content instead of only the number of rows. Upstream missed removals
 *      that did not empty an entire row.
 * All other upstream business logic is unchanged.
 */
