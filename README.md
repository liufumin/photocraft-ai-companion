# PhotoCraft AI Companion

PhotoCraft 桌面端暗色 AI 智能体伴侣，参考 OpenFilm 的智能体管理与随图对话体验，通过 **ACP（Agent Client Protocol）** 与 **PhotoCraft MCP** 连接本机已登录的 **Codex** 和 **Google Antigravity**，无需重复登录或配置 API Key，即可直接针对 PhotoCraft 当前打开的图片进行实时对话修图。

## 主要功能

- **多智能体连接与管理**：
  - **Codex**：通过 `@agentclientprotocol/codex-acp` 与 `codex app-server` 复用本机 ChatGPT 账号登录态，实时读取 5h / 7d 剩余额度与可用模型/推理强度，会话级自动注入 `photocraft` MCP。
  - **Google Antigravity**：通过原生 `agy acp` 复用本机账号，动态加载可用模型与思考深度。
- **实时画布感知与按图对话**：
  - 监听 PhotoCraft `agent-connection.json`（自动适配动态端口与重启重连），实时同步当前打开的所有图片标签页、分辨率与图层列表。
  - 每张打开的图片自动对应独立对话记录，支持 `Ctrl+V` 粘贴、拖拽或选择参考图上传至 PhotoCraft 可读目录。
  - 顶部内置一键 **撤销**、**预览画布**、**导出桌面** 与 **窗口左/右贴边吸附**（可随时切换为自由浮动）。

## 使用前提

1. 已安装 **Node.js 20+** 与 **PhotoCraft**，并在 PhotoCraft `首选项 → AI 集成` 中开启 `Let Agents Connect`。
2. 本机已安装并登录 **Codex**（桌面端或 CLI）和/或 **Google Antigravity CLI (`agy`)**。
3. PhotoCraft MCP 桥接脚本路径默认为 `G:\gitky\photocraft\rj\photocraft-mcp.cmd`（可通过环境变量 `PHOTOCRAFT_MCP_CMD` 覆盖）。

## 快速启动

```bash
npm install
npm run build
npm start
```

在 Windows 上也可直接双击 `start-photocraft-ai.cmd` 一键启动。
