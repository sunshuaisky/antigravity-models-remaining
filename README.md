# Antigravity Models Limit Remaining

一个**纯跨平台（macOS / Windows / Linux）**的 **Google Antigravity** 原生插件（Plugin + MCP App），专为**右侧辅助面板（`aux_pane`）**常驻体验打造，同时支持左侧全局视图（`global`）与对话内嵌卡片。实时查看 **Gemini** 与 **Claude & GPT** 两大模型池的 **5 Hours（5 小时滚动窗口）** 和 **Weekly（周限额）** 剩余比例及重置倒计时，并同步聚合当前对话消耗、上下文压缩状态、后台子任务与近 30 天个人用量统计。

## 核心特性

- **📌 专为右侧辅助面板（`aux_pane`）优化**：
  - 吸顶紧凑头部 + 四段式快捷视图切换（`全部` / `额度` / `对话` / `统计`），在窄边栏下零拥挤、一屏扫完关键信息；切到左侧全局全屏页自动展开多列宽屏仪表盘。
  - 默认 **每 15 秒静默自动刷新** 本地遥测（页面不可见时自动暂停，切回标签页立即更新），并原生适配 Antigravity 浅色/深色主题。
- **🔝 额度与用量（20 格长方形小方块进度条）**：
  - **Gemini** 与 **Claude & GPT** 两大模型池的 `5 Hours` + `Weekly` 剩余百分比、**20 格长方形小方块**进度条与实时重置倒计时。
  - 同步展示当前套餐等级与 Prompt / Flow Credits。
- **📈 当前对话消耗 & 🫧 上下文信息 & 🧱 后台子任务**：
  - **当前对话消耗**：实时统计会话 Token（输入 / 缓存命中率 / 输出）、按 API 折算的预估费用、以及平均/最新回复速度（`tok/s`）。
  - **上下文信息**：20 格长方形小方块进度条直观展示窗口占用比例，并自动检测是否触发过自动压缩（`未压缩` / `已自动压缩 ×N`）。
  - **后台子任务**：一眼看清当前对话及全局有几个子任务在运行、几个已完成，以及子任务 Agent 类型与步数。
- **📊 个人用量统计**：
  - 今日消耗（Token、预估费用、活跃对话数）、**近 30 天活跃热力图**（窄边栏自动切换 15×2 网格）与连活天数、最常用模型分布，以及最花额度的对话 Top 排行。
- **100% 跨平台、零原生编译依赖**：
  - 纯 TypeScript / Node.js，不修改 Antigravity 宿主安装包、不依赖外部悬浮进程。
  - 基于 Node.js 内置 `node:sqlite` 直接只读查询本地会话摘要数据库（Windows / macOS / Linux 开箱即用）。
  - 内置 `/models-remaining` Skill 与 `SessionStart` / `PreInvocation` / `Stop` 生命周期自动同步钩子。

## 目录结构

```text
antigravity-models-remaining/
├── plugin.json                        # Antigravity 插件清单
├── mcp_config.json                    # Stdio MCP Server 配置
├── hooks.json                         # SessionStart / PreInvocation / Stop 自动同步钩子
├── assets/logo.svg                    # 插件图标
├── skills/models-remaining/SKILL.md   # 内置 /models-remaining Skill
├── src/
│   ├── shared/types.ts                # 共享类型定义
│   ├── server/
│   │   ├── quota-client.ts            # RetrieveUserQuotaSummary + GetUserStatus 客户端与缓存
│   │   ├── telemetry.ts               # 本地 node:sqlite + Transcript 遥测与 30 天统计
│   │   ├── formatter.ts               # Markdown 摘要格式化
│   │   ├── sync-cli.ts                # CLI & Hook 同步入口
│   │   └── index.ts                   # MCP App Server（aux_pane / global / inline）
│   └── ui/                            # 单文件响应式 MCP App 前端界面（侧边栏 + 宽屏适配）
├── scripts/
│   ├── build.mjs                      # esbuild 并行打包与压缩脚本
│   └── install-plugin.mjs             # 跨平台安装/卸载到 ~/.gemini/config/plugins/models-remaining
└── tests/mcp-server.test.mjs          # 跨平台端到端 MCP 协议与 SQLite 测试
```

## 快速开始

### 环境要求

- **Node.js 22.5+**（推荐，内置 `node:sqlite`，macOS / Windows / Linux 零外部依赖；亦兼容 Node 20+）

### 安装与使用

```bash
# 1. 安装依赖
npm install

# 2. 类型检查 & 构建插件（压缩单文件输出到 dist/）
npm run typecheck
npm run build

# 3. 运行跨平台端到端测试
npm test

# 4. 安装到本机 Antigravity 全局插件目录 (~/.gemini/config/plugins/models-remaining)
npm run install-plugin
```

卸载插件：

```bash
npm run uninstall-plugin
```

### 在 Antigravity 右侧辅助面板打开

1. 点击 Antigravity 右侧辅助面板顶部的 **`+`** 按钮，选择 **`Models Remaining`** 即可作为原生标签页常驻；
2. 或在任意对话中输入 **`/models-remaining`**，自动同步最新额度并拉起右侧辅助面板；
3. 也可从左侧边栏全局入口打开宽屏全页视图。

## 架构与隐私说明

Antigravity 的 MCP Server 进程默认与 Language Server 凭据隔离（不注入 `ANTIGRAVITY_CSRF_TOKEN`），因此本插件采用安全分离的数据流：

1. `dist/fetch-quota.mjs`（由 `/models-remaining` Skill 或 `hooks.json` 的 `SessionStart` / `PreInvocation` / `Stop` 钩子运行）通过 Antigravity 注入的标准环境变量 `ANTIGRAVITY_LS_ADDRESS` 与 `ANTIGRAVITY_CSRF_TOKEN`，并发请求本地 Language Server 的 `RetrieveUserQuotaSummary`（主数据源，提供 5h + Weekly 窗口）与 `GetUserStatus`（补充套餐与 Credits），并聚合本地对话遥测。
2. 仅将聚合后的脱敏配额与遥测快照（不含邮箱、姓名、API Key 或 CSRF Token）写入 `${PLUGIN_DATA}/latest-quota.json`。
3. `models-remaining_quota` MCP Server 读取该脱敏快照并实时刷新本地遥测，通过 `ui://models-remaining/dashboard.html` 原生渲染到右侧辅助面板。
