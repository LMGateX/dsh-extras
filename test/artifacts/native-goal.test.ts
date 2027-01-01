/** Actual packed Extras root with native Loader/Agent/goals/jobs; offline and without a listening socket. */
import test, {type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, readFile, rm} from 'node:fs/promises';
import {execFile} from 'node:child_process';
import {once} from 'node:events';
import {tmpdir} from 'node:os';
import {promisify} from 'node:util';
import {join, resolve, dirname, basename} from 'node:path';
import {pathToFileURL} from 'node:url';
import {parse as parseYaml} from 'yaml';
import type {FeaturePlugin, Distribution} from '../../src/types.ts';
import {createRuntime, events, llm, startChild, type Runtime} from '../modules/retry/runtime.ts';
import {mountAutoResumePersistence} from '../modules/goal-wait/native-runtime.ts';
import {loaderFixture, loadHost, requireHost, until} from '../integration/loader-harness.ts';

const root=resolve(import.meta.dirname,'../..');
const version=JSON.parse(await readFile(join(root,'package.json'),'utf8')).version;
const artifacts=resolve(process.env.DSH_EXTRAS_ARTIFACT_DIR??join(root,'artifacts'));
const unpack=promisify(execFile);
const nativeName='@deepseek-ai/dsh-goal-round-driver';
const autoResumeName='@deepseek-ai/dsh-session-auto-resume';

type AutoResumeRestart={stateRoot:string; route:string; settleMs?:number; beforeStart?:(runtime:Runtime)=>void};

async function packedGoal(t:TestContext, packageName:string, strategy='replacement', cyber?:boolean, subagents=cyber!==undefined, sessionAutoResume:boolean|AutoResumeRestart=false) {
  const temp=await mkdtemp(join(root,'.sandbox-packed-goal-'));
  let runtime:Awaited<ReturnType<typeof createRuntime>>|undefined;
  let fixture:Awaited<ReturnType<typeof loaderFixture>>|undefined;
  let detach:(()=>void)|undefined;
  t.after(async()=>{
    detach?.(); await runtime?.dispose(); await fixture?.dispose();
    assert.equal(dirname(temp),root);assert.ok(basename(temp).startsWith('.sandbox-packed-goal-'));
    await rm(temp,{recursive:true,force:true});
  });
  await unpack('tar',['-xzf',join(artifacts,packageName+'-'+version+'.tgz'),'-C',temp]);
  const entry=await import(pathToFileURL(join(temp,'package/lib/index.js')).href) as FeaturePlugin;
  runtime=await createRuntime({product:false,retry:false,subagents});
  const {ctx}=runtime;
  await ctx.plugin((await loadHost('dsh-goal')).default).await();
  await ctx.plugin((await loadHost('dsh-jobs-local')).default,{}).await();
  detach=ctx.jobs.attachController('packed-goal-acceptance');
  const native=await loadHost('dsh-goal-round-driver');
  const rows:{id:string;name:string;config?:{settleMs:number}}[]=[{id:'goal-round-driver',name:nativeName}];
  const imports:Record<string,unknown>={[nativeName]:native};
  const attemptedRecovery:string[]=[];
  if(sessionAutoResume) {
    // Apply the optional official package's actual published layer, not an Extras dependency or override.
    const manifestPath=requireHost.resolve(autoResumeName+'/package.json');
    const manifest=JSON.parse(await readFile(manifestPath,'utf8'));
    assert.equal(manifest.version,'0.4.1-alpha.2');
    const patch=parseYaml(await readFile(join(dirname(manifestPath),manifest.dsh.bundle.patch),'utf8'));
    assert.deepEqual(patch,[{insert:[{id:'session-auto-resume',name:autoResumeName}]}]);
    const restart=sessionAutoResume===true?undefined:sessionAutoResume;
    const [official]=patch[0].insert;
    rows.push(restart?.settleMs===undefined?official:{...official,config:{settleMs:restart.settleMs}});
    imports[autoResumeName]=await loadHost('dsh-session-auto-resume');
    await ctx.plugin((await loadHost('dsh-storage')).default).await();
    await ctx.plugin(await loadHost('dsh-storage-json'),{root:join(restart?.stateRoot??temp,'storage')}).await();
    await ctx.plugin(await loadHost('dsh-storage-domain'),{backend:'json'}).await();
    await ctx.plugin((await loadHost('dsh-typert-registry')).default).await();
    if(restart) {
      await mountAutoResumePersistence(ctx,restart.stateRoot,restart.route);
      restart.beforeStart?.(runtime);
    } else {
      // No previous Host run in the live owner-switch case.
      ctx.reflect.provide('sessionController',{resolveAgent(id:string){attemptedRecovery.push(id);throw new Error('No previous Host run');}});
    }
  }
  const distribution:Distribution={name:packageName,moduleIds:['goalWait'],modulePlugins:{}};
  const config={modules:{...(packageName==='dsh-extras'?{'compact-context':{enabled:false},retry:{enabled:false},chime:{enabled:false}}:{}),goalWait:{enabled:true,strategy,...(cyber ? {stopOnCyberPolicy:true} : {})}},migration:{auto:false}};
  const f=fixture=await loaderFixture(t,distribution,config,ctx,rows,entry,imports);
  await f.ready();
  const status=()=>f.status().modules.goalWait;
  await until(status,value=>value?.capabilities?.continuation?.phase==='active','packed continuation owner');
  const stock=[...f.loader.entries()].find(row=>row.options.name===nativeName)!;
  const select=async(next:string)=>{
    await f.update({...config,modules:{...config.modules,goalWait:{enabled:true,strategy:next}}});
    return until(status,value=>value?.capabilities?.continuation?.phase==='active'&&value.details.goalWait.requested===next,'packed '+next+' owner');
  };
  const liveNative=()=>[...(ctx.registry.get(native)?.fibers??[])].filter((fiber:any)=>!fiber.isDisposed);
  return {runtime,ctx,f,stock,status,config,select,liveNative,attemptedRecovery};
}

function ownedJob(t:TestContext,ctx:any,owner:string) {
  const work=Promise.withResolvers<{status:string}>();
  t.after(()=>work.resolve({status:'killed'}));
  const id=ctx.jobs.start({kind:'workflow',label:'synthetic packed job',owner,run:()=>({done:work.promise,cancel:()=>work.resolve({status:'killed'})})});
  return {id,finish:()=>work.resolve({status:'completed'})};
}

function holdPreStep(t:TestContext, ctx:any, sessionId:string) {
  const entered=Promise.withResolvers<any>(), release=Promise.withResolvers<void>();
  const off=ctx.on('agent/pre-step',async ({agent}:any,next:()=>Promise<any>)=>{
    if(agent.session.id===sessionId){entered.resolve(agent);await release.promise;}
    return next();
  });
  t.after(()=>{release.resolve();off();});
  return {entered:entered.promise,release:()=>release.resolve()};
}

function followup(agent:any, text='synthetic request') {
  agent.followup(llm.createUserMessage({content:[{type:'text',text}],source:{kind:'user'}}));
}

const refusal={code:'PI_AI_ERROR',message:'cyber_policy: synthetic private marker'};
const blockedReason={code:'cyber-policy-refusal',message:'Goal stopped after a cyber-policy content refusal.'};
const goalBlocks=(handle:any)=>events(handle.state,'goal/change').filter(event=>event.data.operation==='block');
const goalOwners=(ctx:any):string[]=>[...ctx.registry.values()]
  .filter(row=>row.name==='goal-round-driver'||row.name==='goal-wait-owned-replacement-driver')
  .flatMap(row=>[...row.fibers].filter(fiber=>!fiber.isDisposed).map(()=>row.name));

test('published Session Auto Resume coexists with packed Goal Wait and never acquires the Goal slot', {timeout:20000}, async t=>{
  const {runtime,ctx,f,stock,status,select,liveNative,attemptedRecovery}=await packedGoal(t,'dsh-extras-goal-wait','activation',undefined,false,true);
  const officialRow=[...f.loader.entries()].find(row=>row.options.name===autoResumeName);
  assert.ok(officialRow?.fiber,'the official layer mounted an actual native Loader row');
  const officialFiber=officialRow.fiber.ctx.fiber;
  assert.equal(officialFiber.state,2);
  const view=ctx.sessionAutoResume.watch(new AbortController().signal);
  assert.deepEqual((await view.next()).value.items,[]);
  await view.return();
  assert.equal(status().capabilities.cyberPolicyStop.phase,'disabled');
  const stockOptions=structuredClone(stock.options);
  const assertOwners=(expected:string[])=>{
    assert.deepEqual(goalOwners(ctx),expected);
    assert.equal(officialRow.fiber?.ctx.fiber,officialFiber);
    assert.equal(officialFiber.state,2);
    assert.equal(officialRow.options.disabled,undefined);
    assert.deepEqual(stock.options,stockOptions,'stock disable intent is never persisted');
  };
  assertOwners(['goal-round-driver']);
  const ordinary=await runtime.createAgent({sessionId:'ordinary-auto-resume-copresence',route:'ordinary-copresence',adapter:{failures:0}});
  const turn=holdPreStep(t,ctx,ordinary.agent.id);
  const running=ctx.storageDomain.get('session_auto_resume').table('running');
  try {
    followup(ordinary.agent,'Normal human turn; never a Goal continuation');
    await turn.entered;
    await until(()=>running.get(ordinary.agent.id),Boolean,'official service marks a live ordinary Turn');
    await select('replacement');
    assertOwners(['goal-wait-owned-replacement-driver']);
    await select('off');
    assertOwners([]);
    await select('native');
    assertOwners(['goal-round-driver']);
    assert.equal(liveNative().length,1);
  } finally { turn.release(); await ordinary.agent.whenIdle(); }
  await until(()=>running.get(ordinary.agent.id),value=>value===undefined,'official service retires a completed ordinary Turn');
  assert.deepEqual(events(ordinary.state,'user/message').map(event=>event.data.source.kind),['user']);
  assert.equal(ordinary.state.requests.length,1);
  assert.deepEqual(attemptedRecovery,[],'ordinary restart admission stays with the official service');
});

test('published startup resumes one interrupted ordinary Session without arming its durable Goal', {timeout:20000}, async t=>{
  const stateRoot=await mkdtemp(join(tmpdir(),'dsh-packed-auto-resume-'));
  const sessionId='ordinary-interrupted-with-goal', route='packed-restart-offline';
  try {
    // The predecessor settles under stock policy and writes the marker itself.
    const first=await packedGoal(t,'dsh-extras-goal-wait','activation',undefined,false,{stateRoot,route,settleMs:0});
    let requestStarted=false;
    first.ctx.llm.registerAdapter([route],new class extends llm.LlmAdapter {
      async *stream({signal}:{signal:AbortSignal}) {
        requestStarted=true;
        // Hold the offline request after native user-message admission, until
        // actual Agent disposal interrupts the Turn.
        if(!signal.aborted) await once(signal,'abort');
        signal.throwIfAborted();
      }
    });
    const original=await first.ctx.agents.create({sessionId,meta:{cwd:stateRoot},agentOptions:{provider:route,model:'integration-model'}});
    followup(original.agent,'Ordinary interrupted request');
    await until(()=>requestStarted,Boolean,'original offline model request');
    const goal=first.ctx.goals.create(original.agent,{objective:'Durable unrelated objective',maxGoalRounds:2});
    assert.equal(goal.activation,'armed');
    const disarmed=first.ctx.goals.disarm(original.agent);
    assert.deepEqual(disarmed,{...goal,activation:'disarmed',roundsStarted:0,phase:'active'});
    const domain=first.ctx.storageDomain.get('session_auto_resume');
    await until(()=>domain.global.get().settled&&domain.table('running').get(sessionId),Boolean,'durable settled-run marker');
    assert.ok(await first.ctx.sessions.flush(original.agent.session),'persist the live Turn and durable Goal');
    const firstLog:any[]=[];
    const stopObserving=first.ctx.on('session/event',(session:any,event:any)=>{if(session.id===sessionId)firstLog.push(event);});
    await original.dispose();
    stopObserving();
    assert.deepEqual(firstLog.filter(event=>event.type==='turn/end').map(event=>event.data.reason),[{kind:'aborted',reason:{kind:'disposed'}}]);
    await first.f.dispose();

    const activations:unknown[]=[], atPreStep:unknown[]=[];
    const unexpectedOwners:string[][]=[];
    let modelState:ReturnType<Runtime['registerMock']>|undefined;
    const second=await packedGoal(t,'dsh-extras-goal-wait','activation',undefined,false,{stateRoot,route,beforeStart(runtime){
      const {ctx}=runtime;
      modelState=runtime.registerMock(route,{failures:0});
      assert.equal(ctx.agents.get(sessionId),undefined,'a new Host starts without a resident Agent');
      t.after(ctx.on('internal/status',()=>{
        const owners=goalOwners(ctx);
        if(owners.length>1||owners.some(owner=>owner!=='goal-round-driver'))unexpectedOwners.push(owners);
      }));
      t.after(ctx.on('goal/activation-changed',({sessionId:id,goal}:any)=>{if(id===sessionId)activations.push(goal);}));
      t.after(ctx.on('agent/pre-step',({agent}:any,next:()=>Promise<any>)=>{
        if(agent.id===sessionId)atPreStep.push({goal:ctx.goals.get(agent),owners:goalOwners(ctx)});
        return next();
      }));
    }});
    const report=second.ctx.sessionAutoResume.watch(AbortSignal.any([t.signal,AbortSignal.timeout(4000)]));
    let restored=false;
    for await(const view of report) {
      assert.equal(view.previousRun,'settled');
      assert.ok(view.items.every((item:any)=>item.sessionId===sessionId&&item.status!=='failed'),JSON.stringify(view.items));
      if(view.items.some((item:any)=>item.status==='resumed')) {
        assert.deepEqual(view.items,[{sessionId,status:'resumed'}],'one successful and durably flushed native followup');
        restored=true;
        break;
      }
    }
    assert.ok(restored,'official service restored the prior run without any manual admission');
    const resumed=second.ctx.agents.get(sessionId);
    assert.ok(resumed);
    assert.notEqual(resumed,original.agent);
    await resumed.whenIdle();
    await until(()=>second.ctx.storageDomain.get('session_auto_resume').table('running').get(sessionId),value=>value===undefined,'official service retires the recovered Turn marker');
    const log=resumed.session.snapshotEvents();
    assert.deepEqual(log.filter((event:any)=>event.type==='user/message').map((event:any)=>event.data.source.kind),['user','session-auto-resume']);
    assert.deepEqual(log.filter((event:any)=>event.type==='turn/end').map((event:any)=>event.data.reason.kind),['aborted','completed']);
    assert.deepEqual(log.filter((event:any)=>event.type==='goal/change').map((event:any)=>event.data.operation),['create']);
    assert.equal(modelState?.requests.length,1,'one recovery request and no Goal dispatch');
    assert.deepEqual(modelState?.requests[0].messages.filter((message:any)=>message.role==='user').map((message:any)=>message.source.kind),['user','session-auto-resume']);
    assert.deepEqual(atPreStep,[{goal:disarmed,owners:['goal-round-driver']}],'one new step with only the official Goal driver');
    assert.deepEqual(activations,[],'not even a transient Goal activation during recovery');
    assert.deepEqual(unexpectedOwners,[],'no extra Goal driver mounted during startup');
    assert.deepEqual(second.ctx.goals.get(resumed),disarmed,'same durable Goal, revision and zero rounds');
    assert.deepEqual(goalOwners(second.ctx),['goal-round-driver']);
    assert.equal(second.status().details.goalWait.mounted,'host-driver+gate');
  } finally {
    // Register after both compositions so their teardown precedes shared-root cleanup.
    t.after(()=>rm(stateRoot,{recursive:true,force:true}));
  }
});

for(const packageName of ['dsh-extras','dsh-extras-goal-wait']) {
  for (const enabled of [false,true]) test(packageName+`: packed cyber-policy stop ${enabled ? 'enabled' : 'defaults off'}`, {timeout:20000}, async t=>{
    const {runtime,ctx,f,status,config,liveNative}=await packedGoal(t,packageName,'activation',enabled);
    assert.equal(status().capabilities.cyberPolicyStop.phase,enabled?'active':'disabled');
    assert.equal(liveNative().length,1,'the official driver is mounted');
    const handle=await runtime.createAgent({sessionId:`packed-cyber-${enabled}`,adapter:{failure:refusal,failures:enabled?1:2}});
    const held=holdPreStep(t,ctx,handle.agent.session.id);
    const atTerminal:any[]=[], atIdle:any[]=[];
    t.after(ctx.on('session/event',(session:any,event:any)=>{
      if(session===handle.agent.session&&event.type==='turn/end')atTerminal.push(ctx.goals.get(handle.agent));
    }));
    t.after(ctx.on('agent/status',({agent,status}:any)=>{
      if(agent===handle.agent&&status==='idle')atIdle.push(ctx.goals.get(agent));
    }));
    followup(handle.agent);
    await held.entered;
    let goal;
    try {
      goal=ctx.goals.create(handle.agent,{objective:'Synthetic packed refusal',maxGoalRounds:3});
      assert.equal(ctx.goals.get(handle.agent).activation,'armed');
    } finally {held.release();}
    await handle.agent.whenIdle();
    const [terminal]=events(handle.state,'turn/end');
    assert.deepEqual(terminal.data.reason,{kind:'error',error:refusal});
    assert.equal(atTerminal.length,1);
    assert.equal(atTerminal[0].activation,'disarmed','the native error listener ran before terminal publication');
    assert.equal(atTerminal[0].phase,'active','session publication itself does not write a goal change');
    assert.equal(atTerminal[0].revision,goal.revision);
    const after=ctx.goals.get(handle.agent);
    assert.equal(after.phase,enabled?'blocked':'active');
    assert.equal(after.revision,goal.revision+(enabled?1:0));
    assert.deepEqual(atIdle,[after],'native idle observers see the already-final phase');
    assert.equal(after.roundsStarted,0);
    assert.equal(handle.state.requests.length,1);
    assert.equal(goalBlocks(handle).length,enabled?1:0);
    if(enabled){
      assert.deepEqual(after.blockedReason,blockedReason);
      assert.deepEqual(goalBlocks(handle)[0].data.goal.blockedReason,blockedReason);
      const statusResponse=f.request();
      assert.equal(statusResponse.code,200);
      assert.doesNotMatch(statusResponse.body,/synthetic private marker/);
    } else {
      await f.update({...config,modules:{...config.modules,goalWait:{...config.modules.goalWait,stopOnCyberPolicy:true}}});
      await until(status,value=>value.capabilities?.cyberPolicyStop?.phase==='active','native policy enable');
      ctx.emit('session/event',handle.agent.session,terminal);
      await new Promise<void>(resolve=>setImmediate(resolve));
      assert.deepEqual(ctx.goals.get(handle.agent),after,'enabling policy does not retroactively block on a redelivered refusal');
      followup(handle.agent,'fresh synthetic request');
      await handle.agent.whenIdle();
      assert.equal(handle.state.requests.length,2);
      assert.equal(goalBlocks(handle).length,1);
      assert.equal(ctx.goals.get(handle.agent).revision,goal.revision+1);
      assert.deepEqual(ctx.goals.get(handle.agent).blockedReason,blockedReason);
    }
  });

  for(const [label,failure,subagents] of [
    ['ordinary 403',{code:'HTTP_403',message:'Forbidden',status:403},true],
    ['authentication failure',{code:'AUTH',message:refusal.message},true],
    ['server failure',{code:'SERVER',message:refusal.message},true],
    ['embedded prefix',{code:'CONTENT_REFUSED',message:'other: '+refusal.message},true],
    ['wrong case',{code:'PI_AI_ERROR',message:'CYBER_POLICY: synthetic detail'},true],
    ['missing hierarchy',refusal,false],
    ['user text alone',undefined,true],
  ] as const) test(packageName+': packed cyber policy ignores '+label,{timeout:20000},async t=>{
    const {runtime,ctx,status}=await packedGoal(t,packageName,'activation',true,subagents);
    assert.equal(status().capabilities.cyberPolicyStop.phase,subagents?'active':'unavailable');
    const handle=await runtime.createAgent({sessionId:'packed-negative',adapter:failure?{failure,failures:1}:{failures:0}});
    const held=holdPreStep(t,ctx,handle.agent.session.id);
    followup(handle.agent,failure?'synthetic request':refusal.message);
    await held.entered;
    let goal;
    try {
      ownedJob(t,ctx,handle.agent.session.id);
      goal=ctx.goals.create(handle.agent,{objective:'Synthetic goal stays active',maxGoalRounds:3});
    } finally {held.release();}
    await handle.agent.whenIdle();
    const terminal=events(handle.state,'turn/end');
    assert.equal(terminal.length,1);
    if(failure){
      assert.equal(terminal[0].data.reason.kind,'error');
      assert.equal(terminal[0].data.reason.error.code,failure.code);
      assert.equal(terminal[0].data.reason.error.message,failure.message);
    } else assert.equal(terminal[0].data.reason.kind,'completed');
    const after=ctx.goals.get(handle.agent);
    assert.equal(after.phase,'active');
    assert.equal(after.revision,goal.revision);
    assert.equal(after.id,goal.id);
    assert.equal(after.roundsStarted,0);
    assert.equal(handle.state.requests.length,1);
    assert.equal(goalBlocks(handle).length,0);
  });

  test(packageName+': a real packed child refusal does not block either goal',{timeout:20000},async t=>{
    const {runtime,ctx}=await packedGoal(t,packageName,'activation',true);
    const root=await runtime.createAgent({sessionId:'packed-cyber-parent',adapter:{failures:0}});
    ownedJob(t,ctx,root.agent.session.id);
    const parentGoal=ctx.goals.create(root.agent,{objective:'Synthetic parent goal',maxGoalRounds:2});
    const route='packed-cyber-child-route', childId='packed-cyber-child';
    const state=runtime.registerMock(route,{failure:refusal,failures:1});
    const held=holdPreStep(t,ctx,childId);
    const terminal:any[]=[], idle:any[]=[], childBlocks:any[]=[];
    t.after(ctx.on('session/event',(session:any,event:any)=>{
      if(session.id!==childId)return;
      if(event.type==='turn/end')terminal.push(event.data.reason);
      if(event.type==='goal/change'&&event.data.operation==='block')childBlocks.push(event.data);
    }));
    t.after(ctx.on('agent/status',({agent,status}:any)=>{
      if(agent.session.id===childId&&status==='idle')idle.push(ctx.goals.get(agent));
    }));
    const child=await startChild(ctx,{provider:'spawn',label:'synthetic packed child',childId,signal:AbortSignal.timeout(10000),
      request:{parent:root.agent,prompt:[{type:'text',text:'synthetic child request'}],agentOptions:{provider:route,model:'integration-model'}}});
    t.after(()=>child.dispose());
    const childAgent=await held.entered;
    let childGoal;
    try {
      assert.equal(child.local,true,'use a real in-process child');
      assert.equal(ctx.subagents.rootOf(childAgent),root.agent);
      childGoal=ctx.goals.create(childAgent,{objective:'Synthetic child goal',maxGoalRounds:2});
    } finally {held.release();}
    await childAgent.whenIdle();
    assert.deepEqual(terminal,[{kind:'error',error:refusal}]);
    assert.equal(state.requests.length,1);
    assert.equal(idle.length,1);
    assert.equal(idle[0].phase,'active');
    assert.equal(idle[0].id,childGoal.id);
    assert.equal(idle[0].revision,childGoal.revision);
    assert.deepEqual(childBlocks,[]);
    assert.equal(root.state.requests.length,0);
    assert.deepEqual(ctx.goals.get(root.agent),{...parentGoal,activation:'disarmed'});
    assert.equal(goalBlocks(root).length,0);
  });

  test(packageName+': packed content refusal wins over a queued Jobs wake and duplicate publication',{timeout:20000},async t=>{
    const {runtime,ctx}=await packedGoal(t,packageName,'activation',true);
    const failure={...refusal,code:'CONTENT_REFUSED'};
    const handle=await runtime.createAgent({sessionId:'packed-cyber-held',adapter:{failure,failures:1}});
    const owner=handle.agent.session.id, job=ownedJob(t,ctx,owner);
    const held=holdPreStep(t,ctx,owner);
    const order:string[]=[];
    let terminal:any, atTerminal:any;
    t.after(ctx.jobs.events.subscribe({owners:'all'},(event:any)=>{
      if(event.type==='settled'&&event.job.id===job.id){
        order.push('settled');
        queueMicrotask(()=>order.push('queued jobs checkpoint'));
      }
    }));
    t.after(ctx.on('agent/request-finish',({agent,reason}:any,next:()=>Promise<any>)=>{
      if(reason.kind!=='error'&&reason.kind!=='aborted')return next();
      // Resolve the real producer before giving the failure back to the loop:
      // native settlement queues the Jobs wake, then the loop publishes turn/end.
      if(agent===handle.agent)job.finish();
      return next();
    }));
    t.after(ctx.on('session/event',(session:any,event:any)=>{
      if(session!==handle.agent.session)return;
      if(event.type==='goal/change'&&event.data.operation==='block')order.push('blocked');
      if(event.type!=='turn/end')return;
      if(terminal===event){order.push('duplicate');return;}
      order.push('terminal');
      terminal=event;
      atTerminal=ctx.goals.get(handle.agent);
      // Redeliver the actual native event; do not append another log record.
      ctx.emit('session/event',session,event);
    }));
    followup(handle.agent);
    await held.entered;
    let goal;
    try {
      goal=ctx.goals.create(handle.agent,{objective:'Synthetic held cyber refusal',maxGoalRounds:3});
      assert.equal(ctx.goals.get(handle.agent).activation,'disarmed','the job owns a real gate hold');
    } finally {held.release();}
    await handle.agent.whenIdle();
    assert.equal((await ctx.jobs.wait(job.id,1000,owner)).status,'completed');
    assert.deepEqual(terminal.data.reason,{kind:'error',error:failure});
    assert.deepEqual(order,['settled','terminal','duplicate','queued jobs checkpoint','blocked']);
    assert.equal(atTerminal.phase,'active');
    assert.equal(atTerminal.activation,'disarmed');
    assert.equal(atTerminal.revision,goal.revision);
    const after=ctx.goals.get(handle.agent);
    assert.equal(after.phase,'blocked');
    assert.equal(after.activation,'disarmed');
    assert.equal(after.revision,goal.revision+1);
    assert.deepEqual(after.blockedReason,blockedReason);
    ctx.emit('session/event',handle.agent.session,terminal);
    await new Promise<void>(resolve=>setImmediate(resolve));
    assert.equal(goalBlocks(handle).length,1);
    assert.deepEqual(ctx.goals.get(handle.agent),after);
    assert.equal(after.roundsStarted,0);
    assert.equal(handle.state.requests.length,1);
  });

  for(const action of ['edit','pause','disable policy','disable module','unload row'] as const) {
    test(packageName+': packed pending cyber refusal respects earlier '+action,{timeout:20000},async t=>{
      const {runtime,ctx,f,status,config,liveNative}=await packedGoal(t,packageName,'activation',true);
      const handle=await runtime.createAgent({sessionId:'packed-cyber-race',adapter:{failure:refusal,failures:1}});
      const held=holdPreStep(t,ctx,handle.agent.session.id);
      let won=false, raceError:unknown, operation:Promise<unknown>|undefined;
      let acceptedBeforeReconcile:unknown, terminal:any;
      const changed={...config,modules:{...config.modules,goalWait:{...config.modules.goalWait,
        ...(action==='disable module'?{enabled:false}:{stopOnCyberPolicy:false})}}};
      t.after(ctx.on('session/event',(session:any,event:any)=>{
        if(session!==handle.agent.session||event.type!=='turn/end'||terminal)return;
        terminal=event;
        queueMicrotask(()=>{
          try {
            const current=ctx.goals.get(handle.agent);
            if(current?.phase!=='active')return;
            const ref={id:current.id,revision:current.revision};
            if(action==='edit')ctx.goals.edit(handle.agent,ref,{objective:'Synthetic human revision'});
            else if(action==='pause')ctx.goals.pause(handle.agent,ref);
            else if(action==='unload row')operation=f.entry.update({disabled:true});
            else {
              // The real Loader commits volatile refs synchronously. Its child
              // reconciler is still queued behind the pending refusal callback.
              operation=f.entry.update({config:changed});
              const now=status();
              acceptedBeforeReconcile={enabled:now.enabled,phase:now.phase,stop:now.capabilities.cyberPolicyStop.phase};
            }
            won=true;
          } catch(error) {raceError=error;}
        });
      },{prepend:true}));
      followup(handle.agent);
      await held.entered;
      let goal;
      try {goal=ctx.goals.create(handle.agent,{objective:'Synthetic pre-race objective',maxGoalRounds:2});}
      finally {held.release();}
      await handle.agent.whenIdle();
      await operation;
      assert.ifError(raceError);
      assert.equal(won,true,'the native terminal event actually queued the competing action');
      assert.deepEqual(events(handle.state,'turn/end').map(event=>event.data.reason),[{kind:'error',error:refusal}]);
      const after=ctx.goals.get(handle.agent);
      assert.equal(after.phase,action==='pause'?'paused':'active');
      assert.equal(after.id,goal.id);
      assert.equal(after.revision,goal.revision+(action==='edit'||action==='pause'?1:0));
      assert.equal(after.objective,action==='edit'?'Synthetic human revision':goal.objective);
      assert.equal(after.roundsStarted,0);
      assert.equal(handle.state.requests.length,1);
      assert.equal(goalBlocks(handle).length,0);
      if(action.startsWith('disable')) {
        assert.deepEqual(acceptedBeforeReconcile,{enabled:action!=='disable module',phase:'active',stop:'disabled'});
        if(action==='disable module') {
          await until(status,value=>value.phase==='disabled','native module disable teardown');
          // The raced opt-out only changed the native Loader entry, not the
          // profile patch. Restore on the same seam, not via a disk no-op.
          await f.entry.update({config});
          await f.loader.await();
          await until(status,value=>value.capabilities?.cyberPolicyStop?.phase==='active','verified packed module remount');
        }
      }
      if(action==='unload row') {
        assert.equal(f.request().code,404,'the packed row released its status route');
        assert.equal(liveNative().length,1,'the official driver survives the packed row unload');
      }
      if(action==='edit'||action==='disable module') {
        ctx.emit('session/event',handle.agent.session,terminal);
        await new Promise<void>(resolve=>setImmediate(resolve));
        assert.deepEqual(ctx.goals.get(handle.agent),after,'redelivery cannot affect an edited goal or a remounted module');
        assert.equal(goalBlocks(handle).length,0);
      }
    });
  }

  test(packageName+': packed replacement waits armed and quiet Job completion dispatches once', {timeout:20000}, async t=>{
    const {runtime,ctx,f,stock,status,config,liveNative}=await packedGoal(t,packageName);
    assert.equal(status().details.goalWait.mounted,'replacement-port');
    assert.equal(stock.fiber!.ctx.fiber.isDisposed,true);
    assert.equal(stock.fiber!.ctx.fiber.inertia,undefined,'stock is fully stopped before replacement activation');
    const handle=await runtime.createAgent({sessionId:'packed-goal-job',adapter:{failures:0}});
    const job=ownedJob(t,ctx,handle.agent.session.id);
    const goal=ctx.goals.create(handle.agent,{objective:'Synthetic packed continuation',maxGoalRounds:1});
    await new Promise<void>(resolve=>setImmediate(resolve));
    const held=ctx.goals.get(handle.agent);
    assert.equal(held.activation,'armed');assert.equal(held.revision,goal.revision);assert.equal(held.roundsStarted,0);assert.equal(handle.state.requests.length,0);
    job.finish();await ctx.jobs.wait(job.id,1000,handle.agent.session.id);
    await until(()=>handle.state.requests.length,value=>value===1,'quiet native Job wake');
    await handle.agent.whenIdle();
    assert.equal(ctx.goals.get(handle.agent).roundsStarted,1);assert.equal(handle.state.requests.length,1);
    await f.update({...config,modules:{...config.modules,goalWait:{enabled:false,strategy:'replacement'}}});
    await until(()=>stock.fiber?.state,value=>value===2,'stock restoration on module disable');
    assert.equal(stock.disabled,false);assert.equal(liveNative().length,1);
  });

  test(packageName+': packed strategy switches preserve exact authority and reject external revocation', {timeout:20000}, async t=>{
    const f=await packedGoal(t,packageName,'activation');
    const stockOptions=structuredClone(f.stock.options);
    const descriptor=Object.getOwnPropertyDescriptor(f.ctx.goals,'disarm');
    const handle=await f.runtime.createAgent({sessionId:'packed-goal-authority',adapter:{failures:0}});
    ownedJob(t,f.ctx,handle.agent.session.id);
    const before=f.ctx.goals.create(handle.agent,{objective:'Synthetic packed authority',maxGoalRounds:1});
    await until(()=>f.ctx.goals.get(handle.agent).activation,value=>value==='disarmed','owned activation hold');
    const port=await f.select('replacement');assert.equal(port.details.goalWait.mounted,'replacement-port');
    const preserved=f.ctx.goals.get(handle.agent);
    assert.equal(preserved.id,before.id);assert.equal(preserved.revision,before.revision+1);assert.equal(preserved.phase,'active');assert.equal(preserved.activation,'armed');
    assert.equal(preserved.roundsStarted,0);assert.equal(handle.state.requests.length,0);
    assert.deepEqual(Object.getOwnPropertyDescriptor(f.ctx.goals,'disarm'),descriptor);
    const oldStackLimit=Error.stackTraceLimit;Error.stackTraceLimit=50;
    let revocations=0;
    const stop=f.ctx.on('goal/activation-changed',({sessionId}:any)=>{
      if(sessionId===handle.agent.session.id&&revocations++===0) f.ctx.goals.disarm(handle.agent);
    });
    try {
      const off=await f.select('off');assert.equal(off.enabled,true);assert.equal(off.details.goalWait.mounted,'none');
    } finally {stop();Error.stackTraceLimit=oldStackLimit;}
    assert.ok(revocations>0,'external same-value disarm ran during actual owned teardown');
    const revoked=f.ctx.goals.get(handle.agent);
    assert.equal(revoked.id,preserved.id);assert.equal(revoked.revision,preserved.revision);assert.equal(revoked.phase,'active');assert.equal(revoked.activation,'disarmed');
    assert.deepEqual(Object.getOwnPropertyDescriptor(f.ctx.goals,'disarm'),descriptor);
    const native=await f.select('native');assert.equal(native.details.goalWait.mounted,'host-driver');
    await new Promise<void>(resolve=>setImmediate(resolve));
    assert.equal(f.ctx.goals.get(handle.agent).activation,'disarmed');assert.equal(handle.state.requests.length,0);
    assert.equal(f.liveNative().length,1);
    f.ctx.goals.resume(handle.agent,{id:revoked.id,revision:revoked.revision});
    await until(()=>handle.state.requests.length,value=>value===1,'explicit human-authorized native resume');
    await handle.agent.whenIdle();assert.equal(f.ctx.goals.get(handle.agent).roundsStarted,1);
    await f.select('off');assert.equal(f.liveNative().length,0);
    await f.f.entry.update({disabled:true});await f.f.loader.await();
    await until(()=>f.stock.fiber?.state,value=>value===2,'whole Extras row disable restores original stock');
    assert.equal(f.liveNative().length,1);assert.deepEqual(f.stock.options,stockOptions);
    assert.equal(f.f.request().code,404,'disabled root leaves no authenticated status handler');
    assert.deepEqual(Object.getOwnPropertyDescriptor(f.ctx.goals,'disarm'),descriptor);
  });

  test(packageName+': packed activation exit cannot bypass an observed external revocation', {timeout:20000}, async t=>{
    const f=await packedGoal(t,packageName,'activation');
    const handle=await f.runtime.createAgent({sessionId:'packed-activation-revocation',adapter:{failures:0}});
    ownedJob(t,f.ctx,handle.agent.session.id);
    const before=f.ctx.goals.create(handle.agent,{objective:'Synthetic observed transition revocation',maxGoalRounds:1});
    await until(()=>f.ctx.goals.get(handle.agent).activation,value=>value==='disarmed','activation hold before stock teardown');
    const stockRaw=f.stock.fiber!.ctx.fiber;
    let external=0;
    const stop=f.ctx.on('internal/status',(fiber:any)=>{
      if(fiber.ctx.fiber===stockRaw&&fiber.state===4&&external++===0)f.ctx.goals.disarm(handle.agent);
    });
    try {await f.select('off');} finally {stop();}
    assert.equal(external,1,'external disarm was actually observed during native stock teardown');
    const after=f.ctx.goals.get(handle.agent);
    assert.equal(after.id,before.id);assert.equal(after.revision,before.revision);
    assert.equal(after.phase,'active');assert.equal(after.activation,'disarmed');
    assert.equal(handle.state.requests.length,0);assert.equal(f.liveNative().length,0);
    await f.select('native');
    assert.equal(f.ctx.goals.get(handle.agent).activation,'disarmed');assert.equal(f.liveNative().length,1);
  });

  test(packageName+': packed transition preserves an externally replaced observer descriptor', {timeout:20000}, async t=>{
    const f=await packedGoal(t,packageName,'activation');
    const handle=await f.runtime.createAgent({sessionId:'packed-descriptor-revocation',adapter:{failures:0}});
    ownedJob(t,f.ctx,handle.agent.session.id);
    const before=f.ctx.goals.create(handle.agent,{objective:'Synthetic descriptor revocation',maxGoalRounds:1});
    await until(()=>f.ctx.goals.get(handle.agent).activation,value=>value==='disarmed','activation hold before descriptor takeover');
    const stockRaw=f.stock.fiber!.ctx.fiber;
    let foreign:PropertyDescriptor|undefined;
    const stop=f.ctx.on('internal/status',(fiber:any)=>{
      if(fiber.ctx.fiber!==stockRaw||fiber.state!==4||foreign)return;
      const installed=Object.getOwnPropertyDescriptor(f.ctx.goals,'disarm');assert.ok(installed);
      foreign={...installed,enumerable:!installed.enumerable};
      Object.defineProperty(f.ctx.goals,'disarm',foreign);
    });
    try {
      await f.f.update({...f.config,modules:{...f.config.modules,goalWait:{enabled:true,strategy:'off'}}});
      await until(f.status,value=>value.details?.goalWait?.requested==='off'&&(value.capabilities?.continuation?.phase==='active'||/disarm/i.test(value.details.goalWait.fallback??'')),'settled observer ownership check');
    } finally {stop();}
    assert.ok(foreign,'external descriptor attribute replacement actually ran');
    assert.deepEqual(Object.getOwnPropertyDescriptor(f.ctx.goals,'disarm'),foreign,'do not overwrite a descriptor merely because its function value is unchanged');
    const after=f.ctx.goals.get(handle.agent);
    assert.equal(after.id,before.id);assert.equal(after.revision,before.revision);assert.equal(after.activation,'disarmed');
    assert.equal(handle.state.requests.length,0);
    assert.equal(f.status().capabilities.continuation.phase,'unavailable');
    assert.match(f.status().details.goalWait.fallback,/disarm/i);
  });
}
