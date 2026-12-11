// 零依赖 CDP 客户端 —— 用 node>=22 全局 WebSocket/fetch 裸连预览工具的渲染进程。
// 持久连接 + 断线自动重连。只用到 Runtime.evaluate(足够驱动渲染器)。

export class CDP {
  constructor({ host = '127.0.0.1', port = 9222 } = {}) {
    this.host = host; this.port = port;
    this.ws = null; this.id = 0; this.pending = new Map();
  }

  get connected() { return this.ws && this.ws.readyState === 1; }

  async connect() {
    if (this.connected) return;
    let list;
    try {
      const res = await fetch(`http://${this.host}:${this.port}/json`);
      list = await res.json();
    } catch {
      throw new Error(`连不上 CDP(${this.host}:${this.port}) —— 预览工具是否已带 --remote-debugging-port=${this.port} 启动？`);
    }
    const page = list.find(t => t.type === 'page');
    if (!page) throw new Error('未找到 page target');
    const ws = new WebSocket(page.webSocketDebuggerUrl);
    await new Promise((res, rej) => {
      ws.onopen = res;
      ws.onerror = () => rej(new Error('CDP WebSocket 连接失败'));
    });
    ws.onmessage = (m) => {
      const msg = JSON.parse(m.data);
      if (msg.id && this.pending.has(msg.id)) { this.pending.get(msg.id)(msg); this.pending.delete(msg.id); }
    };
    ws.onclose = () => { if (this.ws === ws) this.ws = null; };
    this.ws = ws;
  }

  #call(method, params = {}) {
    return new Promise((resolve, reject) => {
      const myId = ++this.id;
      this.pending.set(myId, resolve);
      try { this.ws.send(JSON.stringify({ id: myId, method, params })); }
      catch (e) { this.pending.delete(myId); reject(e); }
      setTimeout(() => { if (this.pending.has(myId)) { this.pending.delete(myId); reject(new Error('CDP 调用超时: ' + method)); } }, 15000);
    });
  }

  // 在渲染器里求值; 出错(含连接断开)自动重连一次
  async eval(expression, { awaitPromise = false, retry = true } = {}) {
    if (!this.connected) await this.connect();
    let r;
    try {
      r = await this.#call('Runtime.evaluate', { expression, returnByValue: true, awaitPromise });
    } catch (e) {
      if (retry) { this.ws = null; await this.connect(); return this.eval(expression, { awaitPromise, retry: false }); }
      throw e;
    }
    const ex = r.result?.exceptionDetails;
    if (ex) throw new Error('渲染器求值异常: ' + (ex.exception?.description || ex.text));
    return r.result?.result?.value;
  }

  close() { try { this.ws?.close(); } catch {} this.ws = null; }
}

// 渲染器里 pinia store 的访问表达式(store id 固定为 "state")
export const STORE = `document.getElementById("app").__vue_app__.config.globalProperties.$pinia._s.get("state")`;
