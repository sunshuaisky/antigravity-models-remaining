# Antigravity Models Limit Remaining

一个用于实时查看 **Google Antigravity** 模型剩余额度的开源插件 + **Antigravity 窗口右上角悬浮小组件**，聚焦展示 **Gemini** 与 **Claude & GPT** 两大类的 **5 Hours（5 小时滚动窗口）** 和 **Weekly（周限额）** 剩余比例及重置倒计时。

## 核心特性

- **🔝 窗口顶部 · 额度与用量（20 格长方形小方块进度条）**：
  - **Gemini** 与 **Claude & GPT** 两大模型池的 `5 Hours` + `Weekly` 剩余百分比、**20 个长方形小方块**进度条与实时重置倒计时。
  - 同步展示当前套餐等级与 Prompt / Flow Credits。
- **📈 当前对话消耗 & 🫧 上下文信息 & 🧱 后台子任务**：
  - **当前对话消耗**：实时统计会话 Token（输入 / 缓存命中率 / 输出）、按 API 折算的预估费用、以及平均/最新回复速度（`tok/s`）。
  - **上下文信息**：20 格长方形小方块进度条直观展示窗口占用比例，并自动检测是否触发过自动压缩（`未压缩` / `已自动压缩 ×N`）。
  - **后台子任务**：一眼看清当前对话及全局有几个子任务在运行、几个已完成，以及子任务 Agent 类型与步数。
- **📊 个人用量统计**：
  - 今日消耗（Token、预估费用、活跃对话数）、**近 30 天活跃热力图**与连活天数、最常用模型分布，以及最花额度的对话 Top 排行。
- **Antigravity 窗口右上角悬浮小组件（`ModelsRemainingBar.app`）**：
  - 使用 Swift (`AppKit` + `SwiftUI` + `CoreGraphics`) 原生编译（不占 Dock 与 macOS 系统顶部菜单栏）。
  - 自动锚定在 **Antigravity 窗口顶部右上角**（实时显示 Gemini / Claude 5H 额度、上下文占用及运行中子任务数），随窗口移动/缩放实时跟随；切换到其他应用时自动隐藏。
  - **悬停/点击弹出三分栏玻璃面板**（`额度` / `当前对话` / `用量统计`），支持鼠标移出自动关闭、左键固定、拖拽微调位置与右键快捷菜单。
  - **0% 空闲 CPU**：基于 macOS 内核 `kqueue` (`DispatchSourceFileSystemObject`) 监听配额快照目录变化，弹窗打开时异步刷新本地对话与用量遥测。
- **Antigravity MCP App 插件**：
  - 支持对话内嵌、右侧辅助面板（`aux_pane`）和左侧全局视图（`global`），原生适配浅色/深色主题。
  - 内置 `/models-remaining` Skill 与 `SessionStart` / `Stop` 生命周期自动同步钩子。

## 目录结构

```text
antigravity-models-remaining/
├── plugin.json                        # Antigravity 插件清单
├── mcp_config.json                    # Stdio MCP Server 配置
├── hooks.json                         # SessionStart / Stop 自动同步钩子
├── assets/logo.svg                    # 插件图标
├── skills/models-remaining/SKILL.md   # 内置 /models-remaining Skill
├── src/
│   ├── shared/types.ts                # 共享类型定义
│   ├── server/
│   │   ├── quota-client.ts            # RetrieveUserQuotaSummary + GetUserStatus 客户端与缓存
│   │   ├── formatter.ts               # Markdown 摘要格式化
│   │   ├── sync-cli.ts                # CLI & Hook 同步入口
│   │   └── index.ts                   # MCP App Server（含 HTML mtime 内存缓存）
│   └── ui/                            # 单文件 MCP App 前端界面
├── macos-menubar/
│   └── Sources/main.swift             # 原生 macOS 顶部菜单栏悬浮小组件
├── scripts/
│   ├── build.mjs                      # esbuild 并行打包与压缩脚本
│   ├── build-menubar.mjs              # Swift 编译打包 .app 脚本
│   └── install-plugin.mjs             # 安装到 ~/.gemini/config/plugins/models-remaining
└── tests/mcp-server.test.mjs          # 端到端 MCP 协议测试
```

## 快速开始

### 环境要求
- Node.js 20+
- macOS 13+ 与 Xcode Command Line Tools（仅编译 macOS 顶部菜单栏小组件时需要 `swiftc`）

### 安装与运行

```bash
# 1. 安装依赖
npm install

# 2. 类型检查 & 构建插件（压缩单文件输出到 dist/）
npm run typecheck
npm run build

# 3. 运行端到端测试（在 Antigravity 终端内运行可验证实时接口）
npm test

# 4. 安装到本机 Antigravity 全局插件目录 (~/.gemini/config/plugins/models-remaining)
npm run install-plugin

# 5. 编译并启动 macOS 顶部菜单栏常驻小组件
npm run build:menubar
npm run start:menubar
```

常用控制命令：
```bash
npm run build:all       # 同时构建插件与 macOS 顶部菜单栏小组件
npm run stop:menubar    # 停止顶部菜单栏小组件
npm run uninstall-plugin # 卸载全局插件目录
```

## 架构与隐私说明

Antigravity 的 MCP Server 进程默认与 Language Server 凭据隔离（不注入 `ANTIGRAVITY_CSRF_TOKEN`），因此本插件采用安全分离的数据流：

1. `dist/fetch-quota.mjs`（由 `/models-remaining` Skill 或 `hooks.json` 的 `SessionStart` / `Stop` 钩子运行）通过 Antigravity 注入的标准环境变量 `ANTIGRAVITY_LS_ADDRESS` 与 `ANTIGRAVITY_CSRF_TOKEN`，并发请求本地 Language Server 的 `RetrieveUserQuotaSummary`（主数据源，提供 5h + Weekly 窗口）与 `GetUserStatus`（补充套餐与 Credits）。
2. 仅将聚合后的极简脱敏配额快照（`~700 bytes`，不含邮箱、姓名、API Key 或 CSRF Token）以 `0600` 权限原子写入 `${PLUGIN_DATA}/latest-quota.json`。
3. `models-remaining_quota` MCP Server 与 macOS 顶部菜单栏小组件均读取该脱敏快照渲染界面。
