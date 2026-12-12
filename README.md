# 保持专注 KeepFocus v2.0.0

> **一款 Windows 全屏强提醒专注效率软件 · 100% 源码开源 · 欢迎直接下载交给你的 AI 随意定制魔改！**

提前规划好今天要做的事，到点直接**全屏强提醒**占满屏幕，逼自己立刻放下杂事开始干；采用 **Python + Windows Edge WebView2 + React 19 + WebGL2** 轻量架构，单文件绿色版仅 **23 MB**，开机就能守护整天排期。

---

## 一、普通用户：10 秒直接开用（免安装）

1. 前往本仓库右侧 **[Releases 页面](https://github.com/shaljk12/keep-focus-releases/releases/latest)**，下载最新版的 **`KeepFocus-v2.0.0.exe`**。
2. 双击直接运行（依赖 Windows 10/11 系统自带的 Edge WebView2，无需安装任何运行库）。
3. 历史数据与设置自动保存在 `%APPDATA%\KeepFocus`，后续在软件「设置 → 检查更新」里可一键热更新，覆盖升级不丢数据。

---

## 二、核心亮点

- **全屏防摸鱼强提醒**：到点置顶接管主屏与副屏（屏蔽 `Esc` / `Alt+F4` 误关）；液态玻璃皮肤支持**右滑开工**，粒子/流体皮肤支持**长按 3 秒蓄能 + 微星火爆发**；临时走不开可点「稍后提醒」自由选 5/10/15/30/60 分钟或自定义时长（紧急退出快捷键：`Ctrl + Shift + Alt + X`）。
- **5 档旗舰视觉皮肤（实时切换）**：
  - **经典默认（深空暗夜）**：稳重低耗，专注干活不抢眼；
  - **亮色液态玻璃（晴空流光）** & **深色液态玻璃（极光山海 / 星轨深空）**：基于 WebGL2 光学折射引擎，均支持**导入本地图片作壁纸** + **0%～100% 液态玻璃模糊度实时滑条**；
  - **流体以太光波** & **反重力 3D 粒子环**：GPU 实时流体力学与 3D 磁流体粒子群交互背景。
- **沉浸无边框桌面手感**：无顶部原生黑边、支持四边四角 120Hz 自由缩放、拉顶自动上下贴满屏幕工作区（不遮任务栏）并支持贴边左右平移；附带点击处细腻微水波、3 秒自动消失通知与 1.4 秒开屏入场动画。
- **多任务并发 + 自由浮窗**：同时开启多个专注任务互不顶掉；可在设置中自由切换**分散独立浮窗**（每个任务独立小胶囊自由拖动）或**合并浮窗**；专注中自动弹出防走神确认与到点收尾弹窗。
- **极简排期工具箱**：支持直接粘贴整段工作文字或导入 `.txt` / `.md` / `.docx` 文档自动拆解任务、每日固定任务自动同步、临时倒计时（「多久后提醒」）、午休/夜间跨午夜自动静默暂停、开机自启动与静默驻留托盘。

---

## 三、🌟 开源魔改指南：下载源码，让你的 AI 帮你随便改！

本项目的目录结构高度清晰、前后端解耦，**不管你会不会写代码，都可以直接把仓库下载下来丢给 Cursor / Claude Code / Antigravity / Windsurf / Trae 等 AI 编程工具**，用自然语言让 AI 按你的习惯随意魔改！

### 架构地图（AI 秒懂入口）

```text
├── main.py                      # 程序入口
├── app_v2.py                    # 桌面壳（pywebview 窗口管理、无边框拖动/缩放/吸附、系统托盘、单实例守护）
├── backend_engine.py            # 纯 Python 核心引擎（1 秒定时调度、多任务专注、提醒队列、本地 HTTP API）
├── storage.py                   # 任务原子持久化存储（JSON）
├── settings_store.py            # 皮肤、壁纸、模糊度、浮窗模式、静默时段与开机自启设置
├── routine_store.py             # 每日固定任务（每日/工作日自动同步）
├── text_parser.py               # 整段工作文本与 .txt/.md/.docx 智能拆解
├── sound_alert.py               # 提示音效播放
├── updater.py                   # GitHub Releases 自动检查与安全替换更新
├── version.py                   # 版本号与更新仓库配置
├── 保持专注.spec                # PyInstaller 单文件打包配置
├── data/                        # 应用图标与默认提示音资源
└── frontend/                    # React 19 + TypeScript + Tailwind CSS v4 前端
    ├── index.html               # 入口 HTML（含零毫秒首帧拖动接管）
    ├── public/wallpapers/       # 内置高清壁纸
    └── src/
        ├── App.tsx              # 视图路由（main / overlay / curtain / pill / prompt）与首屏状态直出
        ├── api.ts               # API 请求封装、皮肤清单与液态玻璃模糊度计算
        ├── views/
        │   ├── MainView.tsx     # 主界面（今日专注、每日固定、导入排期、临时提醒、设置与开屏动画）
        │   ├── OverlayView.tsx  # 全屏强提醒界面 & 副屏遮罩
        │   ├── PillView.tsx     # 桌面置顶悬浮倒计时条（分散独立 / 合并模式）
        │   └── PromptView.tsx   # 防走神确认 & 到点收尾弹窗
        └── components/
            ├── SkinBackdrop.tsx # 5 档皮肤背景调度器
            ├── liquid-glass/    # Apple 风格 WebGL2 液态玻璃组件（源自 bilalgursen/liquid-glass）
            └── react-bits/      # GPU 粒子与流体动效（源自 DavidHDev/react-bits）
```

### 给 AI 的定制 Prompt 示例（直接复制就能用）

- **换交互 / 加功能**：`「帮我在 OverlayView.tsx 的全屏强提醒里加一个“输入‘我马上开始’才能解锁”的开关，并在设置页加个切换按钮」`
- **做专属皮肤**：`「参考 SkinBackdrop.tsx 里的皮肤结构，帮我新增一套“深夜雨窗”主题皮肤，并加到设置页的皮肤列表里」`
- **接第三方同步**：`「帮我在 backend_engine.py 的任务完成回调里加一个 Webhook，每次完成任务自动发消息到我的飞书/企微机器人」`
- **改统计报表**：`「帮我在主界面顶栏新增一个“数据复盘”标签页，按周统计我每天完成了多少项任务和总专注分钟数」`

---

## 四、本地开发与自行打包

### 环境要求
- Windows 10 / 11（内置 Edge WebView2）
- Python 3.10+
- Node.js 20+

### 1. 构建前端
```bash
cd frontend
npm install
npm run build
```

### 2. 启动桌面端开发运行
```bash
python -m venv .venv
.venv\Scripts\pip install -r requirements.txt
.venv\Scripts\python main.py
```

### 3. 打包成单文件绿色版 `.exe`
```bash
.venv\Scripts\pyinstaller --noconfirm --clean 保持专注.spec
# 生成产物位于 dist\保持专注.exe
```

---

## 五、开源协议与致谢

本项目采用 **[MIT License](./LICENSE)** 开源，欢迎个人使用、学习、二开与分发。

特别致谢以下优秀开源项目（均遵循 MIT 协议）：
- [bilalgursen/liquid-glass](https://github.com/bilalgursen/liquid-glass) — WebGL2 真实光学液态玻璃组件引擎
- [DavidHDev/react-bits](https://github.com/DavidHDev/react-bits) — 高性能 WebGL2 粒子与流体动效组件
- [r0x0r/pywebview](https://github.com/r0x0r/pywebview) — 轻量跨平台原生 WebView 桌面容器
