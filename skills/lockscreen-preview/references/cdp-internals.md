# 锁屏预览工具自动化对接（实时渲染 / 报错 / 截图 / 分辨率）

> 本文件为内置技能 `lockscreen-preview` 的底层参考文档。目标：给 manifest.xml 这套界面描述语言的开发
> 补上「看不到实时渲染、看不到报错、无法自动化测试」三个痛点，实现「改 XML → 看渲染 →
> 抓报错 → 回归」的闭环。所有结论均已在 macOS 上实测（工具版本 v2.2.3）。

## 推荐入口：MCP server

日常给 agent 使用时，优先调用本仓库的 `lockscreen-preview-mcp`（工具与工作流概览见上层 `../SKILL.md`），不要重复手写本文件后面的
CDP 片段。MCP 已封装并实测：

- 生命周期/渲染：`launch`、`load_theme`、`quit`、`status`、`set_platform`、`reload`、`control`
- 截图/诊断：`screenshot`、`get_logs`、`get_errors`
- 状态面板：`set_time`、`set_battery`、`set_weather`、`set_calendar`、`set_system_ops`
- 变量/表达式：`list_variables`、`get_variable`、`set_variable`、`eval_expression`
- 画布交互：`canvas_info`、`tap`、`swipe`、`list_hit_regions`、`tap_hit_region`
- 面板发现：`inspect_panel`

典型 MCP 流程：

```text
launch → load_theme(manifest.xml) → set_platform(next)
  → screenshot / get_errors
  → set_time/set_battery/set_weather/set_calendar/set_system_ops
  → list_hit_regions/tap_hit_region 测试 Button/Slider/Unlocker 交互
```

如果原生子代理看不到 MCP 工具，可在项目根目录通过封装脚本启动临时 Codex 子会话：

```bash
npm run child:mcp -- --tool status
npm run child:mcp -- --tool screenshot --args '{"save":"/tmp/shot.png"}'
```

只有在 MCP 不可用、需要新增 MCP 能力或做底层排障时，才使用下文 CDP 细节。

## 0. 这个工具是什么

`/Applications/锁屏预览工具.app` 是一个 **Electron 应用**（Vue3 + Vite 渲染器，主进程/preload 为
bytenode 字节码），用 three.js + anime.js + box2d-wasm 渲染，用 xml-js 解析主题，是解释华为/
HarmonyOS NEXT/honor/OPPO/VIVO 锁屏 manifest.xml 的**参考渲染引擎**。关键：渲染器开了
**nodeIntegration**（`require`/`fs`/`electron` 在页面里可用），且可被 **Chrome DevTools
Protocol(CDP)** 驱动——这是全部自动化的基础。

工具能力白名单（引擎实际实现的标签/变量/表达式/命令，按厂商标注）见官网
`https://www.lockscreen-view.top/#/support`（hash 路由 SPA，需无头浏览器渲染才能抓取）。

## 1. 环境准备

```bash
# 依赖：node + chrome-remote-interface
npm i chrome-remote-interface

# 带远程调试端口启动（注意：open -a 传不进 flag，必须直接跑二进制）
"/Applications/锁屏预览工具.app/Contents/MacOS/锁屏预览工具" --remote-debugging-port=9222 &

# 确认 CDP page target
curl -s http://127.0.0.1:9222/json | python3 -c "import json,sys;[print(t['type'],t['title']) for t in json.load(sys.stdin)]"
```

CDP 连接骨架（后续片段都在此基础上执行 `Runtime.evaluate`）：

```js
import CDP from 'chrome-remote-interface';
const target = (await CDP.List({host:'127.0.0.1',port:9222})).find(t=>t.type==='page');
const client = await CDP({target: target.webSocketDebuggerUrl});
await client.Runtime.enable();
const ev = async (expr, awaitPromise=false) =>
  (await client.Runtime.evaluate({returnByValue:true, awaitPromise, expression:expr})).result.value;
```

> ⚠️ 用 **chrome-remote-interface** 直连 page 级 target。Playwright 的 `connectOverCDP` 会因
> Electron 旧版 CDP 报「Browser context management is not supported」而失败。

拿到 pinia store（很多操作都要用它，store id 固定叫 `state`）：

```js
const STORE = `document.getElementById("app").__vue_app__.config.globalProperties.$pinia._s.get("state")`;
```

## 2. 加载主题（manifest / 主题包）

macOS 上文件通过 `open-file` 事件进入，**必须**用 `open`：

```bash
open -a "锁屏预览工具" "/path/to/manifest.xml"    # 也支持 hwt/hnt/theme/itz 主题包
```

- ❌ 直接用二进制带位置参数路径**不会加载**（停在默认界面）。
- ❌ **平台参数 `-p` 在 macOS 无效**：主进程字节码里 `-p` 字面量和平台标识 0 处，那是 Windows
  专属（`app.exe "path -p huawei"`）。平台要用下一节的方式切。

## 3. 切换平台（华为 / NEXT / OPPO / VIVO）

平台 id：`huawei` / `oppo` / `vivo` / `harmony`（**harmony 就是 NEXT/鸿蒙**；别名 next/鸿蒙/hm 会被
`getPlatformIdentify` 映射到 harmony）。切换 = 调 store 动作持久化 + reload 重新初始化：

```js
await ev(`${STORE}.setPlatforms("harmony")`);        // 写入 config.platforms，持久化
```
```bash
open "lockscreen-view-tool://control=reload"          # 或用 §6 的 CDP emit 重载
```

> ⚠️ `setPlatforms` 后 live store 的 `platforms.current` **不会立刻变**，必须 reload 让它从
> config 重新读取才生效。验证信号：窗口平台标注变「锁屏预览工具 - 鸿蒙NEXT」；平台不兼容告警
> （如「当前平台不支持strContains」「vivo平台真机不支持stop」）归零。

## 4. 截图（三选一，全部无需焦点/键盘/弹框）

### 4a. agent 快速看渲染 —— `canvas.toDataURL`（首选）

预览分辨率（720×1280），纯内存零副作用，页面里恰好 1 个 canvas：

```js
const dataUrl = await ev(`document.querySelector("canvas").toDataURL("image/png")`);
require('fs').writeFileSync('/tmp/shot.png', Buffer.from(dataUrl.split(',')[1], 'base64'));
```

### 4b. 全分辨率直存任意路径 —— 截获 `copyAsImage`（要 1080×1920 时）

截图内部函数是渲染器里的 `p(store.oneScreenShot.format)`，返回全分辨率图像 base64。它本会
`ipcRenderer.send("message-render", {event:"copyAsImage", data})` 交主进程写剪贴板。在渲染器里
monkey-patch `send` 把 data 截下来，用 nodeIntegration 的 `fs` 直接写盘：

```js
await ev(`(async()=>{
  const {ipcRenderer}=require("electron"), fs=require("fs");
  return await new Promise(resolve=>{
    const orig=ipcRenderer.send.bind(ipcRenderer); let done=false;
    ipcRenderer.send=(ch,payload)=>{
      if(!done && ch==="message-render" && payload && payload.event==="copyAsImage"){
        done=true;
        fs.writeFileSync("/tmp/full.png", Buffer.from(payload.data,"base64"));  // 任意路径
        ipcRenderer.send=orig; resolve(payload.data.length);
      }
      return orig(ch,payload);   // 不吞，让 app 照常复位状态
    };
    ipcRenderer.emit("canvas", null, "copyAsImage");
    setTimeout(()=>{ if(!done){ipcRenderer.send=orig; resolve(-1);} }, 6000);
  });
})()`, true);
```

> 输出格式跟随 `store.oneScreenShot.format`（默认 **jpg**，文件实为 JPEG，按 magic bytes 定扩展名）。
> 要无损 PNG 全分辨率才需临时改 format——那会碰用户的生产配置，一般不必。

### 4c. 备选：剪贴板法（要全分辨率又不想 patch 时）

`ipcRenderer.emit("canvas", null, "copyAsImage")`（或键盘 Cmd+Shift+C）→ 读系统剪贴板：

```bash
osascript -e 'set d to (the clipboard as «class PNGf»)' \
  -e 'set f to (open for access POSIX file "/tmp/full.png" with write permission)' \
  -e 'set eof f to 0' -e 'write d to f' -e 'close access f'
```

### 不要用的方式

- URL scheme `control=screenshot`(→screenShot) 会弹 **NSSavePanel 另存为**（实测 sheets 0→1）。
- 一键截图 `control=onescreenshot`(→oneScreenShot) 有**画布尺寸自动切换 + 多张保存**逻辑，且
  `oneScreenShotPath/Save/Position` 是用户出**正式预览图**的生产配置，**不可修改**。
- UI 自动化驱动 NSSavePanel（Cmd+Shift+G 输目录）实测不可靠，已弃。

## 5. 抓报错（解析错误 / 平台不支持函数）

工具有「锁屏日志」面板，会提示解析错误、使用了不支持的函数、表达式参数数量不符等。用 CDP 读面板
DOM + 订阅 console：

```js
await client.Runtime.enable();
client.Runtime.consoleAPICalled(e=> {/* [console.type] + args */});
client.Runtime.exceptionThrown(e=> {/* 未捕获异常 */});
// 读日志面板里含报错关键词的文本
const errs = await ev(`(()=>{
  const els=[...document.querySelectorAll("*")].filter(e=>e.children.length===0);
  return [...new Set(els.map(e=>(e.textContent||"").trim())
    .filter(t=>/不支持|错误|异常|error|函数|参数/i.test(t)))].slice(0,50).join("\\n");
})()`);
```

实测能抓到形如「字符解析错误：bogusFunc, 提示：变量前面请加#或@」「当前平台不支持strContains
函数表达式」的精确报错（含平台兼容性校验）。

## 6. 控制类动作（reload / render / power / screenrecord）

所有 URL scheme 动作最终汇聚到渲染器监听器
`ipcRenderer.on("protocol-client",(e,t)=>{ ...; n in r && _(r[n]) })`，映射表：
`{power:"screenState", onescreenshot:"oneScreenShot", render:"renderState",
screenshot:"screenShot", screenrecord:"screenRecord", reload:"reload"}`。

URL scheme 走 `open→系统→协议→主进程 webContents.send→渲染器` 一大圈；**CDP 直接 emit 同一事件更快**、
同步、可 await、不依赖协议注册/焦点：

```js
await ev(`require("electron").ipcRenderer.emit("protocol-client", null, "control=reload")`);
// control=power 实测使画布亮度 196→64→196（灭/亮屏），证明通路成立
```

**通用规律：能连 CDP 时，一切交互优先 `ipcRenderer.emit` 直触底层通道，URL scheme/键盘/弹框都不需要。**

## 7. 屏幕分辨率（读列表 + 快捷切换）

读列表与当前值（19 条，NEXT 尺寸带 `desc:'next'`）：

```js
const sizes = await ev(`${STORE}.screen.screenSizes.map(x=>x.width+"x"+x.height+(x.desc?"("+x.desc+")":""))`);
const current = await ev(`${STORE}.screen.currentScreenSize`);   // 形如 "1080x1920"
```
常见 NEXT 尺寸：`1080x2160(next)`、`1080x2340(next)`、`960x1920(next)`、`1440x3120(next)`、
`1260x2720(next真机)`、`1136x2690(next长尺寸)`。

切换（内部 `resize→app$3.setSize` 是局部作用域、无 IPC 通道；分辨率单选就在左侧「屏幕管理」面板 DOM 里，
是 `<p class="title">宽x高</p>`，点它走真正的 v-model→resize 正路）：

```js
await ev(`(()=>{
  const target="1080x2340";
  const p=[...document.querySelectorAll("p.title")].find(e=>(e.textContent||"").replace(/\\s/g,"")===target);
  if(!p) return "未找到";
  let el=p; for(let i=0;i<4&&el;i++){ el.dispatchEvent(new MouseEvent("click",{bubbles:true})); el=el.parentElement; }
  return "clicked";
})()`);
// 实测 1080x1920→1080x2340，canvas 高 1280→1560（按比例 resize）
```

> 光改 `store.screen.currentScreenSize` 不触发 resize，只改标签。必须点 DOM 项走 v-model setter。

## 8. IPC 通道速查（渲染器 `ipcRenderer.on` 监听）

可用 `ipcRenderer.emit(通道, null, 参数)` 从 CDP 直接触发：

| 通道 | 用途 |
|---|---|
| `canvas` | `"copyAsImage"` 全分辨率复制画布；`"zoomIn"/"zoomOut"/"reZoom"` 缩放 |
| `protocol-client` | `"control=<动作>"` 控制类动作（见 §6） |
| `manifest` / `argv` | 加载主题 / 处理命令行参数 |
| `getCanvasSize` | 回传当前画布尺寸（走 message-render 的 `canvasSize` 事件） |
| `view` | `"fonts"` 字体抽屉、`"zoomIn/zoomOut/reZoom"` |
| `record` / `screenRecordPath` / `screenRecordThread` | 录屏 |
| `language` / `screenshotFormat` / `miniScreen` | 语言 / 截图格式 / 极简模式 |
| `import-config` / `export-config` | 迁移助手导入导出 |
| `loading-resource` | 资源加载状态（loading/unpack/fail/activate） |

回传通道是 `message-render`（renderer→main），payload 形如 `{event, data/width/height}`。

## 9. 端到端闭环（推荐脚本化）

```
open -a 加载 manifest
  → setPlatforms("harmony") + emit reload（NEXT）
  → [可选] 点 p.title 切到 next 尺寸
  → canvas.toDataURL（看渲染）或 截获 copyAsImage（全分辨率存盘）
  → 读锁屏日志面板 + console（抓报错）
  → 批量跑 + 截图 pixel-diff 做回归
```

## 10. 注意事项 / 坑

- Playwright connectOverCDP 不可用，用 chrome-remote-interface。
- `open -a` 不能传 `--remote-debugging-port`，调试端口要直启二进制时带上。
- `setPlatforms` 必须配 reload 才生效。
- 截图默认 jpg（跟随 oneScreenShot.format），按需判 magic bytes。
- 不要改 `oneScreenShotPath/Save/Position`（用户出正式预览图用）；本文所有方法都不碰它。
- 分辨率切换依赖左侧「屏幕管理」面板已渲染（默认在）；`currentScreenSize` 不持久化，reload 后回默认。
- 平台 id `harmony`＝NEXT；窗口标注/日志告警是最直接的验证信号。
