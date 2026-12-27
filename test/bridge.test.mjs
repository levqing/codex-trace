import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';
import { setImmediate } from 'node:timers/promises';

const script = await readFile(new URL('../public/bridge.js', import.meta.url), 'utf8');
const id = 'c210c3db-a7c2-4de8-a3cf-76bb414f56c4';

function fixture(origin = 'https://host.example') {
  const sent = [], targets = [], timers = new Set();
  let listener;
  const parent = {
    postMessage(message, target) {
      sent.push(structuredClone(message));
      targets.push(target);
    },
  };
  const window = {
    parent,
    addEventListener(type, fn) { if (type === 'message') listener = fn; },
    removeEventListener(type, fn) { if (type === 'message' && listener === fn) listener = null; },
  };
  runInNewContext(script, {
    window,
    setTimeout(fn) { timers.add(fn); return fn; },
    clearTimeout(fn) { timers.delete(fn); },
  });
  const receive = (data, options) => listener?.({
    source: parent, origin, data: { jsonrpc: '2.0', ...data }, ...options,
  });
  const initialize = async () => {
    receive({ id: sent[0].id, result: { protocolVersion: '2026-01-26', hostCapabilities: { serverTools: {} } } });
    await setImmediate();
  };
  return { api: window.traceBridge.api, receive, initialize, sent, targets, timers };
}

test('bridge initializes once, queues reads and correlates out-of-order host replies', async () => {
  const { api, initialize, sent, targets, receive, timers } = fixture();
  const paths = ['list', 'log/' + id + '?revision=x', 'trace/' + id, 'trace/' + id + '/request%3A0'];
  const answers = Promise.all(paths.map(api));
  assert.equal(sent.length, 1);
  assert.equal(sent[0].method, 'ui/initialize');
  assert.equal(sent[0].params.protocolVersion, '2026-01-26');
  assert.ok(sent[0].params.appInfo.name && sent[0].params.appCapabilities);
  await initialize();
  assert.deepEqual(sent[1], { jsonrpc: '2.0', method: 'ui/notifications/initialized' });
  assert.equal(targets[0], '*');
  assert.ok(targets.slice(1).every(target => target === 'https://host.example'));
  const data = [{ items: [] }, null, { calls: [] }, { text: '仅供组件查看' }];
  for (const i of paths.keys().toArray().reverse()) {
    const call = sent[2 + i];
    assert.equal(call.method, 'tools/call');
    assert.deepEqual(call.params, { name: 'read_trace', arguments: { path: paths[i] } });
    receive({ id: call.id, result: { _meta: { data: data[i] } } });
  }
  assert.deepEqual(await answers, data);
  assert.equal(timers.size, 0);
  assert.equal(sent.length, paths.length + 2);
});

test('only the parent frame at the initialized origin can reply', async () => {
  const { api, initialize, sent, receive } = fixture('null');
  await initialize();
  const answer = api('trace/' + id + '?revision=');
  await setImmediate();
  const call = sent.at(-1);
  const fake = { id: call.id, result: { _meta: { data: '伪造' } } };
  receive(fake, { source: {} });
  receive(fake, { origin: 'https://other.example' });
  receive({ ...fake, jsonrpc: '1.0' });
  receive({ method: 'ui/notifications/tool-result', params: fake.result });
  receive({ id: call.id, result: { _meta: { data: '真实结果' } } });
  assert.equal(await answer, '真实结果');
});

test('tool, protocol and missing private data errors are reported in Chinese', async () => {
  const { api, initialize, sent, receive } = fixture();
  await initialize();
  for (const [reply, pattern] of [
    [{ result: { isError: true, content: [{ type: 'text', text: '找不到会话' }] } }, /找不到会话/],
    [{ error: { code: -32603, message: 'failed' } }, /调用失败/],
    [{ result: { structuredContent: { data: '不能替代私有数据' } } }, /未返回/],
  ]) {
    const answer = api('list');
    await setImmediate();
    receive({ id: sent.at(-1).id, ...reply });
    await assert.rejects(answer, pattern);
  }
  await assert.rejects(api('trace/../auth.json'), /无效/);
  assert.equal(sent.length, 5);
});

test('initialization timeout and teardown settle outstanding requests', async () => {
  const idle = fixture();
  const waiting = idle.api('list');
  for (const expire of idle.timers) expire();
  await assert.rejects(waiting, /连接 Codex 超时/);
  const { api, initialize, sent, receive, timers } = fixture();
  await initialize();
  const answer = api('list');
  await setImmediate();
  receive({ id: 9, method: 'ui/resource-teardown' });
  await assert.rejects(answer, /关闭/);
  await assert.rejects(api('list'), /关闭/);
  assert.equal(timers.size, 0);
  assert.deepEqual(sent.at(-1), { jsonrpc: '2.0', id: 9, result: {} });
});
