import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as zlib from 'node:zlib';
import { traceDetail, traceSummary, payloadReader } from '../lib/trace.mjs';
import { serve } from '../server.mjs';

async function temp(t) {
  const dir=await mkdtemp(join(tmpdir(),'codex-viewer-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  return dir;
}
test('loopback access requires the startup key, rejects foreign origins and masks secrets',async t=>{
  const home=await temp(t), root=join(home,'traces');
  const id='12345678-1234-1234-1234-123456789abc';
  const folder=join(home,'sessions','2026','01','05');
  await mkdir(folder,{recursive:true});
  await writeFile(join(folder,'rollout-2026-01-05-'+id+'.jsonl'),JSON.stringify({
    type:'response_item',payload:{type:'message',role:'user',content:[{type:'input_text',text:'Bearer secret_key_not_allowed'}]}
  })+'\n');
  const {server,url}=await serve({home,root});
  t.after(()=>server.close());
  const [base,key]=url.split('#'), headers={authorization:'Bearer '+key};
  assert.equal((await fetch(base+'api/list')).status,401);
  assert.equal((await fetch(base+'api/list',{headers:{...headers,origin:'https://example.org'}})).status,403);
  const list=await fetch(base+'api/list',{headers});
  assert.equal(list.headers.get('cache-control'),'no-store');
  assert.equal((await list.json()).items[0].id,id);
  const session=await (await fetch(base+'api/log/'+id,{headers})).json();
  assert.ok(!JSON.stringify(session).includes('secret_key_not_allowed'));
  const unchanged=await fetch(base+'api/log/'+id+'?revision='+session.revision,{headers});
  assert.equal(unchanged.status,204);
  assert.equal((await fetch(base+'api/log/auth.json',{headers})).status,404);
});
test('wire delta stays distinct from history and model output is linked to nested tools',async t=>{
  const dir=await temp(t);
  await mkdir(join(dir,'payloads'));
  const body={previous_response_id:'previous',input:[{type:'function_call_output',call_id:'tool1',output:'abc'}]};
  await writeFile(join(dir,'payloads','1.json'),JSON.stringify(body));
  const state={
    conversation_items:{
      old:{role:'user',kind:'message',body:{parts:[{text:'old prompt'}]}},
      t:{role:'tool',kind:'function_call_output',call_id:'tool1',body:{parts:[{text:'abc'}]}}
    },
    raw_payloads:{a:{kind:{type:'inference_request'},path:'payloads/1.json'}},
    tool_calls:{nested:{kind:{type:'exec_command'},model_visible_output_item_ids:[],execution:{status:'completed'}}},
    code_cells:{cell:{source_item_id:'exec',nested_tool_call_ids:['nested']}},
    inference_calls:{
      second:{inference_call_id:'second',request_item_ids:['old','t'],response_item_ids:['exec'],execution:{started_seq:3},raw_request_payload_id:'a'},
      first:{inference_call_id:'first',request_item_ids:['old'],response_item_ids:[],execution:{started_seq:1},response_id:'previous',usage:{input_tokens:50,output_tokens:5,cached_input_tokens:10}}
    }
  };
  const summary=traceSummary(state);
  assert.equal(summary.calls[0].usage.total_tokens,55);
  assert.equal(summary.calls[1].input[0].call_id,'tool1');
  const detail=await traceDetail({dir,state},'second');
  assert.deepEqual(detail.request,body);
  assert.deepEqual(detail.tools.map(t=>t.id),['nested']);
  state.raw_payloads.a.path='payloads/../1.json';
  const missing=await traceDetail({dir,state},'second');
  assert.equal(missing.request,null);
  assert.ok(missing.warnings.length);
});
test('Zstandard live records decode UTF-8 and retain literal payload IDs',{skip:!zlib.zstdCompressSync},async t=>{
  const dir=await temp(t);
  await mkdir(join(dir,'payloads'));
  function record(id,obj) {
    const data=Buffer.from(JSON.stringify(obj));
    const header=Buffer.alloc(10);
    header.writeUInt16LE(id.length);
    header.writeBigUInt64LE(BigInt(data.length),2);
    return Buffer.concat([header,Buffer.from(id),data]);
  }
  const input=Buffer.concat([record('a',['{"literal":"b","body":','}']),record('b','工具返回')]);
  const frame=zlib.zstdCompressSync(input,{params:{[zlib.constants.ZSTD_c_checksumFlag]:1}});
  await writeFile(join(dir,'payloads','000001.zst'),frame.subarray(0,-4));
  const state={raw_payloads:{a:{kind:{type:'tool_result'},shard:1,raw_payload_id:'a',parts:[{shard:1,raw_payload_id:'b'}]}}};
  assert.deepEqual(await payloadReader({dir,state})('a','tool_result'),{literal:'b',body:'工具返回'});
});

const iso = ms => new Date(ms).toISOString();
const windowAt = (start, end, status='completed') =>
  ({started_seq:start, started_at_unix_ms:start, ended_at_unix_ms:end, status});

test('trace timestamps, runtime previews and exact nested results use the same IDs',async t=>{
  const dir=await temp(t);
  await mkdir(join(dir,'payloads'));
  const raw={type:'code_mode_response',value:{output:'unsummarized',exit_code:1}};
  const invocation={tool_name:'exec_command',payload:{type:'function',arguments:'{"cmd":"test"}'}};
  await writeFile(join(dir,'payloads','1.json'),JSON.stringify(raw));
  await writeFile(join(dir,'payloads','2.json'),JSON.stringify(invocation));
  const state={
    conversation_items:{
      user:{role:'user',kind:'message',accepted_at_unix_ms:1,first_seen_at_unix_ms:3,body:{parts:[{text:'run'}]}},
      exec:{role:'assistant',kind:'custom_tool_call',call_id:'A',body:{parts:[{type:'code',source:'tools.exec_command()'}]}},
      result:{role:'tool',kind:'custom_tool_call_output',call_id:'A',first_seen_at_unix_ms:121,body:{parts:[{text:'finished'}]}},
      reply:{role:'assistant',kind:'message',first_seen_at_unix_ms:200,body:{parts:[{text:'ok'}]}},
    },
    inference_calls:{
      ask:{inference_call_id:'ask',thread_id:'main',request_item_ids:['user'],response_item_ids:['exec'],
        execution:windowAt(10,40),tool_call_ids_started_by_response:['runtime']},
      finish:{inference_call_id:'finish',thread_id:'main',request_item_ids:['user','exec','result'],response_item_ids:['reply'],execution:windowAt(130,200)},
    },
    code_cells:{cell:{thread_id:'main',source_item_id:'exec',model_visible_call_id:'A',output_item_ids:['result'],
      execution:windowAt(55,110),nested_tool_call_ids:['nested','nested','foreign']}},
    tool_calls:{
      runtime:{thread_id:'main',kind:{name:'exec'},model_visible_call_id:'A',execution:windowAt(50,120),model_visible_output_item_ids:['result']},
      nested:{thread_id:'main',kind:{type:'exec_command'},execution:windowAt(60,100,'failed'),summary:{type:'terminal',operation_id:'op'},
        raw_result_payload_id:'r',raw_invocation_payload_id:'i'},
      foreign:{thread_id:'child',kind:{type:'foreign'},execution:windowAt(60,70)},
    },
    terminal_operations:{op:{request:{display_command:'test'},result:{formatted_output:'partial'}}},
    raw_payloads:{r:{kind:{type:'tool_result'},path:'payloads/1.json'},i:{kind:{type:'tool_invocation'},path:'payloads/2.json'}},
  };
  const [a,b]=traceSummary(state).calls;
  assert.deepEqual([a.time,a.startTime,a.endTime,a.duration],[iso(10),iso(10),iso(40),30]);
  assert.equal(a.input[0].time,iso(1));
  assert.equal(b.input[0].time,iso(121));
  assert.equal(b.output[0].time,iso(200));
  const parent=a.output[0];
  assert.equal(a.output.length,1);
  assert.deepEqual([parent.time,parent.resultTime,parent.duration],[iso(50),iso(120),70]);
  assert.equal(parent.text,'tools.exec_command()');
  assert.equal(parent.result,'finished');
  assert.deepEqual(parent.children,[{role:'tool',call_id:'nested',name:'exec_command',status:'failed',time:iso(60),
    resultTime:iso(100),duration:40,text:'test',result:'partial',children:[]}]);
  const {tools}=await traceDetail({dir,state},'ask');
  assert.deepEqual(tools.map(tool=>[tool.id,tool.parentId]),[['A',null],['nested','A']]);
  assert.equal(tools[1].duration,40);
  assert.deepEqual(tools[1].invocation,invocation);
  assert.deepEqual(tools[1].result,raw);
  assert.deepEqual(JSON.parse(tools[1].display),raw.value);
  // Version 1 has a code cell, but no outer tool_call object.
  delete state.tool_calls.runtime;
  const old=traceSummary(state).calls[0].output[0];
  assert.equal(old.duration,55);
  assert.equal(old.name,'exec');
  assert.equal(old.children[0].call_id,'nested');
  assert.equal(old.result,'finished');
});

test('separate threads retain their own inputs, compaction checkpoints and incomplete timing',()=>{
  const request=(thread,start,ids)=>({thread_id:thread,codex_turn_id:'turn',execution:windowAt(start,null,'running'),
    request_item_ids:ids,response_item_ids:[thread]});
  const state={
    conversation_items:{
      user:{role:'user',kind:'message',body:{parts:[{text:'shared text'}]}},
      marker:{kind:'compaction_marker',role:'system',thread_id:'A',first_seen_at_unix_ms:20},
      A:{role:'assistant',kind:'function_call',call_id:'same',thread_id:'A'},
      B:{role:'assistant',kind:'function_call',call_id:'same',thread_id:'B'},
    },
    inference_calls:{a:request('A',10,['user']),b:request('B',21,['user']),c:request('A',22,['marker']),d:request('A',30,['marker'])},
    tool_calls:{
      a:{thread_id:'A',model_visible_call_id:'same',kind:{name:'A'},execution:windowAt(11,null,'running')},
      b:{thread_id:'B',model_visible_call_id:'same',kind:{name:'B'},execution:windowAt(25,25)},
    },
    compactions:{x:{thread_id:'A',installed_at_unix_ms:20,marker_item_id:'marker'},
      y:{thread_id:'B',installed_at_unix_ms:15,marker_item_id:'omitted'}},
  };
  const [a,b,c,d]=traceSummary(state).calls;
  assert.equal(a.turn,c.turn);
  assert.notEqual(a.turn,b.turn);
  assert.equal(a.duration,null);
  assert.equal(a.endTime,'');
  assert.equal(a.output[0].duration,null);
  assert.equal(b.output[0].duration,0);
  assert.deepEqual([a.output[0].name,b.output[0].name],['A','B']);
  assert.deepEqual(b.input.map(i=>i.text),['上下文已压缩','shared text']);
  assert.equal(b.input[0].time,iso(15));
  assert.deepEqual(c.input.map(i=>i.time),[iso(20)]);
  assert.equal(c.compacted,true);
  assert.equal(d.compacted,false);
});
