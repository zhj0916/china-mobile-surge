"use strict";
// Static verification of generated artifacts; never executes upstream JavaScript.
const assert = require("assert");
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const root = process.env.CMCC_REPO_ROOT ? path.resolve(process.env.CMCC_REPO_ROOT) : __dirname;
const sha256 = (buffer) => crypto.createHash("sha256").update(buffer).digest("hex");
const lock = JSON.parse(fs.readFileSync(path.join(root, "upstream-lock.json"), "utf8"));
const moduleBuffer = fs.readFileSync(path.join(root, "ChinaMobile.sgmodule"));
const companionBuffer = fs.readFileSync(path.join(root, "ChinaMobile.surge.js"));
assert.strictEqual(sha256(moduleBuffer), lock.generated.sgmoduleSha256, "sgmodule hash does not match upstream-lock.json");
assert.strictEqual(sha256(companionBuffer), lock.generated.companionSha256, "companion hash does not match upstream-lock.json");

const text = moduleBuffer.toString("utf8");
assert(!text.includes("\r") && !text.includes("\ufffd"), "module must be clean LF UTF-8");
const lines = text.split("\n");
const header = {};
const sections = {};
let current = null;
for (const line of lines) {
  if (line.startsWith("#!")) {
    const at = line.indexOf("=");
    header[line.slice(2, at)] = line.slice(at + 1);
  } else if (/^\[[^\]]+\]$/.test(line.trim())) {
    current = line.trim().slice(1, -1);
    assert(!(current in sections), "duplicate section " + current);
    sections[current] = [];
  } else if (current) {
    sections[current].push(line);
  }
}
assert.deepStrictEqual(Object.keys(sections), ["Rule", "Map Local", "Script", "MITM"]);
const active = (section) => sections[section].map((line) => line.trim()).filter((line) => line && !line.startsWith("#"));

// Metadata and switch table.
for (const key of ["name", "desc", "author", "homepage", "icon", "category", "version", "date", "system", "arguments", "arguments-desc"]) {
  assert(typeof header[key] === "string" && header[key].length > 0, "missing/invalid metadata " + key);
}
assert(header.version.startsWith(lock.upstream.pluginVersion + "-"), "module version is not derived from upstream version");
const args = header.arguments.split(",").map((item) => item.split(":"));
assert.strictEqual(args.length, lock.generated.argumentsCount);
assert.strictEqual(args.filter((pair) => pair[1] === "true").length, lock.generated.defaultOnCount);
const declared = new Set();
for (const [name, value] of args) {
  assert(/^[A-Za-z0-9_]+$/.test(name) && !declared.has(name), "invalid or duplicate argument " + name);
  assert(value === "true" || value === "false", "switch default must be lowercase true/false");
  declared.add(name);
}

// Rules.
const rules = active("Rule");
assert.strictEqual(rules.length, lock.generated.rulesCount);
for (const rule of rules) assert(/^(DOMAIN|DOMAIN-SUFFIX|DOMAIN-KEYWORD),[^,\s]+,(REJECT|REJECT-TINYGIF|REJECT-DROP|DIRECT)$/.test(rule), "invalid Surge rule " + rule);

// Local mock responses (Surge-native replacement for Loon rejects).
const mocks = active("Map Local");
assert.strictEqual(mocks.length, lock.generated.mapLocalCount);
for (const line of mocks) {
  assert(line.startsWith("(?i)"), "Map Local pattern must keep case-insensitive flag");
  assert(/ status-code=\d{3}( header="Content-Type: application\/json")?$/.test(line), "malformed Map Local action: " + line);
  assert(!line.includes("reject-200") && !line.includes("reject-dict"), "non-Surge rewrite token");
}

// Script declarations.
const scripts = active("Script");
assert.strictEqual(scripts.length, lock.generated.scriptsCount);
// The Surge mirror repository name is fixed; raw URL must be absolute for remote installation.
const mirrorScript = "https://raw.githubusercontent.com/" + (process.env.GITHUB_REPOSITORY || "zhj0916/china-mobile-surge") + "/main/ChinaMobile.surge.js";
for (const line of scripts) {
  assert(/^[A-Za-z0-9_]+ = type=http-response,pattern=\(\?i\)/.test(line), "malformed script declaration: " + line.slice(0, 120));
  assert(line.includes(",requires-body=true,max-size=-1,script-path=" + mirrorScript + ",argument="), "script body/path parameters malformed");
  assert(/,timeout=\d+$/.test(line), "script timeout missing");
  for (const match of line.matchAll(/\{\{\{(\w+)\}\}\}/g)) assert(declared.has(match[1]), "undeclared placeholder " + match[1]);
}
assert(scripts.some((line) => line.includes("HideCarousel={{{HideCarousel}}}")), "core argument wiring missing");

// MITM.
const mitm = active("MITM");
assert.strictEqual(mitm.length, 1);
assert(mitm[0].startsWith("hostname = %APPEND% "), "MITM must append, never overwrite");
assert.strictEqual(mitm[0].split(",").length, lock.generated.mitmHostsCount);

// Loon-only syntax must not appear in active lines.
const activeText = lines.filter((line) => !line.trim().startsWith("#")).join("\n");
for (const forbidden of ["then script(", "requires_body=", "reject(200)", "reject_dict(", "reject-200", "reject-dict", "${url}"]) {
  assert(!activeText.includes(forbidden), "Loon-only syntax remains active: " + forbidden);
}

// Companion JavaScript must parse and contain the polyfill. Compilation only; no code is run.
const companionText = companionBuffer.toString("utf8");
new vm.Script(companionText, { filename: "ChinaMobile.surge.js" });
assert(companionText.includes("root.$crypto = root.$crypto || {};"), "AES compatibility shim marker missing");
assert(companionText.includes("function aesEncrypt(data, options)"), "AES-CBC implementation missing");
assert(companionText.includes("function aesDecrypt(data, options)"), "AES-CBC decrypt implementation missing");
console.log("PASS generated artifacts: " + args.length + " switches, " + rules.length + " rules, " + mocks.length + " Map Local mocks, " + scripts.length + " scripts, " + lock.generated.mitmHostsCount + " MITM hosts");
console.log("PASS sha256 module=" + lock.generated.sgmoduleSha256.slice(0, 16) + "… companion=" + lock.generated.companionSha256.slice(0, 16) + "…");
