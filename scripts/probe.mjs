// Exercise the installed recorder against a loopback-only Responses API fixture.
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import { TraceStore } from '../lib/tracestore.mjs';
import { traceSummary, traceDetail } from '../lib/trace.mjs';

const exe = process.argv[2];
const nested=process.argv.includes('--nested');
if (!exe) throw new Error('Pass the path to codex.exe');
const base = path.resolve('.tmp');
await mkdir(base, { recursive: true });
const home = await mkdtemp(path.join(base, 'probe-'));
const root = path.join(home, 'traces');
console.log(home);
const requests = [];
const store = new TraceStore(root,exe);
let live;
async function inspectLive() {
  const [trace] = await store.list();
  if (!trace) return;
  const bundle = await store.read(trace.id);
  const first = traceSummary(bundle.state).calls[0];
  if (first) return traceDetail(bundle,first.requestId);
}
const server = createServer(async (req, res) => {
  if (!req.url.endsWith('/responses')) return res.writeHead(404).end();
  const chunks = [];
  for await (const b of req) chunks.push(b);
  requests.push(Buffer.concat(chunks));
  const n = requests.length;
  if (n===2) {
    // Capture the first request before Codex closes this bundle.
    for (let attempt=0;attempt<5 && !live;attempt++) {
      await new Promise(resolve=>setTimeout(resolve,120));
      live = await inspectLive().catch(()=>null);
    }
  }
  const id = 'resp_sample_' + n;
  const call=nested
    ? {type:'custom_tool_call',id:'ct_1',call_id:'call_models',name:'exec',input:'text(await tools.list_agent_models({}))'}
    : {type:'function_call',id:'fc_1',call_id:'call_models',name:'list_agent_models',arguments:'{}'};
  const output = n === 1
    ? call
    : { type: 'message', id: 'msg_2', role: 'assistant', phase: 'final_answer', content: [{type:'output_text',text:'已完成模拟请求，工具结果已返回。'}] };
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Connection': 'close' });
  const event = (type, fields) => res.write('event: ' + type + '\ndata: ' + JSON.stringify({type,...fields}) + '\n\n');
  event('response.created', {response:{id,status:'in_progress',output:[]}});
  event('response.output_item.added', {output_index:0,item:{...output,content:output.content ? [] : undefined}});
  if (n > 1) event('response.output_text.delta', {output_index:0,content_index:0,delta:output.content[0].text});
  event('response.output_item.done', {output_index:0,item:output});
  event('response.completed', {response:{id,status:'completed',output:[output],usage:{input_tokens:1234*n,input_tokens_details:{cached_tokens:888},output_tokens:42,output_tokens_details:{reasoning_tokens:12},total_tokens:1234*n+42}}});
  res.end();
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
await writeFile(path.join(home,'config.toml'), `
model = "gpt-5.4"
model_provider = "fixture"
[features]
code_mode = ${nested}
[model_providers.fixture]
name = "fixture"
base_url = "http://127.0.0.1:${server.address().port}/v1"
wire_api = "responses"
request_max_retries = 0
stream_max_retries = 0
[analytics]
enabled = false
`);
const env = Object.fromEntries(Object.entries(process.env).filter(([k])=> /^(path|pathext|windir|systemroot|comspec|userprofile|temp|tmp|localappdata|appdata|programfiles|programdata)$/i.test(k)));
const child = spawn(exe, ['exec','--skip-git-repo-check','-s','read-only','--json','请列出可用的模型。'], {
  cwd:home, windowsHide:true, stdio:['ignore','inherit','inherit'], timeout:30000,
  env:{...env, CODEX_HOME:home, CODEX_ROLLOUT_TRACE_ROOT:root},
});
const code = await new Promise(resolve => child.on('exit',resolve));
server.close();
for(const [i,b] of requests.entries()) await writeFile(path.join(home, 'request-'+(i+1)+'.json'),b);
if (code !== 0 || requests.length !== 2) throw new Error('Expected two local requests, got ' + requests.length);
const [trace] = await store.list();
const bundle = await store.read(trace.id);
const {calls} = traceSummary(bundle.state);
assert.equal(calls.length,2);
for (const [i,c] of calls.entries()) {
  const detail = await traceDetail(bundle,c.requestId);
  assert.deepEqual(detail.warnings,[]);
  assert.ok(JSON.stringify(detail.request)===JSON.stringify(JSON.parse(requests[i])), 'request JSON mismatch');
  assert.equal(detail.response.response_id,'resp_sample_'+(i+1));
  assert.equal(c.usage.total_tokens,(i+1)*1234+42);
  if (i===0) {
    assert.equal(detail.tools[0].id,'call_models');
    if(nested){
      const sub=c.output[0].children[0];
      assert.equal(sub.name,'list_agent_models');
      assert.equal(detail.tools.find(t=>t.id===sub.call_id).parentId,'call_models');
    }
  }else assert.ok(detail.request.input.some(item=>item.type===(nested?'custom_tool_call_output':'function_call_output') && item.call_id==='call_models'));
}
assert.equal(live?.response?.response_id,'resp_sample_1','live trace reduction');
assert.ok(JSON.stringify(live.request)===JSON.stringify(JSON.parse(requests[0])), 'live request JSON mismatch');
console.log('Verified live trace, both captured request bodies, tool round trip, response IDs and usage.');
