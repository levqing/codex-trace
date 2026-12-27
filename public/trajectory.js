// Projection shared by the compact ledger, the timing strip and the inspector.
(() => {
  const errors=new Set(['failed','cancelled','canceled','aborted','interrupted','error','terminated']);
  function ms(value){
    const n=typeof value==='number'?value:Date.parse(value);
    return Number.isFinite(n)?n:null;
  }
  function span(start,end,duration){
    const a=ms(start), b=ms(end);
    if(a==null)return {start:null,end:null};
    const e=b??(Number.isFinite(duration)&&duration>=0?a+duration:null);
    return {start:a,end:e!=null&&e>=a?e:null};
  }
  function project(calls){
    const events=[], steps=[], byId=new Map(), turns=new Map();
    let first=Infinity,last=-Infinity,token=0,recorded=0,toolCount=0,subCount=0,bad=0;
    const add=(step,row)=>{
      const entry={i:step.i,turn:step.turn,step:step.step,failed:errors.has(row.item?.status),...row};
      if(entry.start!=null){
        first=Math.min(first,entry.start);
        last=Math.max(last,entry.end??entry.start);
      }
      step.rows.push(entry);
      byId.set(entry.id,entry);
      events.push(entry);
      step.failed ||= entry.failed;
      return entry;
    };
    for(const [i,c] of calls.entries()){
      const group=c.turn||1;
      if(!turns.has(group))turns.set(group,{turn:group,steps:[],tokens:0,tools:0,prompt:''});
      const turn=turns.get(group);
      const step={i,turn:group,step:turn.steps.length+1,rows:[],failed:false,c};
      turn.steps.push(step);
      steps.push(step);
      if(Number.isFinite(c.usage?.total_tokens)){
        token+=c.usage.total_tokens;
        turn.tokens+=c.usage.total_tokens;
        recorded++;
      }
      for(const [j,item] of c.input.entries()){
        if(item.role==='tool')continue;
        const user=item.role==='user';
        if(user && !turn.prompt)turn.prompt=item.text;
        add(step,{id:'i'+i+'-'+j,item,kind:user?'user':'context',lane:'input',
          label:user?'用户':item.text?.includes('压缩')?'压缩':'上下文',...span(item.time)});
      }
      const model=add(step,{id:'m'+i,item:c,kind:'model',label:'请求 #'+(i+1),lane:'model',
        ...span(c.startTime||c.time,c.startTime?c.endTime:null,c.duration)});
      step.model=model;
      const addTool=(item,id,parent)=>{
        const kind=parent?'subtool':'tool';
        const record=add(step,{id,item,parent,kind,label:item.name||'工具',lane:'tool',
          ...span(item.time,item.resultTime,c.source==='trace'?item.duration:null)});
        if(parent)subCount++;
        else {toolCount++;turn.tools++;}
        for(const [j,child] of (item.children||[]).entries())addTool(child,id+'-'+j,record.id);
      };
      for(const [j,item] of c.output.entries()){
        if(item.role==='tool')addTool(item,'t'+i+'-'+j,null);
        else add(step,{id:'a'+i+'-'+j,item,kind:'assistant',label:'助手',lane:'model',...span(item.time)});
      }
      if(step.failed)bad++;
    }
    const timed=events.filter(e=>e.start!=null);
    return {events,steps,byId,turns,timed,token,recorded,toolCount,subCount,bad,
      elapsed:first===Infinity?null:last-first};
  }
  function filterSteps(ledger,{query='',filter='all',range=null}={}){
    query=query.trim().toLowerCase();
    const has=x=>typeof x==='string' && x.toLowerCase().includes(query);
    const active=e=>!range||(e.start!=null&&e.start<=range[1]&&(e.end??e.start)>=range[0]);
    return ledger.steps.flatMap(s=>{
      const globalHit=query && [s.c.model,s.c.id,s.c.requestId,'#'+String(s.i+1).padStart(3,'0')].some(has);
      const matched=s.rows.filter(e=>{
        if(!active(e))return false;
        if(filter==='tool' && e.lane!=='tool')return false;
        if(filter==='failed'&&!e.failed)return false;
        if(!query || globalHit)return true;
        if(e.kind==='model'&&s.c.input.some(v=>v.role==='tool'&&[v.text,v.name,v.call_id].some(has)))return true;
        return [e.item?.text,e.item?.name,e.item?.result,e.item?.call_id,e.label].some(has);
      });
      if(!matched.length)return [];
      const keep=new Set([s.model.id]);
      for(let e of matched){
        while(e){keep.add(e.id);e=ledger.byId.get(e.parent);}
      }
      return [{...s,rows:s.rows.filter(e=>keep.has(e.id)),matched}];
    });
  }
  function duration(ms){
    if(!Number.isFinite(ms)||ms<0)return '—';
    if(ms<1000)return Math.round(ms)+' ms';
    if(ms<60000)return +(ms/1000).toFixed(2)+' s';
    const n=Math.floor(ms/1000);
    return (n>=3600?Math.floor(n/3600)+'h ':'')+Math.floor(n/60)%60+'m '+n%60+'s';
  }
  // An MCP namespace may contain functions with the same basename. Do not
  // substitute an unrelated schema for the recorded one.
  function schema(request,name){
    if(!name || !Array.isArray(request?.tools))return;
    const candidates=[];
    for(const tool of request.tools){
      if(!tool)continue;
      const direct=tool.name||tool.function?.name;
      if(direct===name)return tool;
      for(const sub of Array.isArray(tool.tools)?tool.tools:[]){
        if(!sub?.name)continue;
        if(direct+'.'+sub.name===name || direct+'__'+sub.name===name)return sub;
        if(sub.name===name)candidates.push(sub);
      }
    }
    if(candidates.length===1)return candidates[0];
  }
  function brief(text,limit=140){
    if(!text)return '';
    const line=String(text).slice(0,1024).trim();
    if(line[0]==='{'){
      try{
        const o=JSON.parse(line);
        for(const key of ['cmd','command','file_path','path','query','description','code','message']){
          if(typeof o[key]==='string')return o[key].replace(/\s+/g,' ').slice(0,limit);
        }
      }catch{}
    }
    return line.replace(/\s+/g,' ').slice(0,limit);
  }
  window.TraceLedger={project,filterSteps,duration,schema,brief};
})();
