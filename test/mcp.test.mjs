import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createMcpHandler } from '../lib/mcp.mjs';
import { serve } from '../server.mjs';

const a='12345678-1234-1234-1234-123456789abc', b='23456789-2345-2345-2345-123456789abc';
async function fixture(t){
  const home=await mkdtemp(join(tmpdir(),'codex-panels-'));
  t.after(()=>rm(home,{recursive:true,force:true}));
  const folder=join(home,'sessions','2026','12','01');
  await mkdir(folder,{recursive:true});
  for(const id of [a,b])await writeFile(join(folder,'rollout-2026-12-01-'+id+'.jsonl'),JSON.stringify({
    type:'response_item',payload:{type:'message',role:'user',content:[{type:'input_text',text:'fixture '+id+' Bearer example_secret_value'}]}
  })+'\n');
  return {home,root:join(home,'traces')};
}
test('desktop advertises a self-contained app-only thread panel', async ()=>{
  const rpc=createMcpHandler({});
  const {tools}=await rpc({method:'tools/list'});
  for(const tool of tools)assert.deepEqual(tool._meta.ui.visibility,['app']);
  assert.deepEqual(tools[0]._meta['openai/ui'].entrypoints,[{type:'thread'}]);
  const resource=await rpc({method:'resources/read',params:{uri:tools[0]._meta.ui.resourceUri}});
  assert.equal(resource.contents[0].mimeType,'text/html;profile=mcp-app');
  const page=resource.contents[0].text;
  assert.match(page,/ui\/initialize/);
  assert.doesNotMatch(page,/<(?:link|script) [^>]*(href|src)=/);
  assert.deepEqual(await rpc({method:'tools/call',params:{name:'trace_panel',arguments:{}}}),{content:[]});
});
test('multiplexed app requests stay scoped and expose logs only to the UI', async t=>{
  const rpc=createMcpHandler(await fixture(t));
  const read=(threadId,path)=>rpc({method:'tools/call',params:{name:'read_trace',arguments:{path},_meta:{threadId}}});
  const [left,right]=await Promise.all([read(a,'list'),read(b,'list')]);
  assert.deepEqual(left._meta.data.items.map(i=>i.id),[a]);
  assert.deepEqual(right._meta.data.items.map(i=>i.id),[b]);
  assert.equal((await read(a,'log/'+b)).isError,true);
  const response=await read(a,'log/'+a);
  assert.deepEqual(response.content,[]);
  assert.equal(response.structuredContent,undefined);
  assert(!JSON.stringify(response).includes('example_secret_value'));
  assert(response._meta.data.calls[0].input[0].text.includes(a));
  assert.equal((await read(a,'log/'+a+'?revision='+response._meta.data.revision))._meta.data,null);
  assert.equal((await read(undefined,'list'))._meta.data.manual,true);
});
test('built-in browser fallback also rejects unrelated thread IDs',async t=>{
  const opts=await fixture(t);
  await assert.rejects(serve({...opts,panel:true}));
  const {server,url}=await serve({...opts,panel:true,focus:a});
  t.after(()=>server.close());
  const u=new URL(url);
  const req=path=>fetch(u.origin+'/api/'+path,{headers:{Authorization:'Bearer '+u.hash.slice(1)}});
  const list=await (await req('list')).json();
  assert.deepEqual(list.items.map(s=>s.id),[a]);
  assert.equal((await req('log/'+b)).status,404);
  assert.equal((await req('log/'+a)).status,200);
});
