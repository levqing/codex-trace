import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseSession } from '../lib/session.mjs'

const row = (type, payload, seconds = 0) => ({ type, payload, timestamp: new Date(seconds * 1000).toISOString() })
const item = (type, fields, sec) => row('response_item', { type, ...fields }, sec)
const event = (type, fields) => row('event_msg', { type, ...fields })
const message = (role, text, sec) => item('message', { role, content: [{ type: 'input_text', text }] }, sec)
const usage = { input_tokens: 10, cached_input_tokens: 4, output_tokens: 5, reasoning_output_tokens: 2, total_tokens: 15 }
const record = id => row('token_usage_record', { model: 'demo', usage, response_id: id }, 3)
const count = n => event('token_count', { info: { last_token_usage: usage, total_token_usage: { total_tokens: n } } })
const call = item('function_call', { call_id: 'a', name: 'file', arguments: '{"path":"a"}' })
const result = item('function_call_output', { call_id: 'a', success: false, output: 'Exit code: 1\n未找到' }, 6)
const stamp = seconds => new Date(seconds * 1000).toISOString()

test('parallel results attach by ID and become next input in arrival order', () => {
  const { cwd, model, calls } = parseSession([
    row('session_meta', { cwd: '/demo' }), event('task_started', { turn_id: '1' }),
    row('turn_context', { turn_id: '1', model: 'default' }), message('user', '检查'),
    event('user_message', { message: '检查' }), message('assistant', '准备检查'),
    call, item('custom_tool_call', { call_id: 'b', name: 'exec', input: 'print(1)' }),
    record('resp_a'), record('resp_a'),
    item('custom_tool_call_output', { call_id: 'b', output: [
      { type: 'input_text', text: '成功' }, { type: 'input_text', text: '1' }
    ] }), result, count(15),
    item('message', { role: 'assistant', phase: 'final_answer', content: [{ type: 'output_text', text: '完成' }] }),
    event('agent_message', { message: '完成' }), record('resp_b'), count(30)
  ])
  assert.equal(cwd, '/demo')
  assert.equal(model, 'demo')
  assert.deepEqual(calls.map(c => [c.turn, c.id, c.source, c.model]), [[1, 'resp_a', 'usage', 'demo'], [1, 'resp_b', 'usage', 'demo']])
  const [first, second] = calls
  assert.deepEqual(first.input, [{ role: 'user', text: '检查', time: stamp(0) }])
  assert.deepEqual(first.usage, usage)
  assert.equal(first.output[0].text, '准备检查')
  assert.deepEqual(first.output[1], { role: 'tool', name: 'file', call_id: 'a', text: '{"path":"a"}',
    status: 'failed', time: call.timestamp, result: 'Exit code: 1\n未找到', resultTime: result.timestamp })
  assert.equal(first.output[2].status, 'completed')
  assert.equal(first.output[2].text, 'print(1)')
  assert.deepEqual(second.input, [
    { role: 'tool', name: 'exec', call_id: 'b', text: '成功\n1', time: stamp(0) },
    { role: 'tool', name: 'file', call_id: 'a', text: 'Exit code: 1\n未找到', time: result.timestamp }
  ])
  assert.deepEqual(second.output, [{ role: 'assistant', text: '完成', phase: 'final_answer', time: stamp(0) }])
})

test('old token counts can follow tool results or precede the more precise record', () => {
  const rows = [message('user', '执行'), call, result, count(15), count(15)]
  const { calls } = parseSession(rows)
  assert.equal(calls.length, 1)
  assert.equal(calls[0].source, 'estimate')
  assert.deepEqual(calls[0].usage, usage)
  const upgraded = parseSession([...rows, record('resp_1'), message('assistant', '完成'), count(30)])
  assert.deepEqual(upgraded.calls.map(c => c.source), ['usage', 'estimate'])
  assert.equal(upgraded.calls[1].input[0].text, 'Exit code: 1\n未找到')
  assert.deepEqual(upgraded.calls[1].usage, usage)
})

test('incomplete responses, old messages and turn boundaries do not invent requests', () => {
  assert.deepEqual(parseSession([]).calls, [])
  const { calls } = parseSession([
    event('task_started'), event('user_message', { message: '开始' }), call, result,
    event('agent_message', { message: '未找到' }), event('task_complete'),
    event('task_started'), event('user_message', { message: '再试' }), call, result,
    event('task_started'), event('user_message', { message: '下个问题' })
  ])
  assert.deepEqual(calls.map(c => c.turn), [1, 1, 2, 3])
  assert.equal(calls[1].input[0].role, 'tool')
  assert.equal(calls[1].usage, null)
  assert.equal(calls[3].source, 'pending')
  assert.deepEqual(calls[3].input, [{ role: 'user', text: '下个问题', time: stamp(0) }])
})

test('a pending follow-up keeps its timestamp until a response is recorded', () => {
  const followUp = message('user', '继续', 9)
  const rows = [row('turn_context', { turn_id: '1' }), call, record('resp_1'), result, followUp,
    item('reasoning', { summary: 'private' }, 10)]
  const pending = parseSession(rows).calls.at(-1)
  assert.equal(pending.source, 'pending')
  assert.equal(pending.time, followUp.timestamp)
  const completed = parseSession([...rows, message('assistant', '收到'), record('resp_2')]).calls
  assert.equal(completed.length, 2)
  assert.deepEqual(completed[1].input, pending.input)
  assert.equal(completed[1].source, 'usage')
})

test('does not disclose private fields, image payloads or compaction summaries', () => {
  const { calls } = parseSession([
    row('session_meta', { base_instructions: 'PRIVATE' }), message('system', 'PRIVATE'),
    message('developer', 'PRIVATE'), message('user', '<environment_context>PRIVATE'), message('user', '公开'),
    item('reasoning', { content: 'PRIVATE', encrypted_content: 'PRIVATE' }),
    item('web_search_call', { action: { query: 'abc' }, status: 'completed', encrypted_content: 'PRIVATE' }),
    record('resp_a'), row('compacted', { message: 'PRIVATE' }),
    item('custom_tool_call', { input: 'data:image/png;base64,PRIVATE', name: 'exec', call_id: 'b', encrypted_content: 'PRIVATE' }),
    item('custom_tool_call_output', { call_id: 'b', output: [
      { type: 'input_image', image_url: 'PRIVATE' }, { type: 'encrypted_content', text: 'PRIVATE' }
    ] }), record('resp_b')
  ])
  assert.doesNotMatch(JSON.stringify(calls), /PRIVATE/)
  assert.equal(calls[0].output[0].text, '{"query":"abc"}')
  assert.equal(calls[0].input[1].text, '公开')
  assert.equal(calls[1].input[0].role, 'context')
  assert.equal(calls[1].output[0].result, '[图片]')
})

test('item times survive grouping without inferring an inference duration', () => {
  const { calls } = parseSession([
    event('task_started', { turn_id: 't', started_at: 0 }),
    message('user', '查看', 1), message('assistant', '开始', 1.5),
    item('function_call', { call_id: 'a', name: 'exec_command' }, 2),
    record('resp'), item('function_call_output', { call_id: 'a', output: 'OK' }, 5),
    message('assistant', '完成', 6), event('task_complete', { duration_ms: 6000 })
  ])
  const [first, second] = calls
  assert.equal(first.time, stamp(3))
  assert.equal(first.input[0].time, stamp(1))
  assert.equal(first.output[0].time, stamp(1.5))
  assert.equal(first.output[1].time, stamp(2))
  assert.equal(first.output[1].resultTime, stamp(5))
  assert.equal(first.output[1].duration, undefined)
  assert.equal(second.input[0].time, stamp(5))
  assert.equal(second.output[0].time, stamp(6))
  for (const c of calls) {
    assert.equal(c.startTime, undefined)
    assert.equal(c.duration, undefined)
  }
})

test('command timings and exit codes use direct IDs, including a late completion, never adjacency', () => {
  const command = (id, turn_id = 't') => event('item_completed', {
    turn_id, started_at_ms: 3100, completed_at_ms: 4900,
    item: { type: 'CommandExecution', id, exit_code: 1, duration: { secs: 1, nanos: 125000000 } }
  })
  const { calls } = parseSession([
    event('task_started', { turn_id: 't' }),
    item('function_call', { id: 'fc_a', call_id: 'a', name: 'exec_command' }, 2),
    item('function_call', { id: 'fc_b', call_id: 'b', name: 'exec_command' }, 2.1),
    record('resp'), command('unrelated'), command('fc_b', 'different'),
    item('function_call_output', { call_id: 'b', output: 'ok' }, 5),
    item('function_call_output', { call_id: 'a', output: 'error' }, 6), command('fc_a')
  ])
  const [a, b] = calls[0].output
  assert.equal(a.executionStartTime, stamp(3.1))
  assert.equal(a.executionEndTime, stamp(4.9))
  assert.equal(a.duration, 1125)
  assert.equal(a.resultTime, stamp(6))
  assert.equal(a.exitCode, 1)
  assert.equal(a.status, 'failed')
  assert.equal(b.status, 'completed')
  assert.equal(b.duration, undefined)
  assert.equal(b.exitCode, undefined)
})

test('cancellation affects outstanding calls only, pending tools need a real result', () => {
  const rows = [call, item('function_call', { call_id: 'b', status: 'completed' }),
    item('function_call', { call_id: 'c' }), record('resp'), result,
    item('function_call_output', { call_id: 'c', status: 'cancelled', output: '' }, 7)]
  const states = input => parseSession(input).calls[0].output.map(t => t.status)
  assert.deepEqual(states(rows), ['failed', 'pending', 'aborted'])
  assert.deepEqual(states([...rows, event('turn_aborted')]), ['failed', 'aborted', 'aborted'])
  assert.equal(parseSession([...rows, event('turn_aborted')]).calls[0].output[1].resultTime, undefined)
})

test('shell exit codes require a matching tool and a structured metadata header', () => {
  const tool = (name, output) => parseSession([
    item('function_call', { call_id: 'a', name }),
    item('function_call_output', { call_id: 'a', output })
  ]).calls[0].output[0]
  const header = 'Exit code: 2\nWall time: 0.1 seconds\nOutput:\n'
  assert.equal(tool('exec_command', header).exitCode, 2)
  assert.equal(tool('exec_command', 'Wall time: 2 seconds\nProcess exited with code 3\nOutput:\n').status, 'failed')
  assert.equal(tool('read_file', header).status, 'completed')
  assert.equal(tool('exec_command', 'Some stdout\n' + header).status, 'completed')
  assert.equal(tool('exec_command', 'Exit code: 1\nsome text').status, 'completed')
  assert.equal(tool('exec_command', 'Exit code: 0\nWall time: 0.1 seconds\nOutput:\n' + header).status, 'completed')
})

test('compaction has its own timestamp even at EOF, no synthetic model response', () => {
  const rows = [message('user', '问题'), message('assistant', '回复'), record('resp'),
    row('compacted', { message: 'private' }, 4), event('context_compacted')]
  const session = parseSession(rows)
  assert.deepEqual(session.compactions, [{ turn: 1, time: stamp(4) }])
  assert.equal(session.calls.length, 1)
  const next = parseSession([...rows, message('assistant', '已恢复', 6)]).calls[1]
  assert.deepEqual(next.input, [{ role: 'context', kind: 'compaction', text: '上下文已压缩', time: stamp(4) }])
})
