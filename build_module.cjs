"use strict";
/*
 * Convert the upstream Loon plugin (TomCatXue/MyCookieCenter loon/ChinaMobile.plugin)
 * into a Surge 6.1.0 module. Only Node.js built-ins are required so the same file
 * can run locally and in GitHub Actions.
 *
 * CLI: node build_module.cjs <plugin-path> [script-path] [output-directory]
 */
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const assert = require("assert");

// Revision of the Surge adaptation itself (not the upstream plugin version).
const ADAPTATION = { revision: "surge.2", date: "2026-12-23" };

// Stable names for the eight script entries in the original plugin. New entries
// added by upstream get a generated unique name automatically.
const PREFERRED_SCRIPT_NAMES = [
  "cmcc_core_clean",
  "cmcc_bottom_bar_clean",
  "cmcc_message_coupon_clean",
  "cmcc_common_board_clean",
  "cmcc_jf_wallet_clean",
  "cmcc_hebao_wallet_clean",
  "cmcc_migu_discover_clean",
  "cmcc_canvas_smart_home_clean"
];

function buildModule(options) {
  const sourcePath = options.sourcePath;
  const scriptPath = options.scriptPath || "ChinaMobile.surge.js";
  const outputDir = path.resolve(options.outputDir);
  const isRemoteScript = /^https:\/\//.test(scriptPath);
  assert(isRemoteScript || !scriptPath.includes(","), "script-path must be a relative path or an HTTPS URL");

  const sourceRaw = fs.readFileSync(sourcePath);
  const source = sourceRaw.toString("utf8").replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  const lines = source.split("\n");

  // ---------- Upstream metadata ----------
  const metadata = {};
  for (const line of lines) {
    if (/^\s*\[[^\]]+\]\s*$/.test(line)) break;
    const match = line.match(/^#!\s*([A-Za-z0-9_]+)\s*=\s*(.*)$/);
    if (match) metadata[match[1].toLowerCase()] = match[2].trim();
  }

  function section(name) {
    const start = lines.findIndex((line) => line.trim().toLowerCase() === "[" + name.toLowerCase() + "]");
    assert(start >= 0, "missing upstream section [" + name + "]");
    const result = [];
    for (let i = start + 1; i < lines.length; i++) {
      if (/^\s*\[[^\]]+\]\s*$/.test(lines[i])) break;
      result.push(lines[i]);
    }
    return result;
  }
  function content(sectionName) {
    return section(sectionName).map((line) => line.trim()).filter((line) => line && !line.startsWith("#"));
  }

  // ---------- [Argument] switch controls -> Surge #!arguments ----------
  const argumentsList = [];
  for (const line of content("Argument")) {
    const match = line.match(/^(\w+)\s*=\s*([A-Za-z_]+)\s*,(.*)$/);
    assert(match, "unexpected upstream [Argument] line: " + line);
    assert.strictEqual(match[2].toLowerCase(), "switch", "unsupported upstream argument type '" + match[2] + "' in: " + line);
    const defaultMatch = match[3].match(/^\s*(true|false)(?:\s*,|\s*$)/i);
    assert(defaultMatch, "cannot read switch default in: " + line);
    const name = match[1];
    assert(/^[A-Za-z0-9_]+$/.test(name), "argument name is not supported by Surge: " + name);
    argumentsList.push({ name: name, defaultValue: defaultMatch[1].toLowerCase() });
  }
  assert(argumentsList.length > 0, "upstream plugin declares no switches");
  assert.strictEqual(new Set(argumentsList.map((item) => item.name)).size, argumentsList.length, "duplicate upstream argument name");
  const argumentNames = new Set(argumentsList.map((item) => item.name));
  const defaultOn = argumentsList.filter((item) => item.defaultValue === "true");

  // ---------- [Rule] ----------
  const rules = [];
  for (const line of content("Rule")) {
    const parts = line.split(",").map((part) => part.trim());
    assert.strictEqual(parts.length, 3, "unexpected upstream [Rule] line: " + line);
    rules.push(parts.join(","));
  }

  // ---------- Loon rewrite helpers ----------
  // Loon /regex/i -> Surge regex. The inline (?i) preserves the original case-insensitive flag.
  function convertRegex(loonRegexBody) {
    const converted = loonRegexBody.replace(/\\\//g, "/");
    assert(!converted.includes(","), "a comma in the upstream regex would break Surge's parameter list");
    assert(!/\s/.test(converted), "whitespace in the upstream regex is not supported by this converter");
    return "(?i)" + converted;
  }

  // ---------- [Rewrite] rejects -> Surge [Map Local] mock responses ----------
  // Surge 6.1.0 URL Rewrite only has reject (error page), not Loon's reject(200)
  // or reject_dict(200). Map Local is the native Surge way to return a chosen status/body.
  const rewrites = [];
  for (const line of content("Rewrite")) {
    const match = line.match(/^request if \$\{url\} ~= \/(.+)\/i then ([A-Za-z_]+)\((\d+)\)$/);
    assert(match, "unexpected upstream [Rewrite] line: " + line);
    const kind = match[2];
    assert(kind === "reject" || kind === "reject_dict", "unsupported upstream rewrite action: " + kind);
    const status = match[3];
    assert(Number(status) >= 200 && Number(status) <= 999, "unsupported mock status code: " + status);
    rewrites.push({ pattern: convertRegex(match[1]), kind: kind, status: status });
  }

  // ---------- New-style Loon [Script] -> Surge http-response declarations ----------
  const scripts = [];
  const usedNames = new Set();
  for (const line of content("Script")) {
    const match = line.match(
      /^response if \$\{url\} ~= \/(.+)\/i then script\("([^"]+)", \{([^)]*)\}\) with tag="([^"]*)", timeout=(\d+), requires_body=true$/
    );
    assert(match, "unexpected upstream [Script] line: " + line);
    const names = [];
    for (const found of match[3].matchAll(/\$\{(\w+)\}/g)) {
      assert(argumentNames.has(found[1]), "script references undeclared upstream argument: " + found[1]);
      names.push(found[1]);
    }
    assert(names.length > 0, "upstream script passes no arguments: " + line);
    let name = PREFERRED_SCRIPT_NAMES[scripts.length] || "cmcc_clean_" + (scripts.length + 1);
    if (usedNames.has(name)) name = "cmcc_clean_" + (scripts.length + 1);
    usedNames.add(name);
    scripts.push({
      name: name,
      pattern: convertRegex(match[1]),
      upstreamUrl: match[2],
      argumentNames: names,
      sourceTag: match[4],
      timeout: Number(match[5])
    });
  }

  // ---------- [MitM] ----------
  const mitmLine = section("MitM").find((line) => /^\s*hostname\s*=/i.test(line));
  assert(mitmLine, "missing upstream MitM hostname");
  const hosts = mitmLine.split("=").slice(1).join("=").split(",").map((host) => host.trim()).filter(Boolean);
  assert(hosts.length > 0, "upstream MitM hostname list is empty");

  // ---------- Metadata for rebuild comments / lock file ----------
  const pluginVersion = process.env.CMCC_PLUGIN_VERSION || metadata.version || "unknown";
  const pluginDate = process.env.CMCC_PLUGIN_DATE || metadata.date || "unknown";
  const pluginSha = process.env.CMCC_PLUGIN_SHA256 || crypto.createHash("sha256").update(sourceRaw).digest("hex");
  const scriptSha = process.env.CMCC_SCRIPT_SHA256 || "";
  const scriptUrlFromPlugin = scripts.length ? scripts[0].upstreamUrl : "";

  // ---------- Render Surge module ----------
  const out = [];
  out.push("#!name=" + (metadata.name || "中国移动"));
  out.push("#!desc=" + (metadata.desc || "中国移动 App 净化") + "（Surge 6.1.0 适配版）");
  if (metadata.author) out.push("#!author=" + metadata.author);
  if (metadata.homepage) out.push("#!homepage=" + metadata.homepage);
  if (metadata.icon) out.push("#!icon=" + metadata.icon);
  out.push("#!category=去广告");
  out.push("#!version=" + pluginVersion + "-" + ADAPTATION.revision);
  out.push("#!date=" + ADAPTATION.date);
  out.push("#!system=ios");
  out.push("#!arguments=" + argumentsList.map((item) => item.name + ":" + item.defaultValue).join(","));
  out.push("#!arguments-desc=布尔开关，仅接受小写 true 或 false。默认值沿用上游插件：当前默认开启 " + defaultOn.length + " 项，其余默认关闭。");
  out.push("");
  out.push("# ============================================================================");
  out.push("# " + (metadata.name || "中国移动") + "净化 · Surge 6.1.0 适配版（由上游 Loon 插件自动构建）");
  out.push("# 上游插件：TomCatXue/MyCookieCenter  loon/ChinaMobile.plugin  v" + pluginVersion + "（" + pluginDate + "）");
  out.push("# 上游插件 SHA-256：" + pluginSha);
  out.push("# 上游脚本：" + scriptUrlFromPlugin);
  if (scriptSha) out.push("# 上游脚本 SHA-256：" + scriptSha);
  out.push("#");
  out.push("# 相对 Loon 原插件的适配内容：");
  out.push("#   1. Loon 的 [Argument] 开关在 Surge 中不存在，已改为 Surge 原生 #!arguments 参数表；");
  out.push("#      在 Surge 的模块参数界面把对应项改成 true / false 即可，默认值与上游一致。");
  out.push("#   2. Loon 的 reject(...) / reject_dict(...) 需要返回指定的模拟响应；Surge 6.1.0 的");
  out.push("#      [URL Rewrite] 只有 reject（返回错误页），reject-200 / reject-dict 并非 Surge 语法。");
  out.push("#      因此改用 Surge 原生的 [Map Local] 在请求阶段直接返回本地响应：空响应体或");
  out.push("#      Content-Type: application/json 的 {}，状态码与上游动作一致，并保留大小写不敏感匹配。");
  out.push("#   3. 新版 Loon [Script] 行已改为 Surge [Script] 的 http-response 声明，");
  out.push("#      保留原匹配正则、各脚本实际用到的参数子集、timeout 与 requires-body。");
  out.push("#   4. [MITM] 使用 %APPEND%，只把本模块所需域名追加到主配置，不覆盖已有主机名。");
  out.push("#   5. 上游脚本依赖 Loon 内置的同步 $crypto.aes 接口，Surge 6.1.0 不提供该接口，");
  out.push("#      核心 AES 接口直接引用远程原脚本会被 catch 静默跳过。因此本模块的 script-path");
  out.push("#      指向配套的 ChinaMobile.surge.js：它在上游脚本前加入纯 JavaScript AES-CBC/PKCS#7");
  out.push("#      兼容层，并在匹配到对应代码时附带两处修正：改写响应后同步移除过期的 Content-Encoding；");
  out.push("#      画布净化按实际内容判断是否变更（上游旧版只比较行数，会漏掉未清空整行的组件删除）。");
  out.push("#      本地安装时请将本模块与配套脚本放在一起；远程安装版则通过 HTTPS 引用同一仓库中的脚本。");
  out.push("#");
  out.push("# 注意：本模块需要开启 Surge 的脚本功能和 MITM；HTTPS 解密还需安装并信任 Surge CA。");
  out.push("# ============================================================================");
  out.push("");
  out.push("[Rule]");
  for (const rule of rules) {
    if (rule === "DOMAIN,ad.mcloud.139.com,REJECT") out.push("# 移动开屏广告与第三方广告 SDK 域名直拒");
    if (rule === "DOMAIN,cfgc.zztfly.com,REJECT") out.push("# 第三方广告配置 SDK 的配置子域（保留 upc.zztfly.com 合规接口）");
    out.push(rule);
  }
  out.push("");
  out.push("[Map Local]");
  out.push("# Loon [Rewrite] 的拒绝动作没有 Surge [URL Rewrite] 等价写法，这里用本地模拟响应实现：");
  for (const rewrite of rewrites) {
    if (rewrite.kind === "reject") {
      out.push("# reject(" + rewrite.status + ") -> HTTP " + rewrite.status + " + 零长度响应体");
      out.push(rewrite.pattern + ' data-type=text data="" status-code=' + rewrite.status);
    } else {
      const base64 = Buffer.from("{}", "utf8").toString("base64");
      out.push("# reject_dict(" + rewrite.status + ") -> HTTP " + rewrite.status + " + JSON 空对象 {}");
      out.push("# {} 的 Base64 为 " + base64 + "；用 base64 可避免 Surge iOS 对 text 类型 JSON 引号的转义差异");
      out.push(rewrite.pattern + ' data-type=base64 data="' + base64 + '" status-code=' + rewrite.status + ' header="Content-Type: application/json"');
    }
  }
  out.push("");
  out.push("[Script]");
  const notes = [
    "# 页面与轮播净化核心脚本：首页、我的、专区、启动初始化、顶栏/底栏导航、弹窗等（使用全部参数）",
    "# 底栏净化：视频 / 探索 / 娱乐",
    "# 消息与卡券横幅净化",
    "# 充话费看板横幅净化",
    "# 我的钱包（app.jf.10086.cn）与充话费专区净化",
    "# 和包钱包 H5（p.10086.cn）营销净化",
    "# 发现页短视频、大轮播图与新闻资讯文章流净化",
    "# 智能专区与爱家画布布局净化"
  ];
  for (let i = 0; i < scripts.length; i++) {
    const script = scripts[i];
    out.push(notes[i] || "# " + script.sourceTag);
    const argument = script.argumentNames.map((name) => name + "={{{" + name + "}}}").join("&");
    out.push(
      script.name +
        " = type=http-response,pattern=" + script.pattern +
        ",requires-body=true,max-size=-1,script-path=" + scriptPath +
        ",argument=" + argument +
        ",timeout=" + script.timeout
    );
    out.push("");
  }
  out.push("[MITM]");
  out.push("# %APPEND% 追加到现有 MITM 主机名，不覆盖主配置及其他模块的列表");
  out.push("hostname = %APPEND% " + hosts.join(", "));
  out.push("");

  fs.mkdirSync(outputDir, { recursive: true });
  const target = path.join(outputDir, "ChinaMobile.sgmodule");
  fs.writeFileSync(target, out.join("\n"), "utf8");
  return {
    target: target,
    metadata: metadata,
    pluginVersion: pluginVersion,
    pluginDate: pluginDate,
    pluginSha256: pluginSha,
    argumentsCount: argumentsList.length,
    defaultOnCount: defaultOn.length,
    rulesCount: rules.length,
    rewritesCount: rewrites.length,
    scriptsCount: scripts.length,
    mitmHostsCount: hosts.length,
    upstreamScriptUrls: Array.from(new Set(scripts.map((script) => script.upstreamUrl)))
  };
}

module.exports = { buildModule, ADAPTATION };

if (require.main === module) {
  const sourcePath = process.argv[2];
  if (!sourcePath) throw new Error("usage: node build_module.cjs <upstream-plugin> [script-path] [output-directory]");
  const result = buildModule({
    sourcePath: sourcePath,
    scriptPath: process.argv[3] || "ChinaMobile.surge.js",
    outputDir: process.argv[4] ? path.resolve(process.argv[4]) : path.join(__dirname, "..", "dist", "ChinaMobile_Surge_6.1.0")
  });
  console.log("wrote", result.target);
  console.log(
    "upstream v" + result.pluginVersion + " (" + result.pluginDate + ") | arguments:", result.argumentsCount,
    "| defaults on:", result.defaultOnCount, "| rules:", result.rulesCount,
    "| Map Local mocks:", result.rewritesCount, "| scripts:", result.scriptsCount, "| MITM hosts:", result.mitmHostsCount
  );
}
