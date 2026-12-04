/*
 * 页面 <-> 油猴脚本 的桥
 *
 * 油猴脚本在页面里设置 documentElement[data-cardgen-bridge]，
 * 并监听 window 上的 cardgen:req 事件；页面用 CustomEvent 发请求。
 * 只传 JSON 字符串，避免跨沙箱对象的问题。
 */

const REQ = 'cardgen:req';
const RES = 'cardgen:res';
const READY = 'cardgen:ready';

export class Bridge {
  constructor() {
    this.version = null;
    this.capabilities = [];
    this.seq = 0;
    this.pending = new Map();
    this.listeners = new Set();
    window.addEventListener(RES, (e) => this._onResponse(e));
    window.addEventListener(READY, () => {
      const v = this._attr();
      if (v) this._setVersion(v);
    });
  }

  get installed() {
    return !!this.version;
  }

  _attr() {
    return document.documentElement.getAttribute('data-cardgen-bridge') || '';
  }

  _setVersion(v) {
    if (!v || v === this.version) return;
    this.version = v;
    this._emit();
  }

  _emit() {
    for (const fn of this.listeners) {
      try {
        fn(this);
      } catch {
        /* ignore */
      }
    }
  }

  onChange(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  _onResponse(e) {
    let msg;
    try {
      msg = JSON.parse(e.detail);
    } catch {
      return;
    }
    if (!msg || !msg.id) return;
    const p = this.pending.get(msg.id);
    if (!p) return;
    this.pending.delete(msg.id);
    clearTimeout(p.timer);
    if (msg.ok) p.resolve(msg.data);
    else p.reject(new Error(msg.error || '油猴脚本返回错误'));
  }

  /** 先看属性，再 ping 一次；返回是否连接。 */
  async detect(timeout = 900) {
    const attr = this._attr();
    if (attr) {
      this._setVersion(attr);
      return true;
    }
    try {
      const data = await this.request('ping', {}, timeout);
      if (data && data.version) {
        this._setVersion(data.version);
        this.capabilities = data.capabilities || [];
        return true;
      }
    } catch {
      /* not installed */
    }
    return false;
  }

  request(action, payload = {}, timeout = 15000) {
    const id = `cg-${Date.now().toString(36)}-${++this.seq}`;
    const detail = JSON.stringify({ id, action, payload });
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`桥请求超时：${action}`));
      }, timeout);
      this.pending.set(id, { resolve, reject, timer });
      try {
        window.dispatchEvent(new CustomEvent(REQ, { detail }));
      } catch (e) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(e);
      }
    });
  }
}
