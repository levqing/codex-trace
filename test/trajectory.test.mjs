import {test} from 'node:test';
import {strict as assert} from 'node:assert';
import {readFile} from 'node:fs/promises';
import {runInNewContext} from 'node:vm';
const window={};
runInNewContext(await readFile(new URL('../public/trajectory.js',import.meta.url),'utf8'),{window});
const {project,filterSteps,schema,duration}=window.TraceLedger;
const child={name:'read_config',role:'tool',time:207,resultTime:220,text:'{"path":"test.toml"}',result:'failure',status:'failed'};
const tool={name:'exec',role:'tool',time:202,resultTime:330,children:[child]};
const a={turn:1,time:100,startTime:100,endTime:200,input:[{role:'user',text:'测试',time:50}],output:[tool],usage:{total_tokens:233}};
const b={turn:1,time:409,input:[{role:'tool',text:'returned content'}],output:[{role:'assistant',text:'ok',time:403}]};
const c={turn:2,time:500,input:[{role:'context',kind:'compaction',text:'上下文已压缩',time:471}],output:[]};
test('turns, messages and nested tools preserve separate status, timing and usage',()=>{
  const ledger=project([a,b,c]);
  assert.equal(ledger.turns.size,2);
  assert.equal(ledger.steps[1].step,2);
  assert.equal(ledger.steps[2].step,1);
  assert.equal(ledger.token,233);
  assert.equal(ledger.recorded,1);
  assert.equal(ledger.toolCount,1);
  assert.equal(ledger.subCount,1);
  assert.equal(ledger.bad,1);
  assert.equal(ledger.elapsed,450);
  assert.equal(ledger.steps[1].model.end,null);
  assert.equal(ledger.steps[2].rows[0].label,'压缩');
});
test('time ranges include intersecting calls, and no unrelated sibling output',()=>{
  const ledger=project([a,b,c]);
  const rows=filterSteps(ledger,{range:[220,230]});
  assert.equal(rows.length,1);
  assert.equal(rows[0].matched.length,2);
  assert.equal(rows[0].matched[1].item,child);
  assert.equal(filterSteps(ledger,{range:[331,390]}).length,0);
  assert.equal(filterSteps(ledger,{range:[409,410]})[0].matched[0].kind,'model');
});
test('search and failure filters retain the parent of a nested match',()=>{
  const ledger=project([a,b,c]);
  for(const params of [{query:'TEST.toml'},{filter:'failed'},{query:'failure',filter:'tool'}]){
    const [s]=filterSteps(ledger,params);
    assert.equal(s.matched.length,1);
    assert.equal(s.matched[0].item,child);
    assert.equal(s.rows[1].item,tool);
    assert.equal(s.rows[0].kind,'model');
  }
  assert.equal(filterSteps(ledger,{query:'returned content'})[0].i,1);
});
test('only explicit or unique tool definitions match, missing timestamps remain absent',()=>{
  const request={tools:[{name:'tools',tools:[{name:'read',description:'one'}]},{name:'files',tools:[{name:'read',description:'two'}]}]};
  assert.equal(schema(request,'read'),undefined);
  assert.equal(schema(request,'tools.read').description,'one');
  assert.equal(schema(request,'files__read').description,'two');
  assert.equal(schema({tools:[{name:'exec'}]},'exec').name,'exec');
  assert.equal(duration(null),'—');
  assert.equal(duration(0),'0 ms');
  assert.equal(project([{...b,time:'',output:[]}]).timed.length,0);
});
