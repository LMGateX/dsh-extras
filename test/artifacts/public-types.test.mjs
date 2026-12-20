import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile, access} from 'node:fs/promises';
import {sourceDirectories} from '../../scripts/distributions.mjs';
import {execFileSync} from 'node:child_process';
import {resolve, join} from 'node:path';
import {distributions} from '../../scripts/distributions.mjs';

const root = resolve(import.meta.dirname, '../..');
const version = JSON.parse(await readFile(join(root, 'package.json'), 'utf8')).version;
let hasGoalPort = true;
try { await access(join(root, 'src/modules/goal-wait/driver')); } catch(error) { if (error.code !== 'ENOENT') throw error; hasGoalPort = false; }
for (const {name, modules} of distributions) test('packed public declaration entries: ' + name, () => {
  const artifactDir = resolve(process.env.DSH_EXTRAS_ARTIFACT_DIR ?? join(root, 'artifacts'));
  const archive = join(artifactDir, name + '-' + version + '.tgz');
  const manifest = JSON.parse(execFileSync('tar', ['-xOf', archive, 'package/package.json'], {encoding:'utf8'}));
  const files = execFileSync('tar', ['-tzf', archive], {encoding:'utf8'}).split('\n');
  for (const [entry, filename] of [['.', 'index'], ['./client', 'client'], ['./migration', 'migration']]) {
    assert.equal(manifest.exports[entry].types, './lib/' + filename + '.d.ts', name + ' must advertise ' + entry + ' declarations');
    assert.ok(files.includes('package/lib/' + filename + '.d.ts'));
  }
  assert.equal(manifest.types, './lib/index.d.ts');
  assert.deepEqual(Object.keys(manifest.exports).sort(), ['.', './client', './migration', './package.json']);
  const declarationFiles = files.filter(file => file.endsWith('.d.ts'));
  for (const [id, directory] of Object.entries(sourceDirectories)) {
    assert.equal(declarationFiles.some(file => file.startsWith('package/lib/types/src/modules/' + directory + '/')), modules.includes(id), 'selected-only declarations: ' + id);
  }
  assert.equal(declarationFiles.includes('package/lib/types/src/retry-refresh-mode.d.ts'), modules.includes('retry'), 'only Retry exposes its configuration strategy type');
  assert.ok(!declarationFiles.some(file => /\/(?:retry-region|compaction)\.d\.ts$/.test(file)), 'private Retry compaction implementation does not enter the declaration graph');
  if (modules.includes('retry')) {
    const typeEntry = file => execFileSync('tar', ['-xOf', archive, 'package/lib/types/src/' + file], {encoding:'utf8'});
    assert.match(typeEntry('retry-refresh-mode.d.ts'), /readonly \["inherit", "off", "time", "compact"\]/);
    assert.match(typeEntry('modules/retry/index.d.ts'), /refreshMode: Volatile<RefreshMode> \| RefreshMode;/, 'resolved strategy is required and limited to supported values');
  }
  assert.ok(!declarationFiles.some(file => /\/(?:runtime|config|cli|storage|validation)\.d\.ts$/.test(file) && !file.includes('/modules/')), 'unreachable orchestration/CLI/validation declarations pruned');
  for (const file of declarationFiles) {
    const declaration = execFileSync('tar', ['-xOf', archive, file], {encoding:'utf8'});
    assert.ok(!/from ["']\.[^"']*\.ts["']/.test(declaration), 'NodeNext .js declaration imports: ' + file);
    assert.ok(!declaration.includes('/home/') && !declaration.includes('node_modules/'), 'portable declaration paths');
  }
  assert.equal(execFileSync('tar', ['-xOf', archive, 'package/lib/client.d.ts'], {encoding:'utf8'}).trim(), 'export {};');
  for (const file of ['provenance.json', 'UPSTREAM-LICENSE.txt']) {
    assert.equal(files.includes('package/lib/driver/' + file), modules.includes('goalWait') && hasGoalPort, 'selected goal driver asset ' + file);
  }
  for (const [dependency, selected] of [
    ['@deepseek-ai/dsh', modules.some(id => ['compact-context','goalWait','retry','host-timezone'].includes(id))],
    ['@deepseek-ai/dsh-goal-round-driver', modules.includes('goalWait')],
    ['@deepseek-ai/dsh-tool-registry-ptc', modules.includes('compact-context')],
  ]) {
    assert.equal(Boolean(manifest.peerDependencies[dependency]), selected, 'selected dynamic host peer ' + dependency);
    if (selected) assert.equal(manifest.peerDependenciesMeta[dependency].optional, true);
  }
  assert.equal(Boolean(manifest.peerDependencies['@deepseek-ai/dsh-client-modules']),modules.includes('host-timezone'),'selected host artifact service peer');
  for (const bundle of ['index', 'migration', 'migrate', 'client']) {
    const map = JSON.parse(execFileSync('tar', ['-xOf', archive, 'package/lib/' + bundle + '.js.map'], {encoding:'utf8'}));
    for (const [id, directory] of Object.entries(sourceDirectories)) {
      if (!modules.includes(id)) assert.ok(!map.sources.some(source => source.includes('/modules/' + directory + '/') && !source.endsWith('/reasoning-policy.ts')), 'no nonselected feature implementation in ' + bundle + ': ' + id);
    }
  }
});
