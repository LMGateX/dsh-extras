import test from 'node:test';
import assert from 'node:assert/strict';
import {createSharedCompactionSource} from '../../client/shared-compaction.ts';

test('shared refresh retains same-row snapshots but publishes diagnostics, recovery and ownership changes',async()=>{
 let requests=0;
 const defaults={enabled:false,rules:[]};
 const initial={revision:4,defaults,workspaceOverrides:{alpha:defaults},legacyImport:{phase:'pending'}};
 let raw:unknown=initial;
 const source=createSharedCompactionSource(async()=>{requests++;return new Response(JSON.stringify(raw));});
 const form=source.form('alpha');
 let count=0;
 const off=form.subscribe(()=>{count++;form.getSnapshot();});
 await source.refresh('one');
 const first=form.getSnapshot();
 for(let i=0;i<10;i++)await source.refresh();
 raw={legacyImport:{phase:'pending',reason:'ignored'},workspaceOverrides:initial.workspaceOverrides,defaults,revision:4};
 await source.refresh();
 assert.equal(requests,12);assert.equal(count,1);assert.equal(form.getSnapshot(),first);
 raw={...initial,legacyImport:{phase:'conflict'}};await source.refresh();
 assert.deepEqual(source.legacyImport(),{phase:'conflict'});assert.equal(count,2);
 raw={...initial,workspaceOverrides:{alpha:{enabled:true,rules:[]}}};await source.refresh();
 assert.equal(form.getSnapshot().value?.enabled,true);assert.equal(count,3);
 raw={...initial,defaults:{enabled:'invalid',rules:[]}};await source.refresh();await source.refresh();
 assert.equal(form.getSnapshot().status,'unavailable');assert.equal(count,4);
 raw=initial;await source.refresh();
 assert.equal(form.getSnapshot().writable,true);assert.equal(count,5);
 await source.refresh('two');await source.refresh();assert.equal(count,6);
 off();raw=null;await source.refresh();assert.equal(count,6);
});

test('409 publishes busy and current policy, invalidates prior bytes and does not regress on stale reads',async()=>{
 const initial={revision:5,defaults:{enabled:false,rules:[]},workspaceOverrides:{}};
 const current={...initial,revision:6,defaults:{enabled:true,rules:[]}};
 const source=createSharedCompactionSource(async(_url,init)=>init?.method==='PUT'
  ?new Response(JSON.stringify({current}),{status:409}):new Response(JSON.stringify(initial)));
 await source.refresh('row');
 const form=source.form();const writable:boolean[]=[];
 const off=form.subscribe(()=>writable.push(form.getSnapshot().writable));
 assert.equal(await form.mutate([{op:'unset',path:[]}],5),false);
 const conflict=form.getSnapshot();
 assert.deepEqual(conflict.value,current.defaults);assert.equal(conflict.revision,6);
 await source.refresh();assert.equal(form.getSnapshot(),conflict);
 assert.deepEqual(writable,[false,true]);off();
});

test('JSON-only policy sources validate equal revisions and keep accepted data detached',async()=>{
 const raw={revision:1,defaults:{enabled:true,rules:[]},workspaceOverrides:{}};
 let reply:unknown=raw;
 const source=createSharedCompactionSource(async()=>({ok:true,json:async()=>reply} as Response));
 await source.refresh('one');
 const form=source.form();const first=form.getSnapshot();
 reply=structuredClone(raw);await source.refresh();assert.equal(form.getSnapshot(),first);
 raw.defaults.enabled=false;
 assert.deepEqual(source.form('new').getSnapshot().value,{enabled:true,rules:[]});
 reply={...raw,defaults:{enabled:'wrong',rules:[]}};await source.refresh();
 assert.equal(form.getSnapshot().status,'unavailable');
 reply=raw;await source.refresh();assert.equal(form.getSnapshot().value?.enabled,false);
});

test('shared legacy import diagnostics are bounded and never enter policy writes',async()=>{
 let sent:any;const source=createSharedCompactionSource((async(_url,init:any={})=>{if(init.method==='PUT')sent=JSON.parse(init.body);return new Response(JSON.stringify({revision:sent?1:0,defaults:sent?sent.defaults:{enabled:false,rules:[]},workspaceOverrides:{},legacyImport:{phase:sent?'preserved':'conflict',sources:[{raw:'must not reach client diagnostic'}],reason:'raw text must not be shown'}}));}) as typeof fetch);
 await source.refresh('dsh-extras');assert.deepEqual((source as any).legacyImport(),{phase:'conflict'});
 assert.equal(await source.form().mutate([{op:'set',path:[],value:{enabled:true,rules:[]}}],0),true);assert.deepEqual(Object.keys(sent).sort(),['defaults','expectedRevision','workspaceOverrides']);
});

test('two policy forms observe the same accepted revision and stale writes do not overwrite',async()=>{
 let document={revision:4,defaults:{enabled:true,rules:[{scope:'all',mode:'inherit'}]},workspaceOverrides:{}};
 const requests:{method:string;body?:any}[]=[];
 const fetcher=(async(_url:any,init:any={})=>{
  requests.push({method:init.method??'GET',body:init.body&&JSON.parse(init.body)});
  if(init.method==='PUT'){const candidate=JSON.parse(init.body);if(candidate.expectedRevision!==document.revision)return new Response(JSON.stringify({current:document}),{status:409});document={revision:document.revision+1,defaults:candidate.defaults,workspaceOverrides:candidate.workspaceOverrides};}
  return new Response(JSON.stringify(document),{status:200});
 }) as typeof fetch;
 const source=createSharedCompactionSource(fetcher);
 await source.refresh('dsh-extras');
 const first=source.form(),second=source.form();
 assert.equal(first.getSnapshot().revision,4);
 assert.equal(await first.mutate([{op:'set',path:[],value:{enabled:true,rules:[]}}],4),true);
 assert.deepEqual(second.getSnapshot().value,{enabled:true,rules:[]});
 assert.equal(second.getSnapshot().revision,5);
 assert.equal(await second.mutate([{op:'set',path:[],value:{enabled:false,rules:[]}}],4),false);
 assert.equal(requests.filter(r=>r.method==='PUT').length,1);
 assert.deepEqual(document.defaults,{enabled:true,rules:[]});
});

test('workspace reset removes only that override and unsafe workspace identities are refused',async()=>{
 let document:any={revision:1,defaults:{enabled:true,rules:[]},workspaceOverrides:{alpha:{enabled:false,rules:[]},beta:{enabled:true,rules:[{scope:'all',mode:'fixed',effort:'native-high'}]}}};
 const source=createSharedCompactionSource((async(_url,init:any={})=>{if(init.method==='PUT'){const candidate=JSON.parse(init.body);document={revision:2,defaults:candidate.defaults,workspaceOverrides:candidate.workspaceOverrides};}return new Response(JSON.stringify(document));}) as typeof fetch);
 await source.refresh('dsh-extras-model-policy');
 const alpha=source.form('alpha');
 assert.deepEqual(alpha.getSnapshot().value,{enabled:false,rules:[]});
 assert.equal(await alpha.mutate([{op:'unset',path:[]}],1),true);
 assert.equal(Object.hasOwn(document.workspaceOverrides,'alpha'),false);
 assert.deepEqual(document.workspaceOverrides.beta,{enabled:true,rules:[{scope:'all',mode:'fixed',effort:'native-high'}]});
 assert.deepEqual(alpha.getSnapshot().value,{enabled:true,rules:[]});
 assert.throws(()=>source.form('__proto__'),/workspace/i);
});

for(const status of [200,409,503])for(const restart of [false,true])test(`late PUT ${status} cannot update a ${restart?'restarted':'closed'} lease`,async()=>{
 const initial={revision:2,defaults:{enabled:false,rules:[]},workspaceOverrides:{}};
 const late={...initial,revision:9,defaults:{enabled:true,rules:[]}};
 const headers=Promise.withResolvers<Response>();
 const reading=Promise.withResolvers<void>();
 const body=Promise.withResolvers<unknown>();
 const response=new Response(null,{status});
 response.json=()=>{reading.resolve();return body.promise;};
 let revision=2;
 const source=createSharedCompactionSource(async(_url,init)=>init?.method==='PUT'
  ?headers.promise:new Response(JSON.stringify({...initial,revision})));
 const form=source.form();
 let stop=source.start('row');
 try{
  await new Promise(resolve=>setImmediate(resolve));
  const write=form.mutate([{op:'set',path:[],value:late.defaults}],2);
  assert.equal(form.getSnapshot().writable,false);
  // Exercise disposal both before headers arrive and while JSON is pending.
  if(restart&&status!==503){headers.resolve(response);await reading.promise;}
  stop();
  assert.equal(form.getSnapshot().status,'unavailable');
  if(restart){
   revision=3;stop=source.start('row');
   await new Promise(resolve=>setImmediate(resolve));
   assert.equal(form.getSnapshot().revision,3);
   assert.equal(form.getSnapshot().writable,false);
  }
  headers.resolve(response);body.resolve(status===409?{current:late}:late);
  if(status===503)await assert.rejects(write,/Could not save/);
  else assert.equal(await write,status===200);
  const snapshot=form.getSnapshot();
  assert.equal(snapshot.status,restart?'ready':'unavailable');
  assert.equal(snapshot.revision,restart?3:2);
  assert.deepEqual(snapshot.value,initial.defaults);
  assert.equal(snapshot.writable,restart);
 }finally{stop();}
});

test('last settings lease cancels a pending read and its late response cannot activate the editor',async()=>{
 let release!:(value:Response)=>void;let signal:AbortSignal|undefined;
 const source=createSharedCompactionSource(((_url,init:any)=>{signal=init.signal;return new Promise<Response>(resolve=>{release=resolve;});}) as typeof fetch);
 const stop=source.start('dsh-extras');
 stop();
 assert.equal(signal?.aborted,true);
 release(new Response(JSON.stringify({revision:9,defaults:{enabled:true,rules:[]},workspaceOverrides:{}})));
 await new Promise(resolve=>setImmediate(resolve));
 assert.equal(source.form().getSnapshot().writable,false);
 assert.notEqual(source.form().getSnapshot().revision,9);
});
