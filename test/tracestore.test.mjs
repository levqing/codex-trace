import { test } from 'node:test';
import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import { appendFile, lstat, mkdir, mkdtemp, readdir, rm, symlink, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { TraceStore } from '../lib/tracestore.mjs';

const id = 'c210c3db-a7c2-4de8-a3cf-76bb414f56c4';
const threadId = '01a2a44a-cf0b-7aa2-990f-de7e3a46e2ea';
const other = '01a2a44c-0b34-75b1-bae8-0db193e7d657';
const state = { schema_version: 4, trace_id: id, root_thread_id: threadId };

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'trace-test-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const bundle = async (name, extra = {}) => {
    const dir = join(root, name);
    await mkdir(dir, { recursive: true });
    const manifest = { ...state, schema_version: 3, raw_event_log: 'trace.jsonl', payloads_dir: 'payloads', ...extra };
    await writeFile(join(dir, 'manifest.json'), JSON.stringify(manifest));
    await writeFile(join(dir, 'trace.jsonl'), '{}\n');
    return dir;
  };
  const dir = await bundle('trace-main');
  return { dir, root, bundle, log: join(dir, 'trace.jsonl'), saved: join(dir, 'state.json') };
}

test('list accepts only supported direct bundles and read prefers a current saved state', async t => {
  const { dir, root, bundle, log, saved } = await fixture(t);
  await utimes(log, 10000, 10000);
  await writeFile(saved, JSON.stringify(state));
  const legacy = await bundle('trace-legacy', { schema_version: 1, trace_id: other });
  await writeFile(join(legacy, 'state.json'), JSON.stringify({ ...state, schema_version: 1, trace_id: other }));
  await bundle('trace-bad', { raw_event_log: '../trace.jsonl' });
  await bundle('trace-unknown', { schema_version: 2 });
  await bundle('trace-unsafe', { trace_id: '../trace-main' });
  await bundle('other/trace-nested', { trace_id: threadId });
  const store = new TraceStore(root);
  const entries = await store.list();
  assert.deepEqual(entries.map(x => x.id), [other, id]);
  assert.deepEqual(entries[1], { id, threadId, updated: new Date(10000000).toISOString(), size: 3 });
  const snapshot = await store.read(id);
  assert.equal(snapshot.dir, dir);
  assert.deepEqual(snapshot.state, state);
  assert.equal((await store.read(other)).state.schema_version, 1);
  await assert.rejects(store.read('../trace-main'), { status: 404 });
});

test('reduce deduplicates reads, runs once per log change and removes the temporary output', async t => {
  const { root, dir, log, saved } = await fixture(t);
  await writeFile(saved, '{}');
  await utimes(saved, 10000, 10000);
  const exe = join(root, 'trusted-codex.exe');
  const store = new TraceStore(root, { 3: exe });
  const original = childProcess.execFile;
  t.after(() => { childProcess.execFile = original; });
  childProcess.execFile = t.mock.fn((program, args, options, done) => {
    const output = args[4];
    assert.equal(program, exe);
    assert.deepEqual(args.slice(0, 4), ['debug', 'trace-reduce', dir, '--output']);
    assert.equal(dirname(output), options.cwd);
    assert.notEqual(dirname(output), dir);
    writeFile(output, JSON.stringify(state)).then(() => done(null, ''), done);
  });
  await store.list();
  const [first, second] = await Promise.all([store.read(id), store.read(id)]);
  assert.equal(first, second);
  assert.equal(await store.read(id), first);
  assert.equal(childProcess.execFile.mock.callCount(), 1);
  await appendFile(log, '{}\n');
  assert.notEqual((await store.read(id)).revision, first.revision);
  assert.equal(childProcess.execFile.mock.callCount(), 2);
  for (const call of childProcess.execFile.mock.calls) {
    await assert.rejects(lstat(call.arguments[2].cwd), { code: 'ENOENT' });
  }
  assert.deepEqual((await readdir(dir)).sort(), ['manifest.json', 'state.json', 'trace.jsonl']);
});

test('invalid executable, failed reduction and mismatched state return Chinese errors', async t => {
  const { root, saved } = await fixture(t);
  for (const exe of ['codex.exe', join(root, 'missing.exe')]) {
    const store = new TraceStore(root, exe);
    await store.list();
    await assert.rejects(store.read(id), { status: 422, message: /Codex/ });
  }
  await writeFile(saved, JSON.stringify({ ...state, trace_id: other }));
  const store = new TraceStore(root);
  await store.list();
  await assert.rejects(store.read(id), { status: 422, message: /不匹配/ });
});

test('links to bundles and replacement directory links are refused', async t => {
  const { root, dir, bundle } = await fixture(t);
  const target = await bundle('elsewhere', { trace_id: other });
  const kind = process.platform === 'win32' ? 'junction' : 'dir';
  await symlink(target, join(root, 'trace-link'), kind);
  const store = new TraceStore(root);
  assert.deepEqual((await store.list()).map(entry => entry.id), [id]);
  await rm(dir, { recursive: true });
  await symlink(target, dir, kind);
  await assert.rejects(store.read(id), { status: 422 });
});
