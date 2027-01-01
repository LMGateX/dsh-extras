import test from 'node:test';
import assert from 'node:assert/strict';
import {fixture,piProvider} from './fixture.ts';
import {link,mkdir,readFile,rename,symlink,writeFile} from 'node:fs/promises';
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
  const command = {targetId:target.id,expectedRevision:target.revision,policy:normalPolicy};
  const stale = await interleaveWriter(f,2,()=>f.request('PUT',command),()=>symlink(sharedFile,join(f.home,'cordis.patch.yml')));
  assert.equal(stale.code,409);
  assert.equal(retryBudget(f.ctx.get('llm')!,'deepseek-official'),4,'native reconciled HOME but Extras did not edit it');
  const now = await f.request();
  assert.deepEqual(now.json.targets.map((row:any)=>row.provider).sort(),['anthropic','openai'],'only the HOME-owned row is unavailable');
  assert.equal((await f.request('PUT',command)).code,404);
  assert.equal(await readFile(profilePath,'utf8'),profileBytes);
  assert.equal(await readFile(sharedFile,'utf8'),sharedBytes);
});

/** Schedule a cooperating writer between the PUT inventory and edit locks. The
 * test HMR scheduler forwards native jobs without replacing any editor method. */
async function interleaveWriter(f:Awaited<ReturnType<typeof fixture>>,boundary:number,request:()=>ReturnType<typeof f.request>,write:()=>Promise<void>) {
  const {withFileLock} = await loadHost('dsh-atomic-write');
  let n=0;
  f.ctx.reflect.provide('hmr',{async runExclusive<T>(run:()=>Promise<T>){
    if (++n===boundary) {
      let pending!:Promise<T>;
      await withFileLock(join(f.profile,'package.json'),async()=>{pending=run();await write();});
      return pending;
    }
    return run();
  }} as never);
  const result = await request();
  assert.ok(n >= boundary,'request entered the native lock boundary');
  return result;
}

for(const [phase,boundary] of [['snapshot',1],['edit',2]] as const) test('a retired bundle committed while '+phase+' waits for the manifest lock is not normalized',async t=>{
  const f = await fixture(t);
  const target = (await f.request()).json.targets[0];
  const file = join(f.profile,'package.json');
  const profilePatch = join(f.profile,'cordis.patch.yml');
  const patchBytes = await readFile(profilePatch,'utf8');
  const manifest = JSON.parse(await readFile(file,'utf8'));
  manifest.dsh.profile.bundles.push('@deepseek-ai/dsh-deepseek-chat-import');
  const bytes = JSON.stringify(manifest,null,1)+'\n';
  const request = () => phase==='snapshot'? f.request() : f.request('PUT',{targetId:target.id,expectedRevision:target.revision,policy:normalPolicy});
  const res = await interleaveWriter(f,boundary,request,()=>writeFile(file,bytes));
  assert.equal(await readFile(file,'utf8'),bytes,'the separate writer owns its manifest change');
  assert.equal(await readFile(profilePatch,'utf8'),patchBytes);
  assert.equal(retryBudget(f.ctx.get('llm')!,'deepseek-official'),target.policy.maxRetries);
  assert.equal(res.code,503);
});

for (const [kind,alias] of [['symlink',symlink],['hardlink',link]] as const) test('native inventory refuses a '+kind+' profile manifest lock alias',async t=>{
  const f = await fixture(t);
  const target = (await f.request()).json.targets[0];
  const manifest = join(f.profile,'package.json');
  const actual = join(f.root,'other-manifest.json');
  await rename(manifest,actual);
  await alias(actual,manifest);
  const bytes = await readFile(actual,'utf8');
  assert.equal((await f.request()).code,503);
  assert.equal((await f.request('PUT',{targetId:target.id,expectedRevision:target.revision,policy:normalPolicy})).code,503);
  assert.equal(await readFile(actual,'utf8'),bytes);
});

test('an editor with a shadowed lock method cannot serve native retry settings',async t=>{
  const f = await fixture(t);
  const target = (await f.request()).json.targets[0];
  const editor = f.ctx.get('configEditor')!;
  let called = false;
  Object.defineProperty(editor,'exclusive',{configurable:true,value:()=>{called=true;}});
  try {
    assert.equal((await f.request()).code,503);
    assert.equal((await f.request('PUT',{targetId:target.id,expectedRevision:target.revision,policy:normalPolicy})).code,503);
    assert.equal(called,false,'never call the unverified replacement');
  } finally {Reflect.deleteProperty(editor,'exclusive');}
});

for (const [location,kind] of [['profile','direct'],['home','direct'],['home','symlink'],['profile','hardlink'],['profile','claim'],['home','claim hardlink'],['home','absent claim via parent']] as const) {
  test('retry never acquires the '+location+' native lock over a launcher input: '+kind,async t=>{
    const f = await fixture(t);
    const target = (await f.request()).json.targets[0];
    const directory = location==='profile' ? f.profile : f.home;
    const filename = (location==='profile' ? 'package.json.lock' : 'cordis.patch.yml.lock')+(kind.includes('claim') ? '.takeover-placeholder' : '');
    const reserved = join(directory,filename);
    const bytes = kind.includes('claim') ? '[]\n' : '2147483647\n';
    let overlay=reserved;
    if (kind==='absent claim via parent') {
      const alias=join(f.root,'alias-directory'); await symlink(directory,alias); overlay=join(alias,filename);
    } else {
      await writeFile(reserved,bytes);
      if (kind.includes('link')) {
        overlay=join(f.root,'launcher-overlay.yml');
        await (kind==='symlink'?symlink:link)(reserved,overlay);
      }
    }
    (f.ctx.get('profileContext')!.overlayPaths as string[]).push(overlay);
    const manifest=join(f.profile,'package.json'),profilePatch=join(f.profile,'cordis.patch.yml');
    const original=await Promise.all([manifest,profilePatch].map(path=>readFile(path,'utf8')));
    for (const method of ['GET','PUT']) {
      const res=await f.request(method,method==='GET'?undefined:{targetId:target.id,expectedRevision:target.revision,policy:normalPolicy});
      if (kind==='absent claim via parent') await assert.rejects(readFile(reserved),{code:'ENOENT'});
      else {assert.equal(await readFile(reserved,'utf8'),bytes);assert.equal(await readFile(overlay,'utf8'),bytes);}
      assert.equal(res.code,503);
    }
    assert.deepEqual(await Promise.all([manifest,profilePatch].map(path=>readFile(path,'utf8'))),original);
  });
}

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

test('a provider draining tasks during restart cannot authorize retry edits', async t => {
  const f = await fixture(t, { piRows: [{ id: 'openai-row', config: { provider: 'openai' } }] });
  const target = (await f.request()).json.targets.find((item: any) => item.namespace === 'openai-row');
  const fiber = f.ctx.get('configEditor')!.entries().find(entry => entry.options.id === 'native-pi')!.fiber!;
  const gate = Promise.withResolvers<void>();
  const task = fiber.task(() => gate.promise);
  const restart = fiber.restart();
  try {
    assert.equal(fiber.isReady, false);
    assert.ok(fiber.getEffects().some(effect => effect.label === 'llm.registerAdapter()'));
    assert.deepEqual((await f.request()).json.targets.map((item: any) => item.provider), ['deepseek-official']);
    const put = await f.request('PUT', { targetId: target.id, expectedRevision: target.revision, policy: normalPolicy });
    assert.equal(put.code, 404);
  } finally {
    gate.resolve();
    await Promise.all([task, restart]);
  }
  await f.loader.await();
  assert.ok((await f.request()).json.targets.some((item: any) => item.id === target.id));
});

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
  const current = '0.4.1-alpha.2';
  for (const [index, [name, version, llmVersion]] of [
    ['@deepseek-ai/dsh','0.4.0-rc.1',current],
    ['@deepseek-ai/dsh',current,'0.4.0-rc.1'],
    ['@deepseek-ai/dsh','0.4.0-rc.2',current],
    ['@deepseek-ai/dsh',current,'0.4.0-rc.2'],
    ['@deepseek-ai/dsh','0.4.1-alpha.1',current],
    ['@deepseek-ai/dsh',current,'0.4.1-alpha.1'],
    ['@deepseek-ai/dsh','0.4.1-alpha.10',current],
    ['@deepseek-ai/dsh',current,'0.4.1-alpha.10'],
    ['@deepseek-ai/dsh','0.2.2-rc.4',current],
    ['@deepseek-ai/dsh','0.2.3-alpha.1',current],
    ['@deepseek-ai/dsh','0.2.3-alpha.3',current],
    ['@deepseek-ai/dsh','0.2.3-alpha.4',current],
    ['@deepseek-ai/dsh','0.2.3-alpha.40',current],
    ['@deepseek-ai/dsh','0.3.0-rc.20',current],
    ['@deepseek-ai/dsh','0.3.0-alpha.1',current],
    ['@deepseek-ai/dsh','0.3.0-rc.1',current],
    ['@deepseek-ai/dsh','0.3.0-rc.2',current],
    ['@deepseek-ai/dsh','0.3.0-rc.3',current],
    ['@deepseek-ai/dsh','0.3.0-rc.4',current],
    ['@deepseek-ai/dsh','0.4.0-alpha.1',current],
    ['@deepseek-ai/dsh',current,'0.4.0-alpha.1'],
    ['@deepseek-ai/dsh','0.4.0-alpha.2',current],
    ['@deepseek-ai/dsh',current,'0.4.0-alpha.2'],
    ['@deepseek-ai/dsh',current,'0.3.0-rc.4'],
    ['@deepseek-ai/dsh',current,'0.3.0-alpha.1'],
    ['@deepseek-ai/dsh',current,'0.3.0-rc.1'],
    ['@deepseek-ai/dsh',current,'0.3.0-rc.3'],
    ['foreign-dsh',current,current],
    ['@deepseek-ai/dsh',current,'0.2.3-alpha.4'],
  ].entries()) {
    const scope=join(f.root,`synthetic-host-${index}`,'node_modules','@deepseek-ai');
    await mkdir(join(scope,'dsh'),{recursive:true});
    const installAnchor=join(scope,'dsh','package.json');
    await writeFile(installAnchor,JSON.stringify({name,version}));
    // Missing downstream services would also cause 503. Prove the version fence
    // rejected the graph before evaluating even the first native module.
    const llmDir=join(scope,'dsh-llm');
    await mkdir(llmDir);
    await writeFile(join(llmDir,'package.json'),JSON.stringify({name:'@deepseek-ai/dsh-llm',version:llmVersion,exports:{'.':'./index.mjs','./package.json':'./package.json'}}));
    await writeFile(join(llmDir,'index.mjs'),`import {writeFileSync} from 'node:fs'; writeFileSync(new URL('./evaluated', import.meta.url), 'yes');`);
    const ctx=new Context();
    let route:any;
    let inventories=0;
    ctx.reflect.provide('profileContext',{installAnchor});
    ctx.reflect.provide('webServer',{register(value:any){route=value;return ()=>{route=undefined;};}});
    ctx.reflect.provide('connection:authentication',{});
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
      await assert.rejects(readFile(join(llmDir,'evaluated')), {code:'ENOENT'});
      assert.equal(inventories,0);
    } finally { await ctx.fiber.dispose(); }
  }
});

test('a credential authenticated by native Connection as a non-owner cannot read or edit policy', async t => {
  const f=await fixture(t);
  let admitted=0;
  f.ctx.inject(['connection','connection:authentication'], scope => {
    const peer=scope.connection.createPeer({principal:{kind:'retry-fixture-guest'} as never});
    scope['connection:authentication'].register({authenticate(req){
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
