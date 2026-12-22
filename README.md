# 中国移动 · Surge 6.1.0 去广告净化模块

由 [TomCatXue/MyCookieCenter](https://github.com/TomCatXue/MyCookieCenter) 的 Loon 插件 `ChinaMobile.plugin` 适配为 Surge 6.1.0 可用的 `.sgmodule`。净化开屏、首页轮播、专区横幅、钱包营销浮层与「我的」弹窗。

本仓库通过 **GitHub Actions 自动跟随上游更新**：定时拉取上游 `loon/ChinaMobile.plugin` 及它引用的 `remove_ads.js`，重新生成并校验模块与配套脚本，只在有变化时自动提交到 `main`。当前已同步的上游版本、日期、SHA-256 与生成物统计见 [`upstream-lock.json`](upstream-lock.json)。

## 在 Surge 中远程安装

Surge iOS 6.1.0：打开 Surge →「模块」→ 新增模块 / 从 URL 安装，填入：

```text
https://raw.githubusercontent.com/zhj0916/china-mobile-surge/main/ChinaMobile.sgmodule
```

模块里的 `script-path` 已指向本仓库的配套脚本：

```text
https://raw.githubusercontent.com/zhj0916/china-mobile-surge/main/ChinaMobile.surge.js
```

因此远程安装时 Surge 会自动下载脚本，**不需要**再手工放本地 JS。上游更新并自动提交后，在 Surge 里更新外部资源/重新安装模块即可拉取最新版本。

启用后请确认 **Rewrite（重写）、Scripting（脚本）、MITM** 已开启，并安装且信任 Surge CA 证书。模块的 `[MITM]` 使用 `%APPEND%`，只追加所需主机名，不会覆盖已有配置。重新打开中国移动 App 触发接口；若开屏广告有缓存，可清理 App 缓存或稍后重试。

如果当前网络无法访问 `raw.githubusercontent.com`，请让代理规则覆盖 GitHub 相关域名，或使用支持 GitHub 加速的镜像地址；镜像需同时能取到模块与同仓库脚本。

## 文件

| 文件 | 用途 |
| --- | --- |
| `ChinaMobile.sgmodule` | Surge 模块本体：由上游插件自动转换的参数表、域名规则、`[Map Local]` 模拟响应、响应脚本声明与 MITM 主机名（统计见锁文件） |
| `ChinaMobile.surge.js` | 配套脚本：自动拉取的上游 `remove_ads.js` + 本仓库维护的 Surge 运行时兼容层与受保护的两处修正 |
| `upstream-lock.json` | 本次生成的锁文件：上游插件/脚本版本、SHA-256，以及模块/配套脚本的 SHA-256 与组件数量 |
| `sync_upstream.cjs`、`build_module.cjs`、`build_companion.cjs`、`surge_crypto_shim.js`、`verify_generated.cjs` | 自动同步所用的 Node.js 构建/校验脚本，支持本地复现 |
| `.github/workflows/upstream-sync.yml` | GitHub Actions 定时同步工作流 |

## 上游自动同步

- 触发：每 15 分钟定时检查、`main` 分支相关构建文件更新时、以及在 Actions 页面手动 `Run workflow`。GitHub 的定时任务为尽力调度，高峰期可能延迟几分钟。
- 流程：`sync_upstream.cjs` 下载上游 `main` 分支的 `loon/ChinaMobile.plugin`，从插件内解析 `script("…")` 指向的远程脚本并下载；在临时目录重建、校验成功后才写回仓库根目录，随后工作流只在 `git status` 有变化时以 `github-actions[bot]` 提交并推送。
- 上游改动若涉及新的开关，转换器会动态写入 `#!arguments` 并保留各脚本实际引用的参数子集；Rewrite 的 `reject` / `reject_dict` 与脚本条目也按插件内容生成，不再把旧版数量写死。若上游新增了本转换器暂不支持的语法，工作流会失败并保留上一版可用文件，不会发布半成品。
- 若上游 `remove_ads.js` 重构导致两处兼容补丁的精确锚点消失，同步仍会带上 AES 兼容层继续发布，并在运行日志与锁文件中把对应补丁标记为 `skipped-template-changed`，方便人工复核。

## 可调参数

以下为当前同步版本（v1.0.21）的参数；上游以后增删开关时，以 `upstream-lock.json` 与模块实际参数表为准。模块参数值只接受小写 `true` / `false`。

默认开启的 7 项：

```text
HideCarousel=true          轮播总开关（含专区四大推广）
HomeBasicClean=true        首页基础净化
ServicePageClean=true      业务专区横幅净化
WalletClean=true           钱包与充话费净化
DiscoverClean=true         发现页短视频与文章净化
SmartPageClean=true        智能专区与爱家画布浮层净化
AggregationAdClean=true    开屏营销、弹窗、抽屉、Toast 等净化
```

默认关闭、按需开启的 24 项：

```text
顶栏：HideTopFamily / HideTopAge / HideTopPhone / HideTopNearby / HideTopAI / HideTopEnterprise
我的：HideMyHeaderEntry / HideMyCheckIn / HideMyServices / HideMyFamilyCube / HideMyDevicesCube /
      HideMyMiniProgram / HideMyDigitalHuman / HideMySelections / HideMyGroup / HideMyRingtone /
      HideMyCloudDrive / HideMyToolbox / HideMyLifeServices / HideMySpecialServices / HideMyVideo /
      HideMyExclusiveServices / HideMyNewCall
底栏：HideBottomVideo      隐藏「视频 / 探索 / 娱乐」
```

底栏保护策略来自上游：首页、通信/通话、我的始终保留；原生底栏 Tab 不删除；如果删除会造成 `iconType` 不连续，则降级为保留槽位、清空点击目标的软隐藏，以规避闪退与风控。

## 为什么原 Loon 插件不能直接改后缀

| Loon 原插件 | Surge 6.1.0 适配 |
| --- | --- |
| `[Argument]` 的 `switch` | Surge 原生 `#!arguments=名称:默认值,...`；通过 `{{{名称}}}` 注入脚本行的 `argument`，由脚本解析为布尔值 |
| `[Rewrite] ... reject(200)` | `[Map Local] ... data-type=text data="" status-code=200`：HTTP 200 + 零长度响应体 |
| `[Rewrite] ... reject_dict(200)` | `[Map Local] ... data-type=base64 data="e30=" status-code=200 header="Content-Type: application/json"`：HTTP 200 + `{}` |
| 新版 Loon `[Script] ... then script(...) with ...` | `type=http-response,pattern=...,requires-body=true,max-size=-1,script-path=...,argument=...,timeout=10` |
| Loon `[MitM]` | Surge `[MITM]`，使用 `%APPEND%` 追加主机名 |

注意：Surge 6.1.0 的 `[URL Rewrite]` 动作只有 `header` / `302` / `307` / `reject`；`reject-200`、`reject-dict` 是其他客户端语法，Surge 不支持。所以返回 200 的 Loon 接口改用 Surge 原生 `[Map Local]` 模拟响应。

## 配套脚本改动

1. **补全 `$crypto.aes.encrypt/decrypt`**：上游依赖 Loon 内置同步 AES-CBC/PKCS#7 API，Surge 6.1.0 脚本环境没有 `$crypto`。直接引用上游远程脚本时，`try/catch` 会吞掉 `ReferenceError` 并原样放行，导致加密接口净化全部失效。这里以内嵌纯 JavaScript 实现补齐，兼容 Surge 的 JavaScriptCore 与 WebView 引擎。
2. **清除过期 `Content-Encoding`**：`signedResult()` 改写响应后同时移除 `Content-Encoding` 与 `Content-Length`，避免解压后的明文被误标为 gzip/br。
3. **修复画布净化变更检测**：上游 `filterCanvasLayout()` 只比较行数，删除轮播/悬浮/弹窗组件但未清空整行时会误判未变化。现改为比较净化前后实际内容，`HideCarousel` 与 `SmartPageClean` 才能生效。

其余业务过滤逻辑保持上游实现。

## 已验证范围

- 模块结构：仅含 Surge 原生 `[Rule]` / `[Map Local]` / `[Script]` / `[MITM]`；31 个参数名称、顺序、默认值，17 条规则，3 条模拟响应正则与动作，8 条脚本匹配正则/参数子集/顺序/超时，8 个 MITM 主机名均与源插件对齐；无 Loon 专有语法残留。
- AES 兼容层：通过 AES-128/192/256 的 FIPS-197 已知答案向量，并与 Node/OpenSSL 完成 162 组 CBC/PKCS#7 随机与边界长度交叉校验。
- 模拟 Surge 运行时：以真实 AES/H5 加密样本验证开屏 `startInit`、首页轮播/顶栏、`getNavigation`、底栏安全隐藏/删除/原生保护、H5 卡券与「我的」、钱包接口与 HTML 注入、咪咕发现页、画布布局、聚合弹窗及多项开关。也确认未加兼容层的上游脚本在无 `$crypto` 环境中被静默跳过。

尚未在真实 Surge/iOS 设备上抓包实测；实际接口若随 App 版本变化，以其响应结构为准。排查时可在 Surge 请求记录中查看接口是否命中脚本并被改写。

## 上游与许可

- 上游：<https://github.com/TomCatXue/MyCookieCenter>
- 原插件作者：Yuheng0101、anker1209、ccyyk666、sooyaaabo；轮播净化 TomCatXue
- 上游代码为 MIT License（Copyright (c) 2026 MyCookieCenter）；配套脚本头部保留原许可声明，本适配同样以 MIT License 提供，详见 `LICENSE`。
