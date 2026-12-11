#!/usr/bin/env node
// 锁屏预览工具 MCP server —— 骨架版(封装已验证能力)。stdio transport。
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { writeFileSync } from 'node:fs';
import { CDP } from './cdp.mjs';
import * as app from './app.mjs';
import * as ops from './ops.mjs';
import { registerSkills, SKILLS_EXTENSION_ID } from './skills.mjs';

const PORT = Number(process.env.LSVT_PORT || 9222);
const cdp = new CDP({ port: PORT });

const server = new McpServer(
  { name: 'lockscreen-preview', version: '0.1.0' },
  {
    instructions: [
      '锁屏预览工具（Electron + CDP）自动化 MCP server。',
      '典型闭环：launch → load_theme → set_platform(next) → [set_resolution] → screenshot / get_errors → 状态模拟(set_time/set_battery/set_weather/set_calendar/set_system_ops) → 交互回归(list_hit_regions / tap_hit_region / tap / swipe)。',
      '完整操作指南、排障文档与独立 CDP 脚本已按 SEP-2640 (io.modelcontextprotocol/skills) 与 MCP Resources 内置：优先按需读取 skill://lockscreen-preview/SKILL.md（深入排障再读 skill://lockscreen-preview/references/cdp-internals.md）。',
    ].join('\n'),
    capabilities: {
      extensions: {
        [SKILLS_EXTENSION_ID]: {},
      },
    },
  },
);
registerSkills(server);
const text = (o) => ({ content: [{ type: 'text', text: typeof o === 'string' ? o : JSON.stringify(o, null, 2) }] });
const fail = (e) => ({ content: [{ type: 'text', text: '错误: ' + e.message }], isError: true });

// ── 生命周期(OS 相关) ─────────────────────────────
server.tool('launch', '带调试端口启动预览工具(open -a 传不进 flag, 故直启二进制), 并阻塞到 CDP 就绪(轮询, 非固定延时)。已在运行且带同端口则复用。',
  { port: z.number().optional().describe('远程调试端口, 默认 9222') },
  async ({ port }) => {
    try {
      const p = port || PORT;
      const started = app.launch(p);
      const t0 = Date.now();
      let ready = false;
      while (Date.now() - t0 < 20000) {
        try { const j = await (await fetch(`http://127.0.0.1:${p}/json`)).json(); if (Array.isArray(j) && j.some(x => x.type === 'page')) { ready = true; break; } } catch { /* 未就绪 */ }
        await new Promise(r => setTimeout(r, 200));
      }
      return text({ started, cdpReady: ready, port: p, ...(ready ? {} : { hint: '超时未就绪; 若 app 原已运行但未带调试端口, 请先 quit 再 launch' }) });
    } catch (e) { return fail(e); }
  });

server.tool('load_theme', '加载主题(manifest.xml 或 hwt/hnt/theme/itz 包), 并阻塞到加载完成(assets.loaded, 轮询)。之后 get_errors/screenshot 才准。mac 走 open-file; Windows 可带平台参数。',
  { file: z.string().describe('主题文件绝对路径'), platform: z.enum(['huawei', 'next', 'oppo', 'vivo']).optional().describe('仅 Windows 生效; mac 请用 set_platform') },
  async ({ file, platform }) => {
    try {
      const r = app.loadTheme(file, platform);
      let waitedForLoad = false;
      try { await ops.waitForLoad(cdp); waitedForLoad = true; } catch { /* CDP 未就绪(app 未带调试端口?), 跳过等待 */ }
      return text({ ...r, waitedForLoad });
    } catch (e) { return fail(e); }
  });

server.tool('quit', '退出预览工具。', {}, async () => { try { app.quit(); cdp.close(); return text('已请求退出'); } catch (e) { return fail(e); } });

// ── 渲染配置 ─────────────────────────────
server.tool('status', '读取当前平台标注/平台id/分辨率/是否已加载主题。', {},
  async () => { try { return text(await ops.status(cdp)); } catch (e) { return fail(e); } });

server.tool('set_platform', '切换平台(setPlatforms + reload, 自动保留当前已加载主题, 无需重新 load)。next=harmony(鸿蒙NEXT)。',
  { platform: z.enum(['huawei', 'next', 'oppo', 'vivo']) },
  async ({ platform }) => { try { return text(await ops.setPlatform(cdp, platform)); } catch (e) { return fail(e); } });

server.tool('list_resolutions', '列出全部屏幕分辨率(NEXT 尺寸带 next 标注)与当前值。', {},
  async () => { try { return text(await ops.listResolutions(cdp)); } catch (e) { return fail(e); } });

server.tool('set_resolution', '切换分辨率(自动激活「屏幕管理」面板并在完成后还原原面板)。取值如 "1080x2340"。',
  { size: z.string().describe('宽x高, 见 list_resolutions') },
  async ({ size }) => { try { return text(await ops.setResolution(cdp, size)); } catch (e) { return fail(e); } });

server.tool('reload', '重载渲染。', {}, async () => { try { await ops.reload(cdp); return text('已重载'); } catch (e) { return fail(e); } });

server.tool('control', '控制类动作: reload/render(暂停渲染)/power(灭亮屏)/screenrecord。',
  { action: z.enum(['reload', 'render', 'power', 'screenrecord']) },
  async ({ action }) => { try { await ops.control(cdp, action); return text('已执行 ' + action); } catch (e) { return fail(e); } });

// ── 截图 / 诊断 ─────────────────────────────
server.tool('screenshot', '截取当前渲染。默认预览分辨率(720x1280, 快); full=true 取全分辨率(1080xN)。可选 save 写盘。返回图片给 agent 直接查看。',
  { full: z.boolean().optional(), save: z.string().optional().describe('可选: 落盘绝对路径') },
  async ({ full, save }) => {
    try {
      const r = full ? await ops.shotFull(cdp) : await ops.shotPreview(cdp);
      if (save) writeFileSync(save, Buffer.from(r.base64, 'base64'));
      return { content: [
        { type: 'image', data: r.base64, mimeType: r.mimeType },
        { type: 'text', text: `${r.preview ? '预览720x1280' : '全分辨率'} ${r.mimeType}${save ? ' 已存 ' + save : ''}` },
      ] };
    } catch (e) { return fail(e); }
  });

// ── 变量(直操引擎 $var, 绕过 UI) ─────────────────────────────
server.tool('get_variable', '读取主题变量当前值(直读引擎 globalThis.$var, 绕过界面)。支持带/不带 #@ 前缀。',
  { name: z.string().describe('变量名, 如 battery_level 或 #battery_level') },
  async ({ name }) => { try { return text(await ops.getVariable(cdp, name)); } catch (e) { return fail(e); } });

server.tool('set_variable', '直接设置主题变量值(写引擎 globalThis.$var, 会传导到渲染, 绕过 UI 表单)。系统变量可能被引擎更新循环覆盖, 自定义变量稳定。',
  { name: z.string(), value: z.union([z.string(), z.number()]).describe('数值或字符串; 需匹配变量类型') },
  async ({ name, value }) => { try { return text(await ops.setVariable(cdp, name, value)); } catch (e) { return fail(e); } });

server.tool('list_variables', '列出引擎全部变量(271+个)及当前值, 可按子串过滤(如 battery/weather/time)。',
  { filter: z.string().optional() },
  async ({ filter }) => { try { return text(await ops.listVariables(cdp, filter)); } catch (e) { return fail(e); } });

server.tool('inspect_panel', '探查当前或指定左侧面板的 DOM 控件：titles/labels/inputs/selects/buttons/warnings/body。includeOptions=true 会展开下拉读取选项。',
  {
    panel: z.enum(['电量控制', '时间日期', '黄历数据', '天气数据', '屏幕管理', '变量控制', '系统操作', '附加功能']).optional().describe('不传则探查当前面板'),
    includeOptions: z.boolean().optional().describe('是否展开 Element Plus select 读取 options，默认 false'),
    bodyLimit: z.number().optional().describe('正文行数限制，默认 180'),
    restore: z.boolean().optional().describe('指定 panel 后是否还原原面板，默认 true'),
  },
  async ({ panel, includeOptions, bodyLimit, restore }) => { try { return text(await ops.inspectPanel(cdp, { panel, includeOptions, bodyLimit, restore })); } catch (e) { return fail(e); } });

// ── 引擎表达式求值 / 状态模拟 ─────────────────────────────
server.tool('eval_expression', '在引擎里对表达式求值(用真实变量值 + 引擎函数 round/int/ifelse/pow/max…)。#name/@name 用当前变量值代入。数值与字符串表达式均支持(字符串加=拼接, 如 \'2\'+\'10\'→210)。',
  { expr: z.string().describe("数值如 int(#hour/2); 字符串如 'bat='+#battery_level (需 string:true)"), string: z.boolean().optional().describe('字符串表达式模式') },
  async ({ expr, string }) => { try { return text(await ops.evalExpression(cdp, expr, { string })); } catch (e) { return fail(e); } });

server.tool('set_battery', '模拟电量/充电状态(驱动「电量控制」面板)。level=0-100电量; state=充电状态; type/rate/effect 为充电子选项(会自动切到充电态)。',
  {
    level: z.number().min(0).max(100).optional(),
    state: z.enum(['normal', 'charging', 'low', 'full']).optional().describe('常态/充电/低电/充满'),
    type: z.enum(['wired', 'wireless']).optional().describe('有线/无线充电'),
    rate: z.enum(['normal', 'fast', 'super']).optional().describe('普充/快充/超级快充'),
    effect: z.enum(['on', 'off']).optional().describe('充电动效 开/关'),
  },
  async ({ level, state, type, rate, effect }) => { try { return text(await ops.setBattery(cdp, { level, state, type, rate, effect })); } catch (e) { return fail(e); } });

server.tool('set_time', '固定时间日期(驱动「时间日期」面板, 输入实时生效, 设自定义时间会钉住时钟)。给 date/hour/minute/second 设值; reset=true 复位到真实时间(解冻); preset 套用厂商预设营销时间。因时间自动刷新, 不能用 $var 直写。',
  { date: z.string().optional().describe('YYYY-MM-DD'), hour: z.number().optional(), minute: z.number().optional(), second: z.number().optional(), reset: z.boolean().optional().describe('复位到真实时间(点↺)'), preset: z.enum(['huawei', 'oppo', 'honor', 'vivo']).optional().describe('厂商预设时间') },
  async ({ date, hour, minute, second, reset, preset }) => { try { return text(await ops.setTime(cdp, { date, hour, minute, second, reset, preset })); } catch (e) { return fail(e); } });

server.tool('set_weather', '模拟天气数据(驱动「天气数据」面板)。自适应 Huawei/NEXT、OPPO、VIVO 的不同字段；下拉可给编号或文本片段。',
  {
    day: z.union([z.enum(['yesterday', 'today', 'tomorrow', '昨天', '今天', '明天', '后天', '大后天']), z.number()]).optional().describe('Huawei/NEXT: 昨今明；OPPO: 映射到 weather_index -1/0/1/2...'),
    dateIndex: z.number().optional().describe('OPPO 日期选择 weather_index，-1 昨天，0 今天，1 明天...'),
    weather: z.union([z.string(), z.number()]).optional().describe('Huawei/NEXT 天气气象；OPPO 当前天气；VIVO 天气状况'),
    dayWeather: z.union([z.string(), z.number()]).optional().describe('OPPO 白天天气'),
    nightWeather: z.union([z.string(), z.number()]).optional().describe('OPPO 夜晚天气'),
    air: z.union([z.string(), z.number()]).optional().describe('Huawei/NEXT 空气质量；OPPO 空气质量等级'),
    currentTemp: z.number().optional().describe('当前温度'),
    highTemp: z.number().optional().describe('最高温度'),
    lowTemp: z.number().optional().describe('最低温度'),
    humidity: z.number().optional().describe('Huawei/NEXT 当前湿度；OPPO 空气湿度'),
    wind: z.union([z.string(), z.number()]).optional().describe('风向，平台选项不同'),
    windPower: z.number().optional().describe('OPPO 当前风力 / VIVO 风力等级'),
    windSpeed: z.number().optional().describe('OPPO 风速 m/s'),
    visibility: z.number().optional().describe('OPPO 能见度 m'),
    uv: z.union([z.string(), z.number()]).optional().describe('OPPO 紫外线指数'),
    dressing: z.union([z.string(), z.number()]).optional().describe('Huawei/NEXT 穿衣指数'),
    sport: z.union([z.string(), z.number()]).optional().describe('Huawei/NEXT 运动指数'),
    cold: z.union([z.string(), z.number()]).optional().describe('Huawei/NEXT 感冒指数'),
    carWash: z.union([z.string(), z.number()]).optional().describe('Huawei/NEXT 洗车指数'),
  },
  async ({ day, dateIndex, weather, dayWeather, nightWeather, air, currentTemp, highTemp, lowTemp, humidity, wind, windPower, windSpeed, visibility, uv, dressing, sport, cold, carWash }) => {
    try { return text(await ops.setWeather(cdp, { day, dateIndex, weather, dayWeather, nightWeather, air, currentTemp, highTemp, lowTemp, humidity, wind, windPower, windSpeed, visibility, uv, dressing, sport, cold, carWash })); }
    catch (e) { return fail(e); }
  });

server.tool('set_calendar', '模拟黄历数据(驱动「黄历数据」面板)。支持黄历、星座、大事件三页；四个平台字段一致。',
  {
    almanac: z.object({
      caishen: z.string().optional(), xiongshen: z.string().optional(), taishen: z.string().optional(), yi: z.string().optional(), ji: z.string().optional(),
      riwuxing: z.string().optional(), zhishen: z.string().optional(), baiji: z.string().optional(), jishen: z.string().optional(), chongsha: z.string().optional(),
      xingxiu28: z.string().optional(), xishen: z.string().optional(), shen12: z.string().optional(), fushen: z.string().optional(),
    }).optional(),
    constellation: z.object({
      signName: z.string().optional(), loveStar: z.number().optional(), loveDes: z.string().optional(), moneyStar: z.number().optional(), moneyDes: z.string().optional(),
      workStar: z.number().optional(), workDes: z.string().optional(), summaryStar: z.number().optional(), summaryDes: z.string().optional(), luckyColor: z.string().optional(),
      luckyNumber: z.number().optional(), healthStar: z.number().optional(), matchSign: z.string().optional(),
    }).optional(),
    events: z.array(z.object({ year: z.number().optional(), event: z.string().optional() })).max(3).optional(),
    reset: z.boolean().optional().describe('对触达的子页点击重置；若只给 reset=true 会重置三个子页'),
  },
  async ({ almanac, constellation, events, reset }) => { try { return text(await ops.setCalendar(cdp, { almanac, constellation, events, reset })); } catch (e) { return fail(e); } });

server.tool('set_system_ops', '驱动「系统操作」面板：音乐进度、步数、未接电话/短信、位置、音量、传感器。区别于 set_system 的直写变量。',
  {
    musicProgress: z.number().min(0).max(100).optional(),
    steps: z.number().optional(),
    calls: z.number().optional(),
    sms: z.number().optional(),
    province: z.string().optional(),
    city: z.string().optional(),
    district: z.string().optional(),
    address: z.string().optional(),
    volumeType: z.union([z.string(), z.number()]).optional().describe('通话/铃声、通知、音乐/视频/游戏、闹钟'),
    volume: z.number().min(0).max(100).optional(),
    sensorType: z.union([z.string(), z.number()]).optional().describe('accelerometer/gravity/gyroscope/orientation/pressure 等，可给中文或片段'),
    sensorX: z.number().optional(),
    sensorY: z.number().optional(),
    sensorZ: z.number().optional(),
  },
  async ({ musicProgress, steps, calls, sms, province, city, district, address, volumeType, volume, sensorType, sensorX, sensorY, sensorZ }) => {
    try { return text(await ops.setSystemOps(cdp, { musicProgress, steps, calls, sms, province, city, district, address, volumeType, volume, sensorType, sensorX, sensorY, sensorZ })); }
    catch (e) { return fail(e); }
  });

server.tool('set_system', '模拟系统数据: 未读短信数/未接来电数/步数(直写 $var)。用于测试相关绑定。',
  { sms: z.number().optional(), calls: z.number().optional(), steps: z.number().optional() },
  async ({ sms, calls, steps }) => { try { return text(await ops.setSystem(cdp, { sms, calls, steps })); } catch (e) { return fail(e); } });

// ── 画面交互自动化 ─────────────────────────────
server.tool('canvas_info', '读取画布实时位置与坐标映射。触摸工具默认用主题设计坐标(如 1080x1920), 会按当前 canvas rect 动态换算, 适配预览缩放。',
  {},
  async () => { try { return text(await ops.canvasInfo(cdp)); } catch (e) { return fail(e); } });

server.tool('tap', '在锁屏画布上派发真实 mousedown/up。坐标默认是主题设计坐标；count=2 可双击；unit 可用 design/css/ratio。',
  {
    x: z.number(), y: z.number(),
    count: z.number().min(1).max(3).optional().describe('点击次数; 双击用 2'),
    interval: z.number().optional().describe('多次点击间隔 ms, 默认150'),
    down: z.number().optional().describe('按下持续 ms, 默认45'),
    unit: z.enum(['design', 'css', 'ratio']).optional().describe('design=主题坐标; css=canvas内CSS像素; ratio=0..1')
  },
  async ({ x, y, count, interval, down, unit }) => { try { return text(await ops.tap(cdp, { x, y, count, interval, down, unit })); } catch (e) { return fail(e); } });

server.tool('swipe', '在锁屏画布上派发真实 mousedown/move/up 滑动。坐标默认主题设计坐标；用于测试翻页/解锁/Slider。',
  {
    x1: z.number(), y1: z.number(), x2: z.number(), y2: z.number(),
    duration: z.number().optional().describe('滑动耗时 ms, 默认360'),
    steps: z.number().optional().describe('mousemove 步数, 默认12'),
    unit: z.enum(['design', 'css', 'ratio']).optional().describe('design=主题坐标; css=canvas内CSS像素; ratio=0..1')
  },
  async ({ x1, y1, x2, y2, duration, steps, unit }) => { try { return text(await ops.swipe(cdp, { x1, y1, x2, y2, duration, steps, unit })); } catch (e) { return fail(e); } });

server.tool('list_hit_regions', '列出预览工具运行时触摸命中区域。Button Trigger 会返回原始<Button...>属性串、实时xywh、worldVisible；xywh已包含Group坐标/变量/动画后的当前值；同时返回中心点重叠信息。',
  { action: z.enum(['down', 'up', 'click', 'double', 'long', 'move']).optional(), visibleOnly: z.boolean().optional() },
  async ({ action, visibleOnly }) => { try { return text(await ops.listHitRegions(cdp, { action, visibleOnly })); } catch (e) { return fail(e); } });

server.tool('tap_hit_region', '按 list_hit_regions 返回的区域自动点击。可用 id，或 action+index，或 text 匹配 XML 属性片段；double 区域默认双击；返回点击点重叠 warning。',
  {
    id: z.string().optional().describe('如 up:0 / double:0'),
    action: z.enum(['down', 'up', 'click', 'double', 'long', 'move']).optional(),
    index: z.number().optional(),
    text: z.string().optional().describe('匹配 XML 属性片段，如 btn_unlock'),
    count: z.number().min(1).max(3).optional(),
    edge: z.enum(['center', 'topLeft', 'bottomRight']).optional()
  },
  async ({ id, action, index, text: xmlText, count, edge }) => { try { return text(await ops.tapHitRegion(cdp, { id, action, index, text: xmlText, count, edge })); } catch (e) { return fail(e); } });

server.tool('get_logs', '读锁屏日志(一手源, 含 info/success/warning/error)。可按 level 过滤、限最新 limit 条。用于观察命令是否触发、解锁事件、动画播放等常规日志。',
  { level: z.enum(['info', 'success', 'warning', 'error']).optional(), limit: z.number().optional().describe('最新 N 条, 默认100') },
  async ({ level, limit }) => { try { return text(await ops.getLogs(cdp, { level, limit })); } catch (e) { return fail(e); } });

server.tool('get_errors', '只抓 error/warning 级日志(读一手源 store.unlock.log, 按 type 字段, 不靠关键词/颜色)。', {},
  async () => { try { const errs = await ops.getErrors(cdp); return text(errs.length ? errs : '(无报错关键词)'); } catch (e) { return fail(e); } });

const transport = new StdioServerTransport();
await server.connect(transport);
console.error('[lockscreen-preview-mcp] 已启动 (CDP 端口 ' + PORT + ')');
