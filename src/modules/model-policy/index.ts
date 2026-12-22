import type {Context} from '@deepseek-ai/cordis';
import {resolveConfig,validateConfig,type ResolvedConfig} from './config.ts';
import {indexSelections,type ModelSelection} from './policy.ts';
import {createSessionIdentityBatch,resolveSessionIdentity,type SessionIdentity} from './workspace.ts';
import {participateCompaction,type SharedCompactionStatus} from '../../shared-compaction/index.ts';
import {mountSharedCompactionRoutes} from '../../shared-compaction/routes.ts';
import {mountLegacyCompactionSeed,adoptLegacyCompactionSeed} from '../../shared-compaction/legacy-seed.ts';
import type {LegacyAdoptionReceipt} from '../../types.ts';
export {Config,resolveConfig,validateConfig} from './config.ts';
export {resolveSessionWorkspace} from './workspace.ts';
export const name='extras-model-policy';
export const inject: string[]=[];
type Capability={phase:'disabled'|'active'|'unavailable';reason?:string};
type State={modelPolicy:Capability;compactionReasoning:SharedCompactionStatus};
const states=new WeakMap<object,State>();
function accept(raw: Record<string, unknown>) {
 const config=resolveConfig(raw);
 validateConfig(config);
 return {...config, selection:indexSelections(config)};
}
type Accepted = ReturnType<typeof accept>;
function sameTarget(a: ModelSelection | null, b: ModelSelection | null) {
 return a===b || (a!==null && b!==null && a.provider===b.provider && a.model===b.model && a.reasoningEffort===b.reasoningEffort);
}
export function runtimeStatus(ctx:Context):{capabilities:State} {const s=states.get(ctx.fiber);return {capabilities:s ? structuredClone(s) : {modelPolicy:{phase:'disabled'},compactionReasoning:{phase:'disabled'}}};}
/** Workspace defaults are applied only at awaited creation and accepted policy updates.
 * No request/pre-step interceptor: explicit later native selections remain authoritative.
 */
export async function apply(ctx:Context,rawConfig:Record<string,unknown>={}):Promise<void> {
 let accepted=accept(rawConfig);
 const state:State={modelPolicy:{phase:'disabled'},compactionReasoning:{phase:'disabled'}};states.set(ctx.fiber,state);
 const participation=(config:ResolvedConfig)=>({...config.compactionReasoning,enabled:config.enabled&&config.compactionReasoning.enabled});
 const compaction=participateCompaction(ctx,{module:'model-policy',policy:participation(accepted)},value=>{state.compactionReasoning=value;});
 // Enable-lifetime/disposal epoch; per-agent tickets change only for relevant requests.
 let live=true; let generation=0;
 const identities=new WeakMap<object,SessionIdentity>();
 const requests=new WeakMap<object,number>();
 const pendingSelections=new WeakMap<object,Promise<void>>();
 const c=ctx as any;
 const applyAgent=(agent:any,config:Accepted,token:number,signal?:AbortSignal,previous?:Accepted,batch?:ReturnType<typeof createSessionIdentityBatch>):Promise<void>=>{
  if(!config.enabled) return Promise.resolve();
  const known=identities.get(agent);
  if(previous?.enabled&&known&&sameTarget(previous.selection(known.workspaceId,known.descendant),config.selection(known.workspaceId,known.descendant)))return Promise.resolve();
  const request=(requests.get(agent)??0)+1;requests.set(agent,request);
  // Track the entire operation, including uncached asynchronous provenance resolution.
  const task=(async()=>{
  const selectionRevision=()=>agent.session.snapshotEvents().findLast((event:any)=>event.type==='model/selection')?.seq;
  const beforeRevision=selectionRevision();
  const before=JSON.stringify(agent.model?.current());
  let stillRequested=()=>accepted===config&&accepted.enabled;
  try {
   const llm=agent.ctx.get('llm');
   if(!agent.model?.select || !llm?.resolveCallConfig) throw new Error('native model selection unavailable');
   const resolve=async(expected?:SessionIdentity)=>{
    try {
     const value=await (batch ? batch(agent.id,signal) : resolveSessionIdentity(c,agent.id,signal));
     if(!value || (expected && (value.workspaceId!==expected.workspaceId || value.rootSessionId!==expected.rootSessionId || value.descendant!==expected.descendant)))
      throw new Error('native workspace provenance unavailable or changed');
     return value;
    } catch(error) {
     // A failed proof invalidates the unrelated-edit shortcut, but only for its own ticket.
     if(requests.get(agent)===request) identities.delete(agent);
     throw error;
    }
   };
   const identity=await resolve();
   if(!live || token!==generation || requests.get(agent)!==request || signal?.aborted) return;
   identities.set(agent,identity);
   const next=config.selection(identity.workspaceId,identity.descendant);
   // Revalidate the exact target after native metadata awaits, not an unrelated global revision.
   stillRequested=()=>accepted.enabled&&sameTarget(accepted.selection(identity.workspaceId,identity.descendant),next);
   if(!next) return;
   // The native query validates exact provider/model/effort. Do not persist an adapter default.
   await llm.resolveCallConfig(next,signal);
   if(!live || token!==generation || requests.get(agent)!==request || signal?.aborted) return;
   await resolve(identity);
   if(!live || token!==generation || requests.get(agent)!==request || selectionRevision()!==beforeRevision || !stillRequested() || signal?.aborted || c.get('agents')?.get(agent.id)!==agent || JSON.stringify(agent.model.current())!==before) return;
   agent.model.select(next);
  } catch {
   if(live && token===generation && requests.get(agent)===request && !signal?.aborted && stillRequested()) state.modelPolicy={phase:'unavailable',reason:'native workspace provenance, route or exact effort unavailable'};
  }
  })();
  pendingSelections.set(agent,task);return task;
 };
 const refresh=async(previous?:Accepted)=>{
  const token=generation; const config=accepted;
  state.modelPolicy=!config.enabled ? {phase:'disabled'} : c.get('agents') && c.get('workspaceRegistry') && c.get('llm') ? {phase:'active'} : {phase:'unavailable',reason:'native agent, workspace or LLM service unavailable'};
  if(config.enabled){
   const agents=c.get('agents')?.list() ?? [];
   const batch=agents.length>1 ? createSessionIdentityBatch(c) : undefined;
   await Promise.all(agents.map((agent:any)=>applyAgent(agent,config,token,undefined,previous,batch)));
  }
 };
 c.on('agent/created',async({agent,signal,source}:any)=>{
  // Default mode never guesses who authored an existing durable native choice.
  // Fresh forks use startup, so their inherited seed still receives child defaults.
  if(source==='resume' && (agent.session.requestHeader() || agent.session.snapshotEvents().some((event:any)=>event.type==='model/selection'))) return undefined;
  let task=applyAgent(agent,accepted,generation,signal);await task;
  // A newer accepted update can supersede this creation while identity/metadata is awaited.
  // Join its actual promise before native creation releases queued work. Skipped unrelated
  // refreshes never replace the pending entry and therefore cannot cause an early return.
  while(live){const latest=pendingSelections.get(agent);if(!latest||latest===task)break;task=latest;await task;}
  return undefined;
 });
 c.on('loader/volatile-update',async()=>{
  let next:Accepted;try{next=accept(rawConfig);}catch{return;}
  const previous=accepted;accepted=next;if(previous.enabled!==next.enabled)generation++;compaction.update(participation(next));await refresh(previous);
 });
 ctx.effect(()=>()=>{live=false;generation++;compaction.dispose();states.delete(ctx.fiber);});
 await compaction.ready;
 await refresh();
}
/** Root mounts authenticated shared settings even while model selection remains disabled. */
export function mountSettings(ctx:Context,distribution:string,_isActive?:()=>boolean,getConfig?:()=>Record<string,unknown>):void {
 mountLegacyCompactionSeed(ctx,'model-policy',distribution,getConfig);
 mountSharedCompactionRoutes(ctx,'/extras/'+encodeURIComponent(distribution)+'/shared-compaction');
}
/** Only the root migration boundary supplies authenticated journal/source provenance. */
export async function onLegacyAdopted(ctx:Context,config:Record<string,unknown>,receipt:LegacyAdoptionReceipt):Promise<void> {
 await adoptLegacyCompactionSeed(ctx,'model-policy',config,receipt);
}
