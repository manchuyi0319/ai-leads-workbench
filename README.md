# AI获客工作台

> 公开信息获客：**B 端企业订单 + C 端学员线索**，系统只负责找线索、整理、出话术，**发消息由人来做**。
> Windows 桌面端（Electron 45 + 本机 Node 服务），和「微单工坊」同一套打包 / 应用内更新方案。

## 现在能做什么（v0.1.0 · B 端 MVP）

1. 在**公开网页**（360 搜索）按 `招聘 / 招标 / 行业动态` 模板搜 AI 智能体 / AIGC 信号
2. 还原真实链接 → 纯 HTTP 抓招聘页 / 招标页 / 新闻正文（不登录、不带 Cookie、不执行 JS）
3. 用大模型（默认 DeepSeek，OpenAI 兼容接口）抽出企业名 / 地区 / 行业 / 信号 / 需求推断
4. **逐字段核对原文**：企业名在原文里找不到就整条丢弃；电话、官网、地区原文没有就清空（不编造）
5. 同企业多条信号合并成一条，按规则打分（85+ 高 / 60–84 中 / <60 低），理由写进线索
6. 线索库筛选 / 详情抽屉 / 跟进状态与备注 / 复制话术草稿（话术只用你在设置里填的联系方式与业务信息）
7. 导出 Excel（.xlsx 自写生成）或 CSV，导出后可直接打开文件 / 所在文件夹
8. 版本更新：查 GitHub Releases（`manchuyi0319/ai-leads-workbench`）→ 下载 app 补丁或整包 → 自动替换重启

## 为什么另起一个项目

旧的 `AI本地获客系统`（觅客）走「登录小红书/抖音 → 读评论 → 自动私信/评论」，2026-11-27 实跑 9 条私信 4 条被平台判违规，封号风险高，**已停用**。本项目换成不改账号的路：**公开信息检索，不登录平台、不发任何消息**。

## 三条红线

1. **不自动发消息**。系统没有「发送」按钮，只出线索和草稿。
2. **不编事实**。价格、联系方式只来自人填的配置；没填就不许出现。LLM 抽出的字段必须能在原文找到。
3. **不登录、不操作社交账号**。B 端源全部是公开网页；C 端只读采集（下一版）单独隔离。

## 怎么用

- 安装：解压 `ai-leads-workbench-<版本>-win32-x64.zip`，把 `AI获客工作台-win32-x64` 整个目录放到 `%LOCALAPPDATA%\Programs\AI获客工作台`，双击里面的 `AI获客工作台.exe`（首次启动自动在桌面建快捷方式）。
- 首次打开：进「设置」→ 填大模型 API Key → 点「测试连接」→ 填「我的业务信息」（主攻城市、微信/电话等，不填就不会出现在话术里）→ 保存。
- 「新建采集」选信号源 → 开始采集 → 等 1–3 分钟 → 去「线索库」看结果、复制话术、导出 Excel。
- 数据目录：`%APPDATA%\ai-leads-workbench`（`config.json` 配置、`leads.json` 线索库与采集记录、`exports/` 导出文件）。不进 Git、不上传。

## 开发

```bash
npm install                                # Electron 走 npmmirror 镜像
npm start                                  # 桌面端开发运行（electron .）
npm run serve                              # 只起本机 HTTP 服务（浏览器调试，http://127.0.0.1:17331）
npm test                                   # 核心逻辑单元测试（15 条）
node tests/e2e_mock.mjs --fetch 6 --max 14 # 真实 360 搜索 + 本地假模型端到端（临时数据目录）
npm run dist                               # 打包到 dist/AI获客工作台-win32-x64
npm run release                            # 打包 + 压缩 + 同步 GitHub main + 发 Release
```

环境变量：`ALW_HOME` 指定数据目录；`ALW_PORT` 改端口（默认 17331）；`ALW_HIDE_WINDOW=1` 启动不显示窗口。

## 目录

```
electron/main.js       主进程：起本机服务、窗口、快捷方式、IPC
electron/preload.js    暴露给页面的桌面能力
electron/updater.js    GitHub Releases 应用内更新（快速 app 补丁 / 整包）
server.js              本机 HTTP 服务 + JSON API + 静态页
src/config.js          配置读写（用户数据目录）
src/store.js           线索库 / 采集记录（leads.json）
src/search.js          360 搜索解析 + 跳转链接还原
src/fetchpage.js       抓正文（GBK/UTF-8 自动识别）
src/llm.js             模型调用 + 抽取 prompt + 事实校验（不编造）
src/score.js           优先级打分规则
src/script.js          话术草稿（确定性模板，只用配置里的事实）
src/pipeline.js        一轮采集流程
src/export.js          XLSX（自写 zip）/ CSV 导出
web/                   前端（原生 HTML/CSS/JS）
scripts/build.mjs      打包（@electron/packager）
scripts/release.mjs    发布到 GitHub Releases（全量 zip + app.zip + update.json）
tests/                 node:test 单元测试 + 端到端假模型验证脚本
docs/01-产品方向.md    两条线、字段、流程、红线、待验证
docs/02-开源调研.md    GitHub 可参考/可复用项目与许可证结论
```

## 更新机制

和微单工坊同一套：应用启动后查 GitHub 最新 Release，有新版本 → 设置页 / 顶栏提示 → 下载。
- Electron 运行时没变：`update.json` 里的 `app.zip`（只有 `resources/app.asar`，几百 KB）原地覆盖 → 重启
- 运行时变了：下载完整 zip → 启动临时目录里的新版本替换安装目录 → 重启
用户数据（`%APPDATA%\ai-leads-workbench`）不随更新变动。

## 相关旧项目

`E:\个人项目库\全盘数据库\AI本地获客系统`（觅客，v1.5.13）：FastAPI + Playwright + SQLite，已停用，只作参考。
