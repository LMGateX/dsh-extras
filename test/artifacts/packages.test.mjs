import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, rm, readFile, mkdir, readdir, symlink, writeFile, realpath} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {verifyPublicTypes} from './public-types-consumer.mjs';
import {verifyCompute} from './verify-compute.mjs';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {createRequire} from 'node:module';
import {resolve, join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {evaluatePluginCompatibility} from '@deepseek-ai/dsh-app-boot';
import {distributions} from '../../scripts/distributions.mjs';
const root = resolve(import.meta.dirname, '../..');
const version = JSON.parse(await readFile(join(root,'package.json'),'utf8')).version;
const artifactDir = resolve(process.env.DSH_EXTRAS_ARTIFACT_DIR ?? join(root,'artifacts'));
assert.equal(distributions.length, 7, 'combined plus six independent splits');
assert.equal(version, '0.16.3');
const checksums = new Map((await readFile(join(artifactDir,'SHA256SUMS'),'utf8')).trim().split('\n').map(line => line.split('  ').reverse()));
const hostRequire = createRequire(createRequire(join(root,'package.json')).resolve('@deepseek-ai/dsh/package.json'));
const nativeImports = source => [...source.matchAll(/(?:\bfrom\s+|\bimport\(\s*)["'](@deepseek-ai\/[^"']+)["']/g)].map(match => match[1]);
for(const {name,modules} of distributions) test('packed installable distribution: '+name,{timeout:120000},async t=>{
  const archive=join(artifactDir,name+'-'+version+'.tgz');
  assert.equal(createHash('sha256').update(await readFile(archive)).digest('hex'),checksums.get(name+'-'+version+'.tgz'));
  const temp=await mkdtemp(join(tmpdir(),'ex-package-'));
  t.after(async()=>{assert.ok(temp.startsWith(join(tmpdir(),'ex-package-')));await rm(temp,{recursive:true,force:true});});
  await writeFile(join(temp,'package.json'),JSON.stringify({name:'extras-clean-consumer',private:true,type:'module'}));
  // Use npm itself, not source imports. Optional host peers must not install a second runtime.
  execFileSync('npm',['install','--ignore-scripts','--omit=optional','--no-audit','--no-fund',archive],{cwd:temp,stdio:'pipe',timeout:90000,env:{...process.env,HOME:temp,DSH_HOME:join(temp,'dsh-home'),npm_config_cache:join(temp,'npm-cache')}});
  const packageDir=join(temp,'node_modules',name);
  const pkg=JSON.parse(await readFile(join(packageDir,'package.json'),'utf8'));
  assert.equal(pkg.version,version);assert.equal(pkg.name,name);assert.equal(pkg.private,undefined);
  assert.deepEqual((await readdir(join(temp,'node_modules/@deepseek-ai'))).sort(), ['cosmokit','schemastery'], 'ordinary installation includes schema support, not a second host runtime');
  for (const [peer, declared] of Object.entries(pkg.peerDependencies)) {
    const native = JSON.parse(await readFile(hostRequire.resolve(peer + '/package.json'), 'utf8'));
    assert.equal(declared, native.version, 'exact same native peer version for ' + peer);
    assert.equal(pkg.peerDependenciesMeta[peer]?.optional, true, 'host-provided peer: ' + peer);
  }
  const readme = await readFile(join(packageDir,'README.md'),'utf8');
  assert.ok(readme.includes(`Native npm baseline (Extras ${version})`));
  assert.ok(readme.includes(`https://github.com/LMGateX/dsh-extras/releases/download/v${version}/dsh-extras-${version}.tgz`));
  assert.ok(readme.includes('361c7c02f1cdfd9afb63042cbbdf7f909d127754'));
  assert.ok(readme.includes('actual published npm DSH packages'));
  assert.ok(readme.includes('Unknown or changed driver bytes still fail closed'));
  assert.equal(pkg.engines.dsh,'0.4.1-alpha.2');assert.equal(pkg.engines.node,'^24.22.3 || >=26.13.1');assert.equal(pkg.dsh.client.platform,'web');
  assert.equal(evaluatePluginCompatibility(pkg), undefined);
  for (const other of ['0.4.0-alpha.2', '0.4.0-alpha.3', '0.4.0-rc.1', '0.4.0-rc.2', '0.4.0', '0.4.1-alpha.1', '0.4.1-alpha.3', '0.4.1']) {
    const issue = evaluatePluginCompatibility(pkg, {}, other);
    assert.deepEqual(issue?.requirements, { 'engines.dsh': pkg.engines.dsh });
    assert.equal(issue.exempted, false);
  }
  assert.equal(pkg.dsh.client.platforms,undefined);assert.equal(pkg.dsh.bundle.patch,'cordis.patch.yml');
  assert.equal(pkg.dsh.client.inject.includes('@deepseek-ai/dsh-api-session-controller'), modules.includes('retry') || modules.includes('chime') || modules.includes('host-timezone'), 'selected session-controller dependency does not depend on chime transitively');
  assert.equal(pkg.dsh.client.inject.includes('@deepseek-ai/dsh-api-workspace-controller'), modules.includes('model-policy') || modules.includes('compact-context'), 'native workspace discovery dependency belongs only to workspace settings distributions');
  for (const dependency of ['@deepseek-ai/dsh-client-ui-session-status', '@deepseek-ai/dsh-client-ui-plugin-manager']) {
    assert.ok(!pkg.dsh.client.inject.includes(dependency), dependency + ' must not make optional session status a hard Extras dependency');
  }
  const patch=await readFile(join(packageDir,'cordis.patch.yml'),'utf8');assert.ok(patch.includes('id: '+name));
  const listing=execFileSync('tar',['-tzf',archive],{encoding:'utf8'}).split('\n');
  assert.ok(!listing.some(file=>file.includes('node_modules/')||file.includes('.dsh-extras/')||file.includes('.env')));
  const server=await readFile(join(packageDir,'lib/index.js'),'utf8');
  await verifyCompute(packageDir,modules,server);
  if (modules.includes('retry') || modules.includes('compact-context')) {
    const file = 'lib/index.js.LEGAL.txt';
    assert.ok(listing.includes('package/' + file), 'shared helper attribution is shipped');
    assert.ok(server.includes('index.js.LEGAL.txt'), 'server code points to the linked legal file');
    const original = (await readFile(join(root, 'src/modules/compact-context/NOTICE.txt'), 'utf8')).trim();
    const emitted = await readFile(join(packageDir, file), 'utf8');
    const notices = [...emitted.matchAll(/\/\*!\n([\s\S]*?)\n \*\//g)].map(match => match[1].replace(/^ \* ?/gm, ''));
    assert.ok(notices.includes(original), 'linked file preserves the entire upstream copyright and MIT notice');
  }
  const browser=await readFile(join(packageDir,'lib/client.js'),'utf8');
  assert.ok(browser.includes(name));assert.ok(browser.includes('__ModuleLoader__'));
  const browserMap=JSON.parse(await readFile(join(packageDir,'lib/client.js.map'),'utf8'));
  assert.ok(!browserMap.sources.some(path => /(?:^|\/)node_modules\/(?:react|react-dom)(?:\/|$)/.test(path)), 'client receives React 19 from DSH, not a second bundled copy');
  assert.equal(browserMap.sources.some(path=>path.endsWith('/client/request-recovery.ts')),modules.includes('retry'),'recovery adapter ships only with selected retry');
  assert.equal(browserMap.sources.some(path=>path.endsWith('/client/host-timezone.ts')),modules.includes('host-timezone'),'timezone page admission ships only with selected host timezone');
  for(const service of ['@deepseek-ai/dsh-client-connection','@deepseek-ai/dsh-client-modules']) assert.equal(pkg.dsh.client.inject.includes(service),modules.includes('host-timezone'),'selected timezone client service '+service);
  assert.equal(browserMap.sources.some(path=>path.endsWith('/client/workspace-settings.ts')),modules.includes('model-policy') || modules.includes('compact-context'),'workspace discovery and picker never leak into unrelated split payloads');
  for(const id of ['compact-context','retry','chime','goalWait','model-policy','host-timezone']) {
    const notice=listing.some(file=>file==='package/notices/'+id+'.txt');
    assert.equal(notice,modules.includes(id),'selected feature notice '+id);
  }
  assert.equal(listing.some(file=>file.endsWith('/chime-soft.wav')),modules.includes('chime'));
  if(!modules.includes('chime')) {assert.ok(!browser.includes('data:audio/wav'));assert.ok(!browser.includes('AudioContext'));}
  if(!modules.includes('compact-context'))assert.ok(!server.includes('function selectNativeRetentionRange'));
  if(!modules.includes('goalWait'))assert.ok(!server.includes('class GoalWaitGate'));
  assert.ok(!listing.some(file=>file.startsWith('package/node_modules/@deepseek-ai/dsh/')));
  // Host imports resolve against one anchored runtime in the isolated consumer, as DSH does.
  const imports=nativeImports(server);
  const packages=imports.map(spec=>spec.split('/').slice(0,2).join('/'));
  await mkdir(join(temp,'node_modules','@deepseek-ai'),{recursive:true});
  for(const spec of new Set([...packages, ...Object.keys(pkg.peerDependencies)])) {
    const dir=join(temp,'node_modules',spec);
    assert.ok(dir.startsWith(join(temp,'node_modules','@deepseek-ai') + '/'));
    await rm(dir,{recursive:true,force:true});
    const anchor=resolve(hostRequire.resolve(spec+'/package.json'),'..');
    await symlink(anchor,dir,'dir');
    assert.equal(await realpath(dir),await realpath(anchor),'one native host runtime for '+spec);
  }
  await verifyPublicTypes(temp,name,modules);
  const entry=await import(pathToFileURL(join(packageDir,'lib/index.js')).href);
  assert.equal(entry.name,name);assert.equal(typeof entry.apply,'function');
  assert.deepEqual(Object.keys(entry).sort(),['Config','apply','inject','name']);
  const consumerRequire=createRequire(join(temp,'package.json'));
  for (const spec of new Set(imports)) {
    assert.equal(await realpath(consumerRequire.resolve(spec)), await realpath(hostRequire.resolve(spec)), 'same native entrypoint for '+spec);
  }
  assert.throws(()=>consumerRequire.resolve(name+'/client-types'),{code:'ERR_PACKAGE_PATH_NOT_EXPORTED'});
  assert.throws(()=>consumerRequire.resolve(name+'/locale'),{code:'ERR_PACKAGE_PATH_NOT_EXPORTED'});
  execFileSync(process.execPath,['--input-type=module','-e',`
    import assert from 'node:assert/strict';
    const root=await import(${JSON.stringify(name)});
    assert.deepEqual(Object.keys(root).sort(),['Config','apply','inject','name']);
    assert.equal(root.name,${JSON.stringify(name)});
    const migration=await import(${JSON.stringify(name+'/migration')});
    assert.equal(typeof migration.inspectMigration,'function');
    let registration;
    globalThis.window={__ModuleLoader__:{load(value){registration=value;}}};
    const client=await import(${JSON.stringify(name+'/client')});
    assert.deepEqual(Object.keys(client),[]);
    assert.equal(registration.id,root.name);
    assert.equal(typeof registration.factory,'function');
  `],{cwd:temp,encoding:'utf8',stdio:'pipe',env:{...process.env,HOME:temp,DSH_HOME:join(temp,'dsh-home')},timeout:30000});
  assert.deepEqual(Object.keys(entry.Config.dict.modules.dict),modules);
  assert.equal(Object.hasOwn(entry.Config.dict.modules.dict, 'context'), false, 'no old configuration alias in packed exports');
  assert.ok(!listing.includes('package/notices/context.txt'), 'no old feature notice alias');
  assert.ok(!server.includes('extras-context'), 'no old owned plugin identity');
  if (modules.includes('goalWait')) {
    const provenance = JSON.parse(await readFile(join(packageDir, 'lib/driver/provenance.json'), 'utf8'));
    assert.equal(provenance.extrasPort.supportedHost, pkg.engines.dsh);
    const driver = provenance.sources.find(source => source.version === pkg.engines.dsh);
    assert.equal(driver.package, '@deepseek-ai/dsh-goal-round-driver');
    assert.ok(readme.includes(driver.repositoryCommit));
    const bytes = await readFile(hostRequire.resolve(driver.package));
    assert.equal(driver.sha256, createHash('sha256').update(bytes).digest('hex'));
    const lock = JSON.parse(await readFile(join(root, 'package-lock.json'), 'utf8'));
    assert.equal(driver.publishedArtifact.integrity, lock.packages['node_modules/' + driver.package].integrity);
    const defaults = entry.Config({}).modules.goalWait;
    assert.ok(Object.hasOwn(defaults, 'stopOnCyberPolicy'), 'packed goal configuration exposes cyber-policy stopping');
    assert.equal(defaults.stopOnCyberPolicy.get(), false, 'packed cyber-policy stopping is opt-in');
    for (const value of [true, false]) {
      const configured = entry.Config({modules:{goalWait:{stopOnCyberPolicy:value}}}).modules.goalWait;
      assert.equal(configured.stopOnCyberPolicy.get(), value, 'packed configuration preserves explicit cyber-policy choice');
    }
  }
  if (modules.includes('compact-context')) {
    assert.ok(server.includes('extras-compact-context'));
    assert.ok(server.includes('compact_context') && server.includes('context_status'), 'canonical native tool names survive packaging');
    const resolved = entry.Config({modules: {'compact-context': {enabled: false, retryAttempts: 0}}});
    assert.equal(resolved.modules['compact-context'].enabled.get(), false);
    assert.equal(resolved.modules['compact-context'].retryAttempts.get(), 0);
    assert.deepEqual(entry.Config({}).modules['compact-context'].compactionReasoning.get(), {enabled:false,rules:[{scope:'all',mode:'inherit'}]}, 'packed defaults keep request reasoning disabled and tool-independent');
  }
  if (modules.includes('host-timezone')) {
    const notice = await readFile(join(packageDir, 'notices/host-timezone.txt'), 'utf8');
    assert.ok(!notice.includes('0.2.2-rc.4'), 'the runtime notice documents this release, not historical artifact pins');
    for (const [hostPackage, artifact] of [
      ['dsh-api-session-controller', 'lib/client.js'],
      ['dsh-client-ui-schedule', 'lib/client.js'],
      ['dsh-client-connection', 'lib/client.browser.js'],
    ]) {
      const id = '@deepseek-ai/' + hostPackage;
      const manifest = hostRequire.resolve(id + '/package.json');
      const native = JSON.parse(await readFile(manifest, 'utf8'));
      assert.equal(native.version, '0.4.1-alpha.2');
      assert.ok(notice.includes(id + '@' + native.version));
      const raw = await readFile(resolve(manifest, '..', artifact));
      assert.ok(notice.includes(artifact + ' SHA-256:\n  ' + createHash('sha256').update(raw).digest('hex')));
      if (hostPackage === 'dsh-client-connection') {
        const methods = [...raw.toString().matchAll(/async call\(channel,endpoint,payload,signal\)\{assertTarget[^\n]+?return full\.result\}/g)];
        assert.equal(methods.length, 1, 'the 0.4.1-alpha.2 browser artifact has one audited default RPC callable');
        assert.ok(notice.includes('Emitted callable source SHA-256 (Function.prototype.toString):\n  '
          + createHash('sha256').update(methods[0][0]).digest('hex')));
      }
    }
    assert.deepEqual(Object.keys(entry.Config({}).modules['host-timezone']),['enabled']);
    assert.equal(entry.Config({}).modules['host-timezone'].enabled.get(),false);
    assert.equal(entry.Config({modules:{'host-timezone':{enabled:true}}}).modules['host-timezone'].enabled.get(),true);
  }
  if (modules.includes('model-policy')) {
    const defaults = entry.Config({}).modules['model-policy'];
    assert.equal(defaults.enabled.get(), false, 'new capability never auto-enables');
    assert.ok(defaults.root.get() == null, 'native omitted nullable default retains inherit');
    assert.ok(defaults.descendants.get() == null, 'native omitted nullable default retains inherit');
    const explicitNull = entry.Config({modules:{'model-policy':{root:null,descendants:null}}}).modules['model-policy'];
    assert.equal(explicitNull.root.get(),null);
    assert.equal(explicitNull.descendants.get(),null);
    assert.deepEqual(defaults.workspaceOverrides.get(), []);
    assert.equal(entry.Config({modules:{'model-policy':{enabled:true}}}).modules['model-policy'].enabled.get(), true);
  }
  for (const bundle of ['index.js','migration.js','migrate.js']) {
    const map = JSON.parse(await readFile(join(packageDir, 'lib', bundle + '.map'), 'utf8'));
    const shared = map.sources.flatMap(source => source.match(/\/shared-compaction\/(.+)$/)?.[1] ?? []);
    const retryRegionSelected = bundle === 'index.js' && modules.includes('retry');
    assert.equal(shared.includes('retry-region.ts'), retryRegionSelected, 'one selected Retry region helper in the server entry only');
    if (!modules.some(id => id === 'compact-context' || id === 'model-policy')) {
      const retryShared = retryRegionSelected ? ['policy.ts', 'retention.ts', 'retry-region.ts', 'scope.ts'] : [];
      assert.deepEqual(shared.sort(), retryShared, name + '/' + bundle + ' excludes unrelated shared compaction implementation');
    }
    for (const [id,directory] of Object.entries({'compact-context':'compact-context',retry:'retry',chime:'chime',goalWait:'goal-wait','model-policy':'model-policy','host-timezone':'host-timezone'})) {
      if (!modules.includes(id)) assert.ok(!map.sources.some(source => source.includes('/modules/' + directory + '/') && !source.endsWith('/reasoning-policy.ts')), name + '/' + bundle + ' excludes ' + id);
    }
  }
  const migration=await import(pathToFileURL(join(packageDir,'lib/migration.js')).href);
  assert.deepEqual(migration.MODULE_IDS, ['compact-context','retry','chime','goalWait','model-policy','host-timezone']);
  assert.deepEqual(migration.LEGACY_MODULE_IDS, ['compact-context','retry','chime','goalWait']);
  for (const id of ['model-policy','host-timezone']) {
    assert.equal(Object.hasOwn(migration.LEGACY_DEFAULTS,id),false);
    assert.equal(Object.hasOwn(migration.LEGACY_PACKAGES,id),false);
  }
  assert.equal(Boolean(pkg.peerDependencies['@deepseek-ai/dsh-client-modules']), modules.includes('host-timezone'), 'artifact service peer only follows the selected host adapter');
  assert.equal(Boolean(pkg.peerDependencies['@deepseek-ai/dsh-compaction-basic']), modules.includes('retry'), 'native Basic engine is an optional host peer only for Retry');
  if (modules.includes('retry')) {
    assert.equal(pkg.peerDependencies['@deepseek-ai/dsh-compaction'], '0.4.1-alpha.2');
    const retry = settings => entry.Config({modules:{retry:settings}}).modules.retry;
    assert.equal(retry({}).refreshTimeOnRetry.get(), false);
    assert.equal(retry({}).refreshMode.get(), 'inherit');
    const legacy = retry({refreshTimeOnRetry:true, refreshErrorCodes:[], refreshUpstreamCodes:['stream_timeout']});
    assert.equal(legacy.refreshMode.get(), 'inherit');
    assert.equal(legacy.refreshTimeOnRetry.get(), true);
    assert.deepEqual(legacy.refreshErrorCodes.get(), []);
    assert.deepEqual(legacy.refreshUpstreamCodes.get(), ['stream_timeout']);
    for (const mode of ['off', 'time', 'compact']) assert.equal(retry({refreshMode:mode}).refreshMode.get(), mode);
    assert.throws(() => retry({refreshMode:'unknown'}));
  }
  assert.equal(Boolean(pkg.peerDependencies['@deepseek-ai/dsh-ptc-runtime']), modules.includes('compact-context'), 'PTC timeout runtime peer only follows compact-context');
  assert.equal(Boolean(pkg.peerDependencies['@deepseek-ai/dsh-goal-round-driver']), modules.includes('goalWait'), 'Goal driver peer only follows Goal Wait');
  assert.ok(pkg.peerDependencies['@deepseek-ai/dsh-client-connection'], 'host status authentication uses Connection in every split');
  assert.equal(Boolean(pkg.peerDependencies['@deepseek-ai/dsh-tool-registry-ptc']),modules.includes('compact-context'),'read-only PTC root proof is an optional peer of compact-context only');
  if (modules.includes('compact-context')) {
    assert.equal(pkg.peerDependencies['@deepseek-ai/dsh-tool-registry-ptc'], '0.4.1-alpha.2');
    assert.equal(pkg.peerDependenciesMeta['@deepseek-ai/dsh-tool-registry-ptc']?.optional, true);
  }
  if (modules.includes('model-policy')) {
    const input = {profileId:'packed-fixture',profile:{dir:temp,patchPath:join(temp,'profile.patch.yml'),home:temp,installAnchor:join(temp,'package.json')},revision:'one',manifest:{},patchText:'[]',manifestText:'{}',rows:[],sources:[],target:{rowId:name,moduleIds:['model-policy']},explicit:{},peers:{},problems:[],legacyMode:false};
    assert.deepEqual(migration.planMigration(input).decisions.map(({phase,enabled,config}) => ({phase,enabled,config})), [{phase:'fresh',enabled:false,config:{enabled:false}}]);
    input.explicit['model-policy']={enabled:true,root:null,workspaceOverrides:[]};
    assert.equal(migration.planMigration(input).decisions[0].enabled,true);
  }
  const reasoningSelected = modules.includes('compact-context') || modules.includes('model-policy');
  assert.equal(Boolean(pkg.peerDependencies['@deepseek-ai/dsh-storage-domain']), reasoningSelected, 'new shared storage peer follows selected shared implementation');
  if (modules.includes('retry') || modules.includes('model-policy')) assert.ok(pkg.dsh.client.inject.includes('@deepseek-ai/dsh-api-remotes'));
  assert.equal(typeof migration.startAutomaticMigration,'function');
  const help=execFileSync(process.execPath,[join(packageDir,'lib/migrate.js'),'--help'],{encoding:'utf8',env:{...process.env,HOME:temp,DSH_HOME:join(temp,'dsh-home')}});
  assert.ok(help.includes('profile')&&help.includes('inspect'));
  assert.ok(help.includes('--modules compact-context,retry,chime,goalWait'));
  assert.ok(!help.includes('--modules context,'));
});

test('packed server imports declare every external host dependency', () => {
  for (const {name} of distributions) {
    const archive = join(artifactDir, name + '-' + version + '.tgz');
    const pkg = JSON.parse(execFileSync('tar', ['-xOf', archive, 'package/package.json'], {encoding:'utf8'}));
    const server = execFileSync('tar', ['-xOf', archive, 'package/lib/index.js'], {encoding:'utf8'});
    for (const specifier of nativeImports(server)) {
      const dependency = specifier.split('/').slice(0, 2).join('/');
      assert.ok(pkg.dependencies?.[dependency] || pkg.peerDependencies?.[dependency], name + ' must declare ' + dependency);
    }
  }
});
