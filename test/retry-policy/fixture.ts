import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { loadHost, loaderFixture, response } from '../integration/loader-harness.ts';
import * as retry from '../../src/modules/retry/index.ts';
import type { FeaturePlugin } from '../../src/types.ts';

export const piProvider = '@deepseek-ai/dsh-llm-pi-ai/provider';

export async function fixture(t: any, {pi = false, account = false, foreignPi = false, foreignPiRow = false, piRows = [] as {id: string; config: Record<string, unknown>}[]} = {}, packed?: { name: string; entry: FeaturePlugin }) {
  const deepseek = await loadHost('dsh-llm-deepseek-api-key');
  const nativePi = await loadHost('dsh-llm-pi-ai');
  const nativePiRow = await loadHost('dsh-llm-pi-ai/provider');
  const deepseekAccount = await loadHost('dsh-llm-deepseek-account');
  const name = packed?.name ?? 'dsh-extras-retry';
  const config = {modules:{retry:{enabled:false}, ...(name === 'dsh-extras' ? {
    'compact-context':{enabled:false},chime:{enabled:false},goalWait:{enabled:false},
  } : {})},migration:{auto:false}};
  const f = await loaderFixture(t, {name,moduleIds:['retry'],modulePlugins:{retry}}, config, undefined,
    [{id:'custom-deepseek',name:'@deepseek-ai/dsh-llm-deepseek-api-key',config:{baseURL:'https://example.invalid',opaqueFuture:{keep:true},retryPolicy:{mode:'normal',retryableCodes:['SERVER']}}},
      ...(pi || foreignPi ? [{id:'native-pi',name:'@deepseek-ai/dsh-llm-pi-ai',config:{providers:{openai:{apiKeyEnv:'TEST_ONLY_KEY',headers:{Authorization:'disposable-test-secret'},opaqueFuture:{keep:true}},anthropic:{retryPolicy:{mode:'normal',maxRetries:0}}}}}] : []),
      ...(!pi && !foreignPi && piRows.length ? [{id:'native-pi',name:'@deepseek-ai/dsh-llm-pi-ai',config:{}}] : []),
      ...piRows.map(row => ({...row,name:piProvider})),
      ...(account ? [{id:'native-account',name:'@deepseek-ai/dsh-llm-deepseek-account',config:{retryPolicy:{mode:'normal',maxRetries:2}}}] : []),
    ], packed?.entry,
    {'@deepseek-ai/dsh-llm-deepseek-api-key':deepseek,
      '@deepseek-ai/dsh-llm-pi-ai':foreignPi ? {name:'foreign-pi',Config:nativePi.Config,apply(){}} : nativePi,
      '@deepseek-ai/dsh-llm-deepseek-account':deepseekAccount,
      [piProvider]:foreignPiRow ? {...nativePiRow} : nativePiRow,
    });
  await f.ready(); await f.update(config);
  // The native DeepSeek provider rows now wait on the real deployment/credential
  // authority. No API key, account token or provider network call is needed.
  await f.ctx.plugin((await loadHost('dsh-deepseek-auth')).default).await();
  await f.ctx.plugin((await loadHost('dsh-llm')).default).await();
  await f.loader.await();
  await f.ctx.plugin((await loadHost('dsh-settings')).default).await();
  await f.loader.await();
  async function request(method='GET', body?: unknown, headers: Record<string,string> = {host:f.host,cookie:f.ownerCookie,'content-type':'application/json'}) {
    const route = f.routes.get('/extras/'+name+'/retry-policy'); assert.ok(route, 'retry route registered');
    const req = Readable.from(body === undefined ? [] : [typeof body === 'string' ? body : JSON.stringify(body)]);
    Object.assign(req,{method,headers}); const res=response(); await route.handler(req,res); return {...res,json:res.body ? JSON.parse(res.body) : undefined};
  }
  return {...f,request};
}
