// ==UserScript==
// @name         100B 卡面工坊 · 油猴桥接
// @name:zh-CN   100B 卡面工坊 · 油猴桥接
// @namespace    https://github.com/yandujun363/laplace-100bv-tool
// @version      1.0.0
// @description  给「100B 卡面工坊」提供跨域能力：按 B 站 mid 拉取公开主播数据；在 laplace.live/100bv 自动镜像游戏存档，供生成器「从游戏同步」。
// @author       -
// @match        https://yandujun363.github.io/100bv-cardgen/*
// @match        https://laplace.live/100bv*
// @run-at       document-start
// @grant        GM_xmlhttpRequest
// @grant        GM_getValue
// @grant        GM_setValue
// @connect      api.bilibili.com
// @connect      api.live.bilibili.com
// @connect      i0.hdslb.com
// @connect      i1.hdslb.com
// @connect      i2.hdslb.com
// @noframes
// ==/UserScript==

/*
 * 设计说明
 * ----------
 * 这个脚本只做两件事：
 *   1. 在「卡面工坊」页面（html[data-cardgen-app="1"]）上挂一个页面桥：
 *      页面用 window 上的 cardgen:req CustomEvent 发 JSON 请求，
 *      脚本用 cardgen:res 回 JSON；页面靠 html[data-cardgen-bridge] 检测是否安装。
 *   2. 在 laplace.live/100bv 上把 localStorage["laplace:100bv:v1"] 镜像到 GM 存储，
 *      生成器页面再通过 save.get 取走。GM 存储是跨站共享的，所以不需要后端。
 *
 * 不读取 cookie，不修改游戏存档，不向第三方发送数据。
 */

(function () {
  'use strict';

  const VERSION = '1.0.0';
  const PAGE = typeof unsafeWindow !== 'undefined' && unsafeWindow ? unsafeWindow : window;
  const SAVE_KEY = 'laplace:100bv:v1';
  const LEGACY_KEY = 'laplace:100bvtubers:v1';
  const GM_SAVE = 'cardgen:laplaceSave';
  const GM_SAVE_AT = 'cardgen:laplaceSaveAt';
  const GM_SAVE_META = 'cardgen:laplaceSaveMeta';

  const isApp = () => {
    const el = document.documentElement;
    return !!el && (el.getAttribute('data-cardgen-app') === '1' || !!document.querySelector('meta[name="cardgen-app"]'));
  };
  const isLaplace = () => location.hostname === 'laplace.live' && location.pathname.startsWith('/100bv');

  function whenDom(fn) {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', fn, { once: true });
    else fn();
  }

  /* ------------------------------------------------------------------ 油猴请求 */

  function gmRequest(options) {
    return new Promise((resolve, reject) => {
      try {
        GM_xmlhttpRequest({
          timeout: 15000,
          ...options,
          onload: (res) => {
            if (res.status >= 200 && res.status < 300) resolve(res);
            else reject(new Error(`HTTP ${res.status}`));
          },
          onerror: () => reject(new Error('网络错误')),
          ontimeout: () => reject(new Error('请求超时')),
        });
      } catch (e) {
        reject(e);
      }
    });
  }

  async function getJSON(url) {
    const res = await gmRequest({ method: 'GET', url, responseType: 'json' });
    return res.response;
  }

  async function blobToDataURL(blob) {
    return new Promise((resolve, reject) => {
      const r = new FileReader();
      r.onload = () => resolve(String(r.result || ''));
      r.onerror = () => reject(r.error || new Error('读取图片失败'));
      r.readAsDataURL(blob);
    });
  }

  /* ------------------------------------------------------------------ B 站接口 */

  function normalizeFace(face) {
    if (!face) return 'noface';
    let s = String(face).trim();
    if (/^https?:\/\/[^/]+\/(bfs\/.*)$/i.test(s)) s = '/' + s.replace(/^https?:\/\/[^/]+\//i, '');
    else if (/^\/\/[^/]+\/(bfs\/.*)$/i.test(s)) s = '/' + s.replace(/^\/\/[^/]+\//i, '');
    else if (/^bfs\//i.test(s)) s = '/' + s;
    return s;
  }

  async function fetchBilibiliCard(mid) {
    const cardRes = await getJSON(`https://api.bilibili.com/x/web-interface/card?mid=${encodeURIComponent(mid)}`);
    if (!cardRes || cardRes.code !== 0) throw new Error(`B 站 card 接口返回 ${cardRes?.code ?? '?'} ${cardRes?.message || ''}`);
    const card = cardRes.data?.card || {};
    const followers = Number(cardRes.data?.follower != null ? cardRes.data.follower : card.fans ?? 0) || 0;
    const videos = Number(cardRes.data?.archive_count ?? 0) || 0;
    const name = card.name || `UID ${mid}`;
    const face = normalizeFace(card.face);

    let room = 0;
    try {
      const roomRes = await getJSON(`https://api.live.bilibili.com/room/v1/Room/getRoomInfoOld?mid=${encodeURIComponent(mid)}`);
      if (roomRes && roomRes.code === 0) room = Number(roomRes.data?.roomid ?? roomRes.data?.room_id ?? 0) || 0;
    } catch {
      /* 没有直播间不影响卡面 */
    }

    let guards = 0;
    if (room) {
      try {
        const gRes = await getJSON(
          `https://api.live.bilibili.com/xlive/app-room/v2/guardTab/topListNew?ruid=${encodeURIComponent(
            mid
          )}&roomid=${encodeURIComponent(room)}&page=1&page_size=1`
        );
        if (gRes && gRes.code === 0) guards = Number(gRes.data?.info?.num ?? 0) || 0;
      } catch {
        /* 忽略 */
      }
    }

    return { uid: Number(mid), name, face, followers, guards, videos, room };
  }

  /* ------------------------------------------------------------------ 页面桥 */

  function dispatchRes(id, ok, data, error) {
    const detail = JSON.stringify({ id, ok, data, error: error ? String(error.message || error) : undefined });
    PAGE.dispatchEvent(new PAGE.CustomEvent('cardgen:res', { detail }));
  }

  function setupApp() {
    const mark = () => {
      document.documentElement.setAttribute('data-cardgen-bridge', VERSION);
      document.documentElement.setAttribute('data-cardgen-bridge-at', String(Date.now()));
      try {
        PAGE.dispatchEvent(new PAGE.CustomEvent('cardgen:ready'));
      } catch {
        /* ignore */
      }
    };
    mark();
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mark, { once: true });

    PAGE.addEventListener('cardgen:req', async (e) => {
      let msg;
      try {
        msg = JSON.parse(e.detail);
      } catch {
        return;
      }
      const { id, action, payload } = msg || {};
      if (!id || !action) return;
      try {
        switch (action) {
          case 'ping':
            dispatchRes(id, true, { version: VERSION, capabilities: ['bilibili', 'save', 'image'] });
            break;
          case 'bilibili.card': {
            const mid = Number(payload?.mid);
            if (!Number.isSafeInteger(mid) || mid <= 0) throw new Error('mid 非法');
            dispatchRes(id, true, await fetchBilibiliCard(mid));
            break;
          }
          case 'save.get': {
            const save = GM_getValue(GM_SAVE, null);
            const savedAt = GM_getValue(GM_SAVE_AT, 0);
            let meta = null;
            try {
              meta = JSON.parse(GM_getValue(GM_SAVE_META, 'null'));
            } catch {
              /* ignore */
            }
            dispatchRes(id, true, { save, savedAt, meta });
            break;
          }
          case 'image.dataUrl': {
            const url = String(payload?.url || '');
            if (!/^https?:\/\//i.test(url)) throw new Error('图片 URL 非法');
            const res = await gmRequest({ method: 'GET', url, responseType: 'blob' });
            if (!res.response || res.response.size > 6 * 1024 * 1024) throw new Error('图片过大');
            dispatchRes(id, true, { dataUrl: await blobToDataURL(res.response) });
            break;
          }
          default:
            throw new Error(`未知操作：${action}`);
        }
      } catch (err) {
        dispatchRes(id, false, null, err);
      }
    });
  }

  /* ------------------------------------------------------------------ 游戏存档镜像 */

  function readSave() {
    try {
      return localStorage.getItem(SAVE_KEY) || localStorage.getItem(LEGACY_KEY) || null;
    } catch {
      return null;
    }
  }

  function setupLaplace() {
    let last = '';
    let lastAt = 0;

    const mirror = (force = false) => {
      const raw = readSave();
      if (!raw) return false;
      if (!force && raw === last) return false;
      last = raw;
      lastAt = Date.now();
      try {
        const parsed = JSON.parse(raw);
        const collection = Array.isArray(parsed.collection) ? parsed.collection : [];
        const meta = {
          level: Number(parsed.level ?? 0) || 0,
          packsOpened: Number(parsed.packsOpened ?? 0) || 0,
          cards: collection.length,
          savedAt: lastAt,
        };
        GM_setValue(GM_SAVE, raw);
        GM_setValue(GM_SAVE_AT, lastAt);
        GM_setValue(GM_SAVE_META, JSON.stringify(meta));
      } catch {
        return false;
      }
      return true;
    };

    const boot = () => {
      mirror();
      window.addEventListener('storage', (e) => {
        if (!e.key || e.key === SAVE_KEY || e.key === LEGACY_KEY) mirror(true);
      });
      setInterval(() => mirror(), 5000);
      addPill(mirror);
    };

    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot, { once: true });
    else boot();
  }

  function addPill(mirror) {
    if (document.getElementById('cardgen-bridge-pill')) return;
    const host = document.createElement('div');
    host.id = 'cardgen-bridge-pill';
    host.style.cssText = 'position:fixed;left:16px;bottom:16px;z-index:2147483646;';
    const root = host.attachShadow({ mode: 'open' });
    root.innerHTML = `
      <style>
        :host { all: initial; }
        button {
          display: inline-flex; align-items: center; gap: 7px;
          height: 34px; padding: 0 12px; border-radius: 999px;
          border: 1px solid rgba(196,183,255,.32);
          background: rgba(18,16,30,.88); color: #d9d3ff;
          font: 500 12px/1 "Microsoft YaHei", system-ui, sans-serif;
          cursor: pointer; backdrop-filter: blur(10px);
          box-shadow: 0 10px 24px rgba(0,0,0,.35);
        }
        button:hover { border-color: rgba(196,183,255,.6); color: #fff; }
        i { width: 7px; height: 7px; border-radius: 50%; background: #7ee0b8; box-shadow: 0 0 8px #7ee0b8; }
      </style>
      <button type="button" title="点击重新镜像存档到卡面工坊"><i></i><span>卡面工坊 · 已同步</span></button>`;
    const btn = root.querySelector('button');
    btn.addEventListener('click', () => {
      const ok = mirror(true);
      root.querySelector('span').textContent = ok ? '卡面工坊 · 已同步' : '没有读到存档';
      setTimeout(() => {
        root.querySelector('span').textContent = '卡面工坊 · 已同步';
      }, 2200);
    });
    whenDom(() => document.documentElement.appendChild(host));
  }

  /* ------------------------------------------------------------------ 启动 */

  function boot() {
    if (isApp()) setupApp();
    else if (isLaplace()) setupLaplace();
  }

  if (document.documentElement) boot();
  else {
    const timer = setInterval(() => {
      if (!document.documentElement) return;
      clearInterval(timer);
      boot();
    }, 10);
  }
})();
