import { createInterface } from 'node:readline';
import { readFile } from 'node:fs/promises';
import { createReader, filter } from '../server.mjs';

const uri='ui://codex-trace/monitor-v2';
const mimeType='text/html;profile=mcp-app';
const annotations={readOnlyHint:true,destructiveHint:false,openWorldHint:false,idempotentHint:true};
const tools=[
  {
    name:'trace_panel', title:'消息监测', description:'在对话旁查看模型请求、工具返回和 Token。',
    inputSchema:{type:'object',properties:{},additionalProperties:false},annotations,
    _meta:{ui:{resourceUri:uri,visibility:['app']},'openai/ui':{entrypoints:[{type:'thread'}]}}
  },
  {
    name:'read_trace', title:'读取本机记录', description:'为消息监测面板读取本机记录。',
    inputSchema:{type:'object',properties:{path:{type:'string',maxLength:512}},required:['path'],additionalProperties:false},
    annotations,_meta:{ui:{visibility:['app']}}
  }
];
const resource={uri,name:'消息监测',mimeType};
const uuid=/^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i;

async function html(){
  const [page,css,ledgerCss,chartCss,bridge,ledger,chart,app]=await Promise.all([
    'index.html','app.css','trajectory.css','overview.css','bridge.js','trajectory.js','overview.js','app.js'].map(name=>
    readFile(new URL('../public/'+name,import.meta.url),'utf8')));
  return page.replace(/<link rel="stylesheet" href="\/[^"]+">/g,'')
    .replace(/<script [^>]+src="\/[^"]+"><\/script>/g,'')
    .replace('</head>',()=>'<style>'+[css,ledgerCss,chartCss].join('\n')+'</style></head>')
    .replace('</body>',()=>[bridge,ledger,chart,app].map(s=>'<script>'+s+'</script>').join('')+'</body>');
}

export function createMcpHandler(options){
  // Desktop may multiplex callers over the same stdio transport. Keep reader
  // scopes independent and never infer the current thread from file recency.
  const readers=new Map();
  async function query(params){
    const path=params.arguments?.path;
    if(typeof path!=='string'||path.length>512)throw new Error('Invalid path');
    const focus=[params._meta?.threadId,options.focus].find(v=>typeof v==='string'&&uuid.test(v))?.toLowerCase()||'';
    if(!readers.has(focus)){
      if(readers.size>=6)readers.delete(readers.keys().next().value);
      readers.set(focus, createReader({...options,focus,panel:!!focus}));
    }
    const data=await readers.get(focus)(path);
    if(path==='list' && !focus)Object.assign(data,{manual:true,panel:true});
    // _meta is available to the UI only. Never return log content in text or structuredContent.
    return {content:[],_meta:{data:JSON.parse(JSON.stringify(data,filter))}};
  }
  return async ({method,params={}})=>{
    switch(method){
      case 'initialize':
        return {
          protocolVersion:['2024-11-05','2025-03-26','2025-06-18','2025-11-25','2026-07-28'].includes(params.protocolVersion)
            ? params.protocolVersion : '2025-11-25',
          capabilities:{resources:{},tools:{}},serverInfo:{name:'codex-trace',title:'消息监测',version:'1.1.0'}
        };
      case 'ping':return {};
      case 'tools/list':return {tools};
      case 'resources/list':return {resources:[resource]};
      case 'resources/templates/list':return {resourceTemplates:[]};
      case 'resources/read':
        if(params.uri!==uri)throw Object.assign(new Error('Resource unavailable'),{code:-32002});
        return {contents:[{...resource,text:await html(),_meta:{
          ui:{prefersBorder:false,csp:{connectDomains:[],resourceDomains:[]}},
          'openai/ui':{availableDisplayModes:['fullscreen']}
        }}]};
      case 'tools/call':
        if(params.name==='trace_panel')return {content:[]};
        if(params.name!=='read_trace')throw Object.assign(new Error('Unknown tool'),{code:-32602});
        try{return await query(params);}
        catch(e){return {isError:true,content:[{type:'text',text:e.status?e.message:'无法读取本机记录，请重试。'}]};}
      default:throw Object.assign(new Error('Method not found'),{code:-32601});
    }
  };
}

export async function runMcp(options){
  const handle=createMcpHandler(options);
  const input=createInterface({input:process.stdin,crlfDelay:Infinity,terminal:false});
  for await (const line of input){
    if(!line.trim())continue;
    let msg;
    try{
      msg=JSON.parse(line);
      if(msg.id==null || !msg.method)continue;
      const result=await handle(msg);
      process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:msg.id,result})+'\n');
    }catch(e){
      const code=!msg?-32700:Number.isInteger(e.code)?e.code:-32603;
      const message=code===-32603?'Internal error':code===-32700?'Parse error':e.message;
      process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:msg?.id??null,error:{code,message}})+'\n');
    }
  }
}
