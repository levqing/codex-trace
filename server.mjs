import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { SessionStore } from './lib/store.mjs';
import { TraceStore } from './lib/tracestore.mjs';
import { traceSummary, traceDetail } from './lib/trace.mjs';
import { parseSession } from './lib/session.mjs';

const files = new Map([['/', ['index.html','text/html']],['/app.js',['app.js','text/javascript']],['/app.css',['app.css','text/css']]]);
for(const name of ['trajectory','overview']){
  files.set('/'+name+'.js',[name+'.js','text/javascript']);
  files.set('/'+name+'.css',[name+'.css','text/css']);
}
const privateFields = /^(authorization|cookie|set-cookie|access_token|refresh_token|id_token|password|api[-_]?key|client_secret|encrypted_content|raw_content|internal_chat_message_metadata_passthrough)$/i;
export function filter(key, value) {
  if (privateFields.test(key)) return '[已隐藏]';
  if (value?.type === 'reasoning') return {type:'reasoning',content:'[内容已隐藏]'};
  if (typeof value !== 'string') return value;
  return value.replace(/data:image\/[\w.+-]+;base64,[a-zA-Z0-9+/=_-]+/gi,'[图片]')
    .replace(/(Bearer\s+)[\w.~+/-]{12,}=*/gi, '$1[已隐藏]')
    .replace(/\bsk-[a-zA-Z0-9_-]{16,}/g, '[密钥已隐藏]');
}

const failure=(message)=>Object.assign(new Error(message),{status:404});

// Both the desktop plugin and the local preview use this read-only interface.
export function createReader({home,root,exe,focus='',panel=false}){
  if(panel && !/^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(focus))
    throw new Error('当前本机会话 ID 不可用，无法打开专属面板。');
  const sessions = new SessionStore(home), traces = new TraceStore(root,exe);
  let allowed = new Set();
  return async function read(path){
    if(path==='list'){
      const [logs, records] = await Promise.all([sessions.list(), traces.list()]);
      const validLogs = panel ? logs.filter(s=>s.id===focus) : logs;
      const validTraces = panel ? records.filter(s=>s.threadId===focus) : records;
      const titles = new Map(validLogs.map(s=>[s.id,s.title]));
      const items = [
        ...validLogs.map(s=>({...s,kind:'log'})),
        ...validTraces.map(s=>({...s,title:titles.get(s.threadId) || '',kind:'trace'}))
      ].sort((a,b)=>b.updated.localeCompare(a.updated));
      allowed=new Set(items.map(s=>s.kind+'/'+s.id));
      return {items,focus,root,panel};
    }
    const [pathname,query]=path.split('?');
    const match = /^(log|trace)\/([a-f0-9-]{36})(?:\/([\w:-]{1,120}))?$/.exec(pathname.replace(/%3A/ig,':'));
    if (!match)throw failure('没有这条记录');
    const [,kind,id,requestId] = match;
    if(!allowed.has(kind+'/'+id))throw failure('此记录不在面板中');
    const snapshot = await (kind==='log'?sessions:traces).read(id);
    if(panel && kind==='trace' && snapshot.state.root_thread_id!==focus)
      throw failure('录制不属于当前会话');
    if (requestId && kind==='trace') return traceDetail(snapshot,requestId);
    if (snapshot.revision===new URLSearchParams(query).get('revision')) return null;
    const data = kind==='trace' ? traceSummary(snapshot.state) : parseSession(snapshot.rows);
    return {...data,revision:snapshot.revision,malformed:snapshot.malformed};
  };
}

export async function serve({port=0, ...options}) {
  const read=createReader(options);
  const key = randomBytes(24).toString('hex');
  const server = createServer(async (req,res) => {
    res.setHeader('Cache-Control','no-store');
    res.setHeader('Content-Security-Policy',"default-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'");
    res.setHeader('Referrer-Policy','no-referrer');
    res.setHeader('X-Content-Type-Options','nosniff');
    res.setHeader('Cross-Origin-Resource-Policy','same-origin');
    const json = (obj,code=200) => {
      const body = JSON.stringify(obj,filter);
      res.writeHead(code,{'Content-Type':'application/json; charset=utf-8'}).end(body);
    };
    try {
      const host = '127.0.0.1:'+server.address().port;
      if (req.headers.host!==host || (req.headers.origin && req.headers.origin!=='http://'+host) || req.method!=='GET')
        return json({error:'仅支持本机读取'},403);
      const {pathname,searchParams} = new URL(req.url,'http://'+host);
      if (pathname==='/favicon.ico') return res.writeHead(204).end();
      if (files.has(pathname)) {
        const [name,type] = files.get(pathname);
        const data = await readFile(new URL('./public/'+name,import.meta.url));
        return res.writeHead(200,{'Content-Type':type+'; charset=utf-8'}).end(data);
      }
      if (req.headers.authorization!=='Bearer '+key) return json({error:'请使用本次启动时显示的完整链接打开查看器'},401);
      if(!pathname.startsWith('/api/'))throw failure('没有这条记录');
      const result=await read(pathname.slice(5)+(searchParams.size?'?'+searchParams:''));
      if(result===null)return res.writeHead(204).end();
      return json(result);
    } catch (error) {
      json({error:error.status?error.message:'无法读取本地记录，请检查文件或稍后重试'},error.status||500);
    }
  });
  await new Promise((resolve,reject)=>server.once('error',reject).listen(port,'127.0.0.1',resolve));
  return {server,url:'http://127.0.0.1:'+server.address().port+'/'+(options.panel?'?panel=1':'')+'#'+key};
}
