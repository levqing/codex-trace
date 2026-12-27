// MCP Apps runs this script in a sandbox. The only data route is the parent frame.
(() => {
  'use strict';
  const host = window.parent;
  const pending = new Map();
  let sequence = 0, origin, closed = false;

  function send(message) {
    // The sandbox proxy can have an opaque origin. Pin web origins after initialization.
    const target = /^https?:\/\//.test(origin) ? origin : '*';
    host.postMessage({ jsonrpc: '2.0', ...message }, target);
  }

  function request(method, params) {
    return new Promise((resolve, reject) => {
      if (closed) return reject(new Error('插件已关闭，请重新打开'));
      const id = ++sequence;
      const starting = method === 'ui/initialize';
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(starting ? '连接 Codex 超时，请重新打开插件' : '读取请求记录超时，请重试'));
      }, starting ? 15000 : 45000);
      pending.set(id, { resolve, reject, timer });
      try {
        send({ id, method, params });
      } catch {
        pending.delete(id);
        clearTimeout(timer);
        reject(new Error('无法与 Codex 通信，请重新打开插件'));
      }
    });
  }

  function receive(event) {
    const m = event.data;
    if (event.source !== host || (origin !== undefined && event.origin !== origin) ||
        m?.jsonrpc !== '2.0' || m.id == null) return;
    if (m.method) {
      if (m.method === 'ping') send({ id: m.id, result: {} });
      if (m.method === 'ui/resource-teardown') {
        closed = true;
        window.removeEventListener('message', receive);
        for (const task of pending.values()) {
          clearTimeout(task.timer);
          task.reject(new Error('插件已关闭'));
        }
        pending.clear();
        send({ id: m.id, result: {} });
      }
      return;
    }
    const task = pending.get(m.id);
    if (!task || (!('result' in m) && !m.error)) return;
    pending.delete(m.id);
    clearTimeout(task.timer);
    if (m.error) return task.reject(new Error('Codex 调用失败（' + (m.error.message || '未知错误') + '）'));
    origin = event.origin;
    task.resolve(m.result);
  }

  window.addEventListener('message', receive);
  const ready = request('ui/initialize', {
    protocolVersion: '2026-01-26',
    appInfo: { name: 'Codex Trace', version: '1.1.0' },
    appCapabilities: { availableDisplayModes: ['inline', 'fullscreen'] },
  }).then(result => {
    if (!result || typeof result !== 'object' || closed) throw new Error('Codex 未能初始化插件');
    send({ method: 'ui/notifications/initialized' });
  }).catch(error => error);

  async function api(path) {
    if (typeof path !== 'string' || !/^(?:list|(?:log|trace)\/[\w-]+(?:\?revision=[\w.%:-]*|\/[\w%:-]+)?)$/.test(path)) {
      throw new Error('请求记录路径无效');
    }
    const error = await ready;
    if (error) throw error;
    const result = await request('tools/call', { name: 'read_trace', arguments: { path } });
    if (result?.isError) {
      const text = result._meta?.error || result.content?.find?.(item => item?.type === 'text')?.text;
      throw new Error(text ? '读取记录失败（' + text + '）' : '读取记录失败');
    }
    if (!Object.hasOwn(result?._meta ?? {}, 'data')) throw new Error('Codex 未返回插件所需的记录数据');
    return result._meta.data;
  }

  window.traceBridge = Object.freeze({ api });
})();
