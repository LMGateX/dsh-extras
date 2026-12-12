import test from 'node:test';
import assert from 'node:assert/strict';
import {fixture,piProvider} from './fixture.ts';
import {link,mkdir,readFile,symlink,writeFile} from 'node:fs/promises';
import {Context} from '@deepseek-ai/cordis';
import type {} from '@deepseek-ai/dsh-client-connection';
import {mountRetrySettings} from '../../src/modules/retry/settings.ts';
import {join} from 'node:path';
import {Readable} from 'node:stream';
import {loadHost,response,until} from '../integration/loader-harness.ts';

test('owner can edit actual provider native policy while classifier disabled, without restating provider fields', async t => {
  const f=await fixture(t); const before=await f.request(); assert.equal(before.code,200);
  assert.equal(before.json.recovery.phase,'per-session'); assert.equal(before.json.targets.length,1);
  const target=before.json.targets[0]; assert.equal(target.provider,'deepseek-official');
  const llm=f.ctx.get('llm') as any; assert.equal(llm.providerRetryPolicy('deepseek-official').maxRetries,5); assert.equal(target.policy.maxRetries,5);
  const after=await f.request('PUT',{targetId:target.id,expectedRevision:target.revision,policy:{mode:'always',initialDelayMs:75,maxDelayMs:75,jitterRatio:0}});
  assert.equal(after.code,200);
  assert.equal(llm.providerRetryPolicy('deepseek-official').mode,'always');
  const row=(f.ctx.get('settings') as any).describe().find((x:any)=>x.ns==='custom-deepseek');
  assert.equal(row.value.baseURL,'https://example.invalid');
  const raw=[...f.loader.entries()].find(e=>e.options.id==='custom-deepseek')!.options.config as any;
  assert.deepEqual(raw.opaqueFuture,{keep:true});
  assert.deepEqual(row.value.retryPolicy.retryableCodes,['SERVER']);
  assert.equal(row.value.retryPolicy.mode,'always'); assert.equal(row.value.retryPolicy.backoff.initialDelayMs,75);
  assert.equal((await f.request('PUT',{targetId:target.id,expectedRevision:target.revision,policy:{mode:'normal',maxRetries:5,initialDelayMs:500,maxDelayMs:10000,jitterRatio:0.1}})).code,409);
});

for (const retired of ['@deepseek-ai/dsh-experimental-schedule-bundle','@deepseek-ai/dsh-deepseek-chat-import']) test('retry inventory never prunes retired bundle: '+retired, async t => {
  const f = await fixture(t);
  const target = (await f.request()).json.targets[0];
  const manifestPath = join(f.profile, 'package.json');
  const config = JSON.parse(await readFile(manifestPath, 'utf8'));
  config.dsh.profile.bundles.push(retired);
  const bytes = JSON.stringify(config, null, 1) + '\n';
  await writeFile(manifestPath, bytes);
  assert.equal((await f.request()).code, 503, 'unprovable native composition is unavailable');
  assert.equal((await f.request('PUT', { targetId: target.id, expectedRevision: target.revision, policy: target.policy })).code, 503);
  assert.equal(await readFile(manifestPath, 'utf8'), bytes, 'both inventory and admission must leave retired manifest bytes unchanged');
});

test('native pi profiles are independent targets and secrets/unknown siblings survive a leaf edit', async t => {
  const f=await fixture(t,{pi:true}); const before=await f.request();
  assert.equal(before.code,200); assert.equal(before.json.targets.length,3);
  assert.ok(!JSON.stringify(before.json).includes('disposable-test-secret'));
  const target=before.json.targets.find((x:any)=>x.provider==='openai');assert.ok(target);
  const after=await f.request('PUT',{targetId:target.id,expectedRevision:target.revision,policy:{mode:'normal',maxRetries:0,initialDelayMs:50,maxDelayMs:50,jitterRatio:0}});
  assert.equal(after.code,200);
  const raw=[...f.loader.entries()].find(e=>e.options.id==='native-pi')!.options.config as any;
  assert.equal(raw.providers.openai.headers.Authorization,'disposable-test-secret');
  assert.deepEqual(raw.providers.openai.opaqueFuture,{keep:true});
  assert.equal(raw.providers.openai.retryPolicy.maxRetries,0);
  const llm=f.ctx.get('llm') as any;
  assert.equal(retryBudget(llm,'openai'),0);
  assert.equal(llm.providerRetryPolicy('openai').initialDelayMs,50);
  assert.equal(retryBudget(llm,'anthropic'),0);
  assert.equal(raw.providers.anthropic.retryPolicy.maxRetries,0);
  const stored=await readFile(join(f.profile,'cordis.patch.yml'),'utf8');
  assert.ok(stored.includes('disposable-test-secret'));assert.ok(stored.includes('opaqueFuture'));
});

const normalPolicy = {mode:'normal',maxRetries:3,initialDelayMs:50,maxDelayMs:100,jitterRatio:0};
function retryBudget(llm: Context['llm'], provider: string): number {
  const policy = llm.providerRetryPolicy(provider);
  assert.equal(policy.mode,'normal');
  return policy.maxRetries;
}

test('row-only pi providers have independent live retry targets, without creating dictionary definitions', async t => {
  const f=await fixture(t,{piRows:[
    {id:'openai-route',config:{provider:'openai',headers:{Authorization:'disposable-row-secret'},opaqueFuture:{keep:true},retryPolicy:{mode:'normal',maxRetries:1,retryableCodes:['SERVER']}}},
    {id:'anthropic-route',config:{provider:'anthropic',retryPolicy:{mode:'normal',maxRetries:2}}},
  ]});
  const snapshot=await f.request();
  assert.equal(snapshot.code,200);
  assert.deepEqual(snapshot.json.targets.map((target:any)=>target.namespace).sort(),['anthropic-route','custom-deepseek','openai-route']);
  assert.ok(!JSON.stringify(snapshot.json).includes('disposable-row-secret'));
  const target=snapshot.json.targets.find((target:any)=>target.provider==='openai');
  assert.equal(target.policy.maxRetries,1);
  const after=await f.request('PUT',{targetId:target.id,expectedRevision:target.revision,policy:normalPolicy});
  assert.equal(after.code,200);
  const llm=f.ctx.get('llm')!;
  assert.deepEqual(llm.providerRetryPolicy('openai'),{...normalPolicy,retryableCodes:['SERVER']});
  assert.equal(retryBudget(llm,'anthropic'),2);
  const config=(id:string)=>[...f.loader.entries()].find(e=>e.options.id===id)!.options.config as any;
  assert.equal(config('native-pi').providers,undefined);
  assert.deepEqual(config('anthropic-route'),{provider:'anthropic',retryPolicy:{mode:'normal',maxRetries:2}});
  assert.equal(config('openai-route').headers.Authorization,'disposable-row-secret');
  assert.deepEqual(config('openai-route').opaqueFuture,{keep:true});
  assert.ok((await readFile(join(f.profile,'cordis.patch.yml'),'utf8')).includes('disposable-row-secret'));
  assert.equal((await f.request('PUT',{targetId:target.id,expectedRevision:target.revision,policy:normalPolicy})).code,409);
});

test('a later native row shadows the dictionary until withdrawn, with no fallback writes', async t => {
  const f=await fixture(t,{pi:true,piRows:[{id:'openai-route',config:{provider:'openai',retryPolicy:{mode:'normal',maxRetries:1}}}]});
  const llm=f.ctx.get('llm')!;
  const editor=f.ctx.get('configEditor')!;
  const dict=editor.entries().find(entry=>entry.options.id==='native-pi')!;
  const flat=editor.entries().find(entry=>entry.options.id==='openai-route')!;
  const dictBefore=structuredClone(dict.options.config);
  const before=await f.request();
  const openai=before.json.targets.filter((target:any)=>target.provider==='openai');
  assert.equal(openai.length,1);
  const [target]=openai;
  assert.equal(target.namespace,'openai-route');
  assert.equal(target.policy.maxRetries,1);
  assert.equal((await f.request('PUT',{targetId:JSON.stringify(['native-pi','openai']),expectedRevision:0,policy:normalPolicy})).code,404);
  assert.equal((await f.request('PUT',{targetId:target.id,expectedRevision:target.revision,policy:normalPolicy})).code,200);
  assert.equal(retryBudget(llm,'openai'),3);
  assert.deepEqual(dict.options.config,dictBefore);
  await editor.remove(flat);
  const after=await f.request();
  const survivor=after.json.targets.find((item:any)=>item.provider==='openai');
  assert.equal(survivor.namespace,'native-pi');
  assert.equal(survivor.policy.maxRetries,5);
  assert.equal(retryBudget(llm,'openai'),5);
  assert.equal((await f.request('PUT',{targetId:target.id,expectedRevision:target.revision,policy:normalPolicy})).code,404);
  assert.deepEqual(dict.options.config,dictBefore);
  assert.equal((await f.request('PUT',{targetId:survivor.id,expectedRevision:survivor.revision,policy:normalPolicy})).code,200);
  assert.equal(retryBudget(llm,'openai'),3);
});

test('a higher-priority row discovered during the locked write invalidates the old target without persisting', async t => {
  const f=await fixture(t,{pi:true});
  const before=await f.request();
  const target=before.json.targets.find((item:any)=>item.provider==='openai');
  assert.equal(target.namespace,'native-pi');
  const profilePatch=join(f.profile,'cordis.patch.yml');
  const rawBefore=await readFile(profilePatch,'utf8');
  const homePatch=join(f.home,'cordis.patch.yml');
  const overlay=JSON.stringify([{insert:[{id:'overlay-openai',name:piProvider,config:{provider:'openai',retryPolicy:{mode:'normal',maxRetries:2}}}]}]);
  await writeFile(homePatch,overlay);
  // The disk overlay has not yet been reconciled by the running Loader.
  const llm=f.ctx.get('llm')!;
  assert.equal(retryBudget(llm,'openai'),5);
  const rejected=await f.request('PUT',{targetId:target.id,expectedRevision:target.revision,policy:normalPolicy});
  assert.equal(rejected.code,409);
  assert.equal(rejected.json.error,'retry-settings-conflict');
  assert.equal(retryBudget(llm,'openai'),2);
  const after=await f.request();
  assert.equal(after.code,200);
  assert.equal(after.json.targets.some((item:any)=>item.provider==='openai'),false);
  assert.equal((await f.request('PUT',{targetId:JSON.stringify(['overlay-openai','openai']),expectedRevision:0,policy:normalPolicy})).code,404);
  assert.equal(await readFile(profilePatch,'utf8'),rawBefore);
  assert.equal(await readFile(homePatch,'utf8'),overlay);
});

test('an ignored higher patch with the wrong module name does not block a writable native row', async t => {
  const f=await fixture(t,{piRows:[{id:'openai-route',config:{provider:'openai'}}]});
  await writeFile(join(f.home,'cordis.patch.yml'),JSON.stringify([{id:'openai-route',name:'some-other-module',config:{retryPolicy:{mode:'normal',maxRetries:2}}}]));
  const before=await f.request();
  assert.equal(before.code,200);
  const target=before.json.targets.find((item:any)=>item.provider==='openai');
  assert.equal(target.namespace,'openai-route');
  assert.equal(target.policy.maxRetries,5);
  assert.equal((await f.request('PUT',{targetId:target.id,expectedRevision:target.revision,policy:normalPolicy})).code,200);
  assert.equal(retryBudget(f.ctx.get('llm')!,'openai'),3);
});

test('a new HOME config override redirects native edit but Extras refuses the shared write', async t => {
  const f = await fixture(t,{pi:true});
  const before = await f.request();
  const target = before.json.targets.find((row:any)=>row.provider==='deepseek-official');
  const profilePath = join(f.profile,'cordis.patch.yml');
  const profileBytes = await readFile(profilePath,'utf8');
  const sharedFile = join(f.root,'externally-managed-home-patch.yml');
  const sharedBytes = JSON.stringify([{id:target.namespace,config:{retryPolicy:{mode:'normal',maxRetries:4}}}]);
  await writeFile(sharedFile,sharedBytes);
  // Interleave the HOME change after route admission but before native edit acquires
  // the profile+HOME locks. Native code still selects, reconciles and validates the layer.
  const editor = f.ctx.get('configEditor')!;
  const prototype = Object.getPrototypeOf(editor);
  const edit = prototype.edit;
  const gate = t.mock.method(prototype,'edit',async function(this:any,...args:any[]) {
    await symlink(sharedFile,join(f.home,'cordis.patch.yml'));
    return edit.apply(this,args);
  });
  const command = {targetId:target.id,expectedRevision:target.revision,policy:normalPolicy};
  const stale = await f.request('PUT',command);
  assert.equal(gate.mock.callCount(),1);gate.mock.restore();
  assert.equal(stale.code,409);
  assert.equal(retryBudget(f.ctx.get('llm')!,'deepseek-official'),4,'native reconciled HOME but Extras did not edit it');
  const now = await f.request();
  assert.deepEqual(now.json.targets.map((row:any)=>row.provider).sort(),['anthropic','openai'],'only the HOME-owned row is unavailable');
  assert.equal((await f.request('PUT',command)).code,404);
  assert.equal(await readFile(profilePath,'utf8'),profileBytes);
  assert.equal(await readFile(sharedFile,'utf8'),sharedBytes);
});

for (const [kind,makeAlias] of [['symlink',symlink],['hardlink',link]] as const) test('a HOME '+kind+' alias cannot acquire the profile write path',async t=>{
  const f = await fixture(t);
  const target = (await f.request()).json.targets[0];
  const profilePath = join(f.profile,'cordis.patch.yml');
  const homePatch = join(f.home,'cordis.patch.yml');
  const bytes = await readFile(profilePath,'utf8');
  await makeAlias(profilePath,homePatch);
  assert.equal((await f.request()).code,503);
  assert.equal((await f.request('PUT',{targetId:target.id,expectedRevision:target.revision,policy:normalPolicy})).code,503);
  assert.equal(await readFile(homePatch,'utf8'),bytes);
  assert.equal(await readFile(profilePath,'utf8'),bytes);
});

test('the exact provider subpath rejects a foreign module that borrowed the native Config and apply', async t => {
  const f=await fixture(t,{foreignPiRow:true,piRows:[{id:'impostor',config:{provider:'openai'}}]});
  assert.ok(f.ctx.get('llm')!.listProviders().some(item=>item.id==='openai'));
  const seen=await f.request();
  assert.equal(seen.code,200);
  assert.deepEqual(seen.json.targets.map((target:any)=>target.provider),['deepseek-official']);
  assert.equal((await f.request('PUT',{targetId:JSON.stringify(['impostor','openai']),expectedRevision:0,policy:normalPolicy})).code,404);
});

async function foreignStockPiAdapter() {
  const {PiAiAdapter}: typeof import('@deepseek-ai/dsh-llm-pi-ai')=await loadHost('dsh-llm-pi-ai');
  const unexpectedAuth = (): never => { throw new Error('offline fixture must not access credentials'); };
  return new PiAiAdapter({
    profiles:()=>new Map(), resolveApiKey:unexpectedAuth,
    auth:{
      credentials:{read:unexpectedAuth,list:unexpectedAuth,modify:unexpectedAuth,delete:unexpectedAuth},
      authContext:{env:unexpectedAuth,fileExists:unexpectedAuth},
    },
  });
}

test('a dormant pi directory address cannot authorize changes for a foreign active adapter', async t => {
  const f=await fixture(t);
  const editor=f.ctx.get('configEditor')!;
  await editor.insert({id:'dormant-pi',name:'@deepseek-ai/dsh-llm-pi-ai',config:{}});
  const llm=f.ctx.get('llm')!;
  // A public stock class and the stock default budget do not make this its dictionary's adapter.
  llm.registerAdapter(['openai'],await foreignStockPiAdapter());
  assert.equal(llm.listConfigurableProviders().find(route=>route.provider==='openai')?.settingsNs,'dormant-pi');
  const dict=editor.entries().find(entry=>entry.options.id==='dormant-pi')!;
  // The genuine dictionary's activation now collides with the foreign route; native keeps the old adapter and directory.
  await editor.edit(dict,()=>({providers:{openai:{}}}));
  assert.equal(retryBudget(llm,'openai'),5);
  const before=await f.request();
  assert.equal(before.code,200);
  assert.deepEqual(before.json.targets.map((target:any)=>target.provider),['deepseek-official']);
  assert.equal((await f.request('PUT',{targetId:JSON.stringify(['dormant-pi','openai']),expectedRevision:0,policy:normalPolicy})).code,404);
  assert.deepEqual(dict.options.config,{providers:{openai:{}}});
});

test('a native pi adapter with a rejected route-set update does not persist an ineffective sibling policy', async t => {
  const f=await fixture(t,{piRows:[{id:'initial-openai',config:{provider:'openai'}}]});
  const llm=f.ctx.get('llm')!;
  const editor=f.ctx.get('configEditor')!;
  llm.registerAdapter(['anthropic'],await foreignStockPiAdapter());
  const dict=editor.entries().find(entry=>entry.options.id==='native-pi')!;
  await editor.edit(dict,()=>({providers:{anthropic:{}}}));
  const file=join(f.profile,'cordis.patch.yml');
  const raw=await readFile(file,'utf8');
  const before=await f.request();
  assert.equal(before.code,200);
  assert.deepEqual(before.json.targets.map((target:any)=>target.provider),['deepseek-official']);
  assert.equal((await f.request('PUT',{targetId:JSON.stringify(['initial-openai','openai']),expectedRevision:0,policy:normalPolicy})).code,404);
  assert.equal(retryBudget(llm,'openai'),5);
  assert.equal(await readFile(file,'utf8'),raw);
});

test('retry leaves sourced from a dynamic native provider row are not overwritten', async t => {
  const f=await fixture(t,{piRows:[
    {id:'dynamic-openai',config:{provider:'openai',retryPolicy:{mode:'normal',maxRetries:{__jsExpr:'2'}}}},
    {id:'static-anthropic',config:{provider:'anthropic'}},
  ]});
  const llm=f.ctx.get('llm')!;
  assert.equal(retryBudget(llm,'openai'),2);
  const before=await f.request();
  assert.equal(before.code,200);
  assert.deepEqual(before.json.targets.map((target:any)=>target.provider).sort(),['anthropic','deepseek-official']);
  const file=join(f.profile,'cordis.patch.yml');
  const raw=await readFile(file,'utf8');
  assert.equal((await f.request('PUT',{targetId:JSON.stringify(['dynamic-openai','openai']),expectedRevision:0,policy:normalPolicy})).code,404);
  assert.equal(await readFile(file,'utf8'),raw);
});

test('the native DeepSeek account route owns its policy without an account credential', async t => {
  const f=await fixture(t,{account:true});
  const before=await f.request();
  assert.equal(before.code,200);
  assert.equal(before.json.targets.length,2);
  const target=before.json.targets.find((row:any)=>row.provider==='deepseek-account');
  assert.ok(target);
  assert.equal(target.namespace,'native-account');
  assert.equal(target.policy.maxRetries,2);
  const after=await f.request('PUT',{targetId:target.id,expectedRevision:target.revision,policy:{mode:'normal',maxRetries:1,initialDelayMs:50,maxDelayMs:100,jitterRatio:0}});
  assert.equal(after.code,200);
  assert.equal((f.ctx.get('llm') as any).providerRetryPolicy('deepseek-account').maxRetries,1);
});

test('a foreign Loader row cannot become a retry target by reusing the native provider schema', async t => {
  const f=await fixture(t,{foreignPi:true});
  const before=await f.request();
  assert.equal(before.code,200);
  assert.deepEqual(before.json.targets.map((target:any)=>target.provider),['deepseek-official']);
  const result=await f.request('PUT',{targetId:JSON.stringify(['native-pi','openai']),expectedRevision:0,policy:{mode:'normal',maxRetries:0,initialDelayMs:50,maxDelayMs:50,jitterRatio:0}});
  assert.equal(result.code,404);
});

test('older, unknown, and wrongly named host manifests close native policy access before inventory', async t => {
  const f=await fixture(t);
  for (const [index, [name, version, llmVersion]] of [
    ['@deepseek-ai/dsh','0.2.2-rc.4','0.3.0-alpha.1'],
    ['@deepseek-ai/dsh','0.2.3-alpha.1','0.3.0-alpha.1'],
    ['@deepseek-ai/dsh','0.2.3-alpha.3','0.3.0-alpha.1'],
    ['@deepseek-ai/dsh','0.2.3-alpha.4','0.3.0-alpha.1'],
    ['@deepseek-ai/dsh','0.2.3-alpha.40','0.3.0-alpha.1'],
    ['@deepseek-ai/dsh','0.3.0-alpha.10','0.3.0-alpha.1'],
    ['foreign-dsh','0.3.0-alpha.1','0.3.0-alpha.1'],
    ['@deepseek-ai/dsh','0.3.0-alpha.1','0.2.3-alpha.4'],
  ].entries()) {
    const scope=join(f.root,`synthetic-host-${index}`,'node_modules','@deepseek-ai');
    await mkdir(join(scope,'dsh'),{recursive:true});
    const installAnchor=join(scope,'dsh','package.json');
    await writeFile(installAnchor,JSON.stringify({name,version}));
    // Enough of the LLM package shape for the route to reach inventory if it
    // incorrectly treats the CLI/LLM version or package name as compatible.
    const llmDir=join(scope,'dsh-llm');
    await mkdir(llmDir);
    await writeFile(join(llmDir,'package.json'),JSON.stringify({name:'@deepseek-ai/dsh-llm',version:llmVersion,exports:{'.':'./index.mjs','./package.json':'./package.json'}}));
    await writeFile(join(llmDir,'index.mjs'),'export function resolveRetryPolicy() {}');
    const ctx=new Context();
    let route:any;
    let inventories=0;
    ctx.reflect.provide('profileContext',{installAnchor});
    ctx.reflect.provide('webServer',{register(value:any){route=value;return ()=>{route=undefined;};}});
    ctx.reflect.provide('connection.authentication',{});
    ctx.reflect.provide('connection',{admit(){return {peer:{principal:{kind:'owner'}}};}});
    ctx.reflect.provide('configEditor',{});
    ctx.reflect.provide('llm',{} as Context['llm']);
    ctx.reflect.provide('settings',{describe(){inventories++;return [];}});
    try {
      mountRetrySettings(ctx,'synthetic-host');
      await until(()=>route,Boolean,'synthetic host mounted retry route');
      const res=response();
      await route.handler({method:'GET',headers:{}},res);
      assert.equal(res.code,503);
      assert.equal(JSON.parse(res.body).error,'native-retry-settings-unavailable');
      assert.equal(inventories,0);
    } finally { await ctx.fiber.dispose(); }
  }
});

test('a credential authenticated by native Connection as a non-owner cannot read or edit policy', async t => {
  const f=await fixture(t);
  let admitted=0;
  f.ctx.inject(['connection','connection.authentication'], scope => {
    const peer=scope.connection.createPeer({principal:{kind:'retry-fixture-guest'} as never});
    scope['connection.authentication'].register({authenticate(req){
      const cookie=req.headers instanceof Headers ? req.headers.get('cookie') : req.headers.cookie;
      if (cookie!=='fixture-guest=opaque') return undefined;
      admitted++;
      return peer;
    }});
  });
  await f.loader.await();
  const headers={host:f.host,cookie:'fixture-guest=opaque','content-type':'application/json'};
  const before=await f.request();
  assert.equal((await f.request('GET',undefined,headers)).code,403);
  assert.equal((await f.request('PUT',{},headers)).code,403);
  assert.equal(admitted,2,'native authentication recognized the non-owner credential');
  assert.deepEqual((await f.request()).json,before.json);
});

test('native owner admission, MIME, size, and semantic fences reject before mutations', async t => {
  const f=await fixture(t);
  assert.equal((await f.request('GET',undefined,{host:f.host})).code,401);
  assert.equal((await f.request('GET',undefined,{host:'evil.invalid',cookie:f.ownerCookie})).code,403);
  assert.equal((await f.request('PUT',{}, {host:f.host,cookie:f.ownerCookie,origin:'https://evil.invalid'})).code,403);
  assert.equal((await f.request('POST')).code,405);
  assert.equal((await f.request('PUT',{}, {host:f.host,cookie:f.ownerCookie,'content-type':'text/plain'})).code,415);
  assert.equal((await f.request('PUT','x'.repeat(8193))).code,413);
  const before=await f.request();const target=before.json.targets[0];
  assert.equal((await f.request('PUT',{targetId:target.id,expectedRevision:target.revision,policy:{mode:'normal',maxRetries:5,initialDelayMs:100,maxDelayMs:50,jitterRatio:0}})).code,400);
  assert.equal((await f.request()).json.targets[0].revision,target.revision);
});

test('root disposal removes management route and captured handler cannot mutate later',async t=>{
  const f=await fixture(t);const route=f.routes.get('/extras/dsh-extras-retry/retry-policy');assert.ok(route);
  await f.dispose();assert.equal(f.routes.has('/extras/dsh-extras-retry/retry-policy'),false);
  const req=Readable.from([]);Object.assign(req,{method:'GET',headers:{host:f.host,cookie:f.ownerCookie}});
  const res=response();await route.handler(req,res);assert.notEqual(res.code,200);
});
