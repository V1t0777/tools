'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),vm=require('node:vm'),path=require('node:path');
const {webcrypto}=require('node:crypto');
const source=fs.readFileSync(process.env.DINNER_JS||path.join(__dirname,'../dinner/app.js'),'utf8');
const el=()=>({value:'',textContent:'',disabled:false,style:{},classList:{add(){},remove(){},toggle(){}},replaceChildren(){},append(){},addEventListener(){}});
const deferred=()=>{let resolve;const promise=new Promise(r=>resolve=r);return {promise,resolve}};
async function fixture(handler,{shared=true}={}){
  const nodes=new Map(),get=id=>{if(!nodes.has(id))nodes.set(id,el());return nodes.get(id)};
  const memory=new Map(), calls=[];
  const ctx=vm.createContext({document:{getElementById:get,createElement:el,querySelectorAll:()=>[],addEventListener(){},removeEventListener(){},hidden:false},localStorage:{getItem:k=>memory.get(k),setItem:(k,v)=>memory.set(k,v)},crypto:webcrypto,setTimeout:()=>0,clearTimeout(){},setInterval:()=>1,clearInterval(){},console:{warn(){}},ToolboxAuth:{getSession:async()=>null,createClient:()=>({auth:{onAuthStateChange(){}}}),rest:(url,opts)=>{calls.push([url,opts]);return handler(url,opts);}}});
  const run=code=>vm.runInContext(code,ctx);await run(source);
  if(shared)run("cloud=true;groupId='g1';session={user:{id:'u1'}};state.candidates=[{id:'c1',name:'Test meal',emoji:'x',enabled:true}];");
  run("openRecord()");get('recordCandidate').value=run('state.candidates[0].id');
  return {run,get,memory,calls,save:()=>get('saveRecordBtn').onclick()};
}
const makeRows=n=>Array.from({length:n},(_,i)=>({id:String(i),candidate_id:'c1',candidate_name_snapshot:'Test meal',meal_date:'2026-12-01'}));
test('double-click while saving sends one POST through entry point',async()=>{
  const wait=deferred();const x=await fixture((u,o)=>o.method==='POST'?wait.promise:Promise.resolve([]));
  let save=x.save();assert.equal(x.get('saveRecordBtn').disabled,true);await x.save();wait.resolve();await save;
  assert.equal(x.calls.filter(([,o])=>o.method==='POST').length,1);assert.equal(x.get('saveRecordBtn').disabled,false);
});
test('lost write response retries with the same UUID and conflict-ignore; new meal has a new ID',async()=>{
  const rows=new Map(),writes=[];let first=true;
  const x=await fixture(async(u,o)=>{if(o.method!=='POST')return [...rows.values()];assert.equal(u,'dinner_history?on_conflict=id');
    assert.equal(o.prefer,'resolution=ignore-duplicates,return=minimal');writes.push(o.body.id);rows.set(o.body.id,o.body);if(first){first=false;throw Error('lost response');}});
  await x.save();assert.match(x.get('toast').textContent,/暂未确认/);await x.save();
  assert.equal(writes[0],writes[1]);assert.match(writes[0],/^[a-f0-9-]{36}$/);assert.equal(rows.size,1);
  x.run('openRecord()');x.get('recordCandidate').value='c1';await x.save();assert.equal(rows.size,2);
});
test('refresh failure after successful save is not a write failure',async()=>{
  const x=await fixture(async(u,o)=>{if(o.method!=='POST')throw Error('offline');});
  await x.save();assert.match(x.get('toast').textContent,/已保存，列表暂未刷新/);
  assert.equal(x.calls.filter(([,o])=>o.method==='POST').length,1);
});
test('polling sends three requests; history and 50-row weighting share one stable result',async()=>{
  const rows=makeRows(80);
  const x=await fixture(async u=>u.startsWith('dinner_history')?rows.slice(0,Number(new URLSearchParams(u.split('?')[1]).get('limit'))):[]);
  await x.run('syncTick()');assert.equal(x.calls.length,3);assert.equal(x.run('state.history.length'),20);assert.equal(x.run('state.weightHistory.length'),50);
  x.run('historyLimit=60');await x.run('loadHistory()');
  assert.match(x.calls.at(-1)[0],/order=meal_date.desc,created_at.desc,id.desc&limit=60$/);assert.equal(x.run('state.history.length'),60);assert.equal(x.run('state.weightHistory.length'),50);
});
test('out-of-order history reload cannot overwrite the most recent response',async()=>{
  const wait=deferred();let first=true;
  const x=await fixture(async()=>{if(first){first=false;return wait.promise;}return makeRows(9);});
  const old=x.run('loadHistory()');await x.run('loadHistory()');wait.resolve(makeRows(2));await old;
  assert.equal(x.run('state.history.length'),9);
});
test('no late history or local write after switching group or losing session',async()=>{
  const wait=deferred();const x=await fixture(()=>wait.promise);
  const old=x.run('loadHistory()');x.run("groupId='g2'");wait.resolve(makeRows(5));await old;
  assert.equal(x.run('state.history.length'),0);x.run('cloud=false;session=null');await x.save();
  assert.equal(x.memory.size,0);assert.equal(x.calls.length,1);
});
test('local mode still saves without using shared API',async()=>{
  const x=await fixture(async()=>{throw Error('unexpected network');},{shared:false});await x.save();
  assert.equal(x.run('state.history.length'),1);assert.equal(x.calls.length,0);
});
