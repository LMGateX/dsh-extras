/** Native provider policy and retry context strategies have independent configuration owners. */
import {useSettingsText, type SettingsLocale, type SettingsText} from './settings-ui.ts';
import {createSettingsGroupView, type GroupField} from './settings-group.ts';
import type {ConfigForm, ConfigFormSnapshot} from './forms.ts';
import {effectiveRefreshMode} from '../src/retry-refresh-mode.ts';
import {parseRefreshCodes} from '../src/modules/retry/refresh-codes.ts';
import type {RetryPolicyDraft, RetrySettingsSnapshot, RetrySettingsTarget} from '../src/modules/retry/settings.ts';
export type {RetryPolicyDraft, RetrySettingsSnapshot, RetrySettingsTarget};
export interface RetrySettingsSource {
  load():Promise<RetrySettingsSnapshot>;
  save(input:{targetId:string;expectedRevision:number;policy:RetryPolicyDraft}):Promise<RetrySettingsSnapshot>;
}
/** Same-origin owner credentials only. Never surface raw native errors or provider config. */
export function createRetrySettingsSource(distribution:string, fetcher:typeof fetch=fetch):RetrySettingsSource {
  const path='/extras/'+encodeURIComponent(distribution)+'/retry-policy';
  async function request(input?:unknown):Promise<RetrySettingsSnapshot> {
    const response=await fetcher(path,{method:input===undefined?'GET':'PUT',credentials:'same-origin',cache:'no-store',headers:input===undefined?{}:{'Content-Type':'application/json'},...input===undefined?{}:{body:JSON.stringify(input)}});
    if(!response.ok) throw new Error(response.status===409?'retry-settings-conflict':'retry-settings-unavailable');
    const value=await response.json();
    if(!value || typeof value.writable!=='boolean' || !Array.isArray(value.targets) || value.targets.length>1000) throw new Error('retry-settings-unavailable');
    return value;
  }
  return {load:()=>request(),save:input=>request(input)};
}
/** Optional source injection is the public offline/browser test seam. */
export function createRetrySettingsView(React:any, supplied?:RetrySettingsSource, locale?:SettingsLocale) {
  const h=React.createElement;
  function Provider({target,writable,source,onSaved}:{target:RetrySettingsTarget;writable:boolean;source:RetrySettingsSource;onSaved:(v:RetrySettingsSnapshot)=>void}) {
    const t=useSettingsText(React,locale);
    const [accepted,setAccepted]=React.useState(target);
    const [value,setValue]=React.useState({...target.policy});
    const [delay,setDelay]=React.useState(target.policy.initialDelayMs===target.policy.maxDelayMs&&target.policy.jitterRatio===0?'fixed':'exponential');
    const [ack,setAck]=React.useState(false);const [busy,setBusy]=React.useState(false);const [notice,setNotice]=React.useState('');
    const mounted=React.useRef(false);React.useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;};},[]);
    const dirty=JSON.stringify(value)!==JSON.stringify(accepted.policy);
    const conflict=target.revision!==accepted.revision||notice==='conflict';
    const update=(patch:Partial<RetryPolicyDraft>)=>{setValue((v:RetryPolicyDraft)=>({...v,...patch}));setNotice('');};
    const valid=value.mode==='always'||Number.isSafeInteger(value.maxRetries)&&value.maxRetries>=0;
    const numeric=Number.isFinite(value.initialDelayMs)&&value.initialDelayMs>0&&value.initialDelayMs<=2147483647&&Number.isFinite(value.maxDelayMs)&&value.maxDelayMs>=value.initialDelayMs&&value.maxDelayMs<=2147483647&&Number.isFinite(value.jitterRatio)&&value.jitterRatio>=0&&value.jitterRatio<=1;
    async function save(){
      if(busy||!writable||!valid||!numeric||conflict||value.mode==='always'&&!ack)return;
      setBusy(true);setNotice('');
      const policy:RetryPolicyDraft={mode:value.mode,...value.mode==='normal'?{maxRetries:value.maxRetries}:{},initialDelayMs:value.initialDelayMs,maxDelayMs:delay==='fixed'?value.initialDelayMs:value.maxDelayMs,jitterRatio:delay==='fixed'?0:value.jitterRatio};
      try {
        const snapshot=await source.save({targetId:accepted.id,expectedRevision:accepted.revision,policy});
        if(!mounted.current)return;
        const next=snapshot.targets.find(x=>x.id===accepted.id);if(!next)throw new Error('retry-settings-unavailable');
        setAccepted(next);setValue({...next.policy});setAck(false);onSaved(snapshot);setNotice('saved');
      }catch(error:any){
        if(error?.message==='retry-settings-conflict'){
          try{const latest=await source.load();if(mounted.current)onSaved(latest);}catch{/* Keep the stale draft fenced if refresh fails. */}
          if(mounted.current)setNotice('conflict');
        }else if(mounted.current)setNotice('unavailable');
      }
      finally{if(mounted.current)setBusy(false);}
    }
    const disabled=!writable||busy;
    const number=(key:'maxRetries'|'initialDelayMs'|'maxDelayMs'|'jitterRatio',en:string,zh:string)=>h('label',{key},t(en,zh),h('input',{type:'number','aria-label':t(en,zh),value:Number.isNaN(value[key])?'':value[key]??'',disabled,min:key==='jitterRatio'||key==='maxRetries'?0:1,max:key==='jitterRatio'?1:key==='maxRetries'?Number.MAX_SAFE_INTEGER:2147483647,step:key==='jitterRatio'?0.01:1,onChange:(event:any)=>{const n=event.target.value===''?NaN:Number(event.target.value);update(delay==='fixed'&&key==='initialDelayMs'?{initialDelayMs:n,maxDelayMs:n,jitterRatio:0}:{[key]:n});}}));
    return h('fieldset',{'data-extras-dirty':dirty,'aria-label':t('Provider '+target.provider+' ('+target.namespace+')','提供方 '+target.provider+' ('+target.namespace+')'),className:'extras-group extras-provider'},
      h('legend',null,t('Provider ','提供方 ')+target.provider+' ('+target.namespace+')'),
      h('p',{role:'status'},t('Scope: this provider route in this profile, not this workspace. Disabling the Extras classifier does not disable native retries.','范围：当前配置档中的此提供方路由，并非当前工作区。关闭 Extras 分类器不会关闭原生重试。')),
      h('label',null,t('Retry mode','重试模式'),h('select',{'aria-label':t('Retry mode','重试模式'),value:value.mode,disabled,onChange:(e:any)=>{setAck(false);setValue((v:RetryPolicyDraft)=>e.target.value==='always'?{mode:'always',initialDelayMs:v.initialDelayMs,maxDelayMs:v.maxDelayMs,jitterRatio:v.jitterRatio}:{...v,mode:'normal',maxRetries:5});setNotice('');}},
        h('option',{value:'normal'},t('Normal (bounded)','普通（有限）')),h('option',{value:'always'},t('Always (unlimited)','始终（无限）')))),
      value.mode==='normal'?number('maxRetries','Additional retries','额外重试次数'):h('div',null,h('p',{role:'note'},t('Unlimited retries include permanent model-request failures and repeated billing; stop by native cancellation or disposal.','无限重试包含永久性模型请求失败并会重复计费；通过原生取消或卸载停止。')),h('label',null,h('input',{type:'checkbox',checked:ack,disabled,onChange:(e:any)=>setAck(e.target.checked)}),t('I accept unlimited retries and repeated billing.','我接受无限重试和重复计费。'))),
      h('small',null,t('Normal defaults to 5 additional attempts (up to 6 requests). Compaction-tool bounded retries are separate.','普通模式默认额外重试 5 次（最多 6 次请求）。压缩工具的有限重试是独立机制。')),
      h('label',null,t('Delay mode','延迟模式'),h('select',{'aria-label':t('Delay mode','延迟模式'),value:delay,disabled,onChange:(e:any)=>{setDelay(e.target.value);if(e.target.value==='fixed')update({maxDelayMs:value.initialDelayMs,jitterRatio:0});}},h('option',{value:'exponential'},t('Exponential ×2','指数 ×2')),h('option',{value:'fixed'},t('Fixed','固定')))),
      number('initialDelayMs','Initial delay (ms)','初始延迟（毫秒）'),
      delay!=='fixed'?number('maxDelayMs','Maximum delay (ms)','最大延迟（毫秒）'):null,
      delay!=='fixed'?number('jitterRatio','Jitter ratio (0–1)','抖动比例（0–1）'):h('small',null,t('Fixed maps initial = maximum and jitter = 0. Native provider Retry-After remains authoritative.','固定模式映射为初始=最大且抖动=0。原生提供方 Retry-After 仍具有权威。')),
      h('p',{role:conflict?'alert':'status'},conflict?t('Configuration changed. Discard this draft before saving.','配置已更新。请先放弃草稿，再保存。'):notice==='saved'?t('Saved; future native requests use this policy.','已保存；后续原生请求将使用此策略。'):dirty?t('Unsaved native policy draft.','原生策略草稿尚未保存。'):t('Accepted provider configuration; in-flight requests keep their captured policy.','已接受的提供方配置；进行中的请求保留已捕获策略。')),
      notice==='unavailable'?h('p',{role:'alert'},t('Native retry settings unavailable; no configuration was confirmed.','原生重试设置不可用；未确认配置已保存。')):null,
      h('div',{className:'extras-actions'},h('button',{type:'button',className:'extras-primary',disabled:disabled||!dirty||!valid||!numeric||conflict||value.mode==='always'&&!ack,onClick:()=>void save()},t('Save native policy','保存原生策略')),
      h('button',{type:'button',disabled:busy,onClick:()=>{setAccepted(target);setValue({...target.policy});setDelay(target.policy.initialDelayMs===target.policy.maxDelayMs&&target.policy.jitterRatio===0?'fixed':'exponential');setAck(false);setNotice('');}},t('Discard native draft','放弃原生草稿'))));
  }
  return function RetrySettings({rowId}:{rowId:string}) {
    const t=useSettingsText(React,locale);
    const source=React.useMemo(()=>supplied??createRetrySettingsSource(rowId),[rowId]);
    const [snapshot,setSnapshot]=React.useState(undefined as RetrySettingsSnapshot|undefined);
    const [notice,setNotice]=React.useState('');
    React.useEffect(()=>{let live=true;setSnapshot(undefined);source.load().then((v:RetrySettingsSnapshot)=>{if(live){setSnapshot(v);setNotice('');}},()=>{if(live)setNotice('unavailable');});return()=>{live=false;};},[source]);
    return h('section',{'aria-label':t('Native provider retry policy','原生提供方重试策略')},
      h('p',{role:'status'},t('Native Continue generating queues a new empty-content retry message; it does not replay an exact failed-request checkpoint. Optional checkpoint recovery is checked separately.','原生“继续生成”会排队一条内容为空的新 retry 消息，不会重放精确的失败请求检查点。可选检查点恢复将单独核实。')),
      !snapshot?h('p',{role:notice?'alert':'status'},notice?t('Native retry settings unavailable.','原生重试设置不可用。'):t('Loading native provider policy…','正在加载原生提供方策略…')):null,
      snapshot?.targets.length===0?h('p',{role:'status'},t('No supported native provider settings are available.','没有可用的受支持原生提供方设置。')):null,
      ...(snapshot?.targets??[]).map((target:RetrySettingsTarget)=>h(Provider,{key:target.id,target,writable:snapshot!.writable,source,onSaved:setSnapshot})));
  };
}
function refreshErrorText(label: string, message: string, t: SettingsText) {
  const invalid = /^Invalid error code at line (\d+)$/u.exec(message);
  if (invalid) return label + t(`: invalid error code at line ${invalid[1]}.`, `：第 ${invalid[1]} 行的错误码无效。`);
  const limit = /^At most 100 error codes \(line (\d+)\)$/u.exec(message);
  if (limit) return label + t(`: at most 100 distinct codes (line ${limit[1]}).`, `：最多 100 个不同错误码（第 ${limit[1]} 行）。`);
  return label + t(`: ${message}`, `：${message}`);
}

/** This ConfigForm group changes input only; provider policy has a separate owner and save. */
export function createRetryRefreshSettingsView(React:any, locale?:SettingsLocale) {
  const h=React.createElement;
  return function RetryRefreshSettings({form,rowId}:{form:ConfigForm;rowId:string}) {
    const t=useSettingsText(React,locale);
    const Group=React.useMemo(()=>createSettingsGroupView(React,rowId,locale),[rowId]);
    const snapshot=React.useSyncExternalStore(form.subscribe,form.getSnapshot,form.getSnapshot) as ConfigFormSnapshot;
    const accepted=snapshot.value as {providers?:readonly string[];errorCodes?:readonly string[]}|undefined;
    const providers=accepted?.providers;
    const routes=snapshot.status!=='ready' ? t('unavailable','不可用') : providers?.length
      ? providers.join(', ') : t('all routes in this process','本进程内的所有路由');
    const mapped=[...new Set(accepted?.errorCodes)];
    const common=[
      {value:'EMPTY_RESPONSE',label:t('EMPTY_RESPONSE — empty response','EMPTY_RESPONSE — 空响应')},
      {value:'INVALID_TOOL_ARGUMENTS',label:t('INVALID_TOOL_ARGUMENTS — invalid tool arguments','INVALID_TOOL_ARGUMENTS — 工具参数无效')},
      {value:'TIMEOUT',label:t('TIMEOUT — timeout','TIMEOUT — 超时')},
      {value:'SERVER',label:t('SERVER — server error','SERVER — 服务端错误')},
      {value:'TRANSPORT',label:t('TRANSPORT — entire transport category','TRANSPORT — 整个传输错误类别')},
    ];
    const assist = (kind: 'dsh' | 'upstream', label: string, options: readonly {value:string;label:string}[]) =>
      (text: string, edit: (text: string) => void, disabled: boolean) => {
        let codes: string[] = [];
        try { codes = parseRefreshCodes(text, kind); } catch { /* Save reports the exact invalid line. */ }
        const available=options.filter(option=>!codes.includes(option.value));
        const unmapped=kind==='upstream' ? codes.filter(code=>!mapped.includes(code)) : [];
        return h(React.Fragment,null,
          h('label',null,label,h('select',{'aria-label':label,value:'',disabled:disabled||available.length===0,
            onChange:(event:{target:{value:string}})=>{
              const code=event.target.value;
              if(available.some(option=>option.value===code)) edit(text ? text + (text.endsWith('\n') ? '' : '\n') + code : code);
            }},
          h('option',{value:''},t('Choose a code…','选择错误码…')),
          ...available.map(option=>h('option',{key:option.value,value:option.value},option.label)))),
          unmapped.length>0 && h('p',{role:'status'},t('No exact Response classification mapping; these codes will not take effect: ','响应分类中没有对应的精确映射，以下错误码不会生效：')+unmapped.join(', ')));
      };
    const dshLabel=t('DSH error codes to refresh','刷新的 DSH 错误码');
    const upstreamLabel=t('Mapped upstream codes to refresh (advanced)','刷新的已映射上游错误码（高级）');
    const fields: GroupField[] = [
      {field:'refreshMode',kind:'choice',label:t('Strategy','策略'),choices:[
        {value:'off',label:t('Off','关闭')},
        {value:'time',label:t('Append current time','追加当前时间')},
        {value:'compact',label:t('Compact older history','压缩较早的会话历史')},
      ],format:(value,section)=>effectiveRefreshMode(value,section.refreshTimeOnRetry),parse:value=>value,
        hint:t('Append current time updates on each matching retry; the time line may enter conversation history. Compact older history runs at most once per step, keeps the entire current turn and the recent history DSH normally retains, and may make an extra summary request and reduce prompt-cache reuse. If compaction is skipped or fails, it does not append the time. Reset clears only this strategy and its two error-code lists; without an inherited strategy, the earlier time preference still applies.','追加当前时间会在每次匹配的重试时更新时间；时间提示可能写入会话历史。压缩较早的会话历史每步最多尝试一次，保留本轮的全部内容和 DSH 通常保留的最近历史，可能额外发起摘要请求并减少提示缓存复用。若跳过压缩或压缩失败，不会追加时间。恢复继承值只清除当前策略及其两份错误码列表的覆盖项；若没有继承到策略，则仍采用原有的时间设置。')},
      {field:'refreshErrorCodes',kind:'multiline',label:dshLabel,errorText:(message,t)=>refreshErrorText(dshLabel,message,t),
        hint:t('One exact, case-sensitive code per line; no whitespace within a code. EMPTY_RESPONSE means empty response; do not enter the error description. Blank saves [] (no matches).','每行一个精确错误码，区分大小写，码内不得有空白。EMPTY_RESPONSE 表示空响应，请勿填写错误说明。留空保存 []（不匹配）。'),
        assist:assist('dsh',t('Add a common DSH code','添加常见 DSH 错误码'),common),
        format:value=>Array.isArray(value) ? value.join('\n') : 'EMPTY_RESPONSE',parse:value=>parseRefreshCodes(String(value),'dsh')},
      {field:'refreshUpstreamCodes',kind:'multiline',label:upstreamLabel,errorText:(message,t)=>refreshErrorText(upstreamLabel,message,t),
        hint:t('One exact, case-sensitive mapping per line. To match only stream_timeout, use that existing mapping here instead of TRANSPORT. Manage mappings under Response classification. Blank saves [] (no matches).','每行一个精确映射，区分大小写。若只想匹配 stream_timeout，请在此使用该已有映射而非 TRANSPORT。请在“响应分类”中管理映射。留空保存 []（不匹配）。'),
        assist:assist('upstream',t('Add an existing upstream mapping','添加已有上游映射'),mapped.map(value=>({value,label:value}))),
        format:value=>Array.isArray(value) ? value.join('\n') : '',parse:value=>parseRefreshCodes(String(value),'upstream')},
    ];
    return h(Group,{form,name:'retry-refresh',label:t('Retry context strategy','重试上下文策略'),fields,
      hint:t('Already-approved native retries only: changing context does not add retries or grant retry eligibility. When either list matches, the strategy runs after native backoff and before the next request. Only bounded normal retries in ordinary conversations are in scope. Configured Retry routes: ','仅影响原生已批准的重试：修改上下文不会增加重试次数或赋予重试资格。任一名单命中后，在原生退避结束、下一次请求前执行策略。仅适用于普通会话的有限 normal 重试。当前配置的 Retry 路由：')+routes});
  };
}

/** Generated combined/split composition contract. */
export function createRetrySettingsAdapter(React:any) {
  return {
    createView(ctx:any,locale:SettingsLocale|undefined=ctx.get('locale')){return createRetrySettingsView(React,undefined,locale);},
    createRefreshView(ctx:any,locale:SettingsLocale|undefined=ctx.get('locale')){return createRetryRefreshSettingsView(React,locale);},
  };
}
