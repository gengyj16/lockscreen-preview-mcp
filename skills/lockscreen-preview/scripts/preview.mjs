#!/usr/bin/env node
// preview.mjs —— 锁屏预览工具 CDP 自动化闭环 (零 npm 依赖, 需 node>=22 的全局 WebSocket/fetch)
//
// 前置: 带调试端口启动预览工具 (open -a 传不进 flag, 必须直启二进制):
//   "/Applications/锁屏预览工具.app/Contents/MacOS/锁屏预览工具" --remote-debugging-port=9222 &
//
// 用法:
//   node preview.mjs load <manifest.xml>            加载主题(open-file), 也支持主题包
//   node preview.mjs platform <huawei|next|oppo|vivo>  切平台(setPlatforms+reload); next=harmony
//   node preview.mjs shot <out.png> [--full]        截图: 默认 toDataURL(720x1280); --full 全分辨率(1080xN)
//   node preview.mjs errors                         抓锁屏日志面板报错
//   node preview.mjs resolution                     列出分辨率 + 当前值
//   node preview.mjs resolution <WxH>               切分辨率(自动激活/还原左侧面板)
//   node preview.mjs reload                         重载渲染
//   node preview.mjs title                          读窗口平台标注(验证用)
//
// 环境变量: LSVT_PORT(默认9222)  LSVT_APP(默认"锁屏预览工具")

import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const PORT = process.env.LSVT_PORT || 9222;
const HOST = '127.0.0.1';
const APP = process.env.LSVT_APP || '锁屏预览工具';
const STORE = `document.getElementById("app").__vue_app__.config.globalProperties.$pinia._s.get("state")`;
const MENUS = ["电量控制","时间日期","黄历数据","天气数据","屏幕管理","变量控制","系统操作","附加功能"];
const PLAT = { huawei:"huawei", oppo:"oppo", vivo:"vivo", next:"harmony", harmony:"harmony" };
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

async function cdp() {
  const list = await (await fetch(`http://${HOST}:${PORT}/json`)).json();
  const page = list.find(t => t.type === 'page');
  if (!page) throw new Error('未找到 page target —— 确认预览工具已带 --remote-debugging-port 启动');
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = () => rej(new Error('CDP WebSocket 连接失败')); });
  let id = 0; const pending = new Map();
  ws.onmessage = (m) => { const msg = JSON.parse(m.data); if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id); } };
  const call = (method, params = {}) => new Promise((res) => { const myId = ++id; pending.set(myId, res); ws.send(JSON.stringify({ id: myId, method, params })); });
  const ev = async (expression, awaitPromise = false) => {
    const r = await call('Runtime.evaluate', { expression, returnByValue: true, awaitPromise });
    const ex = r.result?.exceptionDetails;
    if (ex) throw new Error('eval 异常: ' + (ex.exception?.description || ex.text));
    return r.result?.result?.value;
  };
  return { ev, close: () => ws.close() };
}

const clickMenu = (c, name) => c.ev(`(()=>{
  const s=[...document.querySelectorAll("span")].find(e=>(e.textContent||"").trim()===${JSON.stringify(name)});
  if(!s) return "NO_MENU"; let el=s; for(let i=0;i<4&&el;i++){ el.dispatchEvent(new MouseEvent("click",{bubbles:true,cancelable:true,view:window})); el=el.parentElement; } return "OK";
})()`);

async function main() {
  const [cmd, arg, flag] = process.argv.slice(2);
  if (!cmd) { console.error('缺少子命令，见文件头用法'); process.exit(2); }

  // load 不需要 CDP
  if (cmd === 'load') {
    if (!arg) throw new Error('用法: load <manifest.xml>');
    execFileSync('open', ['-a', APP, arg]);
    console.log('已发出加载:', arg);
    return;
  }

  const c = await cdp();
  try {
    switch (cmd) {
      case 'platform': {
        const key = (arg || '').toLowerCase();
        const pid = PLAT[key];
        if (!pid) throw new Error('平台取值: huawei|next|oppo|vivo');
        await c.ev(`${STORE}.setPlatforms(${JSON.stringify(pid)})`);
        await c.ev(`require("electron").ipcRenderer.emit("protocol-client",null,"control=reload")`);
        console.log(`平台已设为 ${key}(${pid}) 并重载。注意: 需重新 load 主题, 且应在 load 之前切平台。`);
        break;
      }
      case 'reload': {
        await c.ev(`require("electron").ipcRenderer.emit("protocol-client",null,"control=reload")`);
        console.log('已重载');
        break;
      }
      case 'title': {
        const txt = await c.ev(`(document.body.innerText.match(/锁屏预览工具 - (\\S+)/)||[])[1]||"?"`);
        console.log('平台标注:', txt);
        break;
      }
      case 'shot': {
        if (!arg) throw new Error('用法: shot <out.png> [--full]');
        if (flag === '--full') {
          // 全分辨率: 渲染器内截获 copyAsImage 数据, 用其 fs 直接写盘(格式跟随 oneScreenShot.format)
          const n = await c.ev(`(async()=>{
            const {ipcRenderer}=require("electron"), fs=require("fs");
            return await new Promise(resolve=>{
              const orig=ipcRenderer.send.bind(ipcRenderer); let done=false;
              ipcRenderer.send=(ch,payload)=>{
                if(!done && ch==="message-render" && payload && payload.event==="copyAsImage"){
                  done=true; try{ fs.writeFileSync(${JSON.stringify(arg)}, Buffer.from(payload.data,"base64")); }catch(e){}
                  ipcRenderer.send=orig; resolve(payload.data.length);
                }
                return orig(ch,payload);
              };
              ipcRenderer.emit("canvas", null, "copyAsImage");
              setTimeout(()=>{ if(!done){ipcRenderer.send=orig; resolve(-1);} }, 6000);
            });
          })()`, true);
          if (n < 0) throw new Error('全分辨率截图超时(未捕获 copyAsImage)');
          console.log(`全分辨率已写入 ${arg} (${n} base64 字符; 格式跟随 oneScreenShot.format, 默认jpg)`);
        } else {
          const b64 = await c.ev(`(()=>{const cv=document.querySelector("canvas");if(!cv)return null;return cv.toDataURL("image/png").split(",")[1];})()`);
          if (!b64) throw new Error('未找到 canvas');
          const { writeFileSync } = await import('node:fs');
          writeFileSync(arg, Buffer.from(b64, 'base64'));
          console.log('预览图(720x1280)已写入', arg);
        }
        break;
      }
      case 'errors': {
        const errs = await c.ev(`(()=>{
          const els=[...document.querySelectorAll("*")].filter(e=>e.children.length===0);
          return [...new Set(els.map(e=>(e.textContent||"").trim()).filter(t=>/不支持|错误|异常|error|函数|参数/i.test(t)))].slice(0,80);
        })()`);
        if (!errs || !errs.length) console.log('(锁屏日志无报错关键词)');
        else errs.forEach(e => console.log(' ', e));
        break;
      }
      case 'resolution': {
        if (!arg) {
          const info = await c.ev(`(()=>{
            const s=${STORE}.screen;
            return {current:s.currentScreenSize, list:(s.screenSizes||[]).map(x=>x.width+"x"+x.height+(x.desc?("("+x.desc+")"):""))};
          })()`);
          console.log('当前:', info.current);
          console.log('可选:', info.list.join('  '));
          break;
        }
        // 切换(健壮): 记录当前面板 → 激活屏幕管理 → 点目标 → 还原面板
        const target = arg.replace(/\s/g, '');
        const prevPanel = await c.ev(`(()=>{const ts=[...document.querySelectorAll("p.title")].map(e=>(e.textContent||"").trim());const m=${JSON.stringify(MENUS)};return ts.find(x=>m.includes(x))||null;})()`);
        if ((await clickMenu(c, '屏幕管理')) !== 'OK') throw new Error('未找到「屏幕管理」菜单项');
        await sleep(1200);
        const r = await c.ev(`(()=>{
          const p=[...document.querySelectorAll("p.title")].find(e=>(e.textContent||"").replace(/\\s/g,"")===${JSON.stringify(target)});
          if(!p) return "NOT_FOUND"; let el=p; for(let i=0;i<4&&el;i++){ el.dispatchEvent(new MouseEvent("click",{bubbles:true,cancelable:true,view:window})); el=el.parentElement; } return "OK";
        })()`);
        await sleep(1000);
        const cur = await c.ev(`${STORE}.screen.currentScreenSize`);
        if (prevPanel && prevPanel !== '屏幕管理') { await clickMenu(c, prevPanel); await sleep(400); }
        if (r === 'NOT_FOUND') throw new Error(`分辨率 ${target} 不在列表(用 "resolution" 无参查可选值)`);
        console.log(`分辨率 → ${cur}` + (prevPanel && prevPanel !== '屏幕管理' ? ` (已还原面板: ${prevPanel})` : ''));
        break;
      }
      default:
        throw new Error('未知子命令: ' + cmd);
    }
  } finally {
    c.close();
  }
}

main().catch(e => { console.error('错误:', e.message); process.exit(1); });
