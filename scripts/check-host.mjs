// node scripts/check-host.mjs [absolute path to the desktop codex.exe] [--reinstall]
// Exercise the packaged plugin through app-server. No login, turn/start or model calls.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join, relative, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { Script } from 'node:vm';

const reinstall=process.argv.includes('--reinstall');
const exe = process.argv[2] && !process.argv[2].startsWith('--') ? resolve(process.argv[2]) : 'codex.exe';
const source = fileURLToPath(new URL('../marketplace', import.meta.url));
const server = 'codex-trace', pluginId = server + '@local-message-tools';
// A workspace-local temporary profile also works under Windows sandbox ACLs.
const cwd = await mkdtemp(fileURLToPath(new URL('../.tmp-host-', import.meta.url)));
const home = join(cwd, '.codex');
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
  /^(path|pathext|windir|systemroot|comspec|programfiles|programdata)$/i.test(key)));
Object.assign(env, {
  HOME:cwd, USERPROFILE:cwd, LOCALAPPDATA:join(cwd,'local'), APPDATA:join(cwd,'roaming'),
  CODEX_HOME:home, TMP:cwd, TEMP:cwd, HTTP_PROXY:'http://127.0.0.1:1', HTTPS_PROXY:'http://127.0.0.1:1',
  RUST_LOG:'error,codex_rmcp_client::stdio_server_launcher=info',
});
const options = {cwd, env, windowsHide:true};
const cli = (...args) => JSON.parse(execFileSync(exe, [...args,'--json'], {...options,encoding:'utf8',stdio:'pipe',timeout:20000}));

async function withHost(check) {
  const host = spawn(exe,['app-server','--stdio'],options);
  const done = once(host,'close');
  const pending = new Map();
  let seq = 0, diagnostics = '';
  host.stderr.on('data',chunk=>{ diagnostics = (diagnostics + chunk).slice(-4000); });
  const send = m => host.stdin.write(JSON.stringify(m)+'\n');
  createInterface({input:host.stdout}).on('line',line=>{
    const msg = JSON.parse(line);
    pending.get(msg.id)?.(msg);
  });
  function rpc(method,params={}) {
    return new Promise((resolve,reject)=>{
      const id = ++seq;
      const timer = setTimeout(()=>reject(new Error(method+' timed out')),20000);
      pending.set(id,({result,error})=>{
        clearTimeout(timer);
        pending.delete(id);
        if (error) reject(Object.assign(new Error(error.message),{code:error.code}));
        else resolve(result);
      });
      send({id,method,params});
    });
  }
  try {
    const init = await rpc('initialize',{clientInfo:{name:'trace-check',version:'1'},capabilities:{experimentalApi:true}});
    assert.equal(relative(home,init.codexHome),'');
    send({method:'initialized'});
    return await check(rpc);
  } catch (e) {
    console.error(diagnostics);
    throw e;
  } finally {
    host.stdin.end();
    const timer = setTimeout(()=>host.kill(),3000);
    try { await done; } finally { clearTimeout(timer); }
  }
}

async function fixture(rpc) {
  const {thread:{id}} = await rpc('thread/start',{cwd,approvalPolicy:'never',sandbox:'read-only'});
  await rpc('thread/inject_items',{threadId:id,items:[
    {type:'message',role:'user',content:[{type:'input_text',text:'fixture '+id}]},
  ]});
  return id;
}

const call = (rpc,threadId,tool,args={}) => rpc('mcpServer/tool/call',{threadId,server,tool,arguments:args});
const inventory = async (rpc,threadId) =>
  (await rpc('mcpServerStatus/list',{threadId})).data.find(entry=>entry.name===server);

async function probeExisting(rpc,threadId,stage) {
  const entry = await inventory(rpc,threadId);
  try {
    await call(rpc,threadId,'trace_panel');
    console.log(stage,'connected');
  } catch (e) {
    if (e.code !== -32603 || !e.message.includes('unknown MCP server')) throw e;
    console.log(stage,'runtimeStatus='+entry?.runtimeStatus,e.message);
  }
}

async function verify(rpc,threadId,other,version) {
  const {marketplaces} = await rpc('plugin/installed',{cwds:[cwd]});
  const plugin = marketplaces.flatMap(m=>m.plugins).find(p=>p.id===pluginId);
  assert.ok(plugin?.installed && plugin.enabled && plugin.localVersion===version);
  const launch = await call(rpc,threadId,'trace_panel');
  assert.ok(!launch.isError);
  const entry = await inventory(rpc,threadId);
  assert.equal(entry.runtimeStatus,'connected');
  assert.equal(entry.pluginId,pluginId);
  assert.equal(entry.serverInfo.version,version);
  const meta = entry.tools.trace_panel._meta;
  assert.ok(meta['openai/ui'].entrypoints.some(p=>p.type==='thread'));
  assert.deepEqual(meta.ui.visibility,['app']);
  assert.deepEqual(entry.tools.read_trace._meta.ui.visibility,['app']);
  const {contents:[resource]} = await rpc('mcpServer/resource/read',{server,threadId,uri:meta.ui.resourceUri});
  assert.equal(resource.mimeType,'text/html;profile=mcp-app');
  assert.doesNotMatch(resource.text,/<(?:link|script) [^>]*(?:src|href)=/);
  assert.match(resource.text,/ui\/initialize/);
  assert.match(resource.text,/read_trace/);
  const scripts = [...resource.text.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/gi)];
  assert.ok(scripts.length);
  for (const [,source] of scripts) new Script(source);

  // Pass threadId at the app-server boundary only. Codex must propagate it to MCP.
  const read = async path => {
    const result = await call(rpc,threadId,'read_trace',{path});
    assert.ok(!result.isError,JSON.stringify(result.content));
    assert.deepEqual(result.content,[]);
    assert.equal(result.structuredContent,undefined);
    return result._meta.data;
  };
  const list = await read('list');
  assert.equal(list.focus,threadId);
  assert.deepEqual(list.items.map(item=>item.id),[threadId]);
  const log = await read('log/'+threadId);
  assert.ok(log.calls.some(c=>c.input.some(item=>item.text==='fixture '+threadId)));
  assert.equal(await read('log/'+threadId+'?revision='+log.revision),null);
  assert.equal((await call(rpc,threadId,'read_trace',{path:'log/'+other})).isError,true);
  console.log('Verified',version,'thread',threadId,'HTML bytes',Buffer.byteLength(resource.text),'scripts',scripts.length);
}

try {
  for (const p of [home,env.LOCALAPPDATA,env.APPDATA]) await mkdir(p);
  await writeFile(join(home,'config.toml'),[
    'check_for_update_on_startup = false','model_provider = "fixture"','model = "fixture"',
    '[model_providers.fixture]','name = "fixture"','base_url = "http://127.0.0.1:1/v1"','wire_api = "responses"',
    '[projects.'+JSON.stringify(cwd)+']','trust_level = "trusted"','[analytics]','enabled = false','',
  ].join('\n'));
  cli('plugin','marketplace','add',source);
  const {first,second,version} = await withHost(async rpc=>{
    const first = await fixture(rpc);
    assert.equal(await inventory(rpc,first),undefined);
    const {version,installedPath} = cli('plugin','add',pluginId);
    assert.ok(!relative(home,installedPath).startsWith('..'));
    await probeExisting(rpc,first,'Installed by another process');
    await rpc('config/mcpServer/reload');
    await delay(600);
    await probeExisting(rpc,first,'After config/mcpServer/reload');
    if (reinstall) {
      // On Windows an active stdio process holds its plugin directory open.
      // Test this path before starting any thread that already uses the plugin.
      await rpc('plugin/install',{marketplacePath:join(source,'.agents','plugins','marketplace.json'),pluginName:server});
    }
    const second = await fixture(rpc);
    console.log('New thread with the same host');
    await verify(rpc,second,first,version);
    if (reinstall) {
      console.log('Existing thread after same-host reinstall');
      await verify(rpc,first,second,version);
    }
    return {first,second,version};
  });
  await withHost(async rpc=>{
    console.log('Resuming pre-install thread after host restart'+(reinstall?' with reinstall':' without reinstall'));
    assert.equal((await rpc('thread/resume',{threadId:first})).thread.id,first);
    await verify(rpc,first,second,version);
  });
} finally {
  await rm(cwd,{recursive:true,force:true,maxRetries:5});
}
