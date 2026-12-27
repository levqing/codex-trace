import { test } from 'node:test';
import assert from 'node:assert/strict';
import { appendFile, mkdir, mkdtemp, rm, symlink, unlink, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SessionStore } from '../lib/store.mjs';

const id = '01a20000-0000-7000-8000-000000000001';
const other = '01a20000-0000-7000-8000-000000000002';
const name = uuid => `rollout-2026-12-23T09-08-07-${uuid}.jsonl`;

async function fixture(t) {
  const home = await mkdtemp(join(tmpdir(), 'codex-test-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const dir = join(home, 'sessions', '2026', '12', '23');
  await mkdir(dir, { recursive: true });
  return { home, dir, path: join(dir, name(id)), store: new SessionStore(home) };
}

test('list only exposes valid rollouts, newest first, and refreshes titles', async t => {
  const { home, dir, path, store } = await fixture(t);
  assert.deepEqual(await store.list(), []);
  await writeFile(path, '{}\n');
  await utimes(path, 10000, 10000);
  await writeFile(join(dir, name(other)), '{"value":2}\n');
  await writeFile(join(dir, name('invalid')), '{}\n');
  const index = join(home, 'session_index.jsonl');
  await writeFile(index, JSON.stringify({ id, thread_name: '会话一' }) + '\n');
  const [list, same] = await Promise.all([store.list(), store.list()]);
  assert.deepEqual(list, same);
  assert.deepEqual(list.map(x => x.id), [other, id]);
  assert.deepEqual(list[1], { id, title: '会话一', size: 3, updated: new Date(10000000).toISOString() });
  assert.equal(list[0].title, '');
  await appendFile(index, JSON.stringify({ id, thread_name: '新标题' }));
  assert.equal((await store.list())[1].title, '新标题');
  await assert.rejects(store.read('../session_index.jsonl'), { status: 404 });
  await assert.rejects(store.read('invalid'), { status: 404 });
  const [one, two] = await Promise.all([store.read(id), store.read(other)]);
  assert.deepEqual(one.rows, [{}]);
  assert.deepEqual(two.rows, [{ value: 2 }]);
});

test('read resumes after a split UTF-8 character, ignores malformed lines and keeps stable snapshots', async t => {
  const { path, store } = await fixture(t);
  const partial = Buffer.from('{"text":"消息"}');
  await writeFile(path, '{"a":1}\r\ninvalid\n\nnull\n');
  await appendFile(path, partial.subarray(0, 10));
  await store.list();
  const [before, concurrent] = await Promise.all([store.read(id), store.read(id)]);
  assert.equal(before, concurrent);
  assert.equal(before.malformed, 2);
  assert.deepEqual(before.rows, [{ a: 1 }]);
  assert.equal(before, await store.read(id));
  await appendFile(path, partial.subarray(10));
  const after = await store.read(id);
  assert.notEqual(after.revision, before.revision);
  assert.equal(after.malformed, 2);
  assert.deepEqual(after.rows, [{ a: 1 }, { text: '消息' }]);
  assert.equal(before.rows.length, 1);
  await appendFile(path, '\n{"b":2}\n');
  const last = await store.read(id);
  assert.deepEqual(last.rows, [{ a: 1 }, { text: '消息' }, { b: 2 }]);
  assert.equal(before.rows[0], last.rows[0]);
});

test('read handles truncation, regrowth and removal', async t => {
  const { path, store } = await fixture(t);
  await writeFile(path, '{"old":1}\n');
  await store.list();
  assert.deepEqual((await store.read(id)).rows, [{ old: 1 }]);
  await writeFile(path, '{}\n');
  assert.deepEqual((await store.read(id)).rows, [{}]);
  await writeFile(path, '{"new":1}\n');
  assert.deepEqual((await store.read(id)).rows, [{ new: 1 }]);
  await unlink(path);
  await assert.rejects(store.read(id), { status: 404 });
  assert.deepEqual(await store.list(), []);
});

test('large rows and damaged bytes keep the next append aligned', async t => {
  const { path, store } = await fixture(t);
  const row = { text: '中文'.repeat(30000) };
  await writeFile(path, Buffer.from([255, 10]));
  await appendFile(path, JSON.stringify(row) + '\n');
  await store.list();
  const first = await store.read(id);
  assert.equal(first.malformed, 1);
  assert.deepEqual(first.rows, [row]);
  await appendFile(path, '{}\n');
  assert.deepEqual((await store.read(id)).rows, [row, {}]);
});

test('directory links cannot redirect an already indexed path', async t => {
  const { home, dir, path, store } = await fixture(t);
  await writeFile(path, '{}\n');
  await store.list();
  const outside = join(home, 'elsewhere');
  await mkdir(outside);
  await writeFile(join(outside, name(id)), '{"outside":true}\n');
  await rm(dir, { recursive: true });
  await symlink(outside, dir, process.platform === 'win32' ? 'junction' : 'dir');
  await assert.rejects(store.read(id), { status: 404 });
  assert.deepEqual(await store.list(), []);
});
