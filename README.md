# lockscreen-preview-mcp

把[「锁屏预览工具.app」](https://www.lockscreen-view.top/#/)的自动化能力封装成 **MCP server**，让 agent 直接以工具调用的方式
加载主题 / 切平台 / 切分辨率 / 截图 / 抓报错 / 控制渲染。**跨平台**（CDP 层三端一致，仅
启动/加载/退出做了 OS 适配）。骨架版，已封装 100% 实测验证的能力。

配套操作技能与底层 CDP 逆向结论已自包含内置于本项目的 [`skills/lockscreen-preview/`](./skills/lockscreen-preview/SKILL.md)（底层原理见 [`references/cdp-internals.md`](./skills/lockscreen-preview/references/cdp-internals.md)，脱离 MCP 时的零依赖排障脚本见 [`scripts/preview.mjs`](./skills/lockscreen-preview/scripts/preview.mjs)）。

## 前置

- Node ≥ 22（用内建全局 `WebSocket`/`fetch` 裸连 CDP，除 MCP SDK 外零运行时依赖）
- 已安装「锁屏预览工具.app」

```bash
npm install
```

## 运行

MCP server 走 stdio。它**不自己拉起** app 的调试端口连接以外的东西——先让 app 带调试端口跑起来
（可用 `launch` 工具，或手动）：

```bash
# 手动启动(或让 agent 调 launch 工具)
"/Applications/锁屏预览工具.app/Contents/MacOS/锁屏预览工具" --remote-debugging-port=9222 &
```

## 注册到 Claude Code

```bash
claude mcp add lockscreen-preview -- node /绝对路径/lockscreen-preview-mcp/src/index.mjs
```

或写进 `.mcp.json` / settings：

```json
{
  "mcpServers": {
    "lockscreen-preview": {
      "command": "node",
      "args": ["/绝对路径/lockscreen-preview-mcp/src/index.mjs"],
      "env": { "LSVT_PORT": "9222" }
    }
  }
}
```

## 工具(28)

| 工具 | 说明 |
|---|---|
| `launch` | 带调试端口启动 app（open -a 传不进 flag，故直启二进制） |
| `load_theme` | 加载 manifest.xml / hwt/hnt/theme/itz（mac 走 open-file；Windows 可带 `-p` 平台） |
| `quit` | 退出 app |
| `status` | 平台标注 / 平台id / 分辨率 / 是否已加载 |
| `set_platform` | 切平台（`next`=harmony/鸿蒙NEXT）。setPlatforms+reload |
| `list_resolutions` | 19 个分辨率（NEXT 尺寸带标注）+ 当前值 |
| `set_resolution` | 切分辨率（自动激活「屏幕管理」面板并还原原面板） |
| `reload` / `control` | 重载 / 控制类动作（render/power/screenrecord） |
| `screenshot` | 截图返回给 agent；`full` 全分辨率、`save` 落盘 |
| `get_variable` / `set_variable` / `list_variables` | 直读写引擎 `$var` 与列变量 |
| `eval_expression` | 用真实引擎求值表达式 |
| `inspect_panel` | 探查当前/指定左侧面板 DOM 控件；可读取下拉 options |
| `set_battery` | 驱动「电量控制」面板；含充电状态/电量/类型/速率/动效 |
| `set_time` | 驱动「时间日期」面板；自定义冻结、厂商预设、reset 解冻 |
| `set_weather` | 驱动「天气数据」面板；自适应 Huawei/NEXT、OPPO、VIVO 不同字段 |
| `set_calendar` | 驱动「黄历数据」面板；黄历/星座/大事件三页 |
| `set_system_ops` | 驱动「系统操作」面板；音乐/步数/来电短信/位置/音量/传感器 |
| `set_system` | 模拟短信/未接来电/步数（直写变量） |
| `canvas_info` | 读取 canvas 实时 rect 与主题坐标映射 |
| `tap` / `swipe` | 在画布派发真实鼠标触摸事件，测试双击/翻页/解锁/Slider |
| `list_hit_regions` / `tap_hit_region` | 读取引擎运行时触摸命中区（含 Button 原始属性串、实时 xywh、worldVisible）并按区域点击 |
| `get_logs` | 读取全部锁屏日志 |
| `get_errors` | 抓「锁屏日志」面板报错（解析/不支持函数/参数） |

## 典型流程

```
set_platform(next) → load_theme(manifest) → [set_resolution(1080x2340)]
  → screenshot()  看渲染
  → get_errors()  查报错
  → list_hit_regions(visibleOnly=true)  找当前可点区域
  → tap_hit_region(id="up:0") / tap()/swipe()  测试锁屏画面交互
```
> `set_platform`/`reload` 会**保留当前已加载主题**（无需重新 `load_theme`），并阻塞到重解析完成后才返回。

## 冒烟测试

活体预览工具已带 `--remote-debugging-port` 启动并加载主题后：

```bash
npm run smoke
```

会验证：状态读取、分辨率列表、预览截图、canvas 坐标映射、运行时命中区读取、日志读取。
如需实际点击一个命中区（会改变当前锁屏状态）：

```bash
npm run smoke:tap
# 等价于: node src/smoke.mjs --tap-hit=up:0

# 可选：实际驱动「天气数据」面板（会改变当前预览工具天气状态）
npm run smoke:weather

# 可选：逐平台验证 set_weather（next/huawei/oppo/vivo，最后切回 next）
npm run smoke:weather:platforms

# 可选：实际驱动「黄历数据」三页
npm run smoke:calendar

# 可选：探查面板控件结构
npm run smoke:inspect

# 可选：实际驱动「系统操作」面板
npm run smoke:system-ops
```


## Child Codex + MCP runner

当原生 subagent 不能直接看到 `lockscreen_preview` MCP tools 时，可让 subagent 通过 shell 调用
`codex exec` 子会话，并用 `-c` 临时注入 MCP 配置。项目已封装：

```bash
# 最小 status
npm run child:mcp -- --tool status

# 调具体 MCP tool（参数必须是 JSON object）
npm run child:mcp -- --tool set_weather --args '{"day":"today","weather":1,"currentTemp":24}'

# 自定义 prompt；脚本默认带 --dangerously-bypass-approvals-and-sandbox、--disable image_generation
npm run child:mcp -- --prompt 'Do not use shell. Directly call MCP tool status on server lockscreen_preview with {}.'
```

注意：实测 `codex exec` 里只用 `-a never` 仍会取消 MCP tool call；需要脚本默认使用的
`--dangerously-bypass-approvals-and-sandbox`。提示词应明确“不调用 `list_mcp_resources`，直接调用指定 tool”。

## 交互与状态模拟注意事项

- `tap`/`swipe` 默认使用主题设计坐标（例如 1080×1920），每次都会用实时
  `canvas.getBoundingClientRect()` + `$var.screen_width/height` 动态换算，不假设固定缩放倍数。
- `list_hit_regions` 直接读取预览工具运行时 `$b.pointer*List`。其中 Button Trigger 条目的 `x/y/w/h`
  来自引擎当前 rectangle 世界坐标，已经包含 Group 坐标累加、变量表达式求值、当前可见性；
  `xml` 为原始 `<Button ...>` 属性串，`visible` 为 `rectangle.worldVisible`。
- 命中区可能重叠（尤其全屏 Button/Swiper/Unlocker）。`list_hit_regions` 会返回
  `visibleOverlapsAtCenter` / `hasVisibleOverlapAtCenter`；`tap_hit_region` 会返回
  `overlapsAtTapPoint` 和 warning。预览工具事件分发不是“只取最上层”，而是命中列表内
  所有包含该点的回调都可能执行；遇到重叠时可换 `edge=topLeft|bottomRight` 或直接 `tap` 指定坐标。
- 打开预览工具「附加功能 → 元素可视化」后，`screenshot()` 能看到 Button/Slider 等区域，
  可据此选择点击/滑动坐标。
- `set_battery` 的 `level` 走「电量信息」滑条，不直写 `$var.battery_level`，因此会保留真实联动：
  点“低电”会自动电量 10，点“充满”会自动 100；随后调滑条离开预设值会自动脱离对应状态。
- `set_weather` 会先强制离开再进入「天气数据」面板，避免切平台后 Vue 组件未重新挂载导致字段残留旧平台。
  它按当前面板字段自适应：Huawei/NEXT 使用“天气气象/空气质量/指数”，OPPO 使用“当前/白天/夜晚天气、风速/能见度/紫外线”，VIVO 使用“天气状况/风力等级/风向”。
- `set_calendar` 驱动「黄历数据」面板的三个子页：黄历、星座、大事件。四个平台字段一致；星座名称/速配星座为下拉，其余为输入框。
- `inspect_panel(panel, includeOptions=true)` 可作为后续面板开发的第一步，返回 labels/inputs/selects/buttons/warnings/body；读取下拉项时通过 `input[aria-controls]` 精确定位。
- `set_system_ops` 驱动「系统操作」真实 UI：步数/来电短信会同步到 `steps_value/call_missed_count/sms_unread_count`，位置/音量/传感器则走面板控件状态。
- 「变量控制」面板当前无需单独封装 UI 驱动：面板只有“表达式监听”和“变量修改”两块，已由
  `eval_expression`（表达式一次求值）、`list_variables`（变量名列表）、`get_variable` / `set_variable`
  （直读写 `$var`）覆盖；若将来需要复刻 UI 的浮窗/持续监听表格，再另加 watch 类工具。

## 内置技能（MCP Skills 扩展 / SEP-2640）

本项目将「锁屏预览工具.app」（Electron + CDP）配套的技能文档与独立脚本直接内置于 `skills/lockscreen-preview/`，实现完全自包含：

```text
skills/lockscreen-preview/
├── SKILL.md                    # 技能入口（YAML frontmatter + 工作流与注意事项）
├── references/cdp-internals.md # 完整 CDP / Pinia / IPC 底层逆向参考文档
└── scripts/preview.mjs         # 独立零依赖 CDP 命令行排障脚本
```

MCP 服务启动时通过**双轨方式**自动暴露：
- **SEP-2640（`io.modelcontextprotocol/skills`）**：在 `capabilities.extensions` 中声明 `io.modelcontextprotocol/skills`，实现 `skills/list` 与 `skills/get`（返回解析后的 `frontmatter` 与带 `sha256` 摘要及字节大小的 `resources` 清单）。
- **标准 MCP Resources + `instructions`**：全部文件同步注册为 `skill://lockscreen-preview/...` 资源（支持 `resources/list` 与 `resources/read` 按需加载），并在握手 `instructions` 中给出入口指引，向下兼容尚未支持 SEP-2640 的 MCP 客户端。
- 如需在本地客户端中直接挂载静态技能目录，也可将 `skills/lockscreen-preview` 软链到各客户端的 skills 目录。

## 环境变量

- `LSVT_PORT` CDP 端口（默认 9222）
- `LSVT_BIN` 可执行文件绝对路径（覆盖默认；Windows/自定义安装用）
- `LSVT_APP` macOS `open -a` 的应用名（默认「锁屏预览工具」）

## 跨平台说明

CDP 之上全部通用。OS 相关仅 `src/app.mjs`：
- **macOS**：文件走 `open-file` 事件；`-p` 平台参数无效，用 `set_platform`。
- **Windows**：文件走 argv，`load_theme` 可带 `-p <平台>` 直接生效。
- **Linux**：靠 `LSVT_BIN` 指定二进制。

## 路线图（待迭代）

状态模拟工具（把左侧面板控件封装成工具，做主题测试夹具）：
（音量/亮度/来电/短信/步数/传感器）/ `set_variable`（直接驱动主题变量）/
`set_avoid_area` / `upload_image`。需先做面板内**具体输入框选择器**的控件级发现。
