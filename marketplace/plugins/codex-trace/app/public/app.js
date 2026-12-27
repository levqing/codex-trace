const $ = id => document.getElementById(id);
const native = !!window.traceBridge;
let panel = native || new URLSearchParams(location.search).has('panel'), manual=false;
document.body.classList.toggle('panel',panel);
const key = native ? null : location.hash.slice(1) || sessionStorage.getItem('key');
if (!native && location.hash) {
  sessionStorage.setItem('key', key);
  history.replaceState(null,'',location.pathname+location.search);
}
const shapes = {
  bars:'M3 5h9m3 0h6M5 12h11m-7 7h12',
  chevron:'M6 9l6 6 6-6',
  fold:'M6 9l6-6 6 6M6 15l6 6 6-6',
  unfold:'M6 3l6 6 6-6M6 21l6-6 6 6',
  search:'M21 21l-5-5 M18 10a8 8 0 1 1-16 0 8 8 0 1 1 16 0',
  x:'M6 6l12 12M6 18L18 6', left:'M15 6l-6 6 6 6', right:'M9 6l6 6-6 6',
  arrow:'M4 12h16m-5-5 5 5-5 5', down:'M5 19h14M12 3v12m-5-5 5 5 5-5',
  chat:'M21 15a3 3 0 0 1-3 3H9l-6 3V6a3 3 0 0 1 3-3h12a3 3 0 0 1 3 3Z',
  record:'M2 12h5l3-8 4 16 3-11 2 3h3', panel:'M3 4h18v16H3z M9 4v16',
  pause:'M8 5v14m8-14v14',play:'M7 4v16l12-8z',
  refresh:'M20 10a8 8 0 0 0-14-4L3 9m0-5v5h5m-4 5a8 8 0 0 0 14 4l3-3m0 5v-5h-5',
  help:'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0M9 9a3 3 0 1 1 4 3c-1 .5-1 1-1 2m0 3h.01',
  info:'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0M12 11v5m0-9h.01',
  shield:'M12 2l8 3v6c0 5-3 8-8 11-5-3-8-6-8-11V5z M8 12l3 3 5-6',
  tool:'M15 5a5 5 0 0 0-6 6l-6 6a2.8 2.8 0 0 0 4 4l6-6a6 6 0 0 0 7-7l-4 4-4-4z',
  user:'M16 8a4 4 0 1 1-8 0 4 4 0 1 1 8 0M4 21v-2a5 5 0 0 1 5-5h6a5 5 0 0 1 5 5v2',
  model:'M10 3l2.3 6.7L19 12l-6.7 2.3L10 21l-2.3-6.7L1 12l6.7-2.3zM19 2v6m-3-3h6',
  clock:'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0M12 6v6l4 2',
  copy:'M9 9h12v12H9zM15 6V3H3v12h3',
  check:'M5 12l5 5L20 7', bad:'M12 3L2 21h20z M12 9v5m0 3h.01',
  back:'M8 4L2 10l6 6m-6-6h12q7 0 7 9',
};
function icon(name,size=16) {
  return '<svg class="ico-'+name+'" width="'+size+'" height="'+size+'" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.8" aria-hidden="true"><path d="'+shapes[name]+'"/></svg>';
}
document.querySelectorAll('[data-icon]').forEach(el=>el.innerHTML=icon(el.dataset.icon));
const escapeMap = {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'};
const esc = x=>String(x??'').replace(/[&<>"']/g,c=>escapeMap[c]);
const num = n=>Number.isFinite(n)?n.toLocaleString('en-US'):'—';
const number = i=>'#'+String(i+1).padStart(3,'0');
const clock = t=>t ? new Date(t).toLocaleTimeString('zh-CN',{hour12:false}) : '—';
const stringify = x=>typeof x==='string'?x:JSON.stringify(x,null,2);
let items=[], selected, data, current=-1, tab='flow', filter='all', only=false, follow=true, live=true;
let detail, detailError='', visible=[], loading=false, generation=0, lastList=0, rerun=false, detailSeq=0, toastTimer;
const calls = ()=>data?.calls || [];
const titleOf = i=>i.title || (i.kind==='trace'?'实录 · ':'会话 · ')+(i.threadId || i.id).slice(0,12);
const outputs = c=>c.output.filter(m=>m.role==='tool');
const trace = ()=>selected?.kind==='trace';
const {project,filterSteps,duration,schema,brief}=window.TraceLedger;
let view='ledger',range=null,activeId='',ledger=project([]),pageSize=60,showChart=true;
const closed={turns:new Set(),steps:new Set(),subs:new Set()};
const overview=window.createOverview($('overview'),{
  select(id){
    const row=ledger.byId.get(id);
    if(!row)return;
    if(!visible.includes(row.i) || !$('requests').querySelector('[data-event="'+row.id+'"]') && filtering())clearFilters();
    openRecord(row);
  },
  range(value){
    range=value;
    if(range)follow=false;
    statusBar();
    searchList();
  }
});
function filtering(){return !!(range || filter!=='all' || $('search').value.trim());}
function clearFilters(){
  range=null;filter='all';$('search').value='';
  overview.reset();
}
function clearLedger(){
  activeId='';pageSize=60;ledger=project([]);
  for(const set of Object.values(closed))set.clear();
  clearFilters();
  overview.update([],null);
  $('stats').textContent='';
  $('hits').hidden=true;
}
function toast(text){
  $('toast').hidden=false;
  $('toast').textContent=text;
  clearTimeout(toastTimer);
  toastTimer=setTimeout(()=>$('toast').hidden=true,1900);
}
async function api(path){
  if(native)return window.traceBridge.api(path);
  const res = await fetch('/api/'+path,{headers:{Authorization:'Bearer '+key}, cache:'no-store'});
  if(res.status===204) return null;
  const obj = await res.json();
  if(!res.ok) throw new Error(obj.error || '读取失败');
  return obj;
}
function statusBar(){
  $('live').innerHTML=(live?'实时刷新':'已暂停')+icon(live?'pause':'play',13);
  $('live').setAttribute('aria-pressed',live);
  $('live').title=live?'暂停自动刷新':'恢复自动刷新';
  $('follow').setAttribute('aria-pressed',follow);
  $('traceOnly').setAttribute('aria-pressed',only);
  $('resume').hidden=follow || !selected;
  $('follow').title=follow?'暂停跟随最新请求':'回到最新请求';
}
function renderSessions(){
  if(panel){
    const selector=$('source');
    const options=(manual?'<option value="">选择会话</option>':'')+items.map(s=>'<option value="'+esc(s.id)+'">'+(s.kind==='log'?'会话日志':'实录'+(items.length>2?' · '+esc(clock(s.updated)):''))+(manual?' · '+esc(titleOf(s).slice(0,45)):'')+'</option>').join('');
    if(selector.innerHTML!==options)selector.innerHTML=options;
    selector.hidden=!items.length;
    selector.value=selected?.id || '';
    selector.disabled=!manual && items.length<2;
    selector.title=manual?'选择要查看的本机会话':items.length<2?'仅有这一种数据来源':'切换当前会话的实录或日志';
    return;
  }
  const q=$('sessionSearch').value.trim().toLowerCase();
  let html='',last='';
  const today=new Date().toDateString(), yesterday=new Date(Date.now()-86400000).toDateString();
  for (const item of items){
    if(only && item.kind!=='trace' || ![titleOf(item),item.id,item.threadId].join(' ').toLowerCase().includes(q)) continue;
    const date=new Date(item.updated), d=date.toDateString();
    const label=d===today?'今天':d===yesterday?'昨天':date.toLocaleDateString('zh-CN',{month:'short',day:'numeric',year:date.getFullYear()===new Date().getFullYear()?undefined:'numeric'});
    if(label!==last) html+='<div class="date">'+esc(label)+'</div>';
    last=label;
    const title=titleOf(item);
    html+='<button data-session="'+esc(item.id)+'" aria-current="'+(item.id===selected?.id)+'" title="'+esc((item.kind==='trace'?'实录 · ':'日志 · ')+title+'\n'+item.id)+'">'+icon(item.kind==='trace'?'record':'chat',15)+'<span class="session-name">'+esc(title)+'</span>'+(item.kind==='trace'?'<span class="source trace">实录</span>':'')+'</button>';
  }
  const out=html||'<div class="empty">'+(q?'没有匹配的会话':'还没有'+(only?'实录':'会话'))+'<br><button data-action="help">查看录制方法</button></div>';
  if(renderSessions.last!==out) $('sessions').innerHTML=out;
  renderSessions.last=out;
}
function selectSession(item){
  selected=item;
  generation++;
  data=detail=null;
  clearLedger();
  current=-1;
  follow=true;
  filter='all';
  tab='flow';
  $('search').value='';
  $('title').textContent=panel?'消息监测':titleOf(item);
  $('title').title=titleOf(item);
  document.body.classList.remove('show-rail','inspect');
  $('requests').innerHTML='';
  $('count').textContent='—';
  $('summary').innerHTML='';
  $('detail').innerHTML='<div class="empty">正在读取记录…</div>';
  renderSessions();
  statusBar();
}
function clipped(text){
  const q=$('search').value.trim();
  const label=String(text??'');
  if(!q)return esc(label);
  const at=label.toLowerCase().indexOf(q.toLowerCase());
  return at<0?esc(label):esc(label.slice(0,at))+'<mark>'+esc(label.slice(at,at+q.length))+'</mark>'+esc(label.slice(at+q.length));
}
function elapsed(row){
  return row.end!=null && row.start!=null ? row.end-row.start : null;
}
function compactTime(row){
  const n=elapsed(row);
  if(row.failed)return '<span class="error-ink">'+icon('bad',12)+'失败</span>';
  if(n!=null)return '<span class="row-clock" title="'+(trace()?'执行时长':'日志间隔')+'">'+duration(n)+'</span>';
  if(['pending','running','in_progress'].includes(row.item?.status))return '<span class="waiting">等待中</span>';
  return '';
}
function rowHtml(row){
  const {id,kind,item}=row;
  const isTool=row.lane==='tool',nested=kind==='subtool';
  const selected=activeId===id;
  let name=kind==='subtool'?'子工具':kind==='tool'?'工具':row.label;
  let text=brief(item.text);
  if(isTool){
    const title='<strong>'+clipped(row.label)+'</strong>';
    const result=item.result!=null?'<span class="ledger-result">'+icon('arrow',12)+clipped(brief(item.result)||'空结果')+'</span>':'';
    text=title+' '+clipped(text)+result;
  }else text=clipped(text||'无文字内容');
  const stamp=row.start!=null?clock(row.start):'';
  const label=esc(name+' '+(isTool?row.label:'')+' '+stamp);
  const attrs='data-event="'+id+'" aria-current="'+selected+'" title="'+label+'"';
  const children=item.children?.length;
  let html='<button class="event event-'+kind+'" '+attrs+'><span class="role-tag">'+esc(name)+'</span>'+
    '<span class="event-body">'+text+'</span>'+compactTime(row)+'</button>';
  if(children && !nested && !filtering()){
    const fold=closed.subs.has(id);
    html+='<button class="child-toggle" data-toggle="subs" data-group="'+id+'" aria-expanded="'+!fold+'">'+icon(fold?'right':'chevron',12)+children+' 个子调用</button>';
  }
  return html;
}
function groupTitle(t,folded){
  const title='第 '+t.turn+' 轮';
  const overview=folded||filtering()?brief(t.prompt,76):[t.tools+' 次调用',t.tokens?num(t.tokens)+' tok':''].filter(Boolean).join(' · ');
  return '<button class="turn-head" data-toggle="turns" data-group="'+esc(t.turn)+'" aria-expanded="'+!folded+'">'+icon(folded?'right':'chevron',13)+
    '<b>'+esc(title)+'</b><span class="ellipsis">'+esc(overview)+'</span><small>'+t.steps.length+' 步</small></button>';
}
function modelRow(s,folded){
  const n=s.c.input.filter(x=>x.role==='tool').length;
  const model=s.model, t=s.c.usage?.total_tokens;
  const stat=s.c.source==='pending'?'等待响应':s.failed?'异常':Number.isFinite(t)?num(t)+' tok':'';
  const currentEvent=activeId===model.id;
  return '<div class="step-row"><button data-toggle="steps" data-group="'+s.i+'" title="折叠或展开此步骤" aria-expanded="'+!folded+'">'+
    icon(folded?'right':'chevron',13)+'</button><button class="step-link" data-event="'+model.id+'" aria-current="'+currentEvent+'">'+
    '<b>'+number(s.i)+'</b><span>第 '+s.step+' 步</span>'+
    (n?'<span class="fed" title="本次输入中的工具返回">'+icon('back',12)+n+'</span>':'')+
    '<span class="step-time">'+esc(clock(s.c.time))+'</span><span class="step-stat '+(s.failed?'error-ink':'')+'">'+stat+'</span></button></div>';
}
function ledgerRows(steps){
  let html='',last;
  const filtered=filtering();
  for(const s of steps){
    const foldedTurn=!filtered && closed.turns.has(String(s.turn));
    if(s.turn!==last){
      html+=groupTitle(ledger.turns.get(s.turn),foldedTurn);
      last=s.turn;
    }
    if(foldedTurn)continue;
    const folded=!filtered && closed.steps.has(String(s.i));
    for(const row of s.rows){
      if(row.kind==='model'){html+=modelRow(s,folded);continue;}
      if(folded || (!filtered && row.parent && closed.subs.has(row.parent)))continue;
      html+=rowHtml(row);
    }
  }
  return html;
}
function requestRows(steps){
  let last,html='';
  for(const s of steps){
    const {c,i}=s,tool=outputs(c);
    if(last!==c.turn){
      const prompt=ledger.turns.get(s.turn).prompt;
      html+='<div class="turn"><span>第 '+esc(c.turn)+' 轮</span><div>'+esc(brief(prompt)||'会话续接')+'</div></div>';
      last=c.turn;
    }
    const label=tool.length?tool.map(x=>x.name).join(', '):c.source==='pending'?'等待模型响应':s.failed?'请求失败':c.output.length?'模型回复':'模型请求';
    const preview=tool[0]?.text||c.output[0]?.text||c.input.at(-1)?.text||'暂无可见内容';
    html+='<button data-select="'+i+'" class="req '+(s.failed?'failed':'')+'" aria-current="'+(current===i)+'">'+
      '<div class="row-meta"><strong>'+number(i)+'</strong><span>'+esc(clock(c.time))+'</span><span>'+num(c.usage?.total_tokens)+' tok</span></div>'+
      '<div class="row-title '+(!tool.length?'reply':'')+'">'+icon(tool.length?'tool':'chat',14)+'<span class="ellipsis">'+clipped(label)+'</span>'+(s.failed?icon('bad',14):'')+'</div>'+
      '<div class="preview">'+clipped(brief(preview))+'</div></button>';
  }
  return html;
}
function foldKeys(kind){
  if(kind==='turns')return [...ledger.turns.keys()].map(String);
  if(kind==='steps')return ledger.steps.map(s=>String(s.i));
  return ledger.events.filter(e=>e.item?.children?.length).map(e=>e.id);
}
function renderList(scroll=false){
  const steps=filterSteps(ledger,{filter,range,query:$('search').value});
  visible=steps.map(s=>s.i);
  $('count').textContent=num(ledger.steps.length);
  $('stats').innerHTML='<span title="从第一条到最后一条记录，含空闲时间">跨度 <b>'+duration(ledger.elapsed)+'</b></span><span>轮次 <b>'+ledger.turns.size+'</b></span>'+
    '<span>调用 <b>'+num(ledger.toolCount)+'</b></span>'+(ledger.subCount?'<span>子调用 <b>'+num(ledger.subCount)+'</b></span>':'')+
    (ledger.bad?'<button class="error-ink" data-filter="failed">'+ledger.bad+' 异常</button>':'');
  document.querySelectorAll('[data-filter]').forEach(el=>el.setAttribute('aria-pressed',el.dataset.filter===filter));
  document.querySelectorAll('[data-view]').forEach(el=>el.setAttribute('aria-pressed',el.dataset.view===view));
  $('folds').hidden=view!=='ledger';
  for(const btn of document.querySelectorAll('[data-fold]')){
    const key=btn.dataset.fold,expanded=!closed[key].size;
    btn.hidden=key==='subs'&&!ledger.subCount;
    btn.disabled=filtering();
    btn.setAttribute('aria-pressed',!expanded);
    const name={turns:'轮次',steps:'步骤',subs:'子调用'}[key];
    btn.title=filtering()?'筛选期间自动展开':(expanded?'全部折叠':'全部展开')+name;
    btn.innerHTML=icon(expanded?'fold':'unfold',12)+name;
  }
  $('overview').hidden=!showChart || !ledger.timed.length;
  $('chartToggle').setAttribute('aria-pressed',showChart);
  if(!$('overview').hidden)overview.update(ledger.timed,activeId);
  $('hits').hidden=!filtering();
  $('hits').innerHTML='<span>'+(range?'选区 '+duration(range[1]-range[0])+' · ':'')+steps.length+' 个匹配步骤</span><button data-action="clear">清除筛选 '+icon('x',13)+'</button>';
  const hidden=Math.max(0,steps.length-pageSize);
  const load=hidden?'<button class="load-earlier" data-action="more">加载更早的 '+Math.min(60,hidden)+' 步 · 还剩 '+num(hidden)+' 步</button>':'';
  const rendered=steps.slice(hidden);
  const html=view==='ledger'?ledgerRows(rendered):requestRows(rendered);
  const list=$('requests');
  const top=list.scrollTop;
  list.classList.toggle('ledger',view==='ledger');
  list.innerHTML=load+(html||'<div class="empty">'+(ledger.steps.length?'没有匹配的记录':'暂无请求，等待会话更新')+'</div>');
  $('summary').innerHTML='<span>'+num(ledger.steps.length)+' 次请求</span><span title="有用量记录的请求 '+ledger.recorded+' 条">累计 Token <b>'+num(ledger.recorded?ledger.token:null)+'</b></span>';
  if(scroll && follow)list.scrollTop=list.scrollHeight;
  else if(scroll)scrollToSelection();
  else list.scrollTop=top;
}
function scrollToSelection(){
  $('requests').querySelector('[aria-current=true]')?.scrollIntoView({block:'nearest'});
}

function highlight(text){
  if(text.length>120000) return esc(text);
  const regex=/"(?:\\.|[^"\\])*"(?=\s*:)|"(?:\\.|[^"\\])*"|\b(?:true|false|null|-?\d+(?:\.\d+)?)\b/g;
  let html='',last=0;
  for(const m of text.matchAll(regex)){
    const end=m.index+m[0].length;
    const cls=m[0][0]!=='"'?'num':/^\s*:/.test(text.slice(end,end+8))?'key':'str';
    html+=esc(text.slice(last,m.index))+'<span class="'+cls+'">'+esc(m[0])+'</span>';
    last=end;
  }
  return html+esc(text.slice(last));
}
const sources=[];
function tree(value,depth=0,key='',wide=false){
  const tag=key===''?'':'<span class="key">'+esc(key)+'</span> ';
  if(value===null||typeof value!=='object'){
    const text=stringify(value);
    if(typeof value==='string' && text.length>220){
      return '<details><summary>'+tag+esc(brief(text,72))+'…</summary><pre>'+esc(text)+'</pre></details>';
    }
    return '<div class="branch">'+tag+'<span class="'+(typeof value==='string'?'str':'num')+'">'+esc(text)+'</span></div>';
  }
  const items=Object.entries(value);
  const label=Array.isArray(value)?'['+items.length+']':'{'+items.length+'}';
  if(depth>=10)return '<details><summary>'+tag+label+'</summary><pre>'+esc(stringify(value))+'</pre></details>';
  return '<details '+(!depth||depth===1&&wide?'open':'')+'><summary>'+tag+'<span>'+label+'</span></summary><div class="branches">'+
    items.slice(0,150).map(([k,v])=>tree(v,depth+1,k)).join('')+(items.length>150?'<p class="info">其余内容请切换到原文查看</p>':'')+'</div></details>';
}
function block(label,value,mode='code'){
  if(value==null)return '';
  const original=stringify(value);
  const index=sources.push(original)-1;
  let text=original;
  let parsed=typeof value==='object'?value:null;
  if(!parsed && mode!=='prose' && /^[\[{]/.test(text.trim())){
    try{parsed=JSON.parse(text);text=stringify(parsed);}catch{}
  }
  const long=text.length>530||text.split('\n',14).length>11;
  const canTree=parsed && text.length<110000 && mode!=='prose';
  return '<div data-source="'+index+'" class="block '+(mode==='full'?'full':'')+'"><div class="block-title"><b>'+esc(label)+'</b>'+
    (canTree?'<button class="small-btn" data-action="tree">树形</button>':'')+
    (parsed?'<button class="small-btn" data-action="raw">原文</button>':'')+
    (mode!=='prose'?'<button class="small-btn" data-action="wrap" aria-pressed="true">折行</button>':'')+
    '<button class="icon" data-action="copy" title="复制原文">'+icon('copy',14)+'</button></div>'+
    '<pre class="primary '+(mode==='prose'?'prose':'')+'">'+(parsed?highlight(text):esc(text))+'</pre>'+
    '<div class="json-tree" hidden></div><pre class="raw" hidden></pre>'+
    (long&&mode!=='full'?'<button class="expand" data-action="expand">展开全部</button>':'')+'</div>';
}
function switchContent(btn,mode){
  const box=btn.closest('.block'),source=sources[box.dataset.source];
  const treeView=box.querySelector('.json-tree'),raw=box.querySelector('.raw');
  const showTree=mode==='tree' && treeView.hidden, showRaw=mode==='raw' && raw.hidden;
  if(showTree && !treeView.childElementCount)treeView.innerHTML=tree(JSON.parse(source),0,'',true);
  if(showRaw)raw.textContent=source;
  treeView.hidden=!showTree;raw.hidden=!showRaw;
  box.querySelector('.primary').hidden=showTree||showRaw;
  for(const part of box.querySelectorAll('.small-btn')) {
    const action=part.dataset.action;
    if(action!=='wrap')part.setAttribute('aria-pressed',action==='tree'?showTree:showRaw);
  }
  if(box.querySelector('.expand'))box.querySelector('.expand').hidden=showTree;
}
function jump(id,reverse){
  if(!id) return '';
  const list=calls();
  const matches=(c,i)=>c.thread===list[current].thread && (reverse?i<current:i>current) && (reverse?c.output:c.input).some(x=>x.call_id===id);
  const index=reverse?list.findLastIndex(matches):list.findIndex(matches);
  return '<div class="linked"><code class="ellipsis" title="'+esc(id)+'">'+esc(id)+'</code>'+
    (index<0?'':'<button class="text-button" data-select="'+index+'">'+(reverse?'查看调用 ':'查看后续输入 ')+number(index)+icon('right',13)+'</button>')+'</div>';
}
function flag(status){
  if(status==='failed')return '<span class="flag fail">失败</span>';
  if(status==='completed')return '<span class="flag ok">'+icon('check',12)+'已完成</span>';
  const labels={pending:'等待返回',running:'执行中',in_progress:'执行中',aborted:'已中断',canceled:'已取消',cancelled:'已取消',interrupted:'已中断'};
  return '<span class="flag">'+esc(labels[status]||status||'未记录结果')+'</span>';
}
function dateTime(t){
  if(t==null||!Number.isFinite(new Date(t).getTime()))return '—';
  const d=new Date(t);
  return d.toLocaleDateString('sv-SE')+' '+clock(d)+'.'+String(d.getMilliseconds()).padStart(3,'0');
}
function pairs(items){
  return '<dl class="properties">'+items.map(([label,v])=>'<div><dt>'+esc(label)+'</dt><dd>'+esc(v??'—')+'</dd></div>').join('')+'</dl>';
}
function timing(row){
  const tool=row.lane==='tool',model=row.kind==='model',item=row.item;
  const captured=trace()||item.startTime;
  const rows=[];
  if(model){
    if(captured)rows.push(['请求开始',dateTime(item.startTime||item.time)],['响应结束',dateTime(item.endTime)],['模型耗时',duration(item.duration)]);
    else rows.push([item.source==='pending'?'用户输入记录':'响应记录',dateTime(item.time)],['模型耗时','未记录']);
  }else if(tool){
    rows.push([trace()?'执行开始':'调用记录',dateTime(row.start)],[trace()?'执行结束':'返回记录',dateTime(row.end)]);
    if(!trace())rows.push(['日志间隔',duration(elapsed(row))]);
    if(item.executionStartTime)rows.push(['执行开始',dateTime(item.executionStartTime)],['执行结束',dateTime(item.executionEndTime)]);
    if(trace()||item.duration!=null)rows.push(['工具耗时',duration(item.duration)]);
  }else rows.push(['记录时间',dateTime(row.start)]);
  rows.push(['计时来源',trace()?'Rollout Trace':'会话日志']);
  return pairs(rows)+(captured?'':'<p class="info">'+(tool?'日志间隔包含等待、执行和写入时间。':'普通日志没有精确的模型请求起止时间。')+'</p>');
}
function recordBody(row){
  const {item,kind,parent,i}=row;
  const step=ledger.steps[i],tool=row.lane==='tool';
  if(tab==='timing')return timing(row);
  if(tab==='record')return block('记录字段',item,'full');
  const runtime=tool && detail?.tools?.find(t=>t.id===item.call_id);
  const original=tool && item.call_id && detail?.response?.output_items?.find(x=>x.call_id===item.call_id);
  const invocation=runtime?.invocation;
  const arg=original?.arguments??original?.input??invocation?.payload?.arguments??invocation?.payload?.input??invocation?.arguments??invocation?.input??(parent&&invocation?invocation:item.text);
  const result=runtime?.display??item.result;
  if(tab==='schema'){
    const definition=schema(detail?.request,item.name);
    if(definition)return block('本次请求中的工具定义',definition,'full');
    return '<p class="empty">'+(!trace()?'会话日志没有保存本次请求的工具定义。':detailError?'实录读取失败。':!detail?'正在读取实录…':'本次请求没有匹配的工具定义。子调用可能只存在于运行时。')+'</p>';
  }
  if(tab==='args'){
    let code;
    try{
      const args=typeof arg==='string'?JSON.parse(arg):arg;
      if(typeof args?.code==='string')code=args.code;
    }catch{}
    return (code?block('代码',code,'full'):'')+block('调用参数',arg,'full')+(invocation?block('运行时调用',invocation):'');
  }
  const pending='<p class="empty">'+(item.status==='pending'?'等待工具返回':'未记录返回内容')+'</p>';
  if(tab==='result'){
    const shown=runtime?.visible??result;
    return (shown!=null?block(parent?'返回给父工具':runtime?.visible!=null?'模型可见结果':'返回内容',shown,'full'):pending)+
      (runtime?.result!=null?block('运行时返回',runtime.result,'full'):'');
  }
  let html='<div class="trail"><button class="text-button" data-select="'+i+'">第 '+step.turn+' 轮 · 第 '+step.step+' 步 · '+number(i)+'</button>';
  if(parent)html+=icon('right',12)+'<button class="text-button" data-event="'+parent+'">'+esc(ledger.byId.get(parent)?.label)+'</button>';
  html+='</div>';
  if(!tool)return html+block(row.label+'消息',item.text,'prose')+timing(row);
  html+='<div class="line tool-name"><strong>'+esc(item.name)+'</strong>'+flag(item.status||runtime?.status)+'</div>';
  html+=jump(item.call_id,false);
  const info=[['层级',kind==='subtool'?'子调用':'模型调用工具']];
  if(item.exitCode!=null)info.push(['退出码',item.exitCode]);
  if(item.duration!=null)info.push(['工具耗时',duration(item.duration)]);
  else if(!trace()&&elapsed(row)!=null)info.push(['日志间隔',duration(elapsed(row))]);
  html+=pairs(info);
  const children=step.rows.filter(r=>r.parent===row.id);
  if(children.length)html+='<div class="children">'+children.map(rowHtml).join('')+'</div>';
  return html+block('调用参数',arg)+(result!=null?block('返回内容',result):pending);
}
function direction(from,to,type,status){
  const [name,color]=({user:['user','blue'],assistant:['model','teal'],tool:['tool','violet'],result:['back','teal']})[type];
  return '<div class="segment-title"><span class="badge '+color+'">'+icon(name,15)+'</span><b>'+esc(from)+'</b>'+icon('arrow',14)+'<span>'+esc(to)+'</span>'+(status?flag(status):'')+'</div>';
}
function flow(c) {
  let html='';
  if(!trace()) html+='<div class="info">'+icon('info',14)+'<span>会话日志仅显示已记录的增量消息</span><button class="text-button" data-action="help">如何录制请求体</button></div>';
  else if(detail?.request) {
    const r=detail.request;
    html+='<div class="info">'+icon('record',15)+'<span>实际发送 '+num(r.input?.length)+' 项输入'+(r.previous_response_id?' · 增量续接':'')+'，下方展示新增消息</span><button class="text-button" data-tab="input">逐项查看</button></div>';
  }
  for (const item of c.input){
    if(item.role==='context'){
      if(item.text.includes('压缩'))html+='<div class="notice">'+esc(item.text)+'</div>';
      continue;
    }
    const tool=item.role==='tool';
    html+='<section class="segment">'+direction(tool?'工具返回':'用户','模型',tool?'result':'user')+
      block(tool?item.name||'返回内容':'输入消息',item.text,tool?'code':'prose')+(tool?jump(item.call_id,true):'')+'</section>';
  }
  for(const item of c.output){
    if(item.role==='assistant'){
      html+='<section class="segment">'+direction('模型','客户端','assistant')+block(item.phase==='commentary'?'进度消息':'输出消息',item.text,'prose')+'</section>';
    }else{
      const tool=detail?.tools?.find(t=>t.id===item.call_id);
      const original=detail?.response?.output_items?.find(o=>o.call_id===item.call_id);
      const result=tool?.display??item.result;
      html+='<section class="segment">'+direction('模型',item.name||'工具','tool',item.status||tool?.status||'未记录结果')+
        block('调用参数',original?.arguments??original?.input??item.text)+
        jump(item.call_id,false)+
        (result!=null?block('工具返回'+(item.resultTime?' · '+clock(item.resultTime):''),result):'<div class="info">暂无已记录的工具结果</div>')+'</section>';
    }
  }
  if(!c.output.length) html+='<p class="empty">'+(c.source==='pending'?'等待模型响应':'暂无公开输出项')+'</p>';
  return html;
}

function inputs(request) {
  if(!request)return '';
  if(!Array.isArray(request.input))return block('input',request.input,'full') || '<p class="empty">没有 input 字段</p>';
  const prior=request.previous_response_id;
  const link=prior?calls().findIndex(c=>c.id===prior):-1;
  let html='<div class="info">'+icon('info',14)+'按客户端实际发送顺序排列，共 '+request.input.length+' 项</div>';
  if(prior)html+='<div class="linked"><code class="ellipsis">previous_response_id · '+esc(prior)+'</code>'+
    (link>=0?'<button class="text-button" data-select="'+link+'">上一响应 '+number(link)+'</button>':'')+'</div>';
  for(const [i,item] of request.input.entries()){
    const label=[item?.role,item?.type,item?.name].filter(Boolean).join(' · ');
    const id=item?.call_id;
    const open=i===request.input.length-1;
    html+='<details class="entry"'+(open?' open':'')+'><summary><b>input['+i+']</b> '+esc(label)+
      (id?' · '+esc(id):'')+'</summary>'+(id?jump(id,true):'')+block('输入项 '+i,item)+'</details>';
  }
  return html;
}
function renderDetail(keep=false){
  sources.length=0;
  const c=calls()[current];
  if(!c){
    $('detail').innerHTML='<div class="empty">当前会话暂无模型请求</div>';
    return;
  }
  const position=keep ? $('body')?.scrollTop : 0;
  const index=visible.indexOf(current);
  const u=c.usage;
  const row=ledger.byId.get(activeId)||ledger.steps[current].model;
  const record=row.kind!=='model';
  const tabs=record?(row.lane==='tool'?{summary:'概述',args:'参数',result:'结果',schema:'Schema',timing:'计时'}:{summary:'概述',record:'记录 JSON',timing:'计时'}):
    trace()?{flow:'消息流',input:'实发输入',request:'请求 JSON',response:'响应 JSON',tools:'工具详情',timing:'计时'}:{flow:'消息流',log:'记录 JSON',timing:'计时'};
  if(!tabs[tab])tab=record?'summary':'flow';
  const badge={usage:'会话日志',estimate:'日志推断',pending:'等待响应',trace:'请求实录'}[c.source];
  const header='<div class="detail-head"><div class="line"><button class="icon narrow-only" data-action="back" title="返回时间线">'+icon('left')+'</button>'+
    '<h2>'+(record?(row.lane==='tool'?(row.parent?'子工具':'工具'):esc(row.label)):'请求')+' <span class="mono">'+number(current)+'</span></h2><span class="source '+(trace()?'trace':'')+'">'+badge+'</span>'+
    '<span class="next-prev"><button class="icon" data-action="prev" title="上一条" '+(index<=0?'disabled':'')+'>'+icon('left')+'</button>'+
    '<button class="icon" data-action="next" title="下一条" '+(index<0||index>=visible.length-1?'disabled':'')+'>'+icon('right')+'</button></span></div>'+
    '<div class="meta"><span>'+icon('model',14)+esc(c.model||data.model||'未记录模型')+'</span><span>'+icon('clock',13)+esc(clock(row.start))+
    (elapsed(row)!=null?' · '+duration(elapsed(row))+(trace()?'':' 间隔'):'')+'</span>'+
    (c.id?'<button class="mono" data-action="id" title="'+esc(c.id)+'">'+esc(c.id.length>21?c.id.slice(0,12)+'…'+c.id.slice(-6):c.id)+icon('copy',13)+'</button>':'')+'</div>'+
    (record?'':'<div class="metrics">'+[['输入 Token',u?.input_tokens],['其中缓存',u?.cached_input_tokens],['输出 Token',u?.output_tokens],['其中推理',u?.reasoning_output_tokens]]
      .map(([name,n])=>'<div class="metric">'+name+'<strong>'+num(n)+'</strong></div>').join('')+'</div>')+
    '<div class="tabs">'+Object.entries(tabs).map(([k,v])=>'<button data-tab="'+k+'" aria-pressed="'+(tab===k)+'">'+v+'</button>').join('')+'</div></div>';
  let body='';
  const warnings=[...(detail?.warnings||[])];
  if(detailError)warnings.push(detailError);
  if(data.malformed)warnings.push('已跳过 '+data.malformed+' 行损坏的日志');
  if(c.status && c.status!=='completed') warnings.push('请求状态 '+c.status);
  if(record)body=recordBody(row);
  else if(tab==='timing')body=timing(row);
  else if(tab==='flow') body=flow(c);
  else if(tab==='log') body=block('已整理的日志字段',c,'full');
  else if(!detail) body='<div class="empty">'+(detailError?'未能加载详情':'正在读取录制文件…')+'</div>';
  else if(tab==='input') body=inputs(detail.request);
  else if(tab==='request') body=block('客户端实际请求体 · 已过滤部分字段',detail.request,'full');
  else if(tab==='response') body=block('模型响应 · 合并输出项',detail.response,'full')||'<div class="empty">尚无已记录的响应</div>';
  else body=detail.tools.map(t=>'<section class="segment"><div class="segment-title"><b>'+esc(t.name)+'</b>'+flag(t.status)+'</div>'+jump(t.id,false)+
    block('调用参数',t.invocation)+block('运行时返回',t.result)+block('模型可见的结果',t.visible)+'</section>').join('')||'<div class="empty">此响应未关联工具调用</div>';
  $('detail').innerHTML=header+'<div id="body">'+warnings.map(w=>'<div class="notice">'+esc(w)+'</div>').join('')+body+'</div>';
  $('body').scrollTop=position || 0;
}
async function readDetail(keep=false){
  const seq=++detailSeq;
  const c=calls()[current];
  detail=null;detailError='';
  renderDetail(keep);
  if(!trace() || !c)return;
  try {
    const response=await api('trace/'+selected.id+'/'+encodeURIComponent(c.requestId));
    if(seq!==detailSeq || c!==calls()[current])return;
    detail=response;
  }catch(error){
    if(seq!==detailSeq || c!==calls()[current])return;
    detailError=error.message;
  }
  renderDetail(true);
}
function choose(i,inspect=true,id='m'+i){
  if(!calls()[i])return;
  if(inspect)document.body.classList.add('inspect');
  follow=!inspect;
  current=i;
  activeId=id;
  const row=ledger.byId.get(id);
  if(row){
    closed.turns.delete(String(row.turn));
    closed.steps.delete(String(row.i));
    if(row.parent)closed.subs.delete(row.parent);
  }
  if(inspect)pageSize=Math.max(pageSize,calls().length-i);
  if(!visible.includes(i)&&filtering())clearFilters();
  statusBar();
  renderList(true);
  readDetail();
}
function openRecord(row){
  if(!row)return;
  tab=row.kind==='model'?'flow':'summary';
  choose(row.i,true,row.id);
}
async function refresh(list=false,force=false){
  if(loading){ rerun=true; return; }
  loading=true;
  try {
    if(list || Date.now()-lastList>6000){
      const index=await api('list');
      manual=!!index.manual;
      const existing=new Set(items.map(i=>i.id));
      panel=!!index.panel;
      document.body.classList.toggle('panel',panel);
      if(panel)document.title='消息监测 · Codex Trace';
      items=index.items;
      lastList=Date.now();
      $('root').textContent=index.root;
      const newTrace=items.find(i=>i.kind==='trace' && !existing.has(i.id));
      const same=items.find(i=>i.id===selected?.id);
      if(same)selected=same;
      if(manual && !same){
        clearLedger();
        selected=data=detail=null;
        renderSessions();
        $('requests').innerHTML=$('detail').innerHTML='<div class="empty">桌面端未提供当前会话 ID。请从上方选择会话，或在对话中使用 $codex-trace 自动定位。</div>';
        return;
      }
      const latest=items.find(i=>i.threadId===index.focus) || items.find(i=>i.id===index.focus) || items[0];
      if(!selected && latest)selectSession(latest);
      else if(!manual && follow && newTrace && (only || same?.kind!=='trace'))selectSession(newTrace);
      else if(!same && latest)selectSession(latest);
      renderSessions();
      if(!items.length){
        clearLedger();
        selected=data=detail=null;
        $('requests').innerHTML=$('detail').innerHTML='<div class="empty">'+(panel?'正在等待当前会话的本地记录':'没有发现本地会话')+'<br><button data-action="help">查看录制方法</button></div>';
        $('summary').textContent=$('count').textContent='';
        return;
      }
      $('title').textContent=panel?'消息监测':titleOf(selected);
      $('title').title=titleOf(selected);
    }
    if(!selected)return;
    const version=generation;
    const snapshot=await api(selected.kind+'/'+selected.id+'?revision='+encodeURIComponent(force?'':data?.revision||''));
    if(version!==generation)return;
    $('error').hidden=true;
    if(!snapshot)return;
    const prior=calls()[current], prevIndex=current;
    if(!follow)pageSize+=Math.max(0,snapshot.calls.length-calls().length);
    data=snapshot;
    ledger=project(calls());
    if(follow || current<0 || current>=calls().length) current=calls().length-1;
    if(follow || ledger.byId.get(activeId)?.i!==current)activeId='m'+current;
    renderList(follow);
    if(follow && visible.length && !visible.includes(current)) {
      current=visible.at(-1);activeId='m'+current;renderList(true);
    }
    if(force || !prior || prevIndex!==current || JSON.stringify(prior)!==JSON.stringify(calls()[current]) ||
      (trace() && (!detail || detailError || detail.warnings.length))) readDetail(current===prevIndex);
  }catch(error){
    $('error').textContent=error.message==='Failed to fetch'?(panel?'本地面板已断开，请在对话中重新调用 $codex-trace。':'本地查看器已断开，请检查启动窗口。'):error.message;
    $('error').hidden=false;
    if(!data) $('detail').innerHTML='<div class="empty">无法读取数据，请刷新或切换会话。</div>';
  }finally{
    loading=false;
    if(rerun){rerun=false;refresh(true);}
  }
}
function searchList(){
  follow=false;
  pageSize=60;
  statusBar();
  const matched=filterSteps(ledger,{filter,range,query:$('search').value}).slice(-pageSize);
  if(!matched.length){
    renderList();
    detailSeq++;
    $('detail').innerHTML='<div class="empty">当前筛选范围没有匹配记录</div>';
    return;
  }
  const target=matched[0];
  const row=view==='requests'?target.model:target.matched[0];
  current=row.i;
  activeId=row.id;
  tab=row.kind==='model'?'flow':'summary';
  renderList();
  $('requests').scrollTop=0;
  readDetail();
}
function stopFollowing(){
  if(follow){follow=false;statusBar();}
}
const listNode=$('requests');
listNode.addEventListener('wheel',e=>{if(e.deltaY<0)stopFollowing()},{passive:true});
listNode.addEventListener('scroll',()=>{
  if(listNode.clientHeight && listNode.scrollHeight-listNode.scrollTop-listNode.clientHeight>24)stopFollowing();
});
$('sessionSearch').oninput=renderSessions;
$('source').onchange=()=>{
  const item=items.find(s=>s.id===$('source').value);
  if(item){selectSession(item);refresh(false,true);}
  else if(selected)$('source').value=selected.id;
};
$('search').oninput=searchList;
document.addEventListener('click',async event=>{
  const btn=event.target.closest('button');
  if(!btn || btn.disabled)return;
  const d=btn.dataset;
  if(d.session){
    const item=items.find(s=>s.id===d.session);
    if(item){ selectSession(item); refresh(false,true); }
  }else if(d.event)openRecord(ledger.byId.get(d.event));
  else if(d.select!=null){tab='flow';choose(Number(d.select));}
  else if(d.view){
    view=d.view;
    if(view==='requests'&&activeId!=='m'+current){activeId='m'+current;tab='flow';renderDetail();}
    renderList(true);
  }
  else if(d.fold || d.toggle){
    if(filtering())return;
    stopFollowing();
    const key=d.fold||d.toggle;
    if(d.fold)closed[key]=closed[key].size?new Set():new Set(foldKeys(key));
    else if(!closed[key].delete(d.group))closed[key].add(d.group);
    const offset=btn.getBoundingClientRect().top;
    renderList();
    if(d.toggle){
      const next=document.querySelector('[data-toggle="'+key+'"][data-group="'+d.group+'"]');
      if(next)listNode.scrollTop+=next.getBoundingClientRect().top-offset;
    }else listNode.scrollTop=0;
  }
  else if(d.filter){filter=d.filter; searchList();}
  else if(d.tab){tab=d.tab;renderDetail();}
  else switch(d.action){
    case 'rail':document.body.classList.toggle(matchMedia('(max-width:1150px)').matches?'show-rail':'hide-rail');break;
    case 'back':document.body.classList.remove('inspect');scrollToSelection();break;
    case 'chart':showChart=!showChart;renderList();break;
    case 'clear':
      clearFilters();
      renderList(true);
      readDetail();
      break;
    case 'more':{
      stopFollowing();
      const before=listNode.scrollHeight;
      pageSize+=60;
      renderList();
      listNode.scrollTop+=listNode.scrollHeight-before;
      break;
    }
    case 'latest':{
      clearFilters();
      live=true;
      choose(calls().length-1,false);
      refresh(true);
      break;
    }
    case 'live':live=!live;statusBar();if(live)refresh(true);break;
    case 'refresh':refresh(true,true);break;
    case 'help':$('help').showModal();break;
    case 'close':$('help').close();break;
    case 'traceOnly':{
      only=!only;statusBar();renderSessions();
      const matching=items.find(i=>i.threadId===selected?.id) || items.find(i=>i.kind==='trace');
      if(only && !trace() && matching){selectSession(matching);refresh(false,true);}
      break;
    }
    case 'prev':case 'next':choose(visible[visible.indexOf(current)+(d.action==='prev'?-1:1)]);break;
    case 'follow':
      follow=!follow;
      if(follow){clearFilters();choose(calls().length-1,false);}
      statusBar();break;
    case 'tree':case 'raw':switchContent(btn,d.action);break;
    case 'wrap':btn.setAttribute('aria-pressed',!btn.closest('.block').classList.toggle('no-wrap'));break;
    case 'expand':btn.textContent=btn.closest('.block').classList.toggle('full')?'收起':'展开全部';break;
    case 'copy':case 'id':
      try{
        const content=d.action==='id'?calls()[current].id:sources[btn.closest('.block').dataset.source];
        await navigator.clipboard.writeText(content);
        toast('已复制到剪贴板');
      }catch{toast('无法访问剪贴板，请手动选择复制');}
      break;
  }
});
document.addEventListener('keydown',e=>{
  if(e.target.matches('input,select') || e.defaultPrevented || $('help').open || e.ctrlKey || e.altKey || e.metaKey)return;
  if(e.key==='/'){
    e.preventDefault();
    document.body.classList.remove('inspect');$('search').focus();return;
  }else if(['ArrowUp','ArrowDown'].includes(e.key)){
    e.preventDefault();choose(visible[visible.indexOf(current)+(e.key==='ArrowUp'?-1:1)]);
  }else if(e.key==='Escape'){document.body.classList.remove('show-rail','inspect');scrollToSelection();}
});
statusBar();
refresh(true);
setInterval(()=>{if(live && !document.hidden && !loading)refresh()},1600);
document.addEventListener('visibilitychange',()=>{ if(live && !document.hidden)refresh(true) });
