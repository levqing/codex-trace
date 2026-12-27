import childProcess from 'node:child_process';
import { lstat, mkdtemp, readdir, readFile, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { promisify } from 'node:util';

const uuid = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;
const failure = (message, status = 422) => Object.assign(new Error(message), { status });
const missing = () => failure('未找到该请求记录', 404);

async function inspect(path, directory = false) {
  const info = await lstat(path, { bigint: true });
  if (!(directory ? info.isDirectory() : info.isFile()) || relative(path, await realpath(path))) {
    throw failure('记录目录中存在链接或异常文件');
  }
  return info;
}

async function manifest(dir) {
  const path = join(dir, 'manifest.json');
  await inspect(dir, true);
  await inspect(path);
  const meta = JSON.parse(await readFile(path, 'utf8'));
  if (![1, 3].includes(meta?.schema_version) || typeof meta.trace_id !== 'string' || !uuid.test(meta.trace_id) ||
      typeof meta.root_thread_id !== 'string' || !uuid.test(meta.root_thread_id) ||
      meta.raw_event_log !== 'trace.jsonl' || meta.payloads_dir !== 'payloads') {
    throw failure('请求记录的清单格式不受支持');
  }
  return { id: meta.trace_id, threadId: meta.root_thread_id, schema: meta.schema_version, dir };
}

async function readState(path, entry) {
  const state = JSON.parse(await readFile(path, 'utf8'));
  if (state?.schema_version !== (entry.schema === 1 ? 1 : 4) ||
      state.trace_id !== entry.id || state.root_thread_id !== entry.threadId) {
    throw failure('请求记录的状态版本或会话 ID 不匹配');
  }
  return state;
}

async function reduce(entry, executable) {
  const exe = typeof executable === 'string' ? executable : executable?.[entry.schema];
  if (typeof exe !== 'string' || !isAbsolute(exe)) throw failure('缺少支持 debug trace-reduce 的 Codex 可执行文件');
  await inspect(join(entry.dir, 'payloads'), true).catch(error => {
    if (error.code !== 'ENOENT') throw error;
  });
  const temp = await mkdtemp(join(tmpdir(), 'codex-reduce-'));
  try {
    const output = join(temp, 'state.json');
    const env = { ...process.env, CODEX_HOME: temp };
    delete env.CODEX_ROLLOUT_TRACE_ROOT;
    await promisify(childProcess.execFile)(exe, ['debug', 'trace-reduce', entry.dir, '--output', output], {
      cwd: temp, windowsHide: true, timeout: 30000, env,
    });
    await inspect(output);
    return await readState(output, entry);
  } catch (error) {
    if (error.status) throw error;
    if (error.stderr?.includes('unsupported manifest schema')) {
      throw failure('Codex 版本不匹配，请使用录制这份请求记录的 Codex 可执行文件');
    }
    throw failure('无法还原请求记录，请检查 Codex 是否支持 debug trace-reduce，或等待记录写入完成后重试');
  } finally {
    await rm(temp, { recursive: true, force: true, maxRetries: 3 });
  }
}

export class TraceStore {
  #root;
  #exe;
  #files = new Map();
  #pending = new Map();
  #cache;
  #listing;

  constructor(root, exe) {
    this.#root = resolve(root);
    this.#exe = exe;
  }

  list() {
    return this.#listing ??= this.#scan().finally(() => { this.#listing = null; });
  }

  async #scan() {
    const found = new Map();
    try {
      await inspect(this.#root, true);
      const entries = await readdir(this.#root, { withFileTypes: true });
      await Promise.all(entries.map(async item => {
        if (!item.isDirectory() || !/^trace-[\w.-]+$/.test(item.name)) return;
        try {
          const entry = await manifest(join(this.#root, item.name));
          const info = await inspect(join(entry.dir, 'trace.jsonl'));
          const updated = info.mtime.toISOString();
          if (!found.has(entry.id) || found.get(entry.id).updated < updated) {
            found.set(entry.id, { ...entry, updated, size: Number(info.size) });
          }
        } catch { /* Ignore incomplete, unsupported or inaccessible bundles. */ }
      }));
    } catch (error) {
      if (error.code !== 'ENOENT') throw failure('无法读取请求记录目录，请检查路径和访问权限');
    }
    this.#files = found;
    return Array.from(found.values(), ({ id, threadId, updated, size }) => ({ id, threadId, updated, size }))
      .sort((a, b) => b.updated.localeCompare(a.updated));
  }

  async read(id) {
    const entry = this.#files.get(id);
    if (!entry) throw missing();
    if (this.#pending.has(id)) return this.#pending.get(id);
    const pending = this.#load(entry).catch(error => {
      if (error.status) throw error;
      if (error.code === 'ENOENT') throw missing();
      throw failure('无法读取请求记录，请检查文件格式和访问权限');
    }).finally(() => this.#pending.delete(id));
    this.#pending.set(id, pending);
    return pending;
  }

  async #load(entry) {
    const { dir, id, threadId } = entry;
    const info = await inspect(join(dir, 'trace.jsonl'));
    const revision = [id, info.ino, info.size, info.mtimeNs, info.ctimeNs].join('-');
    if (this.#cache?.revision === revision && this.#cache.dir === dir) return this.#cache;
    const current = await manifest(dir);
    if (current.id !== id || current.threadId !== threadId || current.schema !== entry.schema) throw missing();

    const path = join(dir, 'state.json');
    let state;
    try {
      const saved = await inspect(path);
      if (saved.mtimeNs >= info.mtimeNs) state = await readState(path, entry);
    } catch (error) {
      if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error;
    }
    state ??= await reduce(entry, this.#exe);
    return this.#cache = { state, revision, dir };
  }
}
