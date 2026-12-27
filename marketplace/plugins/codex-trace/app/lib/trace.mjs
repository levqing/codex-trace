import { readFile, realpath, lstat } from 'node:fs/promises';
import { join, relative } from 'node:path';
import * as zlib from 'node:zlib';
import { promisify } from 'node:util';

const limit = 96 * 1024 * 1024;
const missing = () => new Error('未录制、已截断或尚未写完');
const values = o => Object.values(o || {});
const stamp = n => Number.isFinite(n) && Math.abs(n) <= 8.64e15 ? new Date(n).toISOString() : '';
const json = x => typeof x === 'string' ? x : JSON.stringify(x ?? '', null, 2);

async function payloadFile(dir, name) {
  const file = join(dir, 'payloads', name);
  const stat = await lstat(file);
  if (!stat.isFile() || stat.size > limit || relative(file, await realpath(file))) throw missing();
  return readFile(file);
}

// A live shard may end at a Zstd flush point. Only consume complete records.
async function shard(dir, num) {
  if (!Number.isSafeInteger(num) || num < 1) throw missing();
  if (!zlib.zstdDecompress) throw new Error('读取 Zstandard 需要 Node.js 22.15+ 或 24+');
  const data = await payloadFile(dir, String(num).padStart(6,'0')+'.zst');
  const buf = await promisify(zlib.zstdDecompress)(data, {
    finishFlush: zlib.constants.ZSTD_e_flush, maxOutputLength: limit
  });
  const records = new Map();
  for (let i=0; i+10<=buf.length;) {
    const n = buf.readUInt16LE(i), len = Number(buf.readBigUInt64LE(i+2));
    const start = i+10+n;
    if (start+len > buf.length) break;
    records.set(buf.toString('utf8',i+10,start),buf.subarray(start,start+len));
    i = start+len;
  }
  return records;
}

export function payloadReader({dir, state}) {
  const cache = new Map();
  async function read(ref, depth=0) {
    if (!ref || depth>8 || ref.omission || ref.truncation) throw missing();
    if (ref.path && /^payloads\/\d+\.json$/.test(ref.path)) {
      return JSON.parse(await payloadFile(dir, ref.path.slice(9)));
    }
    if (!cache.has(ref.shard)) {
      if (cache.size>=3) cache.delete(cache.keys().next().value);
      cache.set(ref.shard, shard(dir,ref.shard));
    }
    const bytes = (await cache.get(ref.shard)).get(ref.raw_payload_id);
    if (!bytes) throw missing();
    const data = JSON.parse(bytes);
    if (!ref.parts?.length) return data;
    if (!Array.isArray(data) || data.length !== ref.parts.length+1 || data.some(x=>typeof x!=='string')) throw missing();
    let merged = data[0];
    for (let i=0;i<ref.parts.length;i++) {
      const child = await read(ref.parts[i],depth+1);
      merged += JSON.stringify(child)+data[i+1];
      if (merged.length>limit) throw missing();
    }
    return JSON.parse(merged);
  }
  return (id, kind) => {
    const ref = state.raw_payloads?.[id];
    if (ref?.kind?.type !== kind) throw missing();
    return read(ref);
  };
}

function text(item) {
  return (item?.body?.parts || []).map(p => p.text ?? p.source ?? p.summary ?? '['+p.type+']').join('\n');
}

const context = /^\s*(?:<environment_context>|<permissions instructions>|# AGENTS\.md instructions for |<INSTRUCTIONS>)/;
const belongs = (obj, thread) => obj && (!thread || !obj.thread_id || obj.thread_id === thread);
const scoped = (thread, id) => (thread || '') + '\0' + id;
const itemTime = item => stamp(item?.accepted_at_unix_ms) || stamp(item?.first_seen_at_unix_ms);
const marker = time => ({role:'context', kind:'compaction', text:'上下文已压缩', time});
const toolName = (tool, cell, source) => tool?.kind?.name || tool?.summary?.label || tool?.kind?.tool ||
  tool?.kind?.type || (cell ? 'exec' : source?.kind);

function timing(execution) {
  const start = execution?.started_at_unix_ms, end = execution?.ended_at_unix_ms;
  const startTime = stamp(start), endTime = stamp(end);
  return {startTime, endTime, duration:startTime && endTime && end >= start ? end-start : null};
}

function preview(s, tool) {
  const summary = tool?.summary;
  const op = s.terminal_operations?.[tool?.terminal_operation_id ?? summary?.operation_id];
  const terminal = op?.result;
  const output = terminal?.formatted_output ?? (terminal && [terminal.stdout, terminal.stderr].filter(Boolean).join('\n'));
  return {
    text:json(summary?.input_preview ?? op?.request?.display_command ?? op?.request?.stdin ??
      summary?.message_preview ?? summary?.target_agent_path ?? ''),
    result:summary?.output_preview != null ? json(summary.output_preview) : output?.slice(0,2048)
  };
}

// A model call ID is scoped to a thread. A runtime tool ID can differ, and
// older traces represent an exec dispatch by its code cell alone.
function projection(s) {
  const byItem = new Map(), byCall = new Map(), cellByItem = new Map(), cellByCall = new Map();
  for (const [id, tool] of Object.entries(s.tool_calls || {})) {
    for (const key of [...(tool.model_visible_call_item_ids || []), ...(tool.model_visible_output_item_ids || [])]) {
      byItem.set(key,tool);
    }
    byCall.set(scoped(tool.thread_id, tool.model_visible_call_id || id), tool);
  }
  for (const cell of values(s.code_cells)) {
    for (const key of [cell.source_item_id, ...(cell.output_item_ids || [])]) if (key) cellByItem.set(key,cell);
    if (cell.model_visible_call_id) cellByCall.set(scoped(cell.thread_id, cell.model_visible_call_id), cell);
  }

  return (c, inputIds = []) => {
    const thread = c.thread_id, details = [], used = new Set();
    const owned = obj => belongs(obj,thread) ? obj : undefined;
    const item = id => owned(s.conversation_items?.[id]);
    const lookup = (map,id) => id && (map.get(scoped(thread,id)) ?? map.get(scoped(null,id)));

    function toolRow(id, tool, cell, source, parentId = null) {
      if (id && used.has(id)) return;
      if (id) used.add(id);
      const name = toolName(tool,cell,source);
      const execution = tool?.execution ?? cell?.execution;
      const {startTime, endTime, duration} = timing(execution);
      const ids = tool?.model_visible_output_item_ids?.length ? tool.model_visible_output_item_ids : cell?.output_item_ids;
      const observations = (ids || []).map(item).filter(Boolean);
      const visible = observations.length ? observations.map(text).join('\n') : undefined;
      const fallback = preview(s,tool);
      const row = {
        role:'tool', name, call_id:id, text:text(source) || cell?.source_js || fallback.text,
        result:visible ?? fallback.result, time:startTime, resultTime:endTime, duration,
        status:execution?.status ?? cell?.runtime_status ?? 'unknown', children:[]
      };
      if (id) details.push({id, parentId, row, tool, visible});
      for (const nestedId of cell?.nested_tool_call_ids || []) {
        const nested = owned(s.tool_calls?.[nestedId]);
        if (!nested) continue;
        const child = toolRow(nestedId,nested,null,null,id);
        if (child) row.children.push(child);
      }
      return row;
    }

    function message(key, incoming) {
      const source = item(key), cellFromItem = owned(cellByItem.get(key));
      if (!source && !cellFromItem) return;
      if (source?.kind === 'compaction_marker') return marker(itemTime(source));
      if (source) {
        if (source.kind === 'reasoning' || !['tool','user','assistant'].includes(source.role)) return;
        if (!source.call_id && !source.kind?.endsWith('_call') && !cellFromItem) {
          if (source.channel === 'analysis') return;
          const body = text(source);
          if (source.role === 'user' && context.test(body)) return;
          return {role:source.role, text:body, phase:source.channel, time:itemTime(source)};
        }
      }
      const callId = source?.call_id ?? cellFromItem?.model_visible_call_id;
      const tool = owned(byItem.get(key)) ?? lookup(byCall,callId);
      const cell = cellFromItem ?? owned(s.code_cells?.[tool?.started_code_cell_id]) ?? lookup(cellByCall,callId);
      if (incoming) {
        return {role:'tool', call_id:callId, text:text(source), time:itemTime(source),
          name:toolName(tool,cell,source),
          status:tool?.execution?.status ?? cell?.execution?.status, resultTime:stamp((tool ?? cell)?.execution?.ended_at_unix_ms)};
      }
      return toolRow(callId ?? tool?.tool_call_id,tool,cell,source);
    }

    const input = inputIds.map(id=>message(id,true)).filter(Boolean);
    const output = (c.response_item_ids || []).map(id=>message(id,false)).filter(Boolean);
    for (const id of c.tool_call_ids_started_by_response || []) {
      const tool = owned(s.tool_calls?.[id]);
      if (!tool || tool.requester?.type === 'code_cell') continue;
      const callId = tool.model_visible_call_id ?? id;
      const row = toolRow(callId,tool,lookup(cellByCall,callId));
      if (row) output.push(row);
    }
    return {input,output,details};
  };
}

export function traceSummary(s) {
  const turns = new Map(), seen = new Map(), project = projection(s);
  const ordered = values(s.inference_calls).sort((a,b)=>a.execution?.started_seq-b.execution?.started_seq);
  const checkpoints = values(s.compactions).sort((a,b)=>b.installed_at_unix_ms-a.installed_at_unix_ms);
  const calls = ordered.map(c=>{
    const turn = scoped(c.thread_id,c.codex_turn_id);
    if (!turns.has(turn)) turns.set(turn, turns.size+1);
    if (!seen.has(c.thread_id)) seen.set(c.thread_id,new Set());
    const history = seen.get(c.thread_id);
    const fresh = (c.request_item_ids || []).filter(id=>!history.has(id));
    const {input,output} = project(c,fresh);
    // A checkpoint's structural marker may be absent from the wire input.
    for (const point of checkpoints) {
      if (!belongs(point,c.thread_id) || history.has(point.marker_item_id) ||
          !Number.isFinite(point.installed_at_unix_ms) ||
          !(point.installed_at_unix_ms <= c.execution?.started_at_unix_ms) ||
          (fresh.includes(point.marker_item_id) && s.conversation_items?.[point.marker_item_id]?.kind === 'compaction_marker')) continue;
      input.unshift(marker(stamp(point.installed_at_unix_ms)));
      history.add(point.marker_item_id);
    }
    for (const id of [...fresh,...(c.response_item_ids || [])]) history.add(id);
    const usage = c.usage ? {...c.usage,total_tokens:c.usage.total_tokens ?? c.usage.input_tokens+c.usage.output_tokens} : null;
    const times = timing(c.execution);
    return { turn:turns.get(turn), time:times.startTime, ...times, model:c.model, id:c.response_id || '',
      requestId:c.inference_call_id, thread:c.thread_id, source:'trace', status:c.execution?.status, usage,
      compacted:input.some(row=>row.kind==='compaction'), input,output };
  });
  return { model:calls[0]?.model || '', recording:s.recording_status, calls };
}

function displayed(result) {
  const value = result.response_item?.output ?? result.error ?? result.value ?? result.output ?? result;
  if (Array.isArray(value) && value.every(part=>typeof part?.text === 'string')) return value.map(p=>p.text).join('\n');
  return json(value);
}

// Fetch the actual transport input on demand. The reduced request_item_ids
// can include previous history even when the wire request only sent a delta.
export async function traceDetail(bundle, requestId) {
  const s = bundle.state, c = s.inference_calls?.[requestId];
  if (!c || c.inference_call_id !== requestId) throw Object.assign(new Error('未找到请求'),{status:404});
  const read = payloadReader(bundle), warnings = [];
  async function get(id, kind, label) {
    if (!id) return null;
    try { return await read(id,kind); }
    catch(e) {
      warnings.push(label + '无法读取' + (e.message.startsWith('读取 Zstandard') ? '，'+e.message : '，文件可能不完整或格式不受支持'));
      return null;
    }
  }
  const request = await get(c.raw_request_payload_id,'inference_request','请求体');
  const response = await get(c.raw_response_payload_id,'inference_response','响应');
  if (!c.raw_request_payload_id) warnings.push('此条记录缺少请求体');
  const tools = [];
  for (const {id,parentId,row,tool,visible} of projection(s)(c).details) {
    const invocation = await get(tool?.raw_invocation_payload_id,'tool_invocation','工具参数');
    const result = await get(tool?.raw_result_payload_id,'tool_result','工具结果');
    tools.push({id, parentId, name:invocation?.tool_name || row.name, status:row.status,
      time:row.time, resultTime:row.resultTime, duration:row.duration, invocation, result, visible,
      display:result != null ? displayed(result) : row.result});
  }
  return {request,response,tools,warnings};
}
