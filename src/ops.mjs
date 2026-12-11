// CDP 之上的通用操作(三端一致)。全部基于已实测验证的路径。
import { STORE } from './cdp.mjs';

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

// 轮询真实条件而非固定延时: expr 求值为真即返回, 否则每 interval 重试到 timeout。
async function waitFor(cdp, expr, { timeout = 3000, interval = 60 } = {}) {
  const start = Date.now();
  do {
    try { if (await cdp.eval(expr)) return true; } catch { /* 未就绪, 继续 */ }
    if (Date.now() - start >= timeout) return false;
    await sleep(interval);
  } while (true);
}
const PLAT = { huawei: 'huawei', oppo: 'oppo', vivo: 'vivo', next: 'harmony', harmony: 'harmony' };
const MENUS = ['电量控制', '时间日期', '黄历数据', '天气数据', '屏幕管理', '变量控制', '系统操作', '附加功能'];

// 点击左侧菜单项(向上冒泡几层以命中真正的 click 目标)
function clickMenu(cdp, name) {
  return cdp.eval(`(()=>{
    const s=[...document.querySelectorAll("aside span, span")].find(e=>(e.textContent||"").trim()===${JSON.stringify(name)});
    if(!s) return "NO_MENU";
    const li=s.closest("li");
    if(li){ li.click(); return "OK"; }
    let el=s; for(let i=0;i<4&&el;i++){ el.dispatchEvent(new MouseEvent("click",{bubbles:true,cancelable:true,view:window})); el=el.parentElement; }
    return "OK";
  })()`);
}

// 当前左侧面板名(用 startsWith 兼容 "时间日期管理"/"黄历数据管理" 等带后缀标题)
const currentPanel = (c) => c.eval(`(()=>{const ts=[...document.querySelectorAll("p.title")].map(e=>(e.textContent||"").trim());const m=${JSON.stringify(MENUS)};for(const t of ts){const hit=m.find(x=>t===x||t.startsWith(x));if(hit)return hit;}return null;})()`);

// 激活指定面板执行 fn, 完成后还原原面板(即使 fn 抛错)。
async function withPanel(cdp, panelName, fn) {
  const prev = await currentPanel(cdp);
  if ((await clickMenu(cdp, panelName)) !== 'OK') throw new Error(`未找到「${panelName}」菜单项`);
  try { return await fn(); }
  finally { if (prev && prev !== panelName) await clickMenu(cdp, prev); }
}

// Element Plus 输入驱动片段: 原生 value setter + input/change 触发 Vue v-model; enter 用于 date-picker 提交。
const EL_SETNATIVE = `const setNative=(inp,v,enter)=>{if(!inp)return false;const set=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set;set.call(inp,String(v));inp.dispatchEvent(new Event("input",{bubbles:true}));inp.dispatchEvent(new Event("change",{bubbles:true}));if(enter)inp.dispatchEvent(new KeyboardEvent("keydown",{key:"Enter",keyCode:13,bubbles:true}));return true;};`;

export async function status(cdp) {
  return cdp.eval(`(()=>{
    const s=${STORE};
    const label=(document.body.innerText.match(/锁屏预览工具 - (\\S+)/)||[])[1]||null;
    return { platformLabel: label, platformCurrent: s.platforms.current,
      resolution: s.screen.currentScreenSize, loaded: /manifest\\.xml/i.test(document.body.innerText) };
  })()`);
}

// 切平台: setPlatforms 持久化 + reload 生效。reload 会保留当前已加载的主题(无需重新 load)。
export async function setPlatform(cdp, key) {
  const pid = PLAT[(key || '').toLowerCase()];
  if (!pid) throw new Error('平台取值: huawei | next | oppo | vivo');
  await cdp.eval(`${STORE}.setPlatforms(${JSON.stringify(pid)})`);
  await reload(cdp); // 阻塞到重解析完成(平台生效 + 日志重填), 之后读日志/截图才准
  return { platform: key, id: pid };
}

// 阻塞到主题(重)加载完成: 实测 assets.loaded 会 true→false→true, 期间日志被清空再重填,
// 该窗口内(reload ~300ms / load_theme ~600ms)读日志会得到 0(假象)、截图可能是旧帧/空帧。
// 先等进入加载态(false), 再等加载完成(true)。若压根没进入加载(false 未出现)则 1.5s 后照常等 true。
export async function waitForLoad(cdp, { timeout = 8000 } = {}) {
  await waitFor(cdp, `${STORE}.assets && ${STORE}.assets.loaded===false`, { timeout: 1500 });
  return waitFor(cdp, `${STORE}.assets && ${STORE}.assets.loaded===true`, { timeout });
}

export async function reload(cdp) {
  await cdp.eval(`require("electron").ipcRenderer.emit("protocol-client",null,"control=reload")`);
  await waitForLoad(cdp);
}

// 控制类动作: reload/render/power/screenrecord (走同一 protocol-client 通道)
export async function control(cdp, action) {
  const ok = ['reload', 'render', 'power', 'screenrecord'];
  if (!ok.includes(action)) throw new Error('action 取值: ' + ok.join(' | '));
  await cdp.eval(`require("electron").ipcRenderer.emit("protocol-client",null,"control=${action}")`);
}

export async function listResolutions(cdp) {
  return cdp.eval(`(()=>{
    const s=${STORE}.screen;
    return { current: s.currentScreenSize, list: (s.screenSizes||[]).map(x=>x.width+"x"+x.height+(x.desc?("("+x.desc+")"):"")) };
  })()`);
}

// 切分辨率(健壮): 激活「屏幕管理」→ 点目标 → 还原面板(withPanel)
export async function setResolution(cdp, size) {
  const target = String(size).replace(/\s/g, '');
  return withPanel(cdp, '屏幕管理', async () => {
    await waitFor(cdp, `[...document.querySelectorAll("p.title")].some(e=>/^\\d+x\\d+/.test((e.textContent||"").trim()))`);
    const r = await cdp.eval(`(()=>{
      const p=[...document.querySelectorAll("p.title")].find(e=>(e.textContent||"").replace(/\\s/g,"")===${JSON.stringify(target)});
      if(!p) return "NOT_FOUND"; let el=p; for(let i=0;i<4&&el;i++){ el.dispatchEvent(new MouseEvent("click",{bubbles:true,cancelable:true,view:window})); el=el.parentElement; } return "OK";
    })()`);
    if (r === 'NOT_FOUND') throw new Error(`分辨率 ${target} 不在列表`);
    await waitFor(cdp, `${STORE}.screen.currentScreenSize===${JSON.stringify(target)}`, { timeout: 2000 });
    return { resolution: await cdp.eval(`${STORE}.screen.currentScreenSize`) };
  });
}

// 设置时间日期(驱动「时间日期」面板)。面板**无确定按钮, 输入实时生效**; 设自定义时间会钉住时钟。
// date="YYYY-MM-DD"、hour/minute/second: 设值(实时); reset=true 点 ↺(icon-restore) 复位到真实时间(解冻);
// preset=huawei|oppo|honor|vivo 套用该厂商预设营销时间。按钮搜索限定在面板容器内, 避免误点别处。
export async function setTime(cdp, { date, hour, minute, second, reset, preset } = {}) {
  const PRESET = { huawei: '华为', oppo: 'OPPO', honor: '荣耀', vivo: 'VIVO' };
  // 定位「时间日期管理」面板容器(含>=3 个 input)
  const PANEL = `const title=[...document.querySelectorAll("p,div,span")].find(e=>(e.textContent||"").trim()==="时间日期管理"); let panel=title; for(let k=0;k<6&&panel;k++){ if(panel.querySelectorAll&&panel.querySelectorAll("input").length>=3) break; panel=panel.parentElement; }`;
  const HMS = `(()=>{const g=globalThis.$var;return [g.year,g.month,g.date,g.hour,g.minute,g.second].join(",");})()`;
  return withPanel(cdp, '时间日期', async () => {
    await waitFor(cdp, `[...document.querySelectorAll("input")].some(i=>i.placeholder==="时")`);
    if (reset || preset) {
      const before = await cdp.eval(HMS); // 点击后等时间真的变了再回读(避免返回 stale)
      if (reset) {
        const ok = await cdp.eval(`(()=>{ ${PANEL} if(!panel)return false; const i=panel.querySelector(".icon-restore"); const b=i&&(i.closest("button")||i); if(b){b.click();return true;} return false; })()`);
        if (!ok) throw new Error('未找到重置(↺)按钮');
      } else {
        const label = PRESET[preset]; if (!label) throw new Error('preset: huawei|oppo|honor|vivo');
        const ok = await cdp.eval(`(()=>{ ${PANEL} if(!panel)return false; const b=[...panel.querySelectorAll("button,.el-button")].find(x=>(x.textContent||"").replace(/\\s/g,"")===${JSON.stringify(label)}); if(b){b.click();return true;} return false; })()`);
        if (!ok) throw new Error('未找到预设按钮 ' + label);
      }
      await waitFor(cdp, `${HMS}!==${JSON.stringify(before)}`, { timeout: 2000 });
    } else {
      const fills = [];
      if (date !== undefined) fills.push(`setNative(byPh("请选择日期"), ${JSON.stringify(String(date))}, true);`);
      if (hour !== undefined) fills.push(`setNative(byPh("时"), ${Number(hour)});`);
      if (minute !== undefined) fills.push(`setNative(byPh("分"), ${Number(minute)});`);
      if (second !== undefined) fills.push(`setNative(byPh("秒"), ${Number(second)});`);
      if (!fills.length) throw new Error('给 date/hour/minute/second 之一, 或 reset=true / preset');
      await cdp.eval(`(()=>{ ${EL_SETNATIVE}
        const byPh=(ph)=>[...document.querySelectorAll("input")].find(i=>i.placeholder===ph);
        ${fills.join('')} return 1; })()`); // 实时生效, 无需确定
      const conds = [];
      if (hour !== undefined) conds.push(`g.hour===${Number(hour)}`);
      if (minute !== undefined) conds.push(`g.minute===${Number(minute)}`);
      if (second !== undefined) conds.push(`g.second===${Number(second)}`);
      if (date !== undefined) conds.push(`g.date===${Number(String(date).split('-')[2])}`);
      if (conds.length) await waitFor(cdp, `(()=>{const g=globalThis.$var;return ${conds.join('&&')};})()`, { timeout: 2000 });
    }
    return cdp.eval(`(()=>{const g=globalThis.$var;return {year:g.year,month:g.month+1,date:g.date,hour:g.hour,minute:g.minute,second:g.second,day_of_week:g.day_of_week};})()`);
  });
}

// 预览截图(720x1280 preview): 先等一帧(rAF)确保捕获最新状态(避免刚 set_variable 就截到旧帧),
// 再 canvas.toDataURL。等的是真实渲染帧, 非固定延时。
export async function shotPreview(cdp) {
  const b64 = await cdp.eval(`(async()=>{
    const cv=document.querySelector("canvas"); if(!cv) return null;
    await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))); // 等 2 帧, 保证状态已上屏
    return cv.toDataURL("image/png").split(",")[1];
  })()`, { awaitPromise: true });
  if (!b64) throw new Error('未找到 canvas(主题是否已加载?)');
  return { base64: b64, mimeType: 'image/png', preview: true };
}

// 全分辨率截图(1080xN): 渲染器内截获 copyAsImage 数据, 回传 base64(格式跟随 oneScreenShot.format, 默认jpg)
export async function shotFull(cdp) {
  const b64 = await cdp.eval(`(async()=>{
    const {ipcRenderer}=require("electron");
    return await new Promise(resolve=>{
      const orig=ipcRenderer.send.bind(ipcRenderer); let done=false;
      ipcRenderer.send=(ch,payload)=>{
        if(!done && ch==="message-render" && payload && payload.event==="copyAsImage"){ done=true; ipcRenderer.send=orig; resolve(payload.data); }
        return orig(ch,payload);
      };
      ipcRenderer.emit("canvas", null, "copyAsImage");
      setTimeout(()=>{ if(!done){ipcRenderer.send=orig; resolve(null);} }, 6000);
    });
  })()`, { awaitPromise: true });
  if (!b64) throw new Error('全分辨率截图超时(未捕获 copyAsImage)');
  // 按 magic bytes 判真实格式
  const head = Buffer.from(b64.slice(0, 16), 'base64');
  const mimeType = (head[0] === 0x89 && head[1] === 0x50) ? 'image/png' : 'image/jpeg';
  return { base64: b64, mimeType, preview: false };
}

// ── 变量直读写(绕过 UI 表单, 直接操作引擎的 globalThis.$var) ──
// $var 是渲染引擎的全局变量 Proxy(271+ 个: time/battery_level/screen_*/自定义变量…),
// 写入会传导到渲染。系统变量(如 time/hour)会被引擎更新循环覆盖; 自定义变量稳定。
const varKey = (name) => String(name).replace(/^[#@]/, ''); // 兼容带 #/@ 前缀

export async function getVariable(cdp, name) {
  const k = varKey(name);
  const v = await cdp.eval(`(()=>{ const g=globalThis.$var; if(!g) return {__err:"引擎未就绪(主题是否已加载?)"}; return {name:${JSON.stringify(k)}, value:g[${JSON.stringify(k)}]}; })()`);
  if (v && v.__err) throw new Error(v.__err);
  return v;
}

export async function setVariable(cdp, name, value) {
  const k = varKey(name);
  const v = await cdp.eval(`(()=>{ const g=globalThis.$var; if(!g) return {__err:"引擎未就绪(主题是否已加载?)"}; g[${JSON.stringify(k)}]=${JSON.stringify(value)}; return {name:${JSON.stringify(k)}, value:g[${JSON.stringify(k)}]}; })()`);
  if (v && v.__err) throw new Error(v.__err);
  return v;
}

export async function listVariables(cdp, filter) {
  const f = filter ? `.filter(k=>k.toLowerCase().includes(${JSON.stringify(String(filter).toLowerCase())}))` : '';
  return cdp.eval(`(()=>{ const g=globalThis.$var; if(!g) return []; return Object.keys(g)${f}.slice(0,300).map(k=>({name:k, value:g[k]})); })()`);
}

// ── 引擎内表达式求值(用真实变量值 + 引擎函数 round/int/ifelse/pow…) ──
// 原理: 引擎把变量声明为类私有字段, 独立调 parseNumberExpression 认不得 #var,
// 故先用 $var 实际值替换 #name/@name(数值内联、字符串加引号), 再交给引擎求值器。
// 数值用 parseNumberExpression(sub); 字符串用 parseStringExpression(sub, 变量正则, 原表达式)。
// 证据(源码): parseStringExpression(e,t,i) 内部执行 t=new RegExp(`[…]?${t.source}`,"g"), 第二参数
// 必须是正则; 引擎自身传的正是 /[\@\#]\w+(\.\w+)*(\[\w*\])*/g (匹配 #/@ 变量), 第三参数是原表达式。
// 我方已预先代入变量, 该正则匹配不到剩余 token(干净), 但用引擎真正则可避免 true 的坏正则副作用。
// 变量代入: 数值内联; 字符串模式下字符串量用单引号包裹(引擎字符串加=拼接, 如 '2'+'10'→'210')。
export async function evalExpression(cdp, expr, { string = false } = {}) {
  const VARRE = String.raw`/[\@\#]\w+(\.\w+)*(\[\w*\])*/g`;
  const call = string ? `g.$b.parseStringExpression(sub, ${VARRE}, ${JSON.stringify(expr)})` : `g.$b.parseNumberExpression(sub)`;
  const strQuote = string
    ? `"'"+String(val).replace(/'/g,"")+"'"`   // 字符串模式: 单引号包裹(去内部单引号避免破坏)
    : `JSON.stringify(String(val))`;
  const code = `(()=>{
    const g=globalThis, v=g.$var;
    if(!g.$b || !v) return {__err:"引擎未就绪(主题是否已加载?)"};
    const sub=${JSON.stringify(expr)}.replace(/[#@]([A-Za-z_][A-Za-z0-9_.]*)/g,(m,name)=>{
      const val=v[name];
      if(val===undefined||val===null) return ${string ? `"''"` : '"0"'};
      return (typeof val==="number") ? String(val) : ${strQuote};
    });
    try{ const r=${call}; return {expr:${JSON.stringify(expr)}, substituted:sub, value:r, type:typeof r}; }
    catch(e){ return {expr:${JSON.stringify(expr)}, substituted:sub, __err:String(e)}; }
  })()`;
  const r = await cdp.eval(code);
  if (r && r.__err) throw new Error(r.__err + (r.substituted ? ` (代入后: ${r.substituted})` : ''));
  return r;
}

// 通用面板探查：返回当前/指定左侧面板的标题、labels、inputs、selects、buttons、warnings、正文。
// includeOptions=true 时会逐个展开 Element Plus select，通过 input[aria-controls] 精确读取该下拉框选项。
export async function inspectPanel(cdp, { panel, includeOptions = false, bodyLimit = 180, restore = true } = {}) {
  const run = async () => {
    const r = await cdp.eval(`(async()=>{
      const sleep=ms=>new Promise(r=>setTimeout(r,ms));
      const includeOptions=${JSON.stringify(!!includeOptions)};
      const bodyLimit=${Number(bodyLimit || 180)};
      const titleTexts=[...document.querySelectorAll('p.title')].map(e=>(e.textContent||'').trim()).filter(Boolean);
      const root=document.querySelector('.component-show') || document.body;
      const clean=s=>String(s||'').replace(/\\s+/g,' ').trim();
      const warnings=[...root.querySelectorAll('.el-alert__title')].map(e=>clean(e.textContent)).filter(Boolean);
      const labels=[...root.querySelectorAll('.el-form-item__label,label,.radio-box-main')].map((e,idx)=>({idx,text:clean(e.textContent), for:e.getAttribute('for'), class:String(e.className||''), tag:e.tagName})).filter(x=>x.text);
      const inputs=[...root.querySelectorAll('input,textarea')].map((i,idx)=>({
        idx, tag:i.tagName, type:i.type||null, placeholder:i.placeholder||'', value:i.value, checked:!!i.checked, readonly:!!i.readOnly, disabled:!!i.disabled,
        class:String(i.className||''), id:i.id||'', ariaControls:i.getAttribute('aria-controls')||null,
        label:(i.closest('.el-form-item')?.querySelector('.el-form-item__label')?.textContent||'').replace(/\\s+/g,' ').trim()
      }));
      const buttons=[...root.querySelectorAll('button,.el-button,.label,.radio-box-main .label')].map((b,idx)=>({
        idx, tag:b.tagName, text:clean(b.textContent), class:String(b.className||''), title:b.getAttribute('title'), disabled:!!b.disabled,
      })).filter(x=>x.text||x.title||/button|label/i.test(x.class));
      const selects=[];
      const selectEls=[...root.querySelectorAll('.el-select')];
      for(let idx=0; idx<selectEls.length; idx++){
        const sel=selectEls[idx];
        const input=sel.querySelector('input[aria-controls]');
        const item=sel.closest('.el-form-item');
        const obj={idx, text:clean(sel.textContent), label:clean(item?.querySelector('.el-form-item__label')?.textContent), class:String(sel.className||''), ariaControls:input?.getAttribute('aria-controls')||null};
        if(includeOptions && input){
          const wrapper=sel.querySelector('.el-select__wrapper')||sel;
          document.body.click(); await sleep(40);
          wrapper.click(); await sleep(140);
          const list=document.getElementById(input.getAttribute('aria-controls'));
          obj.options=[...(list?.querySelectorAll('.el-select-dropdown__item')||[])].map((o,i)=>({idx:i,text:clean(o.textContent), class:String(o.className||'')})).filter(x=>x.text);
        }
        selects.push(obj);
      }
      document.body.click();
      const body=(root.innerText||'').split('\\n').map(s=>s.trim()).filter(Boolean).slice(0,bodyLimit);
      return {titles:titleTexts, warnings, labels, inputs, selects, buttons, body};
    })()`, { awaitPromise: true });
    return r;
  };
  if (panel) {
    if (restore) return withPanel(cdp, panel, run);
    if ((await clickMenu(cdp, panel)) !== 'OK') throw new Error(`未找到「${panel}」菜单项`);
  }
  return run();
}

// ── 状态模拟 ──
// 电量控制(驱动「电量控制」面板)。选项是 .radio-box-main 里的 div.label(选中态 label-checked)。
// state: normal/charging/low/full(充电状态); level: 0-100(电量, 驱动面板滑条而非直写 $var);
// type/rate/effect: 充电子选项, 仅充电态显示, 给了会先切到充电态。
// 面板自身存在耦合: 点“低电”会自动 level=10、点“充满”会自动 level=100；
// 若随后拖动电量滑条离开 10/100，则状态会自动回到“常态”。因此显式 level 必须走滑条，
// 不能直写 $var，否则会绕过这套真实联动。
export async function setBattery(cdp, { level, state, type, rate, effect } = {}) {
  const MAP = {
    state: { normal: '常态', charging: '充电', low: '低电', full: '充满' },
    type: { wired: '有线充电', wireless: '无线充电' },
    rate: { normal: '普充', fast: '快充', super: '超级快充' },
    effect: { on: '开启', off: '关闭' },
  };
  // 点击 .radio-box-main 里文本(去空格)匹配的选项 div.label
  const clickLabel = (label) => cdp.eval(`(()=>{const el=[...document.querySelectorAll(".radio-box-main div.label, .radio-box-main .label")].find(e=>(e.textContent||"").replace(/\\s/g,"")===${JSON.stringify(label)});if(el){let x=el;for(let i=0;i<3&&x;i++){x.dispatchEvent(new MouseEvent("click",{bubbles:true,cancelable:true,view:window}));x=x.parentElement;}return true;}return false;})()`);
  const setLevelBySlider = (value) => cdp.eval(`(()=>{const inp=[...document.querySelectorAll('input[type="range"]')][0]; if(!inp)return false; const set=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set; set.call(inp,String(${Number(value)})); inp.dispatchEvent(new Event("input",{bubbles:true})); inp.dispatchEvent(new Event("change",{bubbles:true})); return true;})()`);
  return withPanel(cdp, '电量控制', async () => {
    await waitFor(cdp, `[...document.querySelectorAll(".radio-box-main .label")].some(e=>(e.textContent||"").replace(/\\s/g,"")==="常态")`);
    const applied = {};
    // 先设状态与子选项(状态预设如"低电"/"充满"会重置电量), 再设显式 level。
    // 显式 level 走滑条，因此会触发“离开低电/充满自动回常态”的真实 UI 耦合。
    if (state !== undefined) { const l = MAP.state[state]; if (!l) throw new Error('state: normal|charging|low|full'); if (!(await clickLabel(l))) throw new Error('未找到充电状态 ' + l); applied.state = state; }
    if (type !== undefined || rate !== undefined || effect !== undefined) {
      if (state !== 'charging') await clickLabel('充电'); // 子选项需充电态显示
      await waitFor(cdp, `[...document.querySelectorAll(".radio-box-main .label")].some(e=>(e.textContent||"").replace(/\\s/g,"")==="有线充电")`);
      for (const k of ['type', 'rate', 'effect']) {
        const v = { type, rate, effect }[k];
        if (v !== undefined) { const l = MAP[k][v]; if (!l) throw new Error(`${k} 取值错误`); if (!(await clickLabel(l))) throw new Error('未找到 ' + l); applied[k] = v; }
      }
    }
    if (level !== undefined) {
      const n = Math.max(0, Math.min(100, Number(level)));
      if (!(await setLevelBySlider(n))) throw new Error('未找到电量信息滑条');
      await waitFor(cdp, `globalThis.$var && globalThis.$var.battery_level===${n}`, { timeout: 2000 });
      applied.level = n;
    }
    if (!Object.keys(applied).length) throw new Error('至少给 level/state/type/rate/effect 之一');
    const cur = await cdp.eval(`(()=>{const g=globalThis.$var;return {battery_level:g.battery_level, battery_state:g.battery_state, checked:[...document.querySelectorAll(".radio-box-main .label.label-checked")].map(e=>e.textContent.trim())};})()`);
    return { applied, ...cur };
  });
}

// ── 画面交互自动化 ─────────────────────────────────────
// 坐标默认使用主题设计坐标(如 1080x1920)。每次事件前动态读取 canvas.getBoundingClientRect()
// 与 $var.screen_width/height 计算映射，因此预览画布被工具栏缩放后仍然正确。
export async function canvasInfo(cdp) {
  return cdp.eval(`(()=>{
    const cv=document.querySelector("canvas"); if(!cv) return {__err:"未找到 canvas"};
    const r=cv.getBoundingClientRect(); const v=globalThis.$var||{};
    const sw=Number(v.screen_width)||cv.width, sh=Number(v.screen_height)||cv.height;
    return { canvas:{width:cv.width,height:cv.height}, rect:{left:r.left,top:r.top,width:r.width,height:r.height}, screen:{width:sw,height:sh}, scale:{x:sw/r.width,y:sh/r.height} };
  })()`).then(r => { if (r && r.__err) throw new Error(r.__err); return r; });
}

async function dispatchTouch(cdp, script, { awaitPromise = true } = {}) {
  const r = await cdp.eval(`(async()=>{${script}})()`, { awaitPromise });
  if (r && r.__err) throw new Error(r.__err);
  return r;
}

export async function tap(cdp, { x, y, count = 1, interval = 150, down = 45, unit = 'design' } = {}) {
  if (x === undefined || y === undefined) throw new Error('tap 需要 x/y');
  count = Math.max(1, Math.min(3, Number(count || 1)));
  return dispatchTouch(cdp, `
    const sleep=ms=>new Promise(r=>setTimeout(r,ms));
    const cv=document.querySelector("canvas"); if(!cv)return {__err:"未找到 canvas"};
    const v=globalThis.$var||{};
    const toClient=(x,y)=>{const r=cv.getBoundingClientRect();const sw=Number(v.screen_width)||cv.width, sh=Number(v.screen_height)||cv.height;let ox,oy;
      if(${JSON.stringify(unit)}==="css"){ox=x;oy=y;} else if(${JSON.stringify(unit)}==="ratio"){ox=x*r.width;oy=y*r.height;} else {ox=x/sw*r.width;oy=y/sh*r.height;}
      return {cx:r.left+ox, cy:r.top+oy, ox, oy, sw, sh, rect:{left:r.left,top:r.top,width:r.width,height:r.height}};
    };
    const fire=(type,p,buttons)=>cv.dispatchEvent(new MouseEvent(type,{bubbles:true,cancelable:true,view:window,clientX:p.cx,clientY:p.cy,screenX:p.cx,screenY:p.cy,button:0,buttons}));
    const p=toClient(Number(${Number(x)}),Number(${Number(y)}));
    for(let i=0;i<${count};i++){fire("mousedown",p,1); await sleep(${Number(down)}); fire("mouseup",p,0); if(i<${count}-1) await sleep(${Number(interval)});}
    // 这里不用 rAF：触摸事件可能触发引擎翻页/解锁等状态切换，后台/降帧时 rAF 不一定及时返回；
    // 手势本身就需要真实时间间隔，短暂 setTimeout 只用于让事件处理链收尾。
    await sleep(60);
    return {action:"tap", count:${count}, input:{x:Number(${Number(x)}),y:Number(${Number(y)}),unit:${JSON.stringify(unit)}}, mapped:p, vars:{touch_x:v.touch_x,touch_y:v.touch_y,touch_begin_x:v.touch_begin_x,touch_begin_y:v.touch_begin_y}};
  `);
}

export async function swipe(cdp, { x1, y1, x2, y2, duration = 360, steps = 12, unit = 'design' } = {}) {
  for (const k of ['x1', 'y1', 'x2', 'y2']) if ({ x1, y1, x2, y2 }[k] === undefined) throw new Error('swipe 需要 x1/y1/x2/y2');
  steps = Math.max(2, Math.min(60, Number(steps || 12)));
  return dispatchTouch(cdp, `
    const sleep=ms=>new Promise(r=>setTimeout(r,ms));
    const cv=document.querySelector("canvas"); if(!cv)return {__err:"未找到 canvas"};
    const v=globalThis.$var||{};
    const toClient=(x,y)=>{const r=cv.getBoundingClientRect();const sw=Number(v.screen_width)||cv.width, sh=Number(v.screen_height)||cv.height;let ox,oy;
      if(${JSON.stringify(unit)}==="css"){ox=x;oy=y;} else if(${JSON.stringify(unit)}==="ratio"){ox=x*r.width;oy=y*r.height;} else {ox=x/sw*r.width;oy=y/sh*r.height;}
      return {cx:r.left+ox, cy:r.top+oy, ox, oy, sw, sh, rect:{left:r.left,top:r.top,width:r.width,height:r.height}};
    };
    const fire=(type,p,buttons)=>cv.dispatchEvent(new MouseEvent(type,{bubbles:true,cancelable:true,view:window,clientX:p.cx,clientY:p.cy,screenX:p.cx,screenY:p.cy,button:0,buttons}));
    const p0=toClient(Number(${Number(x1)}),Number(${Number(y1)})), p1=toClient(Number(${Number(x2)}),Number(${Number(y2)}));
    fire("mousedown",p0,1);
    for(let i=1;i<=${steps};i++){const t=i/${steps}; const p=toClient(Number(${Number(x1)})+(Number(${Number(x2)})-Number(${Number(x1)}))*t, Number(${Number(y1)})+(Number(${Number(y2)})-Number(${Number(y1)}))*t); fire("mousemove",p,1); await sleep(${Number(duration)}/${steps});}
    fire("mouseup",p1,0);
    // 同 tap：手势需要真实时间，短暂等待让 mouseup 后的命令/日志提交完成。
    await sleep(80);
    return {action:"swipe", input:{x1:Number(${Number(x1)}),y1:Number(${Number(y1)}),x2:Number(${Number(x2)}),y2:Number(${Number(y2)}),unit:${JSON.stringify(unit)}}, mapped:{start:p0,end:p1}, vars:{touch_x:v.touch_x,touch_y:v.touch_y,touch_begin_x:v.touch_begin_x,touch_begin_y:v.touch_begin_y,touch_dist_x:v.touch_x-v.touch_begin_x,touch_dist_y:v.touch_y-v.touch_begin_y}};
  `);
}

// 列出预览工具运行时已经注册的触摸命中区域。这里直接读 $b.pointer*List：
// - Trigger$1 条目带 rectangle.parentAttrs，即原始 <Button ...> 属性字符串；
// - x/y/w/h 是 rectangle.getWorldPosition()+当前 width/height，已包含 Group/动画/变量求值后的实时结果；
// - visible 是 rectangle.worldVisible，已包含父 Group 可见性、visibility/active/category 等判断。
export async function listHitRegions(cdp, { action, visibleOnly = false } = {}) {
  const allow = ['down', 'up', 'click', 'double', 'long', 'move'];
  if (action && !allow.includes(action)) throw new Error('action: ' + allow.join(' | '));
  const r = await cdp.eval(`(()=>{
    const lists={down:$b.pointerDownList, up:$b.pointerUpList, click:$b.pointerClickList, double:$b.pointerDoubleList, long:$b.pointerLongList, move:$b.pointerMoveList};
    const actions=${JSON.stringify(action ? [action] : allow)};
    const all=[];
    for(const a of actions){
      const arr=lists[a]||[];
      arr.forEach((o,i)=>{
        const isTrigger=o.constructor&&o.constructor.name==="Trigger$1";
        const parent=o.rectangle&&o.rectangle.parentAttrs;
        const item={id:a+":"+i, action:a, index:i, kind:isTrigger?"ButtonTrigger":"TouchRegion",
          xml: parent || null, visible: ("visible" in o) ? !!o.visible : null,
          hasTrigger: ("hasTrigger" in o) ? !!o.hasTrigger : null,
          x:Number(o.x)||0, y:Number(o.y)||0, w:Number(o.w)||0, h:Number(o.h)||0};
        item.cx=item.x+item.w/2; item.cy=item.y+item.h/2;
        all.push(item);
      });
    }
    const pointIn=(p,r)=>r.x<=p.x&&p.x<=r.x+r.w&&r.y<=p.y&&p.y<=r.y+r.h;
    for(const it of all){
      const at=all.filter(o=>o!==it && pointIn({x:it.cx,y:it.cy},o));
      it.overlapsAtCenter=at.map(o=>o.id);
      it.visibleOverlapsAtCenter=at.filter(o=>o.visible!==false).map(o=>o.id);
      it.hasVisibleOverlapAtCenter=it.visibleOverlapsAtCenter.length>0;
    }
    return all;
  })()`);
  return r.filter(x => !visibleOnly || x.visible !== false);
}

export async function tapHitRegion(cdp, { id, action, index, text, count, edge = 'center' } = {}) {
  const regions = await listHitRegions(cdp, { action, visibleOnly: true });
  let hit;
  if (id) hit = regions.find(r => r.id === id);
  else if (index !== undefined && action) hit = regions.find(r => r.action === action && r.index === Number(index));
  else if (text) hit = regions.find(r => (r.xml || '').includes(String(text)));
  else throw new Error('给 id，或 action+index，或 text(XML 片段)');
  if (!hit) throw new Error('未找到可见命中区域');
  let x = hit.cx, y = hit.cy;
  // 可选避开边界 1px，避免落在相邻区域边缘；默认中心。
  if (edge === 'topLeft') { x = hit.x + Math.min(8, hit.w / 2); y = hit.y + Math.min(8, hit.h / 2); }
  if (edge === 'bottomRight') { x = hit.x + hit.w - Math.min(8, hit.w / 2); y = hit.y + hit.h - Math.min(8, hit.h / 2); }
  const overlapsAtTapPoint = regions
    .filter(r => r.id !== hit.id && r.visible !== false && r.x <= x && x <= r.x + r.w && r.y <= y && y <= r.y + r.h)
    .map(r => r.id);
  const tapCount = count || (hit.action === 'double' ? 2 : 1);
  const result = await tap(cdp, { x, y, count: tapCount, unit: 'design' });
  return {
    region: hit,
    tapPoint: { x, y, edge },
    overlapsAtTapPoint,
    warning: overlapsAtTapPoint.length ? '点击点同时落入其它可见命中区；预览工具会按事件列表触发所有命中的回调，必要时换 edge 或直接 tap 指定坐标。' : undefined,
    tap: result
  };
}

// 天气数据(驱动「天气数据」面板)。按当前面板字段自适应 Huawei/NEXT、OPPO、VIVO：
// - Huawei/NEXT: 天气气象/空气质量/温度/湿度/风向/穿衣/运动/感冒/洗车指数
// - OPPO: 日期选择/当前天气/白天天气/夜晚天气/温度/空气质量等级/空气湿度/风向/风力/风速/能见度/紫外线
// - VIVO: 天气状况/温度/风力等级/风向
// 下拉项可给完整文本、编号(如 46)或唯一文本片段；通过 form-item 内 input[aria-controls] 精确定位下拉列表。
export async function setWeather(cdp, {
  day,
  dateIndex,
  weather,
  dayWeather,
  nightWeather,
  air,
  currentTemp,
  highTemp,
  lowTemp,
  humidity,
  wind,
  windPower,
  windSpeed,
  visibility,
  uv,
  dressing,
  sport,
  cold,
  carWash,
} = {}) {
  const payload = { day, dateIndex, weather, dayWeather, nightWeather, air, currentTemp, highTemp, lowTemp, humidity, wind, windPower, windSpeed, visibility, uv, dressing, sport, cold, carWash };
  const hasAny = Object.values(payload).some(v => v !== undefined);
  if (!hasAny) throw new Error('至少给一个天气字段');
  return withPanel(cdp, '天气数据', async () => {
    // 平台切换后若已停留在「天气数据」面板，Vue 组件可能不重新挂载，字段会残留旧平台；
    // 强制切到另一个面板再切回天气，确保读取到当前平台的真实字段。
    await clickMenu(cdp, '时间日期');
    await clickMenu(cdp, '天气数据');
    await waitFor(cdp, `[...document.querySelectorAll("p.title")].some(e=>(e.textContent||"").trim().startsWith("天气数据"))`);
    const r = await cdp.eval(`(async()=>{
      const sleep=ms=>new Promise(r=>setTimeout(r,ms));
      const payload=${JSON.stringify(payload)};
      const applied={};
      const norm=s=>String(s||'').replace(/[：:\\s]/g,'');
      const panel=(()=>{ const title=[...document.querySelectorAll('p,div,span')].find(e=>(e.textContent||'').trim()==='天气数据管理'); let p=title; for(let k=0;k<8&&p;k++){ if(p.querySelectorAll&&p.querySelectorAll('.el-form-item').length>=5) break; p=p.parentElement; } return p || document.querySelector('.component-show'); })();
      if(!panel) return {__err:'未找到天气数据面板'};
      const labels=[...panel.querySelectorAll('.el-form-item__label')].map(e=>(e.textContent||'').trim());
      const hasLabel=(label)=>labels.some(x=>norm(x)===norm(label));
      const mode=hasLabel('天气气象') ? 'huawei_next' : (hasLabel('当前天气') ? 'oppo' : (hasLabel('天气状况') ? 'vivo' : 'unknown'));
      if(mode==='unknown') return {__err:'无法识别天气面板字段', labels};
      const itemByLabel=(label)=>[...panel.querySelectorAll('.el-form-item')].find(x=>norm(x.querySelector('.el-form-item__label')?.textContent)===norm(label));
      const getSelectText=(label)=>{ const sel=itemByLabel(label)?.querySelector('.el-select'); return (sel?.textContent||'').replace(/\\s+/g,' ').trim(); };
      const getInputValue=(ph)=>[...panel.querySelectorAll('input')].find(i=>i.placeholder===ph)?.value;
      const setNative=(inp,v)=>{ if(!inp)return false; const set=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set; set.call(inp,String(v)); inp.dispatchEvent(new Event('input',{bubbles:true})); inp.dispatchEvent(new Event('change',{bubbles:true})); return true; };
      async function clickHuaweiDay(v){
        const dayMap={yesterday:'昨 天',today:'今 天',tomorrow:'明 天','昨天':'昨 天','今天':'今 天','明天':'明 天'};
        const label=dayMap[String(v)] || String(v);
        const el=[...panel.querySelectorAll('.label')].find(e=>(e.textContent||'').replace(/\\s+/g,' ').trim()===label.replace(/\\s+/g,' ').trim());
        if(!el) return {ok:false, why:'未找到日期 '+label};
        el.click(); await sleep(80); return {ok:true, value:label};
      }
      function dayToOppo(v){
        if(v===undefined || v===null) return undefined;
        const m={yesterday:'-1',today:'0',tomorrow:'1','昨天':'-1','今天':'0','明天':'1','后天':'2','大后天':'3'};
        return m[String(v)] ?? String(v);
      }
      async function selectByLabel(label,want){
        const item=itemByLabel(label); const sel=item?.querySelector('.el-select'); const input=sel?.querySelector('input[aria-controls]'); const wrapper=sel?.querySelector('.el-select__wrapper')||sel;
        if(!input||!wrapper) return {ok:false, why:'未找到下拉 '+label};
        document.body.click(); await sleep(40);
        wrapper.click(); await sleep(140);
        const list=document.getElementById(input.getAttribute('aria-controls'));
        const opts=[...(list?.querySelectorAll('.el-select-dropdown__item')||[])];
        const sw=String(want).trim();
        const txt=o=>(o.textContent||'').replace(/\\s+/g,' ').trim();
        const opt=opts.find(o=>txt(o)===sw) || opts.find(o=>txt(o).startsWith(sw+' ')) || opts.find(o=>txt(o).includes(sw));
        if(!opt) return {ok:false, why:'未找到选项 '+label+'='+sw, options:opts.map(txt).slice(0,40)};
        opt.click(); await sleep(120);
        return {ok:true, selected:getSelectText(label)};
      }
      function setNumber(labelOrPh,v){
        const item=itemByLabel(labelOrPh); const inp=(item&&item.querySelector('input[type="number"], input')) || [...panel.querySelectorAll('input')].find(i=>i.placeholder===labelOrPh);
        if(!setNative(inp, Number(v))) return {ok:false, why:'未找到输入 '+labelOrPh};
        return {ok:true, value:inp.value};
      }
      async function applySelect(key,label,value){ if(value!==undefined){ const x=await selectByLabel(label,value); if(!x.ok)return x; applied[key]=x.selected; } return {ok:true}; }
      function applyNum(key,label,value){ if(value!==undefined){ const x=setNumber(label,value); if(!x.ok)return x; applied[key]=Number(x.value); } return {ok:true}; }

      if(mode==='huawei_next'){
        if(payload.day!==undefined){ const x=await clickHuaweiDay(payload.day); if(!x.ok)return {__err:x.why}; applied.day=x.value; }
        for(const [key,label] of Object.entries({weather:'天气气象',air:'空气质量',wind:'当前风向',dressing:'穿衣指数',sport:'运动指数',cold:'感冒指数',carWash:'洗车指数'})){
          const x=await applySelect(key,label,payload[key]); if(!x.ok)return {__err:x.why, options:x.options};
        }
        for(const [key,label] of Object.entries({currentTemp:'当前温度',highTemp:'最高温度',lowTemp:'最低温度',humidity:'当前湿度'})){
          const x=applyNum(key,label,payload[key]); if(!x.ok)return {__err:x.why};
        }
      } else if(mode==='oppo'){
        const dateVal = payload.dateIndex!==undefined ? payload.dateIndex : dayToOppo(payload.day);
        let x;
        if(dateVal!==undefined){ x=await applySelect('dateIndex','日期选择',dateVal); if(!x.ok)return {__err:x.why, options:x.options}; }
        x=await applySelect('weather','当前天气',payload.weather); if(!x.ok)return {__err:x.why, options:x.options};
        x=await applySelect('dayWeather','白天天气',payload.dayWeather); if(!x.ok)return {__err:x.why, options:x.options};
        x=await applySelect('nightWeather','夜晚天气',payload.nightWeather); if(!x.ok)return {__err:x.why, options:x.options};
        x=await applySelect('air','空气质量等级',payload.air); if(!x.ok)return {__err:x.why, options:x.options};
        x=await applySelect('wind','当前风向',payload.wind); if(!x.ok)return {__err:x.why, options:x.options};
        x=await applySelect('uv','紫外线指数',payload.uv); if(!x.ok)return {__err:x.why, options:x.options};
        for(const [key,label] of Object.entries({currentTemp:'当前温度',highTemp:'最高温度',lowTemp:'最低温度',humidity:'空气湿度',windPower:'当前风力',windSpeed:'风速',visibility:'能见度'})){
          x=applyNum(key,label,payload[key]); if(!x.ok)return {__err:x.why};
        }
      } else if(mode==='vivo'){
        let x=await applySelect('weather','天气状况',payload.weather); if(!x.ok)return {__err:x.why, options:x.options};
        x=await applySelect('wind','风向',payload.wind); if(!x.ok)return {__err:x.why, options:x.options};
        for(const [key,label] of Object.entries({currentTemp:'当前温度',highTemp:'最高温度',lowTemp:'最低温度',windPower:'风力等级'})){
          x=applyNum(key,label,payload[key]); if(!x.ok)return {__err:x.why};
        }
      }
      await sleep(80);
      const base={mode, labels, applied};
      if(mode==='huawei_next'){
        const selectedDay=([...panel.querySelectorAll('.label.label-checked')].find(e=>['昨 天','今 天','明 天'].includes((e.textContent||'').replace(/\\s+/g,' ').trim()))?.textContent||'').replace(/\\s+/g,' ').trim();
        base.current={day:selectedDay, weather:getSelectText('天气气象'), air:getSelectText('空气质量'), wind:getSelectText('当前风向'), dressing:getSelectText('穿衣指数'), sport:getSelectText('运动指数'), cold:getSelectText('感冒指数'), carWash:getSelectText('洗车指数'), currentTemp:Number(getInputValue('当前温度')), highTemp:Number(getInputValue('最高温度')), lowTemp:Number(getInputValue('最低温度')), humidity:Number(getInputValue('当前湿度'))};
      } else if(mode==='oppo'){
        base.current={dateIndex:getSelectText('日期选择'), weather:getSelectText('当前天气'), dayWeather:getSelectText('白天天气'), nightWeather:getSelectText('夜晚天气'), air:getSelectText('空气质量等级'), wind:getSelectText('当前风向'), uv:getSelectText('紫外线指数'), currentTemp:Number(getInputValue('当前温度')), highTemp:Number(getInputValue('最高温度')), lowTemp:Number(getInputValue('最低温度')), humidity:Number(getInputValue('空气湿度')), windPower:Number(getInputValue('当前风力')), windSpeed:Number(getInputValue('风速')), visibility:Number(getInputValue('能见度'))};
      } else {
        base.current={weather:getSelectText('天气状况'), wind:getSelectText('风向'), currentTemp:Number(getInputValue('当前温度')), highTemp:Number(getInputValue('最高温度')), lowTemp:Number(getInputValue('最低温度')), windPower:Number(getInputValue('风力等级'))};
      }
      base.warning=[...panel.querySelectorAll('.el-alert__title')].map(e=>(e.textContent||'').trim()).find(Boolean)||undefined;
      return base;
    })()`, { awaitPromise: true });
    if (r && r.__err) throw new Error(r.__err + (r.options ? `; 可选: ${r.options.join(' | ')}` : '') + (r.labels ? `; 字段: ${r.labels.join(' | ')}` : ''));
    return r;
  });
}

// 黄历数据(驱动「黄历数据」面板)。四个平台字段一致，分为：黄历 / 星座 / 大事件。
// almanac: caishen/xiongshen/taishen/yi/ji/riwuxing/zhishen/baiji/jishen/chongsha/xingxiu28/xishen/shen12/fushen
// constellation: signName/loveStar/loveDes/moneyStar/moneyDes/workStar/workDes/summaryStar/summaryDes/luckyColor/luckyNumber/healthStar/matchSign
// events: [{year,event}, ...] 最多 3 条，对应 BigEvent_0..2。
export async function setCalendar(cdp, { almanac, constellation, events, reset } = {}) {
  const payload = { almanac, constellation, events, reset };
  const hasAny = reset || almanac || constellation || (Array.isArray(events) && events.length);
  if (!hasAny) throw new Error('至少给 almanac/constellation/events 之一，或 reset=true');
  return withPanel(cdp, '黄历数据', async () => {
    await waitFor(cdp, `[...document.querySelectorAll("p.title")].some(e=>(e.textContent||"").trim().startsWith("黄历数据"))`);
    const r = await cdp.eval(`(async()=>{
      const sleep=ms=>new Promise(r=>setTimeout(r,ms));
      const payload=${JSON.stringify(payload)};
      const norm=s=>String(s||'').replace(/[：:\\s]/g,'');
      const panel=()=>document.querySelector('.component-show');
      const clickTab=async(name)=>{ const el=[...panel().querySelectorAll('.label')].find(e=>(e.textContent||'').replace(/\\s+/g,' ').trim()===name.replace(/\\s+/g,' ').trim()); if(!el)return false; el.click(); await sleep(120); return true; };
      const itemByLabel=(label)=>[...panel().querySelectorAll('.el-form-item')].find(x=>norm(x.querySelector('.el-form-item__label')?.textContent)===norm(label));
      const setNative=(inp,v)=>{ if(!inp)return false; const set=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set; set.call(inp,String(v)); inp.dispatchEvent(new Event('input',{bubbles:true})); inp.dispatchEvent(new Event('change',{bubbles:true})); return true; };
      const setInput=(label,v)=>{ const item=itemByLabel(label); const inp=item?.querySelector('input[type="number"],input,textarea'); return setNative(inp,v) ? {ok:true,value:inp.value} : {ok:false,why:'未找到输入 '+label}; };
      const getInput=(label)=>{ const item=itemByLabel(label); const inp=item?.querySelector('input[type="number"],input,textarea'); return inp ? (inp.type==='number'?Number(inp.value):inp.value) : undefined; };
      const getSelectText=(label)=>{ const sel=itemByLabel(label)?.querySelector('.el-select'); return (sel?.textContent||'').replace(/\\s+/g,' ').trim(); };
      async function selectByLabel(label,want){
        const item=itemByLabel(label); const sel=item?.querySelector('.el-select'); const input=sel?.querySelector('input[aria-controls]'); const wrapper=sel?.querySelector('.el-select__wrapper')||sel;
        if(!input||!wrapper) return {ok:false,why:'未找到下拉 '+label};
        document.body.click(); await sleep(40); wrapper.click(); await sleep(120);
        const list=document.getElementById(input.getAttribute('aria-controls'));
        const opts=[...(list?.querySelectorAll('.el-select-dropdown__item')||[])];
        const sw=String(want).trim(); const txt=o=>(o.textContent||'').replace(/\\s+/g,' ').trim();
        const opt=opts.find(o=>txt(o)===sw) || opts.find(o=>txt(o).startsWith(sw+' ')) || opts.find(o=>txt(o).includes(sw));
        if(!opt) return {ok:false,why:'未找到选项 '+label+'='+sw,options:opts.map(txt)};
        opt.click(); await sleep(100); return {ok:true,selected:getSelectText(label)};
      }
      async function resetCurrent(){ const b=[...panel().querySelectorAll('button,.el-button')].find(x=>(x.textContent||'').replace(/\\s/g,'')==='重置'); if(b){b.click(); await sleep(120); return true;} return false; }
      const out={applied:{}, current:{}, warnings:[]};
      const warn=()=>[...panel().querySelectorAll('.el-alert__title')].map(e=>(e.textContent||'').trim()).filter(Boolean);
      const applyInputs=(obj,map)=>{ for(const [k,label] of Object.entries(map)){ if(obj && obj[k]!==undefined){ const x=setInput(label,obj[k]); if(!x.ok)return x; out.applied[k]=x.value; } } return {ok:true}; };

      if(payload.almanac || payload.reset){
        if(!await clickTab('黄 历')) return {__err:'未找到黄历页'};
        if(payload.reset) await resetCurrent();
        const map={caishen:'财神位',xiongshen:'凶神宜忌',taishen:'今日胎神',yi:'宜',ji:'忌',riwuxing:'日五行',zhishen:'值神',baiji:'拜祭',jishen:'吉神宜趋',chongsha:'冲煞',xingxiu28:'星宿28',xishen:'喜神位',shen12:'建除十二神',fushen:'福神位'};
        const x=applyInputs(payload.almanac,map); if(!x.ok)return {__err:x.why};
        out.current.almanac=Object.fromEntries(Object.entries(map).map(([k,l])=>[k,getInput(l)]));
        out.warnings.push(...warn());
      }
      if(payload.constellation || payload.reset){
        if(!await clickTab('星 座')) return {__err:'未找到星座页'};
        if(payload.reset) await resetCurrent();
        const c=payload.constellation||{};
        if(c.signName!==undefined){ const x=await selectByLabel('星座名称',c.signName); if(!x.ok)return {__err:x.why,options:x.options}; out.applied.signName=x.selected; }
        if(c.matchSign!==undefined){ const x=await selectByLabel('速配星座',c.matchSign); if(!x.ok)return {__err:x.why,options:x.options}; out.applied.matchSign=x.selected; }
        const map={loveStar:'爱情运势指数',loveDes:'爱情运势描述',moneyStar:'财富运势指数',moneyDes:'财富运势描述',workStar:'事业运势指数',workDes:'事业运势描述',summaryStar:'综合运势指数',summaryDes:'综合运势描述',luckyColor:'幸运颜色',luckyNumber:'幸运数字',healthStar:'健康指数'};
        const x=applyInputs(c,map); if(!x.ok)return {__err:x.why};
        out.current.constellation={signName:getSelectText('星座名称'),matchSign:getSelectText('速配星座'),...Object.fromEntries(Object.entries(map).map(([k,l])=>[k,getInput(l)]))};
        out.warnings.push(...warn());
      }
      if((Array.isArray(payload.events)&&payload.events.length) || payload.reset){
        if(!await clickTab('大事件')) return {__err:'未找到大事件页'};
        if(payload.reset) await resetCurrent();
        if(Array.isArray(payload.events)){
          payload.events.slice(0,3).forEach((ev,i)=>{ if(ev&&ev.year!==undefined){ const x=setInput('事件年份'+i,ev.year); if(!x.ok)throw new Error(x.why); out.applied['event'+i+'Year']=Number(x.value); } if(ev&&ev.event!==undefined){ const x=setInput('事件'+i,ev.event); if(!x.ok)throw new Error(x.why); out.applied['event'+i]=x.value; } });
        }
        out.current.events=[0,1,2].map(i=>({year:getInput('事件年份'+i),event:getInput('事件'+i)}));
        out.warnings.push(...warn());
      }
      out.warnings=[...new Set(out.warnings)];
      return out;
    })()`, { awaitPromise: true });
    if (r && r.__err) throw new Error(r.__err + (r.options ? `; 可选: ${r.options.join(' | ')}` : ''));
    return r;
  });
}

// 系统操作面板(驱动「系统操作」UI)：音乐进度、步数、未接电话/短信、位置、音量、传感器。
// 注意：已有 set_system 是直写变量；setSystemOps 走真实面板控件，保留 UI 联动。
export async function setSystemOps(cdp, {
  musicProgress,
  steps,
  calls,
  sms,
  province,
  city,
  district,
  address,
  volumeType,
  volume,
  sensorType,
  sensorX,
  sensorY,
  sensorZ,
} = {}) {
  const payload = { musicProgress, steps, calls, sms, province, city, district, address, volumeType, volume, sensorType, sensorX, sensorY, sensorZ };
  if (!Object.values(payload).some(v => v !== undefined)) throw new Error('至少给一个系统操作字段');
  return withPanel(cdp, '系统操作', async () => {
    await waitFor(cdp, `[...document.querySelectorAll("p.title")].some(e=>(e.textContent||"").trim()==="系统操作")`);
    const r = await cdp.eval(`(async()=>{
      const sleep=ms=>new Promise(r=>setTimeout(r,ms));
      const payload=${JSON.stringify(payload)};
      const root=document.querySelector('.component-show');
      if(!root) return {__err:'未找到系统操作面板'};
      const applied={};
      const clean=s=>String(s||'').replace(/\\s+/g,' ').trim();
      const setNative=(inp,v)=>{ if(!inp)return false; const set=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set; set.call(inp,String(v)); inp.dispatchEvent(new Event('input',{bubbles:true})); inp.dispatchEvent(new Event('change',{bubbles:true})); return true; };
      const inputByPh=ph=>[...root.querySelectorAll('input')].find(i=>i.placeholder===ph);
      const ranges=()=>[...root.querySelectorAll('input[type="range"]')];
      const selects=()=>[...root.querySelectorAll('.el-select')];
      async function selectByIndex(idx,want){
        const sel=selects()[idx]; const input=sel?.querySelector('input[aria-controls]'); const wrapper=sel?.querySelector('.el-select__wrapper')||sel;
        if(!input||!wrapper)return {ok:false,why:'未找到下拉 index '+idx};
        document.body.click(); await sleep(40); wrapper.click(); await sleep(120);
        const list=document.getElementById(input.getAttribute('aria-controls'));
        const opts=[...(list?.querySelectorAll('.el-select-dropdown__item')||[])];
        const sw=String(want).trim(); const txt=o=>clean(o.textContent);
        const opt=opts.find(o=>txt(o)===sw)||opts.find(o=>txt(o).startsWith(sw+' '))||opts.find(o=>txt(o).includes(sw));
        if(!opt)return {ok:false,why:'未找到选项 '+sw,options:opts.map(txt)};
        opt.click(); await sleep(140); return {ok:true,selected:clean(sel.textContent)};
      }
      function setInput(ph,val,key){ if(val===undefined)return {ok:true}; const inp=inputByPh(ph); if(!setNative(inp, val))return {ok:false,why:'未找到输入 '+ph}; applied[key]=inp.type==='number'?Number(inp.value):inp.value; return {ok:true}; }
      function setRange(idx,val,key){ if(val===undefined)return {ok:true}; const inp=ranges()[idx]; if(!setNative(inp, Number(val)))return {ok:false,why:'未找到滑条 index '+idx}; applied[key]=Number(inp.value); return {ok:true}; }
      let x;
      x=setRange(0,payload.musicProgress,'musicProgress'); if(!x.ok)return {__err:x.why};
      x=setInput('步数',payload.steps,'steps'); if(!x.ok)return {__err:x.why};
      x=setInput('未接电话',payload.calls,'calls'); if(!x.ok)return {__err:x.why};
      x=setInput('未读短信',payload.sms,'sms'); if(!x.ok)return {__err:x.why};
      if(payload.province!==undefined){ x=await selectByIndex(0,payload.province); if(!x.ok)return {__err:x.why,options:x.options}; applied.province=x.selected; }
      if(payload.city!==undefined){ x=await selectByIndex(1,payload.city); if(!x.ok)return {__err:x.why,options:x.options}; applied.city=x.selected; }
      if(payload.district!==undefined){ x=await selectByIndex(2,payload.district); if(!x.ok)return {__err:x.why,options:x.options}; applied.district=x.selected; }
      x=setInput('输入详细地址',payload.address,'address'); if(!x.ok)return {__err:x.why};
      if(payload.volumeType!==undefined){ x=await selectByIndex(3,payload.volumeType); if(!x.ok)return {__err:x.why,options:x.options}; applied.volumeType=x.selected; }
      x=setRange(1,payload.volume,'volume'); if(!x.ok)return {__err:x.why};
      if(payload.sensorType!==undefined){ x=await selectByIndex(4,payload.sensorType); if(!x.ok)return {__err:x.why,options:x.options}; applied.sensorType=x.selected; }
      x=setRange(2,payload.sensorX,'sensorX'); if(!x.ok)return {__err:x.why};
      x=setRange(3,payload.sensorY,'sensorY'); if(!x.ok)return {__err:x.why};
      x=setRange(4,payload.sensorZ,'sensorZ'); if(!x.ok)return {__err:x.why};
      await sleep(80);
      const sels=selects().map(s=>clean(s.textContent)); const rs=ranges().map(i=>Number(i.value));
      const current={
        musicProgress:rs[0], steps:Number(inputByPh('步数')?.value), calls:Number(inputByPh('未接电话')?.value), sms:Number(inputByPh('未读短信')?.value),
        province:sels[0], city:sels[1], district:sels[2], address:inputByPh('输入详细地址')?.value,
        volumeType:sels[3], volume:rs[1], sensorType:sels[4], sensorX:rs[2], sensorY:rs[3], sensorZ:rs[4],
      };
      const v=globalThis.$var||{};
      const vars={steps_value:v.steps_value, call_missed_count:v.call_missed_count, sms_unread_count:v.sms_unread_count};
      return {applied,current,vars};
    })()`, { awaitPromise: true });
    if (r && r.__err) throw new Error(r.__err + (r.options ? `; 可选: ${r.options.join(' | ')}` : ''));
    return r;
  });
}

export async function setSystem(cdp, { sms, calls, steps } = {}) {
  const sets = [];
  if (sms !== undefined) sets.push(`v.sms_unread_count=${Number(sms)}`);
  if (calls !== undefined) sets.push(`v.call_missed_count=${Number(calls)}`);
  if (steps !== undefined) sets.push(`v.steps_value=${Number(steps)}`);
  if (!sets.length) throw new Error('至少给 sms/calls/steps 之一');
  return cdp.eval(`(()=>{const v=globalThis.$var; if(!v) return {__err:"引擎未就绪"}; ${sets.join(';')}; return {sms_unread_count:v.sms_unread_count, call_missed_count:v.call_missed_count, steps_value:v.steps_value};})()`).then(r => { if (r.__err) throw new Error(r.__err); return r; });
}

// 读全部/指定级别的锁屏日志(一手源 store.unlock.log, 含 info/success/warning/error)。
// Map 保插入序, 取末尾 limit 条(最新)。level 可为单个或数组。
export async function getLogs(cdp, { level, limit = 100 } = {}) {
  const levels = level ? (Array.isArray(level) ? level : [level]) : null;
  const filt = levels ? `arr=arr.filter(v=>${JSON.stringify(levels)}.includes(v.level));` : '';
  return cdp.eval(`(()=>{
    const s=${STORE}; const lg=s && s.unlock && s.unlock.log;
    if(!lg || typeof lg.values!=="function") return {__err:"日志源不可用(引擎未就绪?)"};
    let arr=[...lg.values()].filter(Boolean).map(v=>({level:v.type, time:v.time, text:String(v.content)}));
    ${filt}
    return arr.slice(-${Number(limit)});
  })()`).then(r => { if (r && r.__err) throw new Error(r.__err); return r; });
}

// 抓锁屏日志面板里的报错(解析错误/平台不支持函数/参数错误)
export async function getErrors(cdp) {
  // 一手数据源: 所有日志经 store.commitLog(msg,type,...) 存入 store.unlock.log(Map),
  // 值为 {type,time,content}, type 显式为 info/success/warning/error。直接读它, 比从 DOM
  // 反推颜色更可靠(带 level 字段+时间戳, 不受渲染/主题色影响)。只回 error/warning。
  return cdp.eval(`(()=>{
    const s=${STORE}; const lg=s && s.unlock && s.unlock.log;
    if(!lg || typeof lg.values!=="function") return {__err:"日志源不可用(引擎未就绪?)"};
    return [...lg.values()].filter(v=>v && (v.type==="error"||v.type==="warning"))
      .map(v=>({level:v.type, time:v.time, text:String(v.content)}));
  })()`).then(r=>{ if(r && r.__err) throw new Error(r.__err); return r; });
}
