"use strict";
/*
 * Build the Surge-compatible companion script:
 *   upstream remove_ads.js + pure-JS $crypto.aes shim + two guarded fixes.
 *
 * The upstream script is treated as data only; it is never executed here.
 * Patches are applied only when their exact anchors exist, so future upstream
 * refactors do not break synchronization. The shim itself is always prepended.
 *
 * CLI: node build_companion.cjs <upstream-remove_ads.js> [output-file]
 */
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

function sha256(buffer) {
  return crypto.createHash("sha256").update(buffer).digest("hex");
}

function replaceOnce(source, before, after) {
  const first = source.indexOf(before);
  if (first < 0) return { applied: false, text: source };
  if (source.indexOf(before, first + before.length) >= 0) {
    throw new Error("compatibility patch anchor is not unique; refusing an ambiguous edit");
  }
  return { applied: true, text: source.slice(0, first) + after + source.slice(first + before.length) };
}

function buildCompanion(options) {
  const original = fs.readFileSync(options.upstreamJsPath);
  const upstreamHash = sha256(original);
  if (process.env.CMCC_EXPECT_UPSTREAM_SHA256) {
    if (upstreamHash !== process.env.CMCC_EXPECT_UPSTREAM_SHA256) {
      throw new Error("upstream script hash changed: " + upstreamHash);
    }
  }
  let upstream = original.toString("utf8").replace(/^\uFEFF/, "");
  const patches = {};

  // Patch 1 (Surge runtime): a modified plaintext body must not keep a stale
  // Content-Encoding copied from the compressed upstream response.
  const signedOld = [
    '    deleteHeader(headers, "content-length");',
    "    return { body: body, headers: headers };"
  ].join("\n");
  const signedNew = [
    '    deleteHeader(headers, "content-length");',
    '    deleteHeader(headers, "content-encoding");',
    "    return { body: body, headers: headers };"
  ].join("\n");
  let step = replaceOnce(upstream, signedOld, signedNew);
  upstream = step.text;
  patches.signedResultContentEncoding = step.applied
    ? "applied"
    : (/deleteHeader\(headers,\s*"content-encoding"\)/.test(upstream) ? "already-present" : "skipped-template-changed");

  // Patch 2 (upstream defect): filterCanvasLayout only compared row counts.
  // Removing widgets without emptying a row was treated as "no change".
  const canvasOldA = "    var beforeRows = payload.instanceList.length;";
  const canvasNewA = "    var beforeSnapshot = JSON.stringify(payload.instanceList);";
  const canvasOldB = "    if (payload.instanceList.length !== beforeRows) changed = true;";
  const canvasNewB = "    if (JSON.stringify(payload.instanceList) !== beforeSnapshot) changed = true;";
  if (upstream.includes(canvasOldA) && upstream.includes(canvasOldB)) {
    let a = replaceOnce(upstream, canvasOldA, canvasNewA);
    let b = replaceOnce(a.text, canvasOldB, canvasNewB);
    upstream = b.text;
    patches.filterCanvasLayoutChangeDetection = a.applied && b.applied ? "applied" : "skipped-template-changed";
  } else {
    patches.filterCanvasLayoutChangeDetection = upstream.includes("beforeSnapshot")
      ? "already-present"
      : "skipped-template-changed";
  }

  const shimPath = path.join(__dirname, "surge_crypto_shim.js");
  const shim = fs.readFileSync(shimPath);
  if (shim[shim.length - 1] !== 10) throw new Error("unexpected shim ending");
  const output = Buffer.concat([shim, Buffer.from(upstream, "utf8")]);
  const outputPath = path.resolve(options.outputPath);
  fs.mkdirSync(path.dirname(outputPath), { recursive: true });
  fs.writeFileSync(outputPath, output);

  // Extract only informational header comments from upstream, for the lock file.
  const headerInfo = {};
  const header = original.toString("utf8").slice(0, 1200);
  for (const key of ["Description", "Author", "Updated", "Version"]) {
    const match = header.match(new RegExp("@?" + key + ":\\s*(.+)"));
    if (match) headerInfo[key.toLowerCase()] = match[1].trim();
  }

  return {
    outputPath: outputPath,
    upstreamSha256: upstreamHash,
    outputSha256: sha256(output),
    upstreamVersion: headerInfo.version || null,
    upstreamUpdated: headerInfo.updated || null,
    patches: patches,
    bytes: output.length
  };
}

module.exports = { buildCompanion };

if (require.main === module) {
  const upstreamJsPath = process.argv[2];
  if (!upstreamJsPath) throw new Error("usage: node build_companion.cjs <upstream-remove_ads.js> [output-file]");
  const outputPath = process.argv[3]
    ? path.resolve(process.argv[3])
    : path.join(__dirname, "..", "dist", "ChinaMobile_Surge_6.1.0", "ChinaMobile.surge.js");
  const result = buildCompanion({ upstreamJsPath: upstreamJsPath, outputPath: outputPath });
  console.log("wrote", result.outputPath, "(" + result.bytes + " bytes)");
  console.log("upstream script SHA-256:", result.upstreamSha256);
  console.log("patches:", JSON.stringify(result.patches));
}
