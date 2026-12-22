import test from 'node:test';
import assert from 'node:assert/strict';
import { cp, link, mkdtemp, mkdir, writeFile, readFile, rename, rm, readdir, stat, symlink, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import { parse, parseDocument } from 'yaml';
import { AsyncLocalStorage } from 'node:async_hooks';
import { writeFileSync } from 'node:fs';
import { inspectMigration, dryRunMigration, runMigration, rollbackMigration, startAutomaticMigration } from '../../src/migration/index.ts';
import { moduleConfigAdopted, previewMigration, runningModuleEnabled } from '../../src/migration/engine.ts';
import { profilePaths, withProfileLock } from '../../src/migration/storage.ts';
import type { Distribution, LoaderEntry, NativeMigrationHost } from '../../src/migration/types.ts';

const require = createRequire(import.meta.url);
const anchor = process.env.DSH_TEST_INSTALL_ANCHOR ?? require.resolve('@deepseek-ai/dsh/package.json');
const target: Distribution = { rowId: 'dsh-extras', packageName: 'dsh-extras', moduleIds: ['compact-context','retry','chime','goalWait'] };
async function fixture(work: (f: {host: NativeMigrationHost; dir:string; root:string; entries:LoaderEntry[]}) => Promise<void>, legacy = true) {
  const root = await mkdtemp(join(tmpdir(), 'extras-migrate-'));
  const dir = join(root, 'profiles', 'test'); const home = join(root, 'home');
  const oldHome=process.env.HOME,oldDsh=process.env.DSH_HOME;
  process.env.HOME=home;process.env.DSH_HOME=home;
  await mkdir(dir,{recursive:true}); await mkdir(home,{recursive:true});
  const bundle = async (name:string,version:string,row:object) => {
    const pkg=join(dir,'node_modules',name);await mkdir(pkg,{recursive:true});
    await writeFile(join(pkg,'package.json'),JSON.stringify({name,version,dsh:{bundle:{patch:'./cordis.patch.yml'}}}));
    await writeFile(join(pkg,'cordis.patch.yml'),JSON.stringify([{insert:[row]}]));
    await writeFile(join(pkg,'index.js'),'throw new Error("legacy modules MUST NOT load in discovery")');
  };
  await bundle('dsh-extras','0.1.0',{id:'dsh-extras',name:'dsh-extras',config:{modules:{}}});
  if(legacy) await bundle('dsh-stream-retry','0.1.9',{id:'stream-retry',name:'dsh-stream-retry',config:{errorCodes:[],providers:[],retryEmptyResponse:false}});
  await writeFile(join(dir,'package.json'),JSON.stringify({dependencies:{'dsh-extras':'*',...(legacy?{'dsh-stream-retry':'*'}:{})},dsh:{profile:{bundles:['dsh-extras',...(legacy?['dsh-stream-retry']:[])]}}}));
  await writeFile(join(dir,'cordis.patch.yml'),'[]\n'.replace('\\n','\n'));
  const entries:LoaderEntry[]=[];
  const host:NativeMigrationHost={profileContext:{dir,patchPath:join(dir,'cordis.patch.yml'),installAnchor:anchor,home,overlayPaths:[]},loader:{entries:()=>entries},get:()=>({}),handoverAcknowledged:()=>true};
  try {await work({host,dir,root,entries});} finally {process.env.HOME=oldHome;process.env.DSH_HOME=oldDsh;await rm(root,{recursive:true,force:true});}
}

test('enable scalar is authoritative; older adapters fall back to the live target without traversing unrelated rules', async () => fixture(async ({ host, entries }) => {
  const unrelated = { get() { throw new Error('unrelated policy read'); } };
  const retry = { enabled: { get: () => true }, providers: unrelated };
  entries.push({ id: target.rowId, options: { id: target.rowId, name: target.rowId },
    fiber: { effectiveConfig: { modules: { get: () => ({ retry, chime: unrelated }) } } } });
  host.moduleConfig = () => undefined;
  assert.equal(runningModuleEnabled(host, target, 'retry'), true);
  Object.defineProperty(retry, 'enabled', { enumerable: false });
  assert.equal(runningModuleEnabled(host, target, 'retry'), undefined);
  Object.defineProperty(retry, 'enabled', { enumerable: true });
  host.moduleConfig = () => ({ enabled: false, providers: [] });
  assert.equal(runningModuleEnabled(host, target, 'retry'), false);
  assert.equal(moduleConfigAdopted(host, target, 'retry', { enabled: false, providers: [] }), true);
  assert.equal(moduleConfigAdopted(host, target, 'retry', { enabled: false, providers: ['different'] }), false);
  host.moduleConfig = () => { throw new Error('unexpected full configuration read'); };
  host.moduleEnabled = () => undefined;
  assert.equal(runningModuleEnabled(host, target, 'retry'), undefined);
  host.moduleEnabled = () => false;
  assert.equal(runningModuleEnabled(host, target, 'retry'), false);
}));

test('staged upgrade preserves a verified saved owner without authorizing writes or recovery rebinding', async () => fixture(async ({host, dir, entries}) => {
  const packageLink = join(dir, 'node_modules', target.rowId);
  const runningDir = join(dir, 'packages', 'running');
  const installedDir = join(dir, 'packages', 'installed');
  await mkdir(join(dir, 'packages'));
  await rename(packageLink, runningDir);
  await symlink(runningDir, packageLink, 'dir');
  const saved = await runMigration(host, target);
  const paths = await profilePaths(host, target.rowId);
  const journal = await readFile(paths.journal, 'utf8');
  const parsedJournal = JSON.parse(journal);
  assert.equal(parsedJournal.phase, 'saved');
  assert.equal(parsedJournal.targetPackageDir, runningDir);
  const patch = await readFile(paths.patch, 'utf8');
  const config = (await inspectMigration(host, target)).rows.find(row => row.id === target.rowId)!.config;
  const root: LoaderEntry = { id: 'include:dsh-extras', options: { id: target.rowId, name: target.rowId }, fiber: { state: 2, effectiveConfig: config } };
  entries.push(root);
  let version = '0.1.0', packageDir = runningDir;
  host.runningDistribution = () => ({ name: target.rowId, version, packageDir, lookupDir: packageDir });
  host.get = key => key === 'pluginPackages' ? { packageOf: (name: string) => name === target.rowId ? { name, dir: packageDir, version } : undefined } : {};
  await cp(runningDir, installedDir, { recursive: true });
  const installedManifest = join(installedDir, 'package.json');
  await writeFile(installedManifest, JSON.stringify({ ...JSON.parse(await readFile(installedManifest, 'utf8')), version: '0.1.1' }));
  await unlink(packageLink);
  await symlink(installedDir, packageLink, 'dir');

  const staged = await runMigration(host, target, { checkpoint: step => assert.fail('staged upgrade tried to write at ' + step) });
  assert.deepEqual(staged.pendingUpgrade, { runningVersion: '0.1.0', installedVersion: '0.1.1' });
  assert.equal(staged.modules.retry?.phase, 'restart-required');
  assert.equal(staged.modules.retry?.ready, false);
  assert.equal(staged.modules.retry?.retainCurrent, true);
  assert.equal((await previewMigration(host, target)).modules.retry?.retainCurrent, undefined, 'manual mode cannot inherit an auto-adopted legacy owner');
  assert.equal(await readFile(paths.journal, 'utf8'), journal);
  assert.equal(await readFile(paths.patch, 'utf8'), patch);

  const peer: LoaderEntry = { id: 'include:detached-peer', options: { id: 'detached-peer', name: 'dsh-extras-retry' }, fiber: { state: 2 } };
  entries.push(peer);
  // Even when its row disappeared from storage, an overlapping live Loader owner still wins.
  const overlap = (await runMigration(host, target)).modules.retry;
  assert.equal(overlap?.phase, 'conflict');
  assert.equal(overlap?.retainCurrent, undefined);
  assert.equal(entries.pop(), peer);

  entries.push(root);
  const duplicate = (await runMigration(host, target)).modules.retry;
  assert.equal(duplicate?.phase, 'conflict');
  assert.equal(duplicate?.retainCurrent, undefined);
  assert.equal(entries.pop(), root);

  const rows = parse(patch);
  const desired = rows.find((row: { id: string }) => row.id === target.rowId);
  desired.config.modules.retry.retryEmptyResponse = true;
  await writeFile(paths.patch, JSON.stringify(rows));
  assert.equal((await runMigration(host, target)).modules.retry?.retainCurrent, undefined, 'old policy did not adopt the desired change');
  await writeFile(paths.patch, patch);
  await assert.rejects(rollbackMigration(host, target, { operationId: saved.operationId, modules: ['retry'] }), /target package resolution changed/);
  assert.equal(await readFile(paths.journal, 'utf8'), journal);

  version = '0.1.1'; packageDir = installedDir;
  await assert.rejects(rollbackMigration(host, target, { operationId: saved.operationId, modules: ['retry'] }), /target package resolution changed/, 'fresh resolution does not rebind recovery provenance');
  assert.equal(await readFile(paths.journal, 'utf8'), journal);
  assert.equal(await readFile(paths.patch, 'utf8'), patch);
}));

for (const alias of ['same path', 'symlink', 'hardlink', 'HOME symlink'] as const) test('migration refuses writable profile patch alias: ' + alias, async () => fixture(async ({ host, root, dir }) => {
  const patch = host.profileContext.patchPath;
  const overlay = alias === 'same path' ? patch : alias === 'HOME symlink' ? join(host.profileContext.home, 'cordis.patch.yml') : join(root, 'launcher.patch.yml');
  if (alias === 'hardlink') await link(patch, overlay);
  if (alias.endsWith('symlink')) await symlink(patch, overlay);
  if (alias !== 'HOME symlink') host.profileContext.overlayPaths = [overlay];
  const manifest = await readFile(join(dir, 'package.json'), 'utf8');
  await assert.rejects(runMigration(host, target), /overlay.*aliases.*writable profile patch/i);
  assert.equal(await readFile(patch, 'utf8'), '[]\n');
  assert.equal(await readFile(overlay, 'utf8'), '[]\n');
  assert.equal(await readFile(join(dir, 'package.json'), 'utf8'), manifest);
  assert.ok(!(await readdir(dir)).includes('.dsh-extras'));
}));

for (const mode of ['direct report', 'symlink to report', 'hardlink to report', 'stale lock', 'native claim'] as const) test('migration reserves output namespace before writes: ' + mode, async () => fixture(async ({ host, root, dir }) => {
  const manifest = join(dir, 'package.json'), patch = host.profileContext.patchPath;
  const outputs = join(dir, '.dsh-extras');
  const output = mode === 'stale lock' ? manifest + '.lock' : mode === 'native claim' ? manifest + '.lock.takeover-placeholder' : join(outputs, target.rowId + '.report.json');
  const bytes = mode === 'stale lock' ? '2147483647\n' : '[]\n';
  if (output.startsWith(outputs + '/')) await mkdir(outputs);
  await writeFile(output, bytes);
  const overlay = mode.includes('link to') ? join(root, 'alias.yml') : output;
  if (mode === 'symlink to report') await symlink(output, overlay);
  if (mode === 'hardlink to report') await link(output, overlay);
  host.profileContext.overlayPaths = [overlay];
  const before = await readFile(manifest, 'utf8');
  await assert.rejects(runMigration(host, target), /overlay.*reserved.*(?:storage|lock)/i);
  assert.equal(await readFile(output, 'utf8'), bytes);
  assert.equal(await readFile(overlay, 'utf8'), bytes);
  assert.equal(await readFile(patch, 'utf8'), '[]\n');
  assert.equal(await readFile(manifest, 'utf8'), before);
}));

test('migration refuses a symlinked private storage root before profile writes', async () => fixture(async ({ host, root, dir }) => {
  const outside = join(root, 'foreign-storage');
  await mkdir(outside);
  await symlink(outside, join(dir, '.dsh-extras'));
  const before = await readFile(join(dir, 'package.json'), 'utf8');
  await assert.rejects(runMigration(host, target), /private migration storage.*non-symlink directory/i);
  assert.deepEqual(await readdir(outside), []);
  assert.equal(await readFile(host.profileContext.patchPath, 'utf8'), '[]\n');
  assert.equal(await readFile(join(dir, 'package.json'), 'utf8'), before);
}));

test('write-time validation rejects an overlay relinked to the patch without a byte change', async () => fixture(async ({ host, dir, root }) => {
  const patch = host.profileContext.patchPath, manifest = join(dir, 'package.json'), overlay = join(root, 'launcher.patch.yml');
  const before = await readFile(manifest, 'utf8');
  await writeFile(overlay, '[]\n');
  host.profileContext.overlayPaths = [overlay];
  await assert.rejects(runMigration(host, target, { checkpoint: async stage => {
    if (stage !== 'before-target') return;
    await rm(overlay);
    await link(patch, overlay);
  } }), /overlay.*aliases.*writable profile patch/i);
  assert.equal(await readFile(patch, 'utf8'), '[]\n');
  assert.equal(await readFile(overlay, 'utf8'), '[]\n');
  assert.equal(await readFile(manifest, 'utf8'), before);
}));

test('unknown runtime overlay evidence cannot authorize migration or rollback writes', async () => fixture(async ({ host, dir }) => {
  const patch = host.profileContext.patchPath, manifest = join(dir, 'package.json');
  const inputs = async () => Promise.all([readFile(patch, 'utf8'), readFile(manifest, 'utf8')]);
  const before = await inputs();
  Reflect.deleteProperty(host.profileContext, 'overlayPaths');
  await assert.rejects(runMigration(host, target), /launcher overlay.*unavailable/i);
  assert.deepEqual(await inputs(), before);
  assert.ok(!(await readdir(dir)).includes('.dsh-extras'));
  host.profileContext.overlayPaths = [];
  const applied = await runMigration(host, target);
  const paths = await profilePaths(host, target.rowId);
  const saved = await inputs(), journal = await readFile(paths.journal, 'utf8');
  Reflect.deleteProperty(host.profileContext, 'overlayPaths');
  await assert.rejects(rollbackMigration(host, target, { operationId: applied.operationId, modules: ['retry'] }), /launcher overlay.*unavailable/i);
  assert.deepEqual(await inputs(), saved);
  assert.equal(await readFile(paths.journal, 'utf8'), journal);
}));

test('saved four-module journal upgrades additive model policy without losing legacy recovery evidence',async()=>fixture(async({host,dir,entries})=>{
  const first = await runMigration(host,target);
  const paths = await profilePaths(host,target.rowId);
  const old = JSON.parse(await readFile(paths.journal,'utf8'));
  const patch = await readFile(host.profileContext.patchPath,'utf8');
  const backup = await readFile(old.backup,'utf8');
  const upgraded: Distribution = {...target,moduleIds:[...target.moduleIds,'model-policy']};
  const current = await inspectMigration(host,upgraded);
  const config = current.rows.find(row=>row.id===target.rowId)!.config as any;
  entries.push({id:'include:dsh-extras',options:{id:target.rowId,name:target.rowId},fiber:{state:2,effectiveConfig:{...config,modules:{...config.modules,'model-policy':{enabled:false}}}}});
  const report = await runMigration(host,upgraded);
  assert.deepEqual(report.modules['model-policy'],{phase:'fresh',ready:true,enabled:false});
  assert.equal(report.operationId,first.operationId);
  assert.equal(await readFile(host.profileContext.patchPath,'utf8'),patch,'additive opt-in does not rewrite prior feature settings');
  const saved = JSON.parse(await readFile(paths.journal,'utf8'));
  assert.deepEqual(saved.plan.decisions.filter((d:any)=>d.moduleId!=='model-policy'),old.plan.decisions);
  for (const key of ['operationId','backup','steps','previous','rollbackEvidence','environment','origin']) assert.deepEqual(saved[key],old[key],key+' preserved');
  assert.equal(await readFile(old.backup,'utf8'),backup);
  host.moduleConfig = id => id === 'model-policy' ? {enabled:true} : config.modules[id];
  const doc = parse(patch);doc.push({id:target.rowId,name:target.rowId,config:{...config,modules:{...config.modules,'model-policy':{enabled:true}}}});
  await writeFile(host.profileContext.patchPath,JSON.stringify(doc));
  const enabled = await runMigration(host,upgraded);
  assert.equal(enabled.modules['model-policy']?.enabled,true);
  assert.equal(enabled.modules['model-policy']?.ready,true);
  assert.equal(enabled.operationId,first.operationId);
  const recovered=await rollbackMigration(host,upgraded,{operationId:first.operationId,modules:['retry']});
  assert.equal(recovered.modules.retry?.phase,'restart-required','original recovery remains available and owner-fenced');
}));

test('additive journal admission retries a cleared peer conflict without replacing the old operation',async()=>fixture(async({host,entries})=>{
  const first=await runMigration(host,target);
  const upgraded:Distribution={...target,moduleIds:[...target.moduleIds,'model-policy']};
  const input=await inspectMigration(host,upgraded);const config=input.rows.find(row=>row.id===target.rowId)!.config as any;
  entries.push({id:target.rowId,options:{id:target.rowId,name:target.rowId},fiber:{state:2,effectiveConfig:{...config,modules:{...config.modules,'model-policy':{enabled:false}}}}});
  const patch=await readFile(host.profileContext.patchPath,'utf8');
  const peer=join(host.profileContext.dir,'node_modules','dsh-extras-model-policy');await mkdir(peer,{recursive:true});
  await writeFile(join(peer,'package.json'),JSON.stringify({name:'dsh-extras-model-policy',version:'0.8.1'}));
  const docs=parse(patch);docs.push({insert:[{id:'model-peer',name:'dsh-extras-model-policy',config:{modules:{'model-policy':{enabled:true}}}}]});
  await writeFile(host.profileContext.patchPath,JSON.stringify(docs));
  const conflicted=await runMigration(host,upgraded);
  assert.equal(conflicted.modules['model-policy']?.phase,'conflict');
  assert.equal(conflicted.modules['model-policy']?.ready,false);
  await writeFile(host.profileContext.patchPath,patch);
  const cleared=await runMigration(host,upgraded);
  assert.equal(cleared.modules['model-policy']?.phase,'fresh');assert.equal(cleared.modules['model-policy']?.ready,true);
  assert.equal(cleared.operationId,first.operationId);
}));

test('saved five-module journal upgrades additive host timezone without losing legacy recovery evidence',async()=>fixture(async({host,dir,entries})=>{
  const baseline: Distribution = {...target,moduleIds:[...target.moduleIds,'model-policy']};
  const first = await runMigration(host,baseline);
  const paths = await profilePaths(host,baseline.rowId);
  const old = JSON.parse(await readFile(paths.journal,'utf8'));
  const patch = await readFile(host.profileContext.patchPath,'utf8');
  const backup = await readFile(old.backup,'utf8');
  const upgraded: Distribution = {...baseline,moduleIds:[...baseline.moduleIds,'host-timezone']};
  const current = await inspectMigration(host,upgraded);
  const config = current.rows.find(row=>row.id===baseline.rowId)!.config as any;
  entries.push({id:'include:dsh-extras',options:{id:baseline.rowId,name:baseline.rowId},fiber:{state:2,effectiveConfig:{...config,modules:{...config.modules,'host-timezone':{enabled:false}}}}});
  const report = await runMigration(host,upgraded);
  assert.deepEqual(report.modules['host-timezone'],{phase:'fresh',ready:true,enabled:false});
  assert.equal(report.operationId,first.operationId);
  assert.equal(await readFile(host.profileContext.patchPath,'utf8'),patch,'additive opt-in does not rewrite prior feature settings');
  const saved = JSON.parse(await readFile(paths.journal,'utf8'));
  assert.deepEqual(saved.plan.decisions.filter((d:any)=>d.moduleId!=='host-timezone'),old.plan.decisions);
  for (const key of ['operationId','backup','steps','previous','rollbackEvidence','environment','origin']) assert.deepEqual(saved[key],old[key],key+' preserved');
  assert.equal(await readFile(old.backup,'utf8'),backup);
  host.moduleConfig = id => id === 'host-timezone' ? {enabled:true} : config.modules[id];
  const doc = parse(patch);doc.push({id:baseline.rowId,name:baseline.rowId,config:{...config,modules:{...config.modules,'host-timezone':{enabled:true}}}});
  await writeFile(host.profileContext.patchPath,JSON.stringify(doc));
  const enabled = await runMigration(host,upgraded);
  assert.equal(enabled.modules['host-timezone']?.enabled,true);
  assert.equal(enabled.modules['host-timezone']?.ready,true);
  assert.equal(enabled.operationId,first.operationId);
  const recovered=await rollbackMigration(host,upgraded,{operationId:first.operationId,modules:['retry']});
  assert.equal(recovered.modules.retry?.phase,'restart-required','original recovery remains available and owner-fenced');
}));

test('host-timezone additive admission retries a cleared peer conflict without replacing the old operation',async()=>fixture(async({host,entries})=>{
  const baseline: Distribution = {...target,moduleIds:[...target.moduleIds,'model-policy']};
  const first=await runMigration(host,baseline);
  const upgraded:Distribution={...baseline,moduleIds:[...baseline.moduleIds,'host-timezone']};
  const input=await inspectMigration(host,upgraded);const config=input.rows.find(row=>row.id===baseline.rowId)!.config as any;
  entries.push({id:baseline.rowId,options:{id:baseline.rowId,name:baseline.rowId},fiber:{state:2,effectiveConfig:{...config,modules:{...config.modules,'host-timezone':{enabled:false}}}}});
  const patch=await readFile(host.profileContext.patchPath,'utf8');
  const peer=join(host.profileContext.dir,'node_modules','dsh-extras-host-timezone');await mkdir(peer,{recursive:true});
  await writeFile(join(peer,'package.json'),JSON.stringify({name:'dsh-extras-host-timezone',version:'0.8.1'}));
  const docs=parse(patch);docs.push({insert:[{id:'model-peer',name:'dsh-extras-host-timezone',config:{modules:{'host-timezone':{enabled:true}}}}]});
  await writeFile(host.profileContext.patchPath,JSON.stringify(docs));
  const conflicted=await runMigration(host,upgraded);
  assert.equal(conflicted.modules['host-timezone']?.phase,'conflict');
  assert.equal(conflicted.modules['host-timezone']?.ready,false);
  await writeFile(host.profileContext.patchPath,patch);
  const cleared=await runMigration(host,upgraded);
  assert.equal(cleared.modules['host-timezone']?.phase,'fresh');assert.equal(cleared.modules['host-timezone']?.ready,true);
  assert.equal(cleared.operationId,first.operationId);
}));

test('legacy adoption receipt is emitted only after saved imported config is actually adopted',async()=>fixture(async({host,entries})=>{
  const receipts:any[]=[];host.onLegacyAdopted=async(id,config,receipt)=>{await withProfileLock(host,async()=>{receipts.push({id,config:structuredClone(config),receipt});config.retryEmptyResponse=true;});};
  const first=await runMigration(host,target);assert.equal(receipts.length,0,'persisted-only import is not live adoption');
  const input=await inspectMigration(host,target);const config=input.rows.find(row=>row.id===target.rowId)!.config as any;
  entries.push({id:target.rowId,options:{id:target.rowId,name:target.rowId},fiber:{state:2,effectiveConfig:config}});host.moduleConfig=id=>config.modules[id];
  const applied=await runMigration(host,target);assert.equal(applied.modules.retry?.phase,'applied');
  assert.equal(receipts.length,1);assert.deepEqual(receipts[0],{id:'retry',config:config.modules.retry,receipt:{operationId:first.operationId,sourceModuleId:'retry'}});
  assert.equal(config.modules.retry.retryEmptyResponse,false,'hook gets a detached journal value, not live config');
  assert.equal(receipts.some(value=>value.id==='compact-context'),false,'fresh source-free decision cannot create a receipt');
}));

test('partial and blocked imports cannot hand off a legacy adoption receipt',async()=>fixture(async({host})=>{
  const receipts:any[]=[];host.onLegacyAdopted=(...args)=>{receipts.push(args);};
  await assert.rejects(runMigration(host,target,{checkpoint:stage=>{if(stage==='after-target')throw Error('interrupted');}}),/interrupted/);
  const current=await inspectMigration(host,target);const config=current.rows.find(row=>row.id===target.rowId)!.config as any;host.moduleConfig=id=>config.modules[id];
  assert.equal((await runMigration(host,target)).modules.retry?.phase,'prepared');assert.equal(receipts.length,0);
  host.handoverAcknowledged=()=>false;assert.equal((await runMigration(host,target,{retry:true})).modules.retry?.ready,false);assert.equal(receipts.length,0);
  host.handoverAcknowledged=()=>true;assert.equal((await runMigration(host,target)).modules.retry?.phase,'applied');assert.equal(receipts.length,1);
}));
for(const missing of ['backup','owned source marker'])test('applied status alone cannot invent legacy provenance without '+missing,async()=>fixture(async({host})=>{
  let receipts=0;host.onLegacyAdopted=()=>{receipts++;};await runMigration(host,target);
  const current=await inspectMigration(host,target);const config=current.rows.find(row=>row.id===target.rowId)!.config as any;host.moduleConfig=id=>config.modules[id];
  const paths=await profilePaths(host,target.rowId);const journal=JSON.parse(await readFile(paths.journal,'utf8'));
  if(missing==='backup'){const backup=JSON.parse(await readFile(journal.backup,'utf8'));backup.patch='not the original before image';await writeFile(journal.backup,JSON.stringify(backup));}
  else{const doc=parseDocument(await readFile(host.profileContext.patchPath,'utf8'));for(const row of (doc.contents as any).items)if(row.commentBefore?.includes('dsh-extras-migration:'))row.commentBefore=undefined;await writeFile(host.profileContext.patchPath,String(doc));}
  assert.equal((await runMigration(host,target)).modules.retry?.phase,'applied');assert.equal(receipts,0,'only independently matching durable provenance can issue a receipt');
}));

test('pure discovery/dry-run leaves complete profile untouched',async()=>fixture(async({host,dir})=>{
  const before=await readFile(join(dir,'cordis.patch.yml'),'utf8');
  const plan=await dryRunMigration(host,target);
  assert.equal(plan.decisions.find(d=>d.moduleId==='retry')?.config?.retryEmptyResponse,false);
  assert.equal(plan.decisions.find(d=>d.moduleId==='compact-context')?.enabled,false);
  assert.equal(await readFile(join(dir,'cordis.patch.yml'),'utf8'),before);
  assert.deepEqual(await readdir(dir),['cordis.patch.yml','node_modules','package.json']);
}));
test('journaled import disables bundles, preserves empty arrays, gates until actual target values',async()=>fixture(async({host,dir,entries})=>{
  const report=await runMigration(host,target);
  assert.equal(report.modules.retry?.ready,false);
  const manifest=JSON.parse(await readFile(join(dir,'package.json'),'utf8'));
  assert.deepEqual(manifest.dsh.profile.bundles,['dsh-extras']);
  const input=await inspectMigration(host,target);
  const config=input.rows.find(row=>row.id==='dsh-extras')!.config as Record<string,unknown>;
  assert.deepEqual((config.modules as any).retry.errorCodes,[]);
  entries.push({id:'include:dsh-extras',options:{id:'dsh-extras',name:'dsh-extras'},fiber:{state:2,effectiveConfig:config}});
  const again=await runMigration(host,target);
  assert.equal(again.modules.retry?.ready,true);
  assert.equal(again.operationId,report.operationId);
  const paths=await profilePaths(host,target.rowId);
  assert.equal((await stat(paths.journal)).mode&0o777,0o600);
  assert.equal((await stat(paths.root)).mode&0o777,0o700);
}));
for(const stage of ['before-backup','after-backup','after-journal','before-target','after-target','before-disable','after-disable','before-bundles','after-bundles','after-saved']) {
  test('fault recovery is idempotent at '+stage,async()=>fixture(async({host,dir})=>{
    await assert.rejects(runMigration(host,target,{checkpoint:at=>{if(at===stage)throw new Error('injected');}}));
    await runMigration(host,target,{retry:true});
    const first=await readFile(join(dir,'cordis.patch.yml'),'utf8');
    await runMigration(host,target,{retry:true});
    assert.equal(await readFile(join(dir,'cordis.patch.yml'),'utf8'),first);
  }));
}
test('concurrent edit after prepare never gets overwritten',async()=>fixture(async({host,dir})=>{
  await assert.rejects(runMigration(host,target,{checkpoint:async stage=>{if(stage==='after-journal'){await writeFile(join(dir,'cordis.patch.yml'),'# external edit\n[]\n');throw new Error('stop');}}}));
  const changed=await readFile(join(dir,'cordis.patch.yml'),'utf8');
  await assert.rejects(runMigration(host,target,{retry:true}),/concurrent profile edit/);
  assert.equal(await readFile(join(dir,'cordis.patch.yml'),'utf8'),changed);
}));
test('two callers serialize under native lock without duplicate imports',async()=>fixture(async({host})=>{
  const [a,b]=await Promise.all([runMigration(host,target),runMigration(host,target)]);
  assert.equal(a.operationId,b.operationId);
}));
test('selective rollback closes new module and requires restart before old owner restoration',async()=>fixture(async({host,dir})=>{
  const first=await runMigration(host,target);
  const result=await rollbackMigration(host,target,{operationId:first.operationId,modules:['retry']});
  assert.equal(result.modules.retry?.ready,false);
  assert.equal(result.modules.retry?.phase,'restart-required');
  const manifest=JSON.parse(await readFile(join(dir,'package.json'),'utf8'));
  assert.deepEqual(manifest.dsh.profile.bundles,['dsh-extras']);
}));
test('bootstrap does not enter inherited HMR context or wait for own Loader',async()=>fixture(async({host})=>{
  const als=new AsyncLocalStorage<boolean>();
  let ready!:()=>void;
  host.appReady={onReady:listener=>{ready=listener;return()=>{};}};
  host.get=()=>{throw new Error('no HMR access allowed during mutation');};
  const controller=als.run(true,()=>startAutomaticMigration(host,target));
  assert.equal(controller.state().modules.retry?.ready,false);
  ready();
  // The timer is unref'ed for host lifecycle; keep test process alive until settled.
  const keep=setInterval(()=>{},1000);
  try {const result=await controller.settled;assert.notEqual(result.modules.retry?.phase,'pending');} finally {clearInterval(keep);controller.dispose();}
}));
test('fresh installation opens only supported module gates without profile writes',async()=>fixture(async({host,dir})=>{
  host.moduleConfig=()=>({enabled:true});
  const report=await runMigration(host,target);
  assert.equal(report.modules['compact-context']?.ready,true);
  assert.equal(report.modules['compact-context']?.enabled,true);
  assert.equal(await readFile(join(dir,'cordis.patch.yml'),'utf8'),'[]\n'.replace('\\n','\n'));
},false));
function childRun(host: NativeMigrationHost, body: string, observed = true): unknown {
  const script = "import {runMigration,rollbackMigration} from " + JSON.stringify(new URL('../../src/migration/engine.ts',import.meta.url).href) + ";const target=" + JSON.stringify(target) + "; const host={profileContext:" + JSON.stringify(host.profileContext) + ",loader:{entries:()=>" + (observed ? "[{id:'include:dsh-extras',options:{id:'dsh-extras',name:'dsh-extras'},fiber:{state:2}}]" : "[]") + "},get:()=>({})};" + body;
  const child=spawnSync(process.execPath,['--input-type=module','-e',script],{encoding:'utf8',env:{...process.env}});
  assert.equal(child.status,0,child.stderr);return JSON.parse(child.stdout);
}
test('selective rollback restores only owned legacy switch after original observed host exits',async()=>fixture(async({host,dir})=>{
  const first=childRun(host,"const report=await runMigration(host,target); await rollbackMigration(host,target,{operationId:report.operationId,modules:['retry']}); console.log(JSON.stringify(report));") as {operationId:string};
  const doc=parse(await readFile(join(dir,'cordis.patch.yml'),'utf8'));
  doc.push({insert:[{id:'unrelated-after-migration',name:'fixture-unrelated',config:{keep:true}}]});
  // Preserve an unrelated later manual row, including through selective recovery.
  await writeFile(join(dir,'cordis.patch.yml'),JSON.stringify(doc));
  // JSON rendering dropped the owned comment, intentionally making recovery refuse instead of guessing.
  await assert.rejects(rollbackMigration(host,target,{operationId:first.operationId,modules:['retry']}),/legacy override changed/);
}));
test('selective rollback second phase succeeds when exact owned switch remains',async()=>fixture(async({host,dir})=>{
  const first=childRun(host,"const report=await runMigration(host,target); await rollbackMigration(host,target,{operationId:report.operationId,modules:['retry']}); console.log(JSON.stringify(report));") as {operationId:string};
  const before=await readFile(join(dir,'cordis.patch.yml'),'utf8');
  await writeFile(join(dir,'cordis.patch.yml'),before+'\n# unrelated later comment\n');
  const report=await rollbackMigration(host,target,{operationId:first.operationId,modules:['retry']});
  assert.equal(report.modules.retry?.phase,'rolled-back');
  assert.ok((await readFile(join(dir,'cordis.patch.yml'),'utf8')).includes('unrelated later comment'));
  assert.ok(JSON.parse(await readFile(join(dir,'package.json'),'utf8')).dsh.profile.bundles.includes('dsh-stream-retry'));
  await rollbackMigration(host,target,{operationId:first.operationId,modules:['retry']});
}));
test('newer target-module edits are never replaced by rollback',async()=>fixture(async({host,dir})=>{
  const first=await runMigration(host,target);
  const text=await readFile(join(dir,'cordis.patch.yml'),'utf8');
  await writeFile(join(dir,'cordis.patch.yml'),text.replace('retryEmptyResponse: false','retryEmptyResponse: true'));
  await assert.rejects(rollbackMigration(host,target,{operationId:first.operationId,modules:['retry']}),/newer module edit/);
}));
test('chime reload timestamp finalizes only after fresh host and remains stable',async()=>fixture(async({host,dir,entries})=>{
  const pkg=join(dir,'node_modules','dsh-session-chime');await mkdir(pkg,{recursive:true});
  await writeFile(join(pkg,'package.json'),JSON.stringify({name:'dsh-session-chime',version:'0.6.0',dsh:{bundle:{patch:'./cordis.patch.yml'}}}));
  await writeFile(join(pkg,'cordis.patch.yml'),JSON.stringify([{insert:[{id:'session-chime',name:'dsh-session-chime'}]}]));
  const manifest=JSON.parse(await readFile(join(dir,'package.json'),'utf8'));manifest.dependencies['dsh-session-chime']='*';manifest.dsh.profile.bundles.push('dsh-session-chime');await writeFile(join(dir,'package.json'),JSON.stringify(manifest));
  const first=childRun(host,"const report=await runMigration(host,target);console.log(JSON.stringify(report));") as {browserReloadAfter:number;modules:any};
  assert.equal(first.modules.chime.ready,false);
  const discovered=await inspectMigration(host,target);const config=discovered.rows.find(row=>row.id==='dsh-extras')!.config;
  entries.push({id:'include:dsh-extras',options:{id:'dsh-extras',name:'dsh-extras'},fiber:{state:2,effectiveConfig:config}});
  assert.equal((await runMigration(host,target)).modules.chime?.ready,false,'a process started before migration cannot masquerade as fresh host');
  const inspectUrl=JSON.stringify(new URL('../../src/migration/discovery.ts',import.meta.url).href);
  const body="const {inspectMigration}=await import("+inspectUrl+");const input=await inspectMigration(host,target);const config=input.rows.find(row=>row.id==='dsh-extras').config;host.moduleConfig=id=>config.modules[id];const report=await runMigration(host,target);console.log(JSON.stringify(report));";
  const second=childRun(host,body) as {browserReloadAfter:number;modules:any};
  assert.equal(second.modules.chime.ready,true);assert.ok(second.browserReloadAfter>=first.browserReloadAfter);
  const third=childRun(host,body) as {browserReloadAfter:number};
  assert.equal(third.browserReloadAfter,second.browserReloadAfter);
},false));
for (const interrupted of ['after-journal','after-target','after-disable']) for (const mutation of ['HOME overlay', 'launcher overlay', 'source version', 'source config']) {
  test('retry refuses changed immutable environment at '+interrupted+': ' + mutation, async () => fixture(async ({host, dir}) => {
    const launcher = join(dir, 'launcher.patch.yml');
    if (mutation === 'launcher overlay') {
      await writeFile(launcher, '[]');
      host.profileContext.overlayPaths = [launcher];
    }
    await assert.rejects(runMigration(host, target, {checkpoint: stage => {if(stage === interrupted) throw new Error('crash before commit');}}));
    const patch = await readFile(join(dir, 'cordis.patch.yml'), 'utf8');
    const manifest = await readFile(join(dir, 'package.json'), 'utf8');
    if (mutation === 'HOME overlay') await writeFile(join(host.profileContext.home, 'cordis.patch.yml'), JSON.stringify([{id:'stream-retry',config:{retryEmptyResponse:true}}]));
    if (mutation === 'launcher overlay') await writeFile(launcher, JSON.stringify([{id:'stream-retry',disabled:false}]));
    if (mutation === 'source version') {
      const path=join(dir,'node_modules','dsh-stream-retry','package.json');
      const value=JSON.parse(await readFile(path,'utf8')); value.version='0.1.8'; await writeFile(path,JSON.stringify(value));
    }
    if (mutation === 'source config') await writeFile(join(dir,'node_modules','dsh-stream-retry','cordis.patch.yml'),JSON.stringify([{insert:[{id:'stream-retry',name:'dsh-stream-retry',config:{retryEmptyResponse:true}}]}]));
    await assert.rejects(runMigration(host,target,{retry:true}),/environment|ownership|input|concurrent/);
    assert.equal(await readFile(join(dir,'cordis.patch.yml'),'utf8'),patch);
    assert.equal(await readFile(join(dir,'package.json'),'utf8'),manifest);
  }));
}
test('each ownership-changing stage revalidates overlay inputs after its checkpoint',async()=>fixture(async({host,dir})=>{
  const manifest=await readFile(join(dir,'package.json'),'utf8');
  await assert.rejects(runMigration(host,target,{checkpoint:async stage=>{
    if(stage==='before-disable') await writeFile(join(host.profileContext.home,'cordis.patch.yml'),JSON.stringify([{id:'stream-retry',disabled:false}]));
  }}),/environment|ownership|input|concurrent/);
  assert.equal(await readFile(join(dir,'package.json'),'utf8'),manifest);
  assert.ok(!(await readFile(join(dir,'cordis.patch.yml'),'utf8')).includes('dsh-extras-migration:'));
}));
test('all persisted absent modules stay gated until the running root adopts their off config',async()=>fixture(async({host,entries})=>{
  host.moduleConfig=()=>({enabled:true});
  const first=await runMigration(host,target);
  assert.equal(first.modules['compact-context']?.ready,false);
  assert.equal(first.modules.chime?.ready,false);
  const input=await inspectMigration(host,target);const config=input.rows.find(row=>row.id===target.rowId)!.config as any;
  entries.push({id:'include:dsh-extras',options:{id:'dsh-extras',name:'dsh-extras'},fiber:{state:2,effectiveConfig:config}});
  host.moduleConfig=id=>config.modules[id];
  assert.equal((await runMigration(host,target)).modules['compact-context']?.ready,true);
}));
test('rollback fences current host B after migration host A exited',async()=>fixture(async({host,dir,entries})=>{
  const first=childRun(host,"const report=await runMigration(host,target);console.log(JSON.stringify(report));") as {operationId:string};
  const input=await inspectMigration(host,target);const config=input.rows.find(row=>row.id===target.rowId)!.config as any;
  let finish!:()=>void;const disposing=new Promise<void>(resolve=>{finish=resolve;});
  entries.push({id:'include:dsh-extras',options:{id:'dsh-extras',name:'dsh-extras'},fiber:{state:2,effectiveConfig:config,inertia:disposing}});
  host.moduleConfig=id=>config.modules[id];
  await runMigration(host,target); // B observes the saved journal before it may mount effects.
  await rollbackMigration(host,target,{operationId:first.operationId,modules:['retry']});
  config.modules.retry.enabled=false;
  const again=await rollbackMigration(host,target,{operationId:first.operationId,modules:['retry']});
  assert.equal(again.modules.retry?.phase,'restart-required');
  assert.ok(!JSON.parse(await readFile(join(dir,'package.json'),'utf8')).dsh.profile.bundles.includes('dsh-stream-retry'));
  finish(); // Settling a child disposer does not forge proof that B stopped.
}));
test('offline-created journal can restore legacy when no target runtime ever registered',async()=>fixture(async({host,dir})=>{
  const created=childRun(host,"const result=await runMigration(host,target);console.log(JSON.stringify(result));",false) as {operationId:string};
  await rollbackMigration(host,target,{operationId:created.operationId,modules:['retry']});
  const done=await rollbackMigration(host,target,{operationId:created.operationId,modules:['retry']});
  assert.equal(done.modules.retry?.phase,'rolled-back');
  assert.ok(JSON.parse(await readFile(join(dir,'package.json'),'utf8')).dsh.profile.bundles.includes('dsh-stream-retry'));
}));
test('offline-created journal registers later host B before ready and blocks recovery until B exits',async()=>fixture(async({host,dir})=>{
  const created=childRun(host,"const result=await runMigration(host,target);console.log(JSON.stringify(result));",false) as {operationId:string};
  const discoveryUrl=JSON.stringify(new URL('../../src/migration/discovery.ts',import.meta.url).href);
  const engineUrl=JSON.stringify(new URL('../../src/migration/engine.ts',import.meta.url).href);
  const script="import {runMigration} from "+engineUrl+";import {inspectMigration} from "+discoveryUrl+";const target="+JSON.stringify(target)+";const host={profileContext:"+JSON.stringify(host.profileContext)+",loader:{entries:()=>[{id:'include:dsh-extras',options:{id:'dsh-extras',name:'dsh-extras'},fiber:{state:2}}]},get:()=>({})};const input=await inspectMigration(host,target);host.moduleConfig=id=>input.rows.find(row=>row.id==='dsh-extras').config.modules[id];const report=await runMigration(host,target);process.send({ready:report.modules.retry.ready,pid:process.pid});process.on('message',()=>process.exit(0));";
  const {spawn}=await import('node:child_process');
  const child=spawn(process.execPath,['--input-type=module','-e',script],{env:{...process.env},stdio:['ignore','ignore','pipe','ipc']});
  const exit=new Promise<void>((resolve,reject)=>{child.once('exit',code=>code===0?resolve():reject(new Error('host B failed')));child.once('error',reject);});
  try {
    const message=await new Promise<{ready:boolean;pid:number}>((resolve,reject)=>{child.once('message',value=>resolve(value as {ready:boolean;pid:number}));child.once('error',reject);});
    assert.equal(message.ready,true);
    const paths=await profilePaths(host,target.rowId);const recorded=JSON.parse(await readFile(paths.journal,'utf8'));
    assert.ok(recorded.owners.retry.some((origin:string)=>origin.startsWith(message.pid+':')),'B registered durably before ready was returned');
    await rollbackMigration(host,target,{operationId:created.operationId,modules:['retry']});
    assert.equal((await rollbackMigration(host,target,{operationId:created.operationId,modules:['retry']})).modules.retry?.phase,'restart-required');
    assert.ok(!JSON.parse(await readFile(join(dir,'package.json'),'utf8')).dsh.profile.bundles.includes('dsh-stream-retry'));
    child.send('stop');await exit;
    assert.equal((await rollbackMigration(host,target,{operationId:created.operationId,modules:['retry']})).modules.retry?.phase,'rolled-back');
  } finally {if(child.exitCode===null)child.kill('SIGKILL');await exit.catch(()=>{});}
}));
test('disabled host startup does not manufacture active target ownership',async()=>fixture(async({host,entries})=>{
  const created=childRun(host,"const result=await runMigration(host,target);console.log(JSON.stringify(result));",false) as {operationId:string};
  await rollbackMigration(host,target,{operationId:created.operationId,modules:['retry']});
  const input=await inspectMigration(host,target);const config=input.rows.find(row=>row.id===target.rowId)!.config as any;
  entries.push({id:'include:dsh-extras',options:{id:'dsh-extras',name:'dsh-extras'},fiber:{state:2,effectiveConfig:config}});host.moduleConfig=id=>config.modules[id];
  await runMigration(host,target);
  const paths=await profilePaths(host,target.rowId);const journal=JSON.parse(await readFile(paths.journal,'utf8'));
  assert.equal(journal.runtimeObserved,true);
  assert.ok(!(journal.owners.retry??[]).some((origin:string)=>origin.startsWith(process.pid+':')));
  assert.equal((await rollbackMigration(host,target,{operationId:created.operationId,modules:['retry']})).modules.retry?.phase,'rolled-back');
}));
test('auto=false partial migration keeps unadopted absent defaults gated and refreshes later explicit toggles',async()=>fixture(async({host,dir})=>{
  const before=await readFile(join(dir,'cordis.patch.yml'),'utf8');
  const listeners=new Map<string,()=>void>();host.on=(name,callback)=>{listeners.set(name,callback);return()=>{listeners.delete(name);};};
  const current:Record<string,any>={'compact-context':{enabled:true},retry:{enabled:true},chime:{enabled:true},goalWait:{enabled:true}};
  host.moduleConfig=id=>current[id];
  const controller=startAutomaticMigration(host,{...target,auto:false});
  const keep=setInterval(()=>{},1000);
  try {
    const first=await controller.settled;
    assert.equal(first.modules['compact-context']?.ready,false);
    assert.equal(await readFile(join(dir,'cordis.patch.yml'),'utf8'),before);
    await writeFile(join(dir,'cordis.patch.yml'),JSON.stringify([{id:target.rowId,config:{modules:{'compact-context':{enabled:true}}}}]));
    const updated=new Promise<void>(resolve=>{const off=controller.subscribe(state=>{if(state.modules['compact-context']?.ready){off();resolve();}});});
    listeners.get('loader/volatile-update')!();await updated;
    assert.equal(controller.state().modules['compact-context']?.ready,true);
    // Disable and re-enable remain owned by current root config, not historical migration enabled.
    current['compact-context'].enabled=false;await writeFile(join(dir,'cordis.patch.yml'),JSON.stringify([{id:target.rowId,config:{modules:{'compact-context':{enabled:false}}}}]));
    await controller.retry();assert.equal(controller.state().modules['compact-context']?.ready,true);
    current['compact-context'].enabled=true;await writeFile(join(dir,'cordis.patch.yml'),JSON.stringify([{id:target.rowId,config:{modules:{'compact-context':{enabled:true}}}}]));
    listeners.get('loader/volatile-update')!();
    await controller.retry();assert.equal(controller.state().modules['compact-context']?.ready,true);
  } finally {clearInterval(keep);controller.dispose();}
}));
for(const executor of ['engine','CLI']) for(const config of [{pressureStep:0},{retryAttempts:6},{guidanceText:'x'.repeat(8001)},{ptcModelTimeouts:{'provider/model':0}}]) {
  test('standalone '+executor+' rejects invalid explicit context semantics before disabling its old owner '+Object.keys(config)[0],async()=>fixture(async({host,dir})=>{
    const pkg=join(dir,'node_modules','dsh-tool-compact-context');await mkdir(pkg,{recursive:true});
    await writeFile(join(pkg,'package.json'),JSON.stringify({name:'dsh-tool-compact-context',version:'0.4.7',dsh:{bundle:{patch:'./cordis.patch.yml'}}}));
    await writeFile(join(pkg,'cordis.patch.yml'),JSON.stringify([{insert:[{id:'dsh-tool-compact-context',name:'dsh-tool-compact-context'}]}]));
    const path=join(dir,'package.json');const manifest=JSON.parse(await readFile(path,'utf8'));manifest.dependencies['dsh-tool-compact-context']='*';manifest.dsh.profile.bundles.push('dsh-tool-compact-context');await writeFile(path,JSON.stringify(manifest));
    await writeFile(join(dir,'cordis.patch.yml'),JSON.stringify([{id:target.rowId,config:{modules:{'compact-context':config}}}]));
    const before=await readFile(path,'utf8');
    let result;
    if(executor==='engine')result=await runMigration(host,target);
    else {
      const output=spawnSync(process.execPath,[new URL('../../src/migration/cli.ts',import.meta.url).pathname,'apply','--profile-dir',dir,'--dsh-home',host.profileContext.home,'--install-anchor',anchor],{env:{...process.env},encoding:'utf8'});
      assert.equal(output.status,0,output.stderr);result=JSON.parse(output.stdout);
    }
    assert.equal(result.modules['compact-context']?.phase,'conflict');assert.equal(await readFile(path,'utf8'),before);
    assert.ok(!(await readFile(join(dir,'cordis.patch.yml'),'utf8')).includes('name: dsh-tool-compact-context'));
  },false));
}
test('real standalone CLI apply and selective rollback complete without a target host ever starting',async()=>fixture(async({host,dir})=>{
  const cli=(command:string,args:string[]=[])=>{
    const child=spawnSync(process.execPath,[new URL('../../src/migration/cli.ts',import.meta.url).pathname,command,'--profile-dir',dir,'--dsh-home',host.profileContext.home,'--install-anchor',anchor,...args],{env:{...process.env},encoding:'utf8'});
    assert.equal(child.status,0,child.stderr);return JSON.parse(child.stdout);
  };
  const applied=cli('apply');const args=['--operation',applied.operationId,'--modules','retry'];
  assert.equal(cli('rollback',args).modules.retry.phase,'restart-required');
  assert.equal(cli('rollback',args).modules.retry.phase,'rolled-back');
  assert.ok(JSON.parse(await readFile(join(dir,'package.json'),'utf8')).dsh.profile.bundles.includes('dsh-stream-retry'));
}));
test('old interrupted journal without immutable evidence is never resumed implicitly',async()=>fixture(async({host,dir})=>{
  await assert.rejects(runMigration(host,target,{checkpoint:stage=>{if(stage==='after-journal')throw new Error('interrupt');}}));
  const paths=await profilePaths(host,target.rowId);const journal=JSON.parse(await readFile(paths.journal,'utf8'));delete journal.environment;await writeFile(paths.journal,JSON.stringify(journal));
  const before=await readFile(join(dir,'cordis.patch.yml'),'utf8');
  await assert.rejects(runMigration(host,target,{retry:true}),/no immutable input evidence/);
  assert.equal(await readFile(join(dir,'cordis.patch.yml'),'utf8'),before);
}));
for(const direction of ['rewound','future'])test('retry refuses '+direction+' profile image even when present elsewhere in the same journal',async()=>fixture(async({host,dir})=>{
  await assert.rejects(runMigration(host,target,{checkpoint:stage=>{if(stage===(direction==='rewound'?'before-disable':'after-journal'))throw new Error('interrupt');}}));
  const paths=await profilePaths(host,target.rowId);const journal=JSON.parse(await readFile(paths.journal,'utf8'));
  const image=direction==='rewound'?journal.steps[0].before:journal.steps.find((step:any)=>step.kind==='disable').after;
  await writeFile(join(dir,'cordis.patch.yml'),image);
  await assert.rejects(runMigration(host,target,{retry:true}),/concurrent profile edit/);
  assert.equal(await readFile(join(dir,'cordis.patch.yml'),'utf8'),image);
}));
test('disabled host enable invalidates cached ready synchronously before locked owner registration',async()=>fixture(async({host,dir,entries})=>{
  const created=childRun(host,"console.log(JSON.stringify(await runMigration(host,target)));",false) as {operationId:string};
  let input=await inspectMigration(host,target);const values=input.rows.find(row=>row.id===target.rowId)!.config as any;
  values.modules.retry.enabled=false;
  const setConfig=async()=>{const rows=parse(await readFile(join(dir,'cordis.patch.yml'),'utf8'));rows.find((row:any)=>row.id===target.rowId).config=values;await writeFile(join(dir,'cordis.patch.yml'),JSON.stringify(rows));};
  await setConfig();host.moduleConfig=id=>values.modules[id];
  entries.push({id:'include:dsh-extras',options:{id:'dsh-extras',name:'dsh-extras'},fiber:{state:2,effectiveConfig:values}});
  const events=new Map<string,()=>void>();host.on=(name,listener)=>{events.set(name,listener);return()=>events.delete(name);};
  const controller=startAutomaticMigration(host,target);const keep=setInterval(()=>{},1000);
  let unlock!:()=>void;let lockTaken!:()=>void;const held=new Promise<void>(resolve=>{lockTaken=resolve;});const release=new Promise<void>(resolve=>{unlock=resolve;});
  let blocker:Promise<unknown>|undefined;
  try {
    await controller.settled;assert.equal(controller.state().modules.retry?.ready,true);
    const paths=await profilePaths(host,target.rowId);const before=JSON.parse(await readFile(paths.journal,'utf8'));
    assert.ok(!(before.owners.retry??[]).some((owner:string)=>owner.startsWith(process.pid+':')));
    blocker=withProfileLock(host,async()=>{lockTaken();await release;});await held;
    values.modules.retry.enabled=true;await setConfig();
    // This getter is the exact first operation of the real root reconcile; it must
    // fail closed even if that root listener runs BEFORE the migration event listener.
    assert.equal(controller.state().modules.retry?.ready,false,'root cannot consume disabled-startup ready after an unregistered enable');
    events.get('loader/volatile-update')!();
    assert.equal(controller.state().modules.retry?.ready,false,'native event returns before any async registration can acquire the held lock');
    const still=JSON.parse(await readFile(paths.journal,'utf8'));assert.ok(!(still.owners.retry??[]).some((owner:string)=>owner.startsWith(process.pid+':')));
    unlock();await blocker;
    const registered=await controller.retry();assert.equal(registered.modules.retry?.ready,true);
    const after=JSON.parse(await readFile(paths.journal,'utf8'));assert.ok(after.owners.retry.some((owner:string)=>owner.startsWith(process.pid+':')));
    await rollbackMigration({...host,loader:{entries:()=>[]}},target,{operationId:created.operationId,modules:['retry']});
    assert.equal((await rollbackMigration({...host,loader:{entries:()=>[]}},target,{operationId:created.operationId,modules:['retry']})).modules.retry?.phase,'restart-required');
    assert.ok(!JSON.parse(await readFile(join(dir,'package.json'),'utf8')).dsh.profile.bundles.includes('dsh-stream-retry'));
  } finally {unlock();if(blocker)await blocker;controller.dispose();clearInterval(keep);}
}));
test('pre-enable async scan cannot republish cached ready after its disabled owner observation',async()=>fixture(async({host,dir,entries})=>{
  childRun(host,"console.log(JSON.stringify(await runMigration(host,target)));",false);
  const input=await inspectMigration(host,target);const values=input.rows.find(row=>row.id===target.rowId)!.config as any;
  const patch=join(dir,'cordis.patch.yml');const save=async()=>{const rows=parse(await readFile(patch,'utf8'));rows.find((row:any)=>row.id===target.rowId).config=values;await writeFile(patch,JSON.stringify(rows));};
  values.modules.retry.enabled=false;await save();host.moduleConfig=id=>values.modules[id];
  entries.push({id:'include:dsh-extras',options:{id:'dsh-extras',name:'dsh-extras'},fiber:{state:2,effectiveConfig:values}});
  const events=new Map<string,()=>void>();host.on=(name,listener)=>{events.set(name,listener);return()=>events.delete(name);};
  const controller=startAutomaticMigration(host,target);const keep=setInterval(()=>{},1000);
  try {
    await controller.settled;
    // Native configuration persistence may precede delivery of its volatile value.
    values.modules.retry.enabled=true;await save();values.modules.retry.enabled=false;
    let race=true;
    host.moduleConfig=id=>{
      if(id==='retry'&&race){race=false;const observed={...values.modules.retry};values.modules.retry.enabled=true;events.get('loader/volatile-update')!();return observed;}
      return values.modules[id];
    };
    const later=new Promise<void>(resolve=>{const off=controller.subscribe(state=>{if(state.modules.retry?.ready&&values.modules.retry.enabled){off();resolve();}});});
    const old=await controller.retry();
    assert.equal(old.modules.retry?.ready,false,'the disabled-owner scan must not authorize this new enable epoch');
    await later;
    const paths=await profilePaths(host,target.rowId);const journal=JSON.parse(await readFile(paths.journal,'utf8'));
    assert.ok(journal.owners.retry.some((owner:string)=>owner.startsWith(process.pid+':')));
  } finally {controller.dispose();clearInterval(keep);}
}));
test('true-to-true policy changes preserve ready while an ownership rescan waits for the native lock',async()=>fixture(async({host,dir,entries})=>{
  childRun(host,"console.log(JSON.stringify(await runMigration(host,target)));",false);
  const input=await inspectMigration(host,target);const values=input.rows.find(row=>row.id===target.rowId)!.config as any;
  host.moduleConfig=id=>values.modules[id];entries.push({id:'include:dsh-extras',options:{id:'dsh-extras',name:'dsh-extras'},fiber:{state:2,effectiveConfig:values}});
  const events=new Map<string,()=>void>();host.on=(name,listener)=>{events.set(name,listener);return()=>events.delete(name);};
  const controller=startAutomaticMigration(host,target);const keep=setInterval(()=>{},1000);let unlock!:()=>void;let taken!:()=>void;
  const held=new Promise<void>(resolve=>{taken=resolve;});const release=new Promise<void>(resolve=>{unlock=resolve;});let blocker:Promise<unknown>|undefined;
  try {
    await controller.settled;assert.equal(controller.state().modules.retry?.ready,true);
    blocker=withProfileLock(host,async()=>{taken();await release;});await held;
    values.modules.retry.retryEmptyResponse=true;
    const patch=join(dir,'cordis.patch.yml');const rows=parse(await readFile(patch,'utf8'));rows.find((row:any)=>row.id===target.rowId).config=values;await writeFile(patch,JSON.stringify(rows));
    events.get('loader/volatile-update')!();
    assert.equal(controller.state().modules.retry?.ready,true,'policy-only notification cannot tear down the active feature or release its holds');
    unlock();await blocker;assert.equal((await controller.retry()).modules.retry?.ready,true);
  } finally {unlock();if(blocker)await blocker;controller.dispose();clearInterval(keep);}
}));
test('obsolete policy-only dry run cannot revoke a continuously enabled retry owner', { timeout: 5000 }, async () => fixture(async ({ host, dir }) => {
  const retryTarget = { ...target, moduleIds: ['retry'] as const };
  const patch = join(dir, 'cordis.patch.yml');
  let values = { enabled: true, providers: ['first'], errorCodes: [] };
  const save = () => writeFileSync(patch, JSON.stringify([{ id: target.rowId, config: { modules: { retry: values } } }]));
  save();
  const events = new Map<string, () => void>();
  host.on = (name, listener) => { events.set(name, listener); return () => events.delete(name); };
  let race: 'retry' | 'unrelated' | undefined;
  host.moduleConfig = () => {
    if (race) {
      const which = race; race = undefined;
      if (which === 'unrelated') events.get('loader/volatile-update')!();
      values = { ...values, providers: [which === 'retry' ? 'second' : 'third'] };
      if (which === 'retry') { save(); events.get('loader/volatile-update')!(); }
    }
    return values;
  };
  const keep = setInterval(() => {}, 1000);
  const controller = startAutomaticMigration(host, { ...retryTarget, auto: false });
  try {
    assert.equal((await controller.settled).modules.retry?.ready, true);
    race = 'retry';
    const observed: unknown[] = [];
    let stop = () => {};
    const rescan = new Promise<void>(resolve => {
      stop = controller.subscribe(state => {
        observed.push(state.modules.retry);
        if (observed.length === 2) resolve();
      });
    });
    try {
      const obsolete = await controller.retry();
      assert.equal(obsolete.modules.retry?.ready, true, 'the obsolete policy cannot dispose the existing owner');
      await rescan;
      await controller.retry(); // Join completion after the subscriber sees the report.
      assert.equal(controller.state().modules.retry?.ready, true);
      race = 'unrelated';
      const current = await controller.retry();
      assert.equal(current.modules.retry?.ready, false, 'an unrelated volatile event cannot preserve a mismatching retry grant');
      await controller.retry();
    } finally { stop(); }
  } finally { controller.dispose(); clearInterval(keep); }
}, false));

test('auto=false preserves peer conflict diagnostics ahead of config adoption messages',async()=>fixture(async({host,dir})=>{
  const peer='dsh-extras-compact-context';const path=join(dir,'node_modules',peer);await mkdir(path,{recursive:true});
  await writeFile(join(path,'package.json'),JSON.stringify({name:peer,version:'0.1.0',dsh:{bundle:{patch:'./cordis.patch.yml'}}}));
  await writeFile(join(path,'cordis.patch.yml'),JSON.stringify([{insert:[{id:peer,name:peer}]}]));
  const file=join(dir,'package.json');const manifest=JSON.parse(await readFile(file,'utf8'));manifest.dependencies[peer]='*';manifest.dsh.profile.bundles.push(peer);await writeFile(file,JSON.stringify(manifest));
  const controller=startAutomaticMigration(host,{...target,auto:false});const keep=setInterval(()=>{},1000);
  try {const report=await controller.settled;assert.equal(report.modules['compact-context']?.phase,'conflict');assert.match(report.modules['compact-context']?.reason??'',/another Extras distribution/);}finally{controller.dispose();clearInterval(keep);}
}));
