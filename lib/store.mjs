import { constants } from 'node:fs';
import { lstat, open, readdir, realpath } from 'node:fs/promises';
import { join, relative, resolve } from 'node:path';

const rollout = /^rollout-[\w.-]+-([\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12})\.jsonl$/i;
const dateParts = [/^\d{4}$/, /^(?:0[1-9]|1[0-2])$/, /^(?:0[1-9]|[12]\d|3[01])$/];
const unavailable = error => ['ENOENT', 'ENOTDIR', 'EACCES', 'EPERM', 'ELOOP'].includes(error.code);
const missing = () => Object.assign(new Error('未找到会话'), { status: 404 });

async function discover(dir, found, depth = 0) {
  const entries = await readdir(dir, { withFileTypes: true });
  await Promise.all(entries.map(async entry => {
    const path = join(dir, entry.name);
    try {
      if (depth < dateParts.length) {
        if (entry.isDirectory() && dateParts[depth].test(entry.name)) {
          await discover(path, found, depth + 1);
        }
        return;
      }
      const match = entry.isFile() && rollout.exec(entry.name);
      if (!match) return;
      const stat = await lstat(path);
      if (!stat.isFile()) return;
      const id = match[1].toLowerCase();
      const updated = stat.mtime.toISOString();
      if (!found.has(id) || found.get(id).updated < updated) {
        found.set(id, { id, path, updated, size: stat.size });
      }
    } catch (error) {
      if (!unavailable(error)) throw error;
    }
  }));
}

// Rollouts are append-only. A replaced/truncated file must not inherit cached rows.
async function readLog(path, previous) {
  const stat = await lstat(path, { bigint: true });
  if (!stat.isFile() || relative(path, await realpath(path)) !== '') throw missing();
  const file = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const current = await file.stat({ bigint: true });
    if (stat.ino !== current.ino || stat.dev !== current.dev) throw missing();
    const key = [path, current.dev, current.ino, current.birthtimeNs].join('|');
    const size = Number(current.size);
    const revision = [current.ino, current.mtimeNs, current.ctimeNs, size].join('-');
    if (previous?.key !== key) previous = null;
    if (previous?.result.revision === revision) return previous;

    // Verify a short overlap in case the writer truncated and regrew between polls.
    const start = previous && size > previous.size ? previous.size : 0;
    const offset = Math.max(0, start - 512);
    const overlap = Buffer.alloc(start - offset);
    if (start) await file.read(overlap, 0, overlap.length, offset);
    if (!start || !previous.tail.equals(overlap)) previous = null;

    const rows = previous ? previous.result.rows.slice(0, previous.complete) : [];
    let malformed = previous?.result.malformed ?? 0;
    let cursor = previous?.cursor ?? 0;
    const parse = (line, partial) => {
      if (!line.trim()) return;
      try {
        const row = JSON.parse(line);
        if (row && typeof row === 'object' && !Array.isArray(row)) {
          rows.push(row);
          return;
        }
      } catch { /* A writer can stop between any two bytes. */ }
      if (!partial) malformed++;
    };
    // Split bytes before decoding. A malformed UTF-8 byte must not move the offset.
    const remainder = [];
    if (cursor < size) {
      const stream = file.createReadStream({ start: cursor, end: size - 1, autoClose: false });
      for await (const chunk of stream) {
        let from = 0;
        for (let end; (end = chunk.indexOf(10, from)) !== -1; from = end + 1) {
          const part = chunk.subarray(from, end);
          const line = remainder.length ? Buffer.concat([...remainder, part]) : part;
          remainder.length = 0;
          cursor += line.length + 1;
          parse(line.toString(), false);
        }
        if (from < chunk.length) remainder.push(chunk.subarray(from));
      }
    }
    // Display complete JSON even without LF, then re-read its bytes on the next append.
    const complete = rows.length;
    if (remainder.length) parse(Buffer.concat(remainder).toString(), true);
    const tail = Buffer.alloc(Math.min(512, size));
    if (size) await file.read(tail, 0, tail.length, size - tail.length);
    return { key, size, cursor, complete, tail, result: { rows, revision, malformed } };
  } finally {
    await file.close();
  }
}

export class SessionStore {
  #home;
  #files = new Map();
  #cache = new Map();
  #pending = new Map();
  #index;
  #listing;

  constructor(codexHome) {
    this.#home = resolve(codexHome);
  }

  list() {
    return this.#listing ??= this.#scan().finally(() => { this.#listing = null; });
  }

  async #scan() {
    const found = new Map();
    const titles = new Map();
    try {
      const home = await realpath(this.#home);
      const dir = join(home, 'sessions');
      if ((await lstat(dir)).isDirectory()) await discover(dir, found);
      this.#index = await readLog(join(home, 'session_index.jsonl'), this.#index);
      for (const { id, thread_name } of this.#index.result.rows) {
        if (typeof id === 'string' && typeof thread_name === 'string') titles.set(id.toLowerCase(), thread_name);
      }
    } catch (error) {
      if (!unavailable(error) && error.status !== 404) throw error;
    }
    this.#files = found;
    for (const id of this.#cache.keys()) if (!found.has(id)) this.#cache.delete(id);
    return Array.from(found.values(), ({ id, updated, size }) => ({ id, title: titles.get(id) ?? '', updated, size }))
      .sort((a, b) => b.updated.localeCompare(a.updated));
  }

  async read(id) {
    const entry = this.#files.get(id);
    if (!entry) throw missing();
    if (this.#pending.has(id)) return this.#pending.get(id);
    const pending = readLog(entry.path, this.#cache.get(id)).then(log => {
      this.#cache.delete(id);
      this.#cache.set(id, log);
      if (this.#cache.size > 2) this.#cache.delete(this.#cache.keys().next().value);
      return log.result;
    }).catch(error => {
      if (unavailable(error)) throw missing();
      throw error;
    }).finally(() => this.#pending.delete(id));
    this.#pending.set(id, pending);
    return pending;
  }
}
