# AI获客工作台 · 项目记忆（长期约定）

> 2026-12-26 立项。**自用**，不是做成产品去卖。

## 是什么

给「AI 智能体 / AIGC 培训」这门生意做公开信息获客：
- **B 端**：找企业下商业订单 / 定制 AI 智能体
- **C 端**：找学员招生
- 系统只做：找线索、整理、打分、出话术草稿。**发消息由人来做**。

## 三条红线（不许破）

1. **不自动发消息**：系统里没有「发送」按钮。只出线索 + 话术草稿。
2. **不编事实**：价格、联系方式只来自人填的配置；没填就不许出现。
3. **C 端只读登录必须隔离**：单独浏览器 profile、只浏览不发送、控频率；和旧的自动私信彻底断开。

## 为什么不用旧项目那套

`E:\个人项目库\全盘数据库\AI本地获客系统`（觅客 1.5.13）是「登录小红书/抖音 → 读评论 → 自动私信」。
2026-11-27 实跑 9 条私信 4 条被平台判违规，封号风险高，**已停用**。
旧项目的骨架（FastAPI + SQLite + Playwright 管理 + 授权 / 自动更新 / 打包 / UI 壳）可复用，业务层不可复用。

## 已定决策

- **2026-12-25**：产品方向定稿（B 端 + C 端、一个软件、只找线索不发送）。
- **2026-12-26**：新建独立项目目录 + 本地 git 仓库（本目录）。
- **2026-12-26**：开源调研结论——没有可直接用的完整系统；可拼的零件：
  - `crawl4ai`（Apache-2.0）抓网页正文
  - `boss-zhipin-scraper`（MIT）B 端招聘信号
  - `xiaohongshu-mcp`（Apache-2.0）C 端只读采集
  - `OpenProspector`（MIT）架构参考；`OpenOutreach`（Apache-2.0）ICP 打分思路
  - **禁用**：`MediaCrawler`（已停维、代码清空）、`EmailFinder`（GPL）
  - **不整体引入**：`xiaobei`（修改版 MIT + 自动互动导向）

## 第一版（MVP）

B 端：搜索引擎（Bing/百度）搜招聘/招标/新闻信号 → 抓页面 → LLM 抽取 → 去重 → 打分 → 线索表 → 导出 Excel。
先验证线索质量，再决定加源、做 C 端和界面。

## 待验证（要靠试）

- B 端招聘/招标信号能不能被公开搜到、命中率多少
- 线索质量（人工抽查 20 条）
- `xiaohongshu-mcp` 只读采集可行性
- 「需求」字段是按检索词推断的，准确率需要抽查

## v0.1.0 已交付（2026-12-26）

**定位**：Windows 桌面端（Electron 45 + 本机 Node HTTP 服务，零运行时依赖），和「微单工坊」同一套壳与更新方案。

- **仓库**：https://github.com/manchuyi0319/ai-leads-workbench （public，MIT）
- **Release**：v0.1.0（`ai-leads-workbench-0.1.0-win32-x64.zip` 151MB + `...-app.zip` 57KB 快速补丁 + `update.json`）
- **本机安装**：`%LOCALAPPDATA%\Programs\AI获客工作台\AI获客工作台.exe`，桌面快捷方式 `AI获客工作台.lnk` 由首次启动自动创建（已验证）
- **用户数据**：`%APPDATA%\ai-leads-workbench`（config.json / leads.json / exports/ / shortcut-created.flag）；不进 git、不上传
- **端口**：本机服务固定 `127.0.0.1:17331`（`ALW_PORT` 可改）
- **实测**：360 搜索是真能用（Bing 忽略 site:、百度出验证码）；真实搜到长沙 AI 智能体招聘（智联/猎聘）与 AI 智能体招标（剑鱼/千里马/招标网）企业，一次 14 条抽取 ≈ 15 秒（假模型）

## 实现口径（改代码前先看）

- **搜索**：`360 搜索`（`https://www.so.com/s?q=...&pn=N`），结果链接是 `www.so.com/link?m=...`，要再请求一次从 `location.replace("...")` 取真链；过滤 `news.so.com` 聚合页
- **抓正文**：纯 HTTP（`fetch`），GBK/UTF-8 自动识别，`maxChars 7000`，不登录不带 Cookie 不执行 JS
- **模型**：OpenAI 兼容 `/chat/completions`，默认 DeepSeek；Key 明文存本机 config（`api_key`），接口不回传明文
- **事实闸门（红线落地）**：LLM 给的 `company` 必须归一化后出现在原文（标题+摘要+正文+链接）里，否则丢弃整条；抽不出就退回标题正则；`region/website/contact` 原文没有就清空；`demand` 强制以「推断：」开头
- **打分**：招标 50 / 招聘 38 / 动态 28 起，企业已核对 +14，AI 词 +10，本地 +14，预算 +7，行业 +4，多信号 +5/条；**高 ≥85 / 中 ≥60 / 低 <60**（`src/score.js`、`store.stats.high_open`、前端筛选文案三处要一起改）
- **话术**：`src/script.js` 确定性模板，不用 LLM；微信/电话只来自 `profile.wechat/phone`，没填就不带；报价不写进开场话术
- **导出**：`src/export.js` 自写最小 xlsx（zip + inlineStr，`zlib.deflateRawSync` + 自写 zip），CSV 带 BOM；导出到 `exports/` 返回路径，前端用 IPC 打开/定位
- **更新**：`electron/updater.js` 沿用微单工坊（快速更 `resources/app.asar`，Electron 变了走整包）；`--update-selftest=<文件>` 直接写检查结果，不需要窗口；`ALW_UPDATE_API` 可指向模拟 GitHub API

## 发版流程（改完代码要发新版时）

1. 改 `package.json` 的 `version`
2. `git add -A && git commit -m "..."` （release 脚本要求工作区干净，或 `--allow-dirty`）
3. `npm run release`（= `scripts/build.mjs` 打包 → zip + app.zip + update.json → `syncSource` 走 API 同步源码 → `gh release create` 上传）
   - dist 里的程序正在跑时：`ALW_OUT_DIR=<临时目录> node scripts/build.mjs`，再 `node scripts/release.mjs --skip-build --build-dir=<临时目录>`
   - 修错包重发：`node scripts/release.mjs --replace --skip-build --build-dir=<目录>`
   - 改标题/说明：要同步改 `scripts/release.mjs` 里的 tag 标题与默认 notes
4. 已安装的旧版本启动后会自动查到新版本（顶栏 chip + 设置页「立即更新」）

## 环境坑（本机自测必看）

- **WorkBuddy 的 shell 环境自带 `ELECTRON_RUN_AS_NODE=1`**：直接跑 Electron/打包后的 exe 会被当 Node 启动、立刻退出（报 `bad option`）。自测要用 `env -u ELECTRON_RUN_AS_NODE "<exe>"`；桌面快捷方式由用户双击，不受影响。
- 本机 `node_modules/electron/dist` 没下载二进制（npm postinstall 被跳过），`npm start` 跑不了；`@electron/packager` 打包时会自己从 npmmirror 拉 Electron，打包正常。
- Playwright（旧项目 `.venv`）版本要 chromium-1148，本机只有 1169/1223/1248：`launch(executable_path=r"C:\Users\pc\AppData\Local\ms-playwright\chromium-1248\chrome-win64\chrome.exe")`。
- 用 COM（`WScript.Shell` 读快捷方式）会被拦截；检查 `.lnk` 直接 `Test-Path` + 看文件大小即可。
- 不要用 `python -c` 去解密旧觅客的 API Key（会触发安全策略拦截）；新应用在「设置」里手填 Key。

## 下一步（等用户体验后定）

- **状态（2026-12-26 晚）：用户尚未打开应用测试**；交付与发版细节见 `docs/03-交付与发版.md`
- 用户首次打开：设置里填 DeepSeek Key → 测试连接 → 填业务信息 → 新建采集
- 待观察：真实模型下 `company/region/demand` 质量；搜索词是否要加 site: 细分源；C 端（只读）是否要做
- 已知小问题：同一招标项目可能以「园区名 / 采购单位全称」两条线索出现（不同公司名不自动合并）
