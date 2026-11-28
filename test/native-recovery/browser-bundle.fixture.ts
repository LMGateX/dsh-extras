/** Isolated browser carrier using unchanged installed DSH loader, shell statics and client artifacts. */
import {readFile,readdir} from 'node:fs/promises';
import {dirname,join} from 'node:path';
import {transform} from 'esbuild';
import {sha} from './candidate.fixture.ts';

const MODULES = '@deepseek-ai/dsh-client-modules';
const SHELL_STATICS = [
 'react', 'react/jsx-runtime', 'react-dom', 'react-dom/client', '@deepseek-ai/cordis',
 'zod', '@tanstack/react-virtual', '@deepseek-ai/dsh-client-store',
];
const ROOTS = [
 '@deepseek-ai/dsh-client-ui-renderer', '@deepseek-ai/dsh-client-ui-conversation',
 '@deepseek-ai/dsh-client-ui-chat', '@deepseek-ai/dsh-api-session-controller', '@deepseek-ai/dsh-client-locale',
];
const PACKAGE_REQUEST = /\brequire\(\s*["'\x60]([^"'\x60]+)["'\x60]\s*\)/gu;
const CHUNK_FILE = /^client\.[A-Za-z0-9][A-Za-z0-9._-]*\.js$/u;

interface BrowserBundleFixture {
 distribution: string;
 clientPath: string;
 require: NodeJS.Require;
 browserAsset(name: string, code: string): void;
}

export async function nativeBrowserBundle(f: BrowserBundleFixture) {
 const packages = new Map<string, string[]>();
 const statics = new Set(SHELL_STATICS);
 const stage = (id: string, name: string, source: string) => f.browserAsset(`packages/${id}/${name}`, source);
 async function browserEntry(id: string) {
  const manifest = f.require.resolve(id + '/package.json');
  const meta = JSON.parse(await readFile(manifest, 'utf8'));
  const browser = meta.exports?.['./client']?.browser;
  return typeof browser === 'string' ? join(dirname(manifest), browser) : f.require.resolve(id + '/client');
 }
 async function visit(specifier: string) {
  // Relative imports belong to the package factory. Let DSH discover and
  // load their registered chunks; do not reinterpret them as npm packages.
  if (specifier.startsWith('./') || statics.has(specifier)) return;
  const id = specifier.replace(/\/client$/u, '');
  if (packages.has(id)) return;
  const path = await browserEntry(id);
  const code = await readFile(path, 'utf8');
  if (!code.includes('window.__ModuleLoader__.load({')) throw Error('Not a native browser factory: ' + id);
  stage(id, 'client.js', code);
  const chunks = await readdir(dirname(path));
  for (const name of chunks.filter(name => CHUNK_FILE.test(name))) {
   stage(id, name, await readFile(join(dirname(path), name), 'utf8'));
  }
  const requests = [...new Set([...code.matchAll(PACKAGE_REQUEST)].map(match => match[1]!))];
  packages.set(id, requests.filter(dep => !dep.startsWith('./') && !statics.has(dep)).map(dep => dep.replace(/\/client$/u, '')));
  for (const dependency of requests) await visit(dependency);
 }
 for (const id of ROOTS) await visit(id);

 const frontend = f.require.resolve('@deepseek-ai/dsh-web-frontend/package.json');
 const {version} = JSON.parse(await readFile(frontend, 'utf8'));
 const assets = join(dirname(frontend), 'dist/assets');
 const files = (await readdir(assets)).filter(name => name.endsWith('.js'));
 const assetHashes = [];
 for (const name of files) {
  const code = await readFile(join(assets, name), 'utf8');
  f.browserAsset(name, code);
  assetHashes.push({name, sha256: sha(code)});
 }
 const index = files.find(name => name.startsWith('index-'));
 if (!index) throw Error('No installed stock browser static-module entry');
 const bootstrap = await readFile(await browserEntry(MODULES), 'utf8');
 const packed = await readFile(f.clientPath, 'utf8');
 const fixture = await readFile(new URL('./browser.fixture.js', import.meta.url), 'utf8');
 packages.set(f.distribution, []);
 stage(f.distribution, 'client.js', packed);
 const entries = [...packages].map(([id, inject]) => ({id, inject, url: `/native-assets/packages/??${id}/client.js&rev=fixture`, rev: 'fixture'}));
 const batches = entries.map(({id, url, rev}) => ({phase: 'application', url, rev, entries: [id]}));
 const boot = {rev: 'fixture', release: {version}, entries, batches};

 console.log(JSON.stringify({kind:'actual-emitted-native-browser', distribution:f.distribution, packedClientSha256:sha(packed), nativeFactories:[MODULES, ...packages.keys()].filter(id => id !== f.distribution), stockFrontendAssets:assetHashes, wholeGui:false}));
 const assembled = [
  'window.__acceptanceProgress = "before-native-import";',
  'let capture; const captured = new Promise(resolve => capture = resolve);',
  'window.__DSH_BOOT__ = {entries:[]};',
  'window.__ModuleLoader__ = {load(){},create(options){capture(options.staticModules);throw Error("acceptance-static-bootstrap-captured");}};',
  'const originalConsoleError = console.error;',
  'console.error = (...args) => {if(args[0]?.message === "acceptance-static-bootstrap-captured")return;originalConsoleError(...args);};',
  'const frontend = await import(' + JSON.stringify('/native-assets/' + index) + ');',
  'if(frontend.getStaticModules)capture(frontend.getStaticModules());else if(frontend.AppWebEntry)new frontend.AppWebEntry(document.getElementById("root")).run();',
  'const statics = await captured; console.error = originalConsoleError;',
  'window.__nativeStaticBootstrapBoundary = "captured-only-not-whole-GUI";',
  'window.__acceptanceProgress = "native-statics-captured";',
  'const pendingQueue = []; const target = window.__ModuleLoader__ = {mode:"queue",pendingQueue,load(registration){pendingQueue.push(registration);}};',
  bootstrap,
  'const registration = pendingQueue.pop();',
  'const bootstrapExports = registration.factory(() => {throw Error("Unexpected bootstrap external");});',
  'const boot = window.__DSH_BOOT__ = ' + JSON.stringify(boot) + ';',
  'const loadBundle = url => new Promise((resolve,reject) => {',
  ' const script=document.createElement("script"); script.charset="UTF-8"; script.src=url.replace("/??","/").replace("&rev=","?rev=");',
  ' script.onload=()=>{script.remove();resolve();}; script.onerror=()=>{script.remove();reject(Error("Cannot load fixture script: " + script.src));};',
  ' document.head.append(script);',
  '});',
  'const native = bootstrapExports.createClientModuleSystem(target,{id:registration.id,exports:bootstrapExports},{boot,loadBundle,staticModules:statics});',
  'const ids = ' + JSON.stringify([...ROOTS, ...SHELL_STATICS, f.distribution]) + ';',
  'const ready = new Map(await Promise.all(ids.map(async id => [id, await native.import(id)])));',
  'window.__acceptanceRequire = id => {if(!ready.has(id))throw Error("unexpected fixture module "+id);return ready.get(id);};',
  'window.__acceptanceDisposeModules = () => native.dispose();',
  'window.__acceptanceProgress = "native-fixture-modules-loaded";',
  'window.__acceptanceDistribution = ' + JSON.stringify(f.distribution) + ';',
  fixture,
 ].join('\n');
 await transform(assembled,{loader:'js',format:'esm',target:'es2022',sourcefile:'native-acceptance-carrier.js'});
 return assembled;
}
