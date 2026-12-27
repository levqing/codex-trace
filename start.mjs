import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { existsSync } from 'node:fs';
import { mkdir, readdir, stat } from 'node:fs/promises';
import { execFileSync, fork, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as zlib from 'node:zlib';
import { serve } from './server.mjs';

const env = process.env, args = process.argv.slice(2);
const win = process.platform==='win32';
const local = env.LOCALAPPDATA || join(homedir(),'.local','share');
const home = resolve(env.CODEX_HOME || join(homedir(),'.codex'));
const root = resolve(env.CODEX_ROLLOUT_TRACE_ROOT || join(local,'CodexTrace','records'));
const bundled = join(homedir(),'.cache','codex-runtimes','codex-primary-runtime','dependencies','node','bin','node.exe');
const cli = args.includes('--record-cli'), app = args.includes('--record-app');

function powershell(command) {
  return execFileSync(join(env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe'),
    ['-NoProfile','-NonInteractive','-Command','[Console]::OutputEncoding=[Text.UTF8Encoding]::new();'+command],
    {encoding:'utf8',windowsHide:true}).trim();
}
async function findExecutable() {
  if (env.CODEX_TRACE_EXE) return resolve(env.CODEX_TRACE_EXE);
  if (!win) return null;
  const bin = join(local,'OpenAI','Codex','bin');
  const files=[];
  for (const entry of await readdir(bin).catch(()=>[])) {
    if (!/^[a-f0-9]+$/i.test(entry)) continue;
    const path = join(bin,entry,'codex.exe');
    if (existsSync(path)) files.push({path,mtime:(await stat(path)).mtimeMs});
  }
  return files.sort((a,b)=>b.mtime-a.mtime)[0]?.path;
}
function findApp() {
  if (!win) throw new Error('请在 Windows 桌面应用上使用录制启动器');
  if (powershell("Get-Process -Name ChatGPT,Codex -ErrorAction SilentlyContinue | Where-Object { $_.Path -like '*\\OpenAI.Codex_*' -or $_.Path -like '*\\OpenAI\\Codex\\bin\\*' } | Select-Object -First 1 -ExpandProperty Id; exit 0"))
    throw new Error('请先从托盘完全退出 Codex / ChatGPT，再运行录制启动器。已运行的进程无法接收新的录制设置。');
  const dir = powershell("Get-AppxPackage -Name 'OpenAI.Codex' | Select-Object -First 1 -ExpandProperty InstallLocation");
  for (const name of ['ChatGPT.exe','Codex.exe']) {
    const file = join(dir,'app',name);
    if (dir && existsSync(file)) return file;
  }
  throw new Error('没有找到桌面应用。可以用 record-cli.cmd 录制 CLI 会话。');
}
async function start() {
  if(args.includes('--panel')){
    const focus=env.CODEX_THREAD_ID;
    if(!focus)throw new Error('请在 Codex 本地对话中打开消息监测。');
    const runtime=win && !zlib.zstdDecompress && existsSync(bundled) ? bundled : process.execPath;
    const child=fork(fileURLToPath(import.meta.url),['--serve-panel'],{
      execPath:runtime,detached:true,windowsHide:true,stdio:['ignore','ignore','ignore','ipc'],
      cwd:fileURLToPath(new URL('.',import.meta.url))
    });
    const message=await new Promise((resolve,reject)=>{
      child.once('message',resolve);
      child.once('error',reject);
      child.once('exit',()=>reject(new Error('面板启动失败')));
    });
    child.disconnect();
    child.unref();
    if(message.error)throw new Error(message.error);
    console.log(message.url);
    return;
  }
  if (!zlib.zstdDecompress && win && existsSync(bundled) && process.execPath!==bundled) {
    const child = spawn(bundled,[fileURLToPath(import.meta.url),...args],{stdio:'inherit'});
    child.on('exit', code=>{process.exitCode=code??1});
    return;
  }
  const exe = await findExecutable();
  if(args.includes('--mcp')){
    const {runMcp}=await import('./lib/mcp.mjs');
    await runMcp({home,root,exe,focus:env.CODEX_THREAD_ID});
    return;
  }
  const launch = app ? findApp() : cli ? exe : null;
  if (app || cli) {
    if (!exe || !existsSync(exe)) throw new Error('请把 CODEX_TRACE_EXE 指向支持 trace-reduce 的 codex.exe');
    if (!zlib.zstdDecompress) throw new Error('请使用 Node.js 24 或更新版本');
    await mkdir(root,{recursive:true,mode:0o700});
    console.log('正在使用本地录制目录 '+root+'\n录制文件可能含源码、提示词及工具结果。仅当前启动的 Codex 进程启用录制。');
  }
  const focus=args.find(a=>a.startsWith('--focus='))?.slice(8)||env.CODEX_THREAD_ID||'';
  if (app && args.includes('--app-only')) {
    const child=spawn(launch,[],{stdio:'ignore',detached:true,env:{...env,CODEX_ROLLOUT_TRACE_ROOT:root}});
    child.on('error',err=>{console.error(err.message);process.exitCode=1});
    child.unref();
    return;
  }
  const panel=args.includes('--serve-panel');
  const {server,url} = await serve({home,root,exe,port:panel?0:Number(env.CODEX_TRACE_PORT||0),focus,panel});
  if(args.includes('--preview') || panel) {
    const stop=setTimeout(()=>server.close(),15*60*1000);
    server.on('request',req=>{ if(req.headers.authorization)stop.refresh(); });
    server.on('close',()=>clearTimeout(stop));
  }
  if(panel && process.send) {
    process.send({url});
    return;
  }
  console.log('\nCodex Trace  '+url+'\n请保留此窗口，按 Ctrl+C 停止查看器。');
  if (args.includes('--open') && win) {
    const browser = spawn(join(env.SystemRoot,'System32','rundll32.exe'),['url.dll,FileProtocolHandler',url],
      {detached:true,windowsHide:true,stdio:'ignore'});
    browser.on('error',()=>console.log('请复制上面的本机地址到浏览器'));
    browser.unref();
  }
  if (launch) {
    const child = spawn(launch,[],{stdio:cli?'inherit':'ignore',detached:app,env:{...env,CODEX_ROLLOUT_TRACE_ROOT:root}});
    child.on('error',err=>{console.error(err.message);server.close()});
    if (app) child.unref();
    if (cli) child.on('exit',()=>console.log('\n录制已结束，查看器仍可使用。'));
  }
}
start().catch(err=>{if(process.send)process.send({error:err.message});else console.error(err.message);process.exitCode=1});
