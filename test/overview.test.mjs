import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {test} from 'node:test';
import {runInNewContext} from 'node:vm';

const source = await readFile(new URL('../public/overview.js', import.meta.url), 'utf8');
const base = 1710000000000;
const sample = [
  {id:'u', lane:'input', label:'用户', start:base, end:null},
  {id:'a', lane:'model', label:'请求 #1', start:base+1000, end:base+5000},
  {id:'t', lane:'tool', label:'exec', start:base+10000, end:null},
];

// 400 px between the first and last tick, so 4 px is 100 ms.
function setup() {
  const selected = [], ranges = [], window = {};
  let pending;
  class Element {
    constructor(tag) { this.tag = tag; }
    attrs = {};
    classList = {toggle(){}, remove(){}};
    children = [];
    listeners = {};
    setAttribute(k,v) { this.attrs[k] = String(v); }
    append(...els) { this.children.push(...els); }
    replaceChildren(...els) { this.children = els; }
    addEventListener(type, fn) { this.listeners[type] = fn; }
    setPointerCapture(){}
    getBoundingClientRect() { return {width:412,left:0,top:0}; }
    fire(type, clientX=0, clientY=0, options={}) {
      const event = {type,clientX,clientY,button:0,pointerId:1,preventDefault(){},...options};
      this.listeners[type](event);
    }
  }
  const document = {createElement:t=>new Element(t), createElementNS:(_,t)=>new Element(t)};
  runInNewContext(source,{
    window, document,
    setTimeout(fn,delay){pending={fn,delay};},
    clearTimeout(){pending=null;},
  });
  const host = new Element('div');
  const api = window.createOverview(host,{
    select:id=>selected.push(id), range:r=>ranges.push(r ? [...r] : null),
  });
  api.update(sample,'a');
  const root = host.children[0];
  const [bar,svg] = root.children;
  const find = cls => svg.children.find(el=>el.attrs.class===cls);
  const brush = () => find('ov-layer').children.find(el=>el.attrs.class==='ov-brush')?.attrs;
  const gesture = (from,to,y=28,button=0) => {
    svg.fire('pointerdown',from,y,{button});
    svg.fire('pointermove',to,y,{button});
    svg.fire('pointerup',to,y,{button});
  };
  return {api,root,bar,svg,selected,ranges,find,brush,gesture,timer:()=>pending};
}

test('overview shows only recorded durations and exposes exact clocks on hover',()=>{
  const {find,gesture,selected,svg,timer,bar} = setup();
  assert.match(find('ov-mark ov-tool').attrs.d,/a3 3/);
  assert.match(find('ov-mark ov-model').attrs.d,/h160v7/);
  assert.match(find('ov-mark ov-input').attrs.d,/a3 3/);
  gesture(6,6,10);
  gesture(106,106);
  gesture(406,406,46);
  assert.deepEqual(selected,['u','a','t']);
  svg.fire('pointermove',126,28);
  assert.equal(timer().delay,500);
  timer().fn();
  const tip = bar.children.at(-1);
  assert.equal(tip.hidden,false);
  assert.match(tip.children.at(-1).textContent,/\d\d:\d\d:\d\d\.000 · 4000 ms/);
  svg.fire('pointermove',406,46);
  timer().fn();
  assert.doesNotMatch(tip.children.at(-1).textContent,/ ms/);
  svg.fire('pointerleave');
  assert.equal(tip.hidden,true);
});

test('reverse brushing retains the same time interval across incoming events and clears on right click',()=>{
  const {api,svg,ranges,brush,gesture} = setup();
  svg.fire('pointerdown',246,20);
  svg.fire('pointermove',86,20);
  assert.equal(brush().width,'160');
  api.update([...sample,{...sample[2],start:base+20000,id:'later'}],'t');
  svg.fire('pointerup',86,20);
  assert.deepEqual(ranges,[[base+2000,base+6000]]);
  assert.equal(brush().width,'80');
  gesture(100,100,30,2);
  assert.equal(brush(),undefined);
  assert.deepEqual(ranges.at(-1),null);
});

test('wheel zoom and right-drag pan change the viewport independently of filtering',()=>{
  const {svg,ranges,find,gesture,bar} = setup();
  const reset = bar.children.find(e => e.tag==='button');
  const model = () => find('ov-mark ov-model').attrs.d;
  const initial = model();
  svg.fire('wheel',206,28,{deltaY:-150});
  const zoomed = model();
  assert.notEqual(zoomed,initial);
  assert.equal(reset.disabled,false);
  gesture(206,286,28,2);
  assert.notEqual(model(),zoomed);
  assert.equal(ranges.length,0);
  gesture(6,406);
  assert.ok(ranges[0][1]-ranges[0][0] < 10000);
  reset.fire('click');
  assert.equal(ranges.at(-1),null);
  assert.equal(model(),initial);
});

test('reset cancels the old gesture without callbacks and a single instant stays a point',()=>{
  const {api,svg,root,ranges,selected,find} = setup();
  svg.fire('pointerdown',46,28);
  svg.fire('pointermove',246,28);
  api.reset();
  svg.fire('pointerup',246,28);
  assert.ok(root.hidden);
  api.update([{...sample[0],start:null},sample[2]],null);
  svg.fire('wheel',206,46,{deltaY:-100});
  assert.match(find('ov-mark ov-tool').attrs.d,/^M206 /);
  assert.equal(svg.children.filter(e=>e.tag==='text').length,1);
  svg.fire('keydown',0,0,{key:'ArrowRight'});
  assert.deepEqual(selected,['t']);
  assert.deepEqual(ranges,[]);
});
