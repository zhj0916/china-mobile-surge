#!/usr/bin/env node
"use strict";
/*
 * Upstream sync orchestrator, run by GitHub Actions on a schedule.
 *
 * 1. Downloads TomCatXue/MyCookieCenter loon/ChinaMobile.plugin (main).
 * 2. Resolves the remove_ads.js URL from that plugin and downloads it.
 * 3. Rebuilds ChinaMobile.sgmodule and ChinaMobile.surge.js in a staging dir.
 * 4. Copies them into the repository root and refreshes upstream-lock.json.
 *
 * The workflow commits only when git diff detects changed generated files.
 * Only Node.js built-ins are used. Upstream JavaScript is never executed.
 */
const assert = require("assert");
const crypto = require("crypto");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { buildModule, ADAPTATION } = require("./build_module.cjs");
const { buildCompanion } = require("./build_companion.cjs");

const REPO_ROOT = process.env.CMCC_REPO_ROOT ? path.resolve(process.env.CMCC_REPO_ROOT) : __dirname;
const UPSTREAM = {
  repository: "TomCatXue/MyCookieCenter",
  branch: "main",
  pluginPath: "loon/ChinaMobile.plugin"
};
const UPSTREAM_PLUGIN_URL = "https://raw.githubusercontent.com/" + UPSTREAM.repository + "/" + UPSTREAM.branch + "/" + UPSTREAM.pluginPath;
const GITHUB_REPOSITORY = process.env.GITHUB_REPOSITORY || "zhj0916/china-mobile-surge";
const REMOTE_SCRIPT_PATH = process.env.CMCC_REMOTE_SCRIPT_PATH || "https://raw.githubusercontent.com/" + GITHUB_REPOSITORY + "/main/ChinaMobile.surge.js";
assert(/^https:\/\//.test(REMOTE_SCRIPT_PATH), "remote script path must be HTTPS");

function sha256(buffer) {
  return crypto.createHash("sha256").update(buffer).digest("hex");
}
function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
function withCacheBuster(url, key) {
  const parsed = new URL(url);
  parsed.searchParams.set(key, String(Date.now()));
  return parsed.toString();
}

async function download(url, label) {
  let lastError = null;
  for (let attempt = 1; attempt <= 4; attempt++) {
    try {
      const response = await fetch(url, {
        headers: {
          "User-Agent": "zhj0916/china-mobile-surge-upstream-sync",
          "Cache-Control": "no-cache"
        },
        signal: AbortSignal.timeout(30000)
      });
      if (!response.ok) throw new Error("HTTP " + response.status + " " + response.statusText);
      const buffer = Buffer.from(await response.arrayBuffer());
      if (!buffer.length) throw new Error("empty response");
      console.log("[fetch] " + label + ": " + buffer.length + " bytes (attempt " + attempt + ")");
      return buffer;
    } catch (error) {
      lastError = error;
      console.warn("[fetch] " + label + " attempt " + attempt + " failed: " + error.message);
      if (attempt < 4) await sleep(attempt * 2000);
    }
  }
  throw new Error("failed to download " + label + " from " + url + ": " + (lastError && lastError.message));
}

async function main() {
  const staging = fs.mkdtempSync(path.join(os.tmpdir(), "cmcc-upstream-sync-"));
  try {
    // ---------- 1. Fetch upstream plugin and its declared script ----------
    const pluginBuffer = await download(withCacheBuster(UPSTREAM_PLUGIN_URL, "_sync"), "upstream " + UPSTREAM.pluginPath);
    const pluginText = pluginBuffer.toString("utf8");
    if (!pluginText.startsWith("#!name")) throw new Error("upstream plugin does not look like a Loon plugin");
    const scriptUrls = Array.from(new Set(Array.from(pluginText.matchAll(/then script\("([^"]+)"/g)).map((match) => match[1])));
    assert(scriptUrls.length === 1, "upstream plugin now references " + scriptUrls.length + " distinct scripts; update the sync mapping: " + scriptUrls.join(", "));
    const upstreamScriptUrl = scriptUrls[0];
    assert(/^https:\/\//.test(upstreamScriptUrl), "upstream script URL is not HTTPS: " + upstreamScriptUrl);
    const scriptBuffer = await download(withCacheBuster(upstreamScriptUrl, "_sync"), "upstream remove_ads.js");
    const scriptHash = sha256(scriptBuffer);
    const declaredScriptTag = new URL(upstreamScriptUrl).searchParams.get("v");
    if (declaredScriptTag && /^[0-9a-f]{8,64}$/i.test(declaredScriptTag)) {
      const matches = scriptHash.startsWith(declaredScriptTag.toLowerCase());
      console.log("[check] plugin script tag v=" + declaredScriptTag + " matches downloaded SHA-256 prefix: " + matches);
    }

    const inputDir = path.join(staging, "input");
    fs.mkdirSync(inputDir, { recursive: true });
    const pluginFile = path.join(inputDir, "ChinaMobile.plugin");
    const scriptFile = path.join(inputDir, "remove_ads.js");
    fs.writeFileSync(pluginFile, pluginBuffer);
    fs.writeFileSync(scriptFile, scriptBuffer);

    // ---------- 2. Build in staging ----------
    const outDir = path.join(staging, "out");
    process.env.CMCC_SCRIPT_SHA256 = scriptHash;
    const moduleResult = buildModule({ sourcePath: pluginFile, scriptPath: REMOTE_SCRIPT_PATH, outputDir: outDir });
    const companionResult = buildCompanion({ upstreamJsPath: scriptFile, outputPath: path.join(outDir, "ChinaMobile.surge.js") });
    assert.strictEqual(companionResult.upstreamSha256, scriptHash);
    const moduleBuffer = fs.readFileSync(moduleResult.target);
    const companionBuffer = fs.readFileSync(companionResult.outputPath);

    // ---------- 3. Structural sanity checks before publishing ----------
    const moduleText = moduleBuffer.toString("utf8");
    for (const section of ["[Rule]", "[Map Local]", "[Script]", "[MITM]"]) assert(moduleText.includes("\n" + section + "\n"), "generated module misses " + section);
    for (const forbidden of ["reject-200", "reject-dict", "reject_dict(", "then script(", "requires_body="]) {
      assert(!moduleText.split("\n").filter((line) => !line.trim().startsWith("#")).join("\n").includes(forbidden), "Loon-only/supported syntax leaked into generated module: " + forbidden);
    }
    assert(moduleText.includes(",script-path=" + REMOTE_SCRIPT_PATH + ","), "generated module does not reference the remote companion URL");
    assert(companionBuffer.includes(Buffer.from("$crypto.aes")), "companion is missing the AES compatibility code");

    const lock = {
      upstream: {
        repository: UPSTREAM.repository,
        branch: UPSTREAM.branch,
        pluginPath: UPSTREAM.pluginPath,
        pluginVersion: moduleResult.metadata.version || null,
        pluginDate: moduleResult.metadata.date || null,
        pluginSha256: sha256(pluginBuffer),
        scriptUrl: upstreamScriptUrl,
        scriptVersion: companionResult.upstreamVersion,
        scriptUpdated: companionResult.upstreamUpdated,
        scriptSha256: scriptHash
      },
      generated: {
        adaptation: ADAPTATION.revision,
        sgmoduleSha256: sha256(moduleBuffer),
        companionSha256: sha256(companionBuffer),
        argumentsCount: moduleResult.argumentsCount,
        defaultOnCount: moduleResult.defaultOnCount,
        rulesCount: moduleResult.rulesCount,
        mapLocalCount: moduleResult.rewritesCount,
        scriptsCount: moduleResult.scriptsCount,
        mitmHostsCount: moduleResult.mitmHostsCount,
        patches: companionResult.patches
      }
    };

    // ---------- 4. Publish only after every step above succeeded ----------
    fs.mkdirSync(REPO_ROOT, { recursive: true });
    fs.copyFileSync(moduleResult.target, path.join(REPO_ROOT, "ChinaMobile.sgmodule"));
    fs.copyFileSync(companionResult.outputPath, path.join(REPO_ROOT, "ChinaMobile.surge.js"));
    fs.writeFileSync(path.join(REPO_ROOT, "upstream-lock.json"), JSON.stringify(lock, null, 2) + "\n", "utf8");

    console.log("\n=== Sync build complete ===");
    console.log("upstream plugin: v" + lock.upstream.pluginVersion + " (" + lock.upstream.pluginDate + ")");
    console.log("upstream plugin SHA-256: " + lock.upstream.pluginSha256);
    console.log("upstream script: " + (lock.upstream.scriptVersion || "unknown version") + " (" + (lock.upstream.scriptUpdated || "unknown date") + ")");
    console.log("upstream script SHA-256: " + lock.upstream.scriptSha256);
    console.log("Surge module: " + moduleBuffer.length + " bytes, SHA-256 " + lock.generated.sgmoduleSha256);
    console.log("companion JS: " + companionBuffer.length + " bytes, SHA-256 " + lock.generated.companionSha256);
    console.log("stats: " + moduleResult.argumentsCount + " args (" + moduleResult.defaultOnCount + " on) / " + moduleResult.rulesCount + " rules / " + moduleResult.rewritesCount + " mocks / " + moduleResult.scriptsCount + " scripts / " + moduleResult.mitmHostsCount + " MITM hosts");
    console.log("patch status: " + JSON.stringify(companionResult.patches));
    for (const [patch, status] of Object.entries(companionResult.patches)) {
      if (status === "skipped-template-changed") console.warn("[warn] optional upstream compatibility patch was not applied because its template changed: " + patch);
    }
    console.log("Repository root: " + REPO_ROOT);
  } finally {
    fs.rmSync(staging, { recursive: true, force: true });
  }
}

main().catch((error) => {
  console.error("[error] upstream sync failed:", error && error.stack ? error.stack : error);
  process.exitCode = 1;
});
