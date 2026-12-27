const calls = new Set(['function_call', 'custom_tool_call', 'local_shell_call', 'tool_search_call'])
const results = new Set(['function_call_output', 'custom_tool_call_output', 'tool_search_output'])
const contextPrefix = /^\s*(?:<environment_context>|<permissions instructions>|<turn_aborted>|# AGENTS\.md instructions for |<INSTRUCTIONS>)/

// Never serialize a whole response item: it can contain unrelated private fields.
function printable(value) {
  if (value == null) return ''
  const text = typeof value === 'string' ? value : JSON.stringify(value, (key, item) => {
    if (['encrypted_content', 'raw_content', 'reasoning'].includes(key)) return undefined
    if (['image', 'input_image', 'output_image'].includes(item?.type)) return '[图片]'
    return item
  })
  return text.replace(/data:image\/[\w.+-]+;base64,[A-Za-z0-9+/=_-]+/gi, '[图片]')
}

function parts(content) {
  if (!Array.isArray(content)) return [printable(content)]
  return content.flatMap(part => {
    if (typeof part === 'string') return [printable(part)]
    if (['image', 'input_image', 'output_image'].includes(part?.type)) return ['[图片]']
    if (['text', 'input_text', 'output_text', undefined].includes(part?.type) && typeof part?.text === 'string')
      return [printable(part.text)]
    return []
  })
}

function tokens(usage) {
  if (!usage || typeof usage !== 'object') return null
  const count = n => Number.isFinite(n) && n >= 0 ? n : 0
  const input_tokens = count(usage.input_tokens)
  const output_tokens = count(usage.output_tokens)
  return {
    input_tokens, cached_input_tokens: count(usage.cached_input_tokens),
    output_tokens, reasoning_output_tokens: count(usage.reasoning_output_tokens),
    total_tokens: count(usage.total_tokens ?? (input_tokens + output_tokens))
  }
}

function iso(ms) {
  return Number.isFinite(ms) && Math.abs(ms) <= 8.64e15 ? new Date(ms).toISOString() : ''
}

function status(item) {
  if (['aborted', 'interrupted', 'cancelled', 'canceled', 'declined'].includes(item.status)) return 'aborted'
  if (['failed', 'error', 'timed_out'].includes(item.status) || item.success === false ||
    item.is_error === true || item.isError === true || (Number.isInteger(item.exit_code) && item.exit_code !== 0)) return 'failed'
  if (item.status === 'completed' || item.success === true || item.exit_code === 0) return 'completed'
}

// Older shell tools encode process metadata before the Output delimiter.
// Never scan stdout, file contents, or the results of unrelated tools for error strings.
function shellCode(tool, text) {
  if (!['exec_command', 'write_stdin', 'shell', 'shell_command', 'local_shell_call'].includes(tool.name)) return
  const header = text.slice(0, 512).replaceAll('\r\n', '\n')
  const legacy = /^Exit code: (-?\d+)\nWall time: [\d.]+ seconds\nOutput:\n/.exec(header)
  const unified = /^(?:Chunk ID: [\w-]+\n)?Wall time: [\d.]+ seconds\nProcess exited with code (-?\d+)\n(?:Original token count: \d+\n)?Output:\n/.exec(header)
  const match = legacy || unified
  if (match) return Number(match[1])
}

function applyStatus(tool, item, exitCode = item.exit_code) {
  if (Number.isInteger(exitCode)) tool.exitCode = exitCode
  const state = status({ ...item, exit_code: tool.exitCode })
  if (state && !['aborted', 'failed'].includes(tool.status)) tool.status = state
}

function execution(tool, event) {
  const item = event.item ?? event
  const start = iso(event.started_at_ms), end = iso(event.completed_at_ms)
  if (start) tool.executionStartTime = start
  if (end) tool.executionEndTime = end
  const duration = item.duration
  const ms = item.duration_ms ?? (duration ? duration.secs * 1000 + duration.nanos / 1e6 :
    Date.parse(tool.executionEndTime) - Date.parse(tool.executionStartTime))
  if (Number.isFinite(ms) && ms >= 0) tool.duration = ms
  applyStatus(tool, item)
}

/** Reconstruct visible deltas from rollout JSONL. A result belongs to both
 *  its originating tool and the next request, even for parallel tools. */
export function parseSession(rows) {
  const session = { model: '', cwd: '', calls: [], compactions: [] }
  const tools = new Map()
  const executionIds = new Map()
  const seen = new Set()
  const roles = new Set(rows.filter(r => r?.type === 'response_item' && r.payload?.type === 'message')
    .map(r => r.payload.role))
  let turn = 0, turnId = '', time = '', userTime = '', lastTotal
  let queue = [], active, fallback

  function begin(source = 'estimate', timestamp = time) {
    const call = { turn: turn || 1, time: timestamp, model: session.model, id: '', source,
      input: queue, output: [], usage: null }
    session.calls.push(call)
    queue = []
    userTime = ''
    fallback = null
    return call
  }

  function endTurn(aborted = false) {
    if (queue.some(item => item.role === 'user')) active = begin('pending', userTime)
    if (aborted) {
      if (active) active.status = 'aborted'
      for (const tool of tools.values()) {
        if (tool.status === 'pending') tool.status = 'aborted'
      }
    }
    active = fallback = null
    queue = []
    userTime = ''
    tools.clear()
    executionIds.clear()
  }

  function context(text) {
    if (queue.at(-1)?.text !== text) queue.push({ role: 'context', text, time })
  }

  function compact() {
    active = fallback = null
    if (queue.some(item => item.kind === 'compaction')) return
    queue = queue.filter(item => item.role === 'user')
    queue.push({ role: 'context', kind: 'compaction', text: '上下文已压缩', time })
    session.compactions.push({ turn: turn || 1, time })
  }

  function user(content) {
    const text = parts(content).filter(t => !contextPrefix.test(t)).join('\n')
    if (!text) return context('客户端上下文（内容省略）')
    queue.push({ role: 'user', text, time })
    userTime = time
  }

  function output(item) {
    // Older logs lack response IDs. An intervening input starts a new group.
    if (!active || queue.length) active = begin()
    item.time = time
    active.output.push(item)
  }

  for (const row of rows) {
    const p = row?.payload
    if (!p || typeof p !== 'object') continue
    time = typeof row.timestamp === 'string' && Number.isFinite(Date.parse(row.timestamp)) ? row.timestamp : ''
    if (row.type === 'session_meta' || row.type === 'turn_context') {
      if (row.type === 'turn_context' && p.turn_id && p.turn_id !== turnId) {
        if (turnId) { endTurn(); turn++ }
        turnId = p.turn_id
        turn ||= 1
      }
      session.cwd = p.cwd ?? session.cwd
      session.model = p.model ?? session.model
    } else if (row.type === 'compacted') {
      compact()
    } else if (row.type === 'token_usage_record') {
      if (p.response_id && seen.has(p.response_id)) continue
      if (p.response_id) seen.add(p.response_id)
      session.model = p.model || session.model
      const call = active ?? fallback ?? begin()
      Object.assign(call, { source: 'usage', model: session.model, id: p.response_id || '',
        time, usage: tokens(p.usage) ?? call.usage })
      active = fallback = null
    } else if (row.type === 'event_msg') {
      if (p.type === 'task_started' || p.type === 'turn_started') {
        if (turnId && p.turn_id === turnId) continue
        endTurn()
        turn++
        turnId = p.turn_id || ''
      } else if (turnId && p.turn_id && turnId !== p.turn_id) {
        continue
      } else if (['task_complete', 'turn_complete', 'turn_aborted'].includes(p.type)) {
        endTurn(p.type === 'turn_aborted')
      } else if (p.type === 'context_compacted' || (p.type === 'item_completed' && p.item?.type === 'ContextCompaction')) {
        compact()
      } else if ((p.type === 'item_completed' || p.type === 'item_started') &&
        ['CommandExecution', 'McpToolCall', 'DynamicToolCall', 'FileChange'].includes(p.item?.type)) {
        // An exec wrapper may run many nested commands with their own unrelated IDs.
        const id = p.item.call_id || p.call_id || p.item.id
        const tool = tools.get(id) ?? executionIds.get(id)
        if (tool) execution(tool, p)
      } else if (['exec_command_end', 'mcp_tool_call_end', 'patch_apply_end'].includes(p.type)) {
        const tool = tools.get(p.call_id)
        if (tool) execution(tool, p)
      } else if (p.type === 'token_count') {
        // Some versions write token_count *after* function_call_output.
        const total = p.info?.total_token_usage?.total_tokens
        if (active && p.info?.last_token_usage && (total == null || total !== lastTotal)) {
          active.usage = tokens(p.info.last_token_usage)
          fallback = active
          active = null
        }
        if (total != null) lastTotal = total
      } else if (p.type === 'user_message' && !roles.has('user') && typeof p.message === 'string') {
        user(p.message)
      } else if (p.type === 'agent_message' && !roles.has('assistant') && typeof p.message === 'string') {
        output({ role: 'assistant', text: printable(p.message) })
      }
    } else if (row.type === 'response_item') {
      if (p.type === 'message') {
        if (p.role === 'user') {
          user(p.content)
        } else if (p.role === 'assistant') {
          output({ role: 'assistant', text: parts(p.content).join('\n'), phase: p.phase })
        } else if (p.role === 'system' || p.role === 'developer') context('客户端上下文（内容省略）')
      } else if (calls.has(p.type)) {
        const tool = { role: 'tool', name: p.name || p.type, call_id: p.call_id || p.id,
          text: printable(p.arguments ?? p.input ?? p.action) }
        // A "completed" call item means the model finished emitting its arguments.
        // The corresponding tool can still be running or have no recorded result.
        const state = status(p)
        tool.status = state === 'failed' || state === 'aborted' ? state : 'pending'
        if (tool.call_id) tools.set(tool.call_id, tool)
        if (p.id) executionIds.set(p.id, tool)
        output(tool)
      } else if (results.has(p.type)) {
        const tool = tools.get(p.call_id)
        const text = p.type === 'tool_search_output' ? printable(p.tools ?? p.output) : parts(p.output).join('\n')
        if (tool) {
          tool.result = text
          tool.resultTime = time
          applyStatus(tool, p, p.exit_code ?? tool.exitCode ?? shellCode(tool, text))
          if (tool.status === 'pending') tool.status = 'completed'
        }
        queue.push({ role: 'tool', name: tool?.name || p.name, call_id: p.call_id, text, time })
      } else if (p.type === 'web_search_call' || p.type === 'image_generation_call') {
        const tool = { role: 'tool', name: p.type.replace(/_call$/, ''), call_id: p.call_id || p.id,
          text: printable(p.action ?? p.revised_prompt), status: status(p) ?? 'pending' }
        if (tool.call_id) tools.set(tool.call_id, tool)
        output(tool)
      }
    }
  }
  endTurn()
  return session
}
