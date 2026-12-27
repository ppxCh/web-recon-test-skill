/*
 * 通用页面测试辅助，适用于基于 Element Plus / Vant 等组件库的页面（类名前缀 el- 或业务组件自定义前缀）。只记录请求，不修改。
 * 注入：browser_execute_script 的 code 传 "$file:<本文件绝对路径>"，整页跳转后要重新注入。
 *
 * __kw.state()                  当前页面：弹窗、提示、加载、表格、分页、异常文字、坏图、横向滚动
 * __kw.net({ bad, since })      接口记录；bad 只看失败和超过 3 秒的，since 从第几条开始
 * __kw.errors                   注入之后的脚本报错
 * __kw.sse                      fetch 方式的 SSE：响应头时间、事件时间（SharedWorker、EventSource 看不到）
 * __kw.fill(选择器, 值)          给输入框填值，Vue 能收到
 * __kw.click(文字, 范围选择器)    只在恰好匹配到一个可见、未禁用的按钮时才点
 * __kw.answer(按钮文字, 弹窗应包含的文字)  只打开了一个弹窗、文字也对得上时才点
 * __kw.visible(选择器)           元素是否真的在屏幕和它的滚动容器里可见
 * __kw.wait(ms) / __kw.until(函数, ms)
 */
(() => {
  if (location.protocol === 'about:') return { wrong: location.href };
  if (window.__kw) return { already: true, host: location.host };

  const qa = (s, root = document) => [...root.querySelectorAll(s)];
  const text = (el) => (el?.innerText ?? el?.textContent ?? '').replace(/\s+/g, ' ').trim();
  const shown = (el) => el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden';
  const disabled = (el) => el.disabled || el.getAttribute('aria-disabled') === 'true' || /disabled/.test(el.className);

  const waiters = {};
  let waitId = 0;
  let worker = null;
  try {
    worker = new Worker(URL.createObjectURL(new Blob(['onmessage=e=>setTimeout(()=>postMessage(e.data.i),e.data.m)'])));
    worker.onmessage = (e) => { waiters[e.data]?.(); delete waiters[e.data]; };
    worker.onerror = () => { worker = null; Object.values(waiters).forEach((r) => r()); };
  } catch (e) { worker = null; } // 页面安全策略禁止时退回普通定时器
  const wait = (ms) => new Promise((r) => {
    if (!worker) { setTimeout(r, ms); return; }
    waiters[++waitId] = r;
    worker.postMessage({ i: waitId, m: ms });
  });
  const until = async (fn, ms = 8000) => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      const v = fn();
      if (v) return v;
      await wait(150);
    }
    return null;
  };

  const kw = (window.__kw = { wait, until, errors: [], sse: [] });
  const calls = [];
  const t0 = Date.now();
  const push = (list, item, max) => { list.push(item); if (list.length > max) list.shift(); };

  // ── 报错 ──
  window.addEventListener('error', (e) => {
    if (e.message) push(kw.errors, `${e.message} @${String(e.filename || '').split('/').pop()}:${e.lineno}`, 50);
  });
  window.addEventListener('unhandledrejection', (e) => push(kw.errors, `Promise: ${e.reason?.message || e.reason}`, 50));
  const rawError = console.error;
  console.error = function (...a) {
    push(kw.errors, a.map((x) => x?.message || String(x)).join(' ').slice(0, 300), 50);
    return rawError.apply(this, a);
  };

  // ── 接口：只记参数名，不记参数值和请求头，避免带出 token ──
  let seq = 0;
  const describe = (method, url, body) => {
    let u;
    try { u = new URL(url, location.href); } catch { return { n: seq++, url: String(url) }; }
    const rec = { n: seq++, at: Math.round((Date.now() - t0) / 1000), method: String(method || 'GET').toUpperCase(), url: u.origin === location.origin ? u.pathname : u.origin + u.pathname };
    const keys = [...u.searchParams.keys()];
    if (typeof body === 'string') { try { keys.push(...Object.keys(JSON.parse(body))); } catch {} }
    if (keys.length) rec.参数名 = [...new Set(keys)].join(',');
    push(calls, rec, 300);
    return rec;
  };
  const summarize = (rec, status, begin, payload) => {
    rec.status = status;
    rec.ms = Date.now() - begin;
    if (payload && typeof payload === 'object') {
      if ('code' in payload) rec.code = payload.code;
      if (payload.success === false) rec.success = false;
      const msg = payload.msg ?? payload.message;
      if (msg) rec.msg = String(msg).slice(0, 80);
      const total = payload.data?.total ?? payload.total;
      if (total !== undefined) rec.total = total;
    }
  };

  const xhr = XMLHttpRequest.prototype;
  const { open, send } = xhr;
  xhr.open = function (m, u) { this.__kwReq = [m, u]; return open.apply(this, arguments); };
  xhr.send = function (body) {
    const rec = describe(...(this.__kwReq || ['', '']), body);
    const begin = Date.now();
    this.addEventListener('loadend', () => {
      let payload = null;
      try { payload = this.responseType === 'json' ? this.response : JSON.parse(this.responseText); } catch {}
      summarize(rec, this.status, begin, payload);
    });
    return send.apply(this, arguments);
  };

  const rawFetch = window.fetch;
  window.fetch = async function (...args) {
    const [input, init] = args;
    const rec = describe(init?.method || input?.method, input?.url || input, init?.body);
    const begin = Date.now();
    let res;
    try {
      res = await rawFetch.apply(this, args);
    } catch (e) {
      rec.status = e.name;
      rec.ms = Date.now() - begin;
      throw e;
    }
    summarize(rec, res.status, begin);
    const type = res.headers.get('content-type') || '';
    if (/event-stream/.test(type) && res.body) {
      const stream = { url: rec.url, 响应头毫秒: rec.ms, 事件毫秒: [], 结束: null };
      push(kw.sse, stream, 30);
      (async () => {
        try {
          const reader = res.clone().body.getReader();
          for (;;) {
            const { done } = await reader.read();
            if (done) { stream.结束 = 'closed'; break; }
            push(stream.事件毫秒, Date.now() - begin, 60);
          }
        } catch (e) { stream.结束 = e.name; }
      })();
    } else if (/json/.test(type)) {
      res.clone().json().then((p) => { const ms = rec.ms; summarize(rec, res.status, begin, p); rec.ms = ms; }).catch(() => {});
    }
    return res;
  };

  // 业务码各项目不同，0、200、'0000' 这类都算成功，其余列出来由人判断
  const okCode = (c) => c === undefined || c === null || c === true || /^(0+|200|success|ok)$/i.test(String(c));
  kw.net = ({ bad = false, since = 0 } = {}) => calls.filter((r) => r.n >= since
    && (!bad || !(r.status >= 200 && r.status < 400) || !okCode(r.code) || r.success === false || r.ms > 3000));

  // ── 页面状态 ──
  const DIALOG = '.el-dialog, .el-drawer, .el-message-box, .el-popconfirm, [class*="modal-dialog"]';
  const dialogs = () => qa(DIALOG).filter(shown).filter((d, _, all) => !all.some((o) => o !== d && o.contains(d)));
  const buttons = (root) => qa('button, [role="button"], .el-button', root).filter(shown);

  kw.state = () => {
    const main = document.body ? text(document.body) : '';
    const sizes = document.documentElement;
    return {
      url: location.pathname + location.hash.split('?')[0],
      渲染中: document.visibilityState === 'visible',
      弹窗: dialogs().map((d) => ({ 文字: text(d).slice(0, 400), 按钮: buttons(d).map((b) => text(b) + (disabled(b) ? '（禁用）' : '')).filter(Boolean) })),
      提示: qa('.el-message, .el-notification').filter(shown).map(text),
      表单错误: qa('.el-form-item__error').filter(shown).map(text),
      加载中: qa('.el-loading-mask, .el-skeleton, [class*="loading-overlay"]').filter(shown).length,
      表格行数: qa('.el-table').filter(shown).map((t) => qa('.el-table__body .el-table__row', t).length),
      空状态: qa('.el-empty, .el-table__empty-block').filter(shown).length,
      分页: qa('.el-pagination').filter(shown).map((p) => `${text(p.querySelector('.el-pagination__total'))} 第${text(p.querySelector('.el-pager .is-active'))}页`),
      异常文字: [...new Set(main.match(/\b(undefined|null|NaN|Invalid Date)\b|\[object \w+\]|\{@?[\w.]+\}/g) || [])],
      坏图: qa('img').filter((i) => shown(i) && i.complete && !i.naturalWidth).map((i) => i.src.split('?')[0].slice(-80)),
      横向滚动: sizes.scrollWidth > sizes.clientWidth + 1,
      报错数: kw.errors.length,
      失败或慢接口数: kw.net({ bad: true }).filter((r) => r.status !== undefined).length,
    };
  };

  // ── 操作 ──
  kw.fill = async (selector, value) => {
    const found = qa(selector).filter(shown);
    if (found.length !== 1) return { err: `匹配到 ${found.length} 个输入框，需要恰好 1 个` };
    const el = found[0].matches('input, textarea') ? found[0] : found[0].querySelector('input, textarea');
    if (!el) return { err: '里面没有输入框' };
    if (disabled(el) || el.readOnly) return { err: '输入框禁用或只读' };
    const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    await wait(200);
    return { value: el.value, 一致: el.value === String(value) };
  };

  const press = async (matches, label) => {
    if (matches.length !== 1) return { err: `“${label}”匹配到 ${matches.length} 个，需要恰好 1 个，没有点击` };
    if (disabled(matches[0])) return { err: `“${label}”是禁用状态，没有点击` };
    const since = seq;
    matches[0].click();
    await wait(800);
    return { 已点击: label, 新请求: kw.net({ since }), 弹窗: kw.state().弹窗, 提示: kw.state().提示 };
  };

  kw.click = async (label, scope) => {
    if (dialogs().length && !scope) return { err: '有弹窗打开，用 answer 处理，或指定范围' };
    const roots = scope ? qa(scope).filter(shown) : [document];
    if (roots.length !== 1) return { err: `范围匹配到 ${roots.length} 个，需要恰好 1 个` };
    return press(buttons(roots[0]).filter((b) => text(b) === label), label);
  };

  kw.answer = async (label, expected) => {
    if (!expected) return { err: '必须写明弹窗里应包含的文字，例如数据名称' };
    const open = dialogs();
    if (open.length !== 1) return { err: `打开了 ${open.length} 个弹窗，需要恰好 1 个，没有点击` };
    if (!text(open[0]).includes(expected)) return { err: '弹窗文字不符，没有点击', 文字: text(open[0]).slice(0, 400) };
    return press(buttons(open[0]).filter((b) => text(b) === label), label);
  };

  kw.visible = (selector) => {
    const found = qa(selector);
    if (found.length !== 1) return { err: `匹配到 ${found.length} 个` };
    const r = found[0].getBoundingClientRect();
    let top = 0;
    let bottom = innerHeight;
    let box = null;
    for (let p = found[0].parentElement; p && p !== document.body; p = p.parentElement) {
      if (/(auto|scroll|hidden)/.test(getComputedStyle(p).overflowY)) {
        const b = p.getBoundingClientRect();
        top = Math.max(top, b.top);
        bottom = Math.min(bottom, b.bottom);
        if (!box && p.scrollHeight > p.clientHeight + 1) box = p;
      }
    }
    return {
      可见: r.height > 0 && r.top >= top - 1 && r.bottom <= bottom + 1,
      元素: [Math.round(r.top), Math.round(r.bottom)],
      可视范围: [Math.round(top), Math.round(bottom)],
      滚动容器: box ? { 类名: box.className, 已滚动: Math.round(box.scrollTop), 可滚动: box.scrollHeight - box.clientHeight } : null,
    };
  };

  return { installed: true, host: location.host };
})()
