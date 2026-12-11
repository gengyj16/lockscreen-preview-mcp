---
name: lockscreen-preview
description: >-
  通过 lockscreen-preview MCP 服务（基于 CDP 端口 9222）自动化驱动 Electron 版「锁屏预览工具.app」时使用。
  适用于华为、HarmonyOS NEXT、OPPO、VIVO 锁屏 manifest.xml 或主题包的加载、平台与分辨率切换、实时渲染截图、
  运行报错与日志抓取、变量读写与表达式求值、时间/电量/天气/黄历/系统操作状态模拟，以及画布点击、滑动与触摸命中区交互回归测试。
---

# 锁屏预览工具自动化（`lockscreen-preview` MCP）

本技能内置于 `lockscreen-preview-mcp`，用于驱动 Electron 版 **「锁屏预览工具.app」**（默认 CDP 端口 `9222`），实现「改 `manifest.xml` → 真实渲染 → 抓报错 → 状态模拟 → 触摸交互回归」闭环。

## 1. 标准工作流

```text
launch(port=9222)
  → load_theme(file="/绝对路径/manifest.xml")
  → set_platform(platform="next")        # next=鸿蒙NEXT(harmony) / huawei / oppo / vivo
  → [set_resolution(size="1080x2340")]   # 可先调 list_resolutions 查看支持尺寸
  → screenshot()                         # 默认 720x1280 预览图；full=true 取全分辨率
  → get_errors() / get_logs()            # 读取引擎一手日志中的解析与平台兼容报错
  → 状态模拟：set_time / set_battery / set_weather / set_calendar / set_system_ops
  → 交互回归：list_hit_regions(visibleOnly=true) → tap_hit_region / tap / swipe
```

## 2. 核心规则与注意事项

- **启动方式**：macOS 下 `open -a` 无法透传 `--remote-debugging-port` 参数，必须通过 `launch` 工具直启二进制（或在终端直接执行二进制并携带 `--remote-debugging-port=9222`）。
- **加载与切平台**：
  - macOS 下 `load_theme` 走 `open-file` 事件，`-p` 参数无效，切换平台必须调用 `set_platform`。
  - `set_platform` 与 `reload` 会**保留当前已加载主题**并阻塞到重解析完成，无需重新调用 `load_theme`。
- **变量与表达式**：
  - `get_variable` / `set_variable` / `list_variables` 直接读写引擎 `globalThis.$var`（系统时间变量会被引擎定时刷新覆盖，固定时间须使用 `set_time`）。
  - `eval_expression` 在真实渲染引擎中求值表达式（字符串表达式需传入 `string: true`）。
- **状态面板模拟**：
  - `set_battery` 驱动真实「电量控制」面板滑条，保留低电与充满联动逻辑。
  - `set_weather` 按当前平台字段自适应（华为/NEXT、OPPO、VIVO）。
  - `set_calendar` 覆盖黄历、星座、大事件三个子页；`set_system_ops` 覆盖音乐进度、步数、来电短信、位置、音量与传感器。
  - 需要探查面板内未知控件或下拉选项时，先调用 `inspect_panel(panel, includeOptions=true)`。
- **画布触摸与命中区**：
  - `tap` / `swipe` 默认使用主题设计坐标（按实时画布尺寸与 `$var.screen_width/height` 动态换算）。
  - `list_hit_regions` 读取引擎运行时触摸命中区（含 `Group` 坐标累加与动画后的实时 `xywh`、可见性 `worldVisible` 及中心点重叠信息）。预览工具的事件分发会触发所有命中该点的回调，遇重叠时可改用 `edge="topLeft"|"bottomRight"` 或通过 `tap` 指定坐标避开。
- **子代理兜底**：当子代理上下文无法直接访问 `lockscreen-preview` MCP 工具时，可在项目目录内执行 `npm run child:mcp -- --tool <工具名> --args '<JSON参数>'`。

## 3. 按需查阅参考资料

仅在 MCP 不可用、需要扩展新工具封装或排查底层 CDP/IPC 问题时，再按需读取以下随附文件：

- **底层原理与排障手册**（`references/cdp-internals.md`，MCP 资源地址 `skill://lockscreen-preview/references/cdp-internals.md`）：完整 Electron 渲染器逆向结论、Pinia 状态管理、三种截图方案、`ipcRenderer.emit` 通道速查与已知坑点。
- **独立命令行脚本**（`scripts/preview.mjs`，MCP 资源地址 `skill://lockscreen-preview/scripts/preview.mjs`）：零 npm 依赖（需 Node ≥ 22）的 CDP 排障脚本，脱离 MCP 时可直接命令行完成加载、切平台、截图、查错与切分辨率。
