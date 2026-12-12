/** Exact native ConfigEditor admission for profile-only provider settings. */
import { createHash } from 'node:crypto';
import { lstatSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import type { Context } from '@deepseek-ai/cordis';
import type {} from '@deepseek-ai/dsh-config-editor';
import type {} from '@deepseek-ai/dsh-app-boot';

const digest = '344dc25df017178e8ee6be56d0b96ef93deefc9531ea87da5dd3b044e37b0d3c';
type Editor = Context['configEditor'];
type Profile = Context['profileContext'];
const refuse = (): never => { throw new Error('native-retry-settings-unavailable'); };
// All native methods/getters read by edit() and configuration() in the pinned entry.
const slots = ['edit','replaceConfig','exclusive','synchronize','entries','load','target','reconcile','commit','configuration','documentPath','homePatchPath'];

/** Native acquisition can take over a stale lock before running any callback.
 * Match both reserved namespaces without opening an input or probing its PID. */
export function assertSeparateLockInputs(profile:Profile, inputs:readonly string[]) {
  const locks = [
    {dir:realpathSync.native(profile.dir), name:'package.json.lock'},
    {dir:realpathSync.native(profile.home), name:'cordis.patch.yml.lock'},
  ];
  // Conservatively reserve case variants on common case-insensitive volumes.
  const fold = (text:string) => process.platform==='win32' || process.platform==='darwin' ? text.toLowerCase() : text;
  const reserved = (name:string,lock:string) => fold(name)===lock || fold(name).startsWith(lock+'.takeover-');
  const checkPath = (path:string) => {
    if (locks.some(lock=>fold(dirname(path))===fold(lock.dir) && reserved(basename(path),lock.name))) refuse();
  };
  const present = new Set<string>();
  const id = (s:{dev:bigint;ino:bigint})=>s.dev+':'+s.ino;
  for (const input of inputs) {
    if (!isAbsolute(input)) refuse();
    checkPath(resolve(input));
    // Check a missing leaf too: native acquisition could create it. A symlink
    // in a parent or at the leaf must not hide the path it will actually access.
    checkPath(join(realpathSync.native(dirname(input)),basename(input)));
    const stat=statSync(input,{bigint:true,throwIfNoEntry:false});
    if (!stat) {if (lstatSync(input,{throwIfNoEntry:false})) refuse();continue;}
    checkPath(realpathSync.native(input));
    present.add(id(stat));
  }
  for (const lock of locks) {
    // Never ask the native stale-owner check to follow an unexpected link.
    const file=lstatSync(join(lock.dir,lock.name),{bigint:true,throwIfNoEntry:false});
    if (file && (!file.isFile() || file.nlink!==1n)) refuse();
    for (const name of readdirSync(lock.dir).filter(name=>reserved(name,lock.name))) {
      const stat=statSync(join(lock.dir,name),{bigint:true,throwIfNoEntry:false});
      if (stat && present.has(id(stat))) refuse();
    }
  }
}

export async function qualifyEditor(entryPath:string, EditorClass:typeof import('@deepseek-ai/dsh-config-editor').ConfigEditor) {
  const source = await readFile(entryPath,'utf8');
  if (createHash('sha256').update(source).digest('hex') !== digest) refuse();
  const prototype = EditorClass.prototype;
  const descriptors:PropertyDescriptorMap = {};
  for (const key of slots) {
    const d = Object.getOwnPropertyDescriptor(prototype,key);
    const fn = d?.value ?? d?.get;
    if (!d || typeof fn !== 'function' || fn.name !== (d.get ? 'get '+key : key) || !source.includes('\n\t'+Function.prototype.toString.call(fn)+'\n')) return refuse();
    descriptors[key] = d;
  }
  return (editor:Editor, profile:Profile, before:()=>void) => {
    const owner = Object.getOwnPropertyDescriptor(editor,'ownerContext')?.value as Context | undefined;
    const verify = () => {
      const p = owner?.profileContext;
      // Locking the path cannot exclude a writer using another manifest link.
      const manifest = lstatSync(join(profile.dir,'package.json'),{bigint:true});
      if (!manifest.isFile() || manifest.nlink !== 1n) refuse();
      if (Object.getPrototypeOf(editor) !== prototype || !p || p.dir !== profile.dir || p.patchPath !== profile.patchPath ||
          p.home !== profile.home || p.installAnchor !== profile.installAnchor || p.overlayPaths.length !== profile.overlayPaths.length ||
          p.overlayPaths.some((path,i)=>path !== profile.overlayPaths[i])) refuse();
      for (const key of slots) {
        const current = Object.getOwnPropertyDescriptor(prototype,key);
        if (Object.hasOwn(editor,key) || current?.value !== descriptors[key]!.value || current?.get !== descriptors[key]!.get) refuse();
      }
    };
    verify();
    // The stock edit first synchronizes the Loader and loads the profile; both may
    // prune retired bundles before the public change callback. A call-local receiver
    // guards its existing exclusive(run), never replacing the live editor or a method.
    const receiver:Editor = Object.create(null,{...descriptors,ownerContext:{value:owner},exclusive:{value:exclusive}});
    async function exclusive(run:()=>Promise<void>) {
      verify();before();
      await descriptors.exclusive!.value.call(receiver,async()=>{verify();before();await run();});
    }
    return {
      edit: receiver.edit.bind(receiver),
      async read<T>(read:()=>T):Promise<T> {
        let value!:T;
        await exclusive(async()=>{value=read();});
        return value;
      },
    };
  };
}
