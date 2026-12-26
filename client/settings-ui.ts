/** Native optional locale port, shared by settings only; no provider/feature metadata. */
export interface SettingsLocale {
  getLocale(): { readonly active: string; readonly revision?: number };
  subscribe(listener: () => void): () => void;
  resolveText(text: string | { readonly en: string; readonly zh: string }): string;
}
export type SettingsText = (en: string, zh: string) => string;
const fallbackSubscribe = () => () => {};
const fallbackSnapshot = () => 'zh';
const localeCallbacks = new WeakMap<SettingsLocale, { subscribe: SettingsLocale['subscribe']; read: () => string | number }>();

/** Keep the settings view stable while the independent native locale fiber arrives or unloads. */
export function observeSettingsLocale(ctx: { inject(names: string[], apply: (scope: { locale: SettingsLocale }) => () => void): unknown }): SettingsLocale {
  let current: SettingsLocale | undefined;
  let revision = 0;
  const listeners = new Set<() => void>();
  const publish = () => { revision++; for (const listener of [...listeners]) listener(); };
  ctx.inject(['locale'], ({ locale }) => {
    current = locale;
    const off = locale.subscribe(publish);
    publish();
    return () => { off(); current = undefined; publish(); };
  });
  return {
    getLocale: () => ({ active: current?.getLocale().active ?? 'zh', revision }),
    subscribe(listener) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    resolveText(text) { return current ? current.resolveText(text) : typeof text === 'string' ? text : text.zh; },
  };
}

/** Bind public service methods without losing their receiver; keep hook callbacks stable. */
export function useSettingsText(React: any, locale?: SettingsLocale): SettingsText {
  let callbacks = locale && localeCallbacks.get(locale);
  if (locale && !callbacks) {
    callbacks = { subscribe: listener => locale.subscribe(listener), read: () => {
      const { active, revision } = locale.getLocale();
      return revision ?? active;
    } };
    localeCallbacks.set(locale, callbacks);
  }
  React.useSyncExternalStore(callbacks?.subscribe ?? fallbackSubscribe, callbacks?.read ?? fallbackSnapshot, callbacks?.read ?? fallbackSnapshot);
  return (en, zh) => locale ? locale.resolveText({ en, zh }) : zh;
}

/** Owned validation/transport messages only. Technical data and unknown diagnostics stay intact. */
export function translateSettingsError(error: string, t: SettingsText): string {
  const translations: Record<string, string> = {
    'Enter a number; use Reset to inherit.': '请输入数字；使用“恢复继承值”可移除覆盖。',
    'Number is outside the allowed range.': '数字超出允许范围。',
    'Duration must fit whole milliseconds.': '时长必须可表示为安全范围内的整数毫秒。',
    'Guidance is limited to 8000 characters.': '引导文字最多为 8000 个字符。',
    'Use at most 100 identifiers of 200 characters; providers cannot contain whitespace and error codes cannot contain quotes, colons or control characters.': '最多填写 100 个标识符，每个不超过 200 个字符；提供方不能包含空白，错误码不能包含引号、冒号或控制字符。',
    'Use provider/model = seconds, one per line.': '请按 provider/model = 秒数 的格式填写，每行一项。',
    'Model timeouts must be positive and keys unique.': '模型超时必须为正数，且模型标识不能重复。',
    'Enter a non-negative whole number.': '请输入非负整数。',
    'Notify ratio must be at least 0 and less than 1.': '压力提示比例必须大于等于 0 且小于 1。',
    'Pressure step must be a whole percentage from 1 to 50.': '压力步长必须为 1 到 50 的整数百分比。',
    'Configuration changed. Discard this draft before editing again.': '配置已更新，请先放弃草稿并重新读取，再继续编辑。',
    'Invalid value.': '输入值无效。',
    'Invalid policy.': '策略无效。',
    'Choose a supported continuation strategy.': '请选择受支持的续跑策略。',
    'Verified native host required.': '需要通过验证的原生宿主。',
    'Root agent identity service required.': '需要根代理身份识别服务。',
    'tool dependencies are unavailable': '工具所需依赖不可用',
    'Feature activation failed; inspect the host log.': '功能激活失败，请检查宿主日志。',
    'Feature lifecycle transition in progress.': '正在切换功能生命周期状态。',
    'Waiting for safe migration and ownership discovery.': '正在等待安全迁移和所有权检测。',
    'Feature activation failed': '功能激活失败',
    'Reload this page after the legacy chime has been disabled.': '停用旧版提示音插件后，请刷新此页面。',
    'Save refused. Discard the draft to load the accepted configuration.': '保存未被接受，请放弃草稿以读取已接受的配置。',
    'Could not save. Check the connection and retry.': '无法保存，请检查连接后重试。',
    'Save refused; reload the accepted configuration.': '保存未被接受，请重新读取已接受的配置。',
  };
  const servicePrefix = 'Waiting for services: ';
  if (error.startsWith(servicePrefix)) return t(servicePrefix, '等待服务：') + error.slice(servicePrefix.length);
  return Object.hasOwn(translations, error) ? t(error, translations[error]) : error;
}

/** Local style element lifetime follows the editor. Never style the shell or preserved chime editor. */
export const SETTINGS_CSS = `
[data-extras-settings] {
  --extras-label:var(--dsw-alias-label-primary,CanvasText);
  --extras-muted:var(--dsw-alias-label-secondary,GrayText);
  --extras-line:var(--dsw-alias-border-l2,ButtonBorder);
  --extras-control:var(--dsw-alias-bg-layer-3,Canvas);
  --extras-accent:var(--dsw-alias-state-business-primary,Highlight);
  container:extras-settings / inline-size; display:flex; flex-wrap:wrap; align-items:center; gap:10px 16px;
  min-width:0; color:var(--extras-label); font-size:13px; line-height:1.55;
}
[data-extras-settings] > h2 { margin:0; flex:auto; font-size:18px; font-weight:600; }
[data-extras-settings] > :is(p, .extras-module-list, details) { margin:0; box-sizing:border-box; min-width:0; flex:1 0 100%; overflow-wrap:anywhere; }
[data-extras-settings] .extras-layer-note { color:var(--extras-muted); font-size:12px; }
[data-extras-settings] > [data-extras-pending-upgrade] { padding:8px 12px; border-inline-start:3px solid var(--dsw-alias-state-warn-primary); background:var(--dsw-alias-bg-layer-2); }
[data-extras-settings] > details { padding:10px 14px; border:1px solid var(--extras-line); border-radius:var(--dsw-radius-lg,12px); }
[data-extras-settings] > details > summary { cursor:pointer; font-weight:500; }
[data-extras-settings] > details > pre { max-width:100%; overflow:auto; font-size:12px; }

/* A lone card next to a full-width editor fills its row without changing tab order. */
[data-extras-settings] .extras-module-list { display:flex; flex-wrap:wrap; gap:12px; }
[data-extras-settings] .extras-module {
  display:grid; grid-template-columns:minmax(0,1fr) auto; align-content:start; gap:6px 12px;
  box-sizing:border-box; min-width:0; flex:1 0 100%; padding:12px 16px;
  border:1px solid var(--extras-line); border-radius:var(--dsw-radius-lg,12px); background:var(--dsw-alias-bg-layer-2);
}
@container extras-settings (min-width:600px) {
  [data-extras-settings] .extras-module[data-expanded="false"] { flex-basis:calc(50% - 6px); }
}
[data-extras-settings] .extras-module > :not(h3, .extras-enable-control) { grid-column:1/-1; }
[data-extras-settings] .extras-module[data-module="chime"] > h3:not(:has(+ .extras-enable-control)) { grid-column:1/-1; }
[data-extras-settings] .extras-edit-note { margin-inline-start:auto; font-size:12px; font-weight:400; color:var(--extras-muted); }
[data-extras-settings] .extras-module > h3 { margin:0; min-width:0; font-size:15px; font-weight:600; }
[data-extras-settings] .extras-module-state { display:flex; flex-wrap:wrap; gap:2px 14px; font-size:12px; color:var(--extras-muted); }
[data-extras-settings] .extras-module-state [data-runtime] { display:flex; align-items:baseline; gap:6px; }
[data-extras-settings] .extras-module-state [data-runtime]::before { content:""; flex:none; width:7px; height:7px; border-radius:50%; background:currentColor; }
[data-extras-settings] .extras-module-state [data-runtime="active"]::before { background:var(--dsw-alias-state-success-primary); }
[data-extras-settings] .extras-module-state [data-runtime="attention"] { color:var(--extras-label); }
[data-extras-settings] .extras-module-state [data-runtime="attention"]::before { background:var(--dsw-alias-state-warn-primary); }
[data-extras-settings] .extras-module > p, [data-extras-settings] .extras-module-state p, [data-extras-settings] .extras-module:not([data-module="chime"]) p { margin:0; overflow-wrap:anywhere; }
[data-extras-settings] .extras-enable-control { display:contents; }
[data-extras-settings] .extras-enable-control > label { grid-column:2; grid-row:1; align-self:center; justify-content:center; min-width:36px; min-height:36px; cursor:pointer; }
[data-extras-settings] .extras-enable-control > [role="alert"] { grid-column:1/-1; }
@media (forced-colors:none) {
  [data-extras-settings] .extras-module .extras-enable-control > label > input[type="checkbox"] {
    appearance:none; width:34px; height:20px; padding:3px; box-sizing:border-box; margin:0; border:0; border-radius:999px;
    cursor:pointer; background:var(--extras-muted);
  }
  [data-extras-settings] .extras-enable-control input::before { content:""; display:block; width:14px; height:14px; border-radius:50%; background:var(--extras-control); }
  [data-extras-settings] .extras-module .extras-enable-control input[type="checkbox"]:checked { background:var(--extras-accent); }
  [data-extras-settings] .extras-enable-control input:checked::before { margin-inline-start:auto; }
}

/* Keep the two disclosure levels distinct from bordered edit actions. */
[data-extras-settings] [data-collapse-body][hidden], [data-extras-settings] [data-collapse-summary="clean"] { display:none; }
[data-extras-settings] [data-collapse-body]:not([hidden]) { display:grid; gap:12px; min-width:0; }
[data-extras-settings] .extras-module > [data-collapse-body]:not([hidden]) { gap:0; margin-top:6px; }
[data-extras-settings] .extras-collapse-group { display:grid; gap:8px; min-width:0; border-top:1px solid var(--extras-line); padding-block:4px; }
[data-extras-settings] .extras-collapse-group > h4 { margin:0; font-size:14px; font-weight:600; }
[data-extras-settings] .extras-collapse-group > [data-collapse-body]:not([hidden]) { padding:0 0 12px 20px; }
[data-extras-settings] :is(.extras-module > h3, .extras-collapse-group > h4) > button[aria-expanded] {
  display:flex; gap:10px; align-items:center; box-sizing:border-box; width:100%; min-height:36px; padding:4px 2px;
  font:inherit; text-align:start; color:var(--extras-label); background:transparent; border:0; cursor:pointer; white-space:normal; overflow-wrap:anywhere;
}
[data-extras-settings] :is(.extras-module > h3, .extras-collapse-group > h4) > button[aria-expanded]::before {
  content:""; flex:none; height:6px; width:6px; border:solid var(--extras-muted); border-width:0 1.5px 1.5px 0; transform:rotate(-45deg);
}
[data-extras-settings] :is(.extras-module > h3, .extras-collapse-group > h4) > button[aria-expanded="true"]::before { transform:translateY(-2px) rotate(45deg); border-color:var(--extras-accent); }
[data-extras-settings] :is(.extras-module > h3, .extras-collapse-group > h4) > button[aria-expanded]:hover { color:var(--extras-accent); }
[data-extras-settings] [data-collapse-summary] { color:var(--extras-label); font-size:12px; font-weight:600; overflow-wrap:anywhere; padding-inline-start:8px; border-inline-start:3px solid var(--dsw-alias-state-warn-primary); }
[data-extras-settings] [data-collapse-summary="error"] { border-inline-start-color:var(--dsw-alias-state-error-primary); }

/* Only the outer editor repeats the disclosure title. Keep nested rule and provider legends. */
[data-extras-settings] .extras-module:not([data-module="chime"]) fieldset { display:grid; align-content:start; gap:12px; min-width:0; margin:0; padding:12px; border:1px solid var(--extras-line); border-radius:var(--dsw-radius-md,8px); }
[data-extras-settings] .extras-module:not([data-module="chime"]) legend { max-width:100%; overflow-wrap:anywhere; padding:0 6px; font-size:13px; font-weight:600; }
[data-extras-settings] .extras-collapse-group > [data-collapse-body] > fieldset.extras-group { padding:0; border:0; }
[data-extras-settings] .extras-sr-only, [data-extras-settings] .extras-collapse-group > [data-collapse-body] > fieldset.extras-group > legend { position:absolute; width:1px; height:1px; margin:-1px; padding:0; overflow:hidden; clip-path:inset(50%); white-space:nowrap; }
[data-extras-settings] .extras-field, [data-extras-settings] [data-shared-compaction], [data-extras-settings] [data-goal-driver], [data-extras-settings] [data-collapse-group="native-retry"] section { display:grid; align-content:start; gap:8px; min-width:0; }
[data-extras-settings] .extras-rule { background:var(--extras-control); }
[data-extras-settings] .extras-scope-badge { display:inline-flex; justify-self:start; padding:2px 8px; border:1px solid var(--extras-line); border-radius:12px; background:var(--extras-control); color:var(--extras-muted); font-size:12px; font-weight:600; }
[data-extras-settings] [data-policy-source="inherited"] .extras-scope-badge { color:var(--extras-accent); border-color:currentColor; }
[data-extras-settings] .extras-module > p[role="status"], [data-extras-settings] :where(.extras-module:not([data-module="chime"])) :is(small, .extras-note, p[role="status"], div[role="status"]) { color:var(--extras-muted); font-size:12px; overflow-wrap:anywhere; }
[data-extras-settings] .extras-module:not([data-module="chime"]) [role="alert"] { color:var(--dsw-alias-state-error-primary); }
[data-extras-settings] .extras-module:not([data-module="chime"]) label { display:grid; gap:6px; min-width:0; font-weight:500; overflow-wrap:anywhere; }
[data-extras-settings] .extras-module:not([data-module="chime"]) label:has(input[type="checkbox"]) { display:flex; align-items:center; gap:9px; font-weight:400; }
[data-extras-settings] .extras-module:not([data-module="chime"]) input[type="checkbox"] { width:16px; height:16px; flex-shrink:0; accent-color:var(--extras-accent); }
[data-extras-settings] .extras-module:not([data-module="chime"]) :is(input:not([type="checkbox"]), textarea, select) {
  box-sizing:border-box; width:100%; min-width:0; max-width:100%; padding:8px 10px; font:inherit; color:var(--extras-label);
  border:1px solid var(--extras-line); border-radius:var(--dsw-radius-md,8px); background:var(--extras-control);
}
[data-extras-settings] .extras-module:not([data-module="chime"]) textarea { resize:vertical; min-height:96px; }
[data-extras-settings] .extras-actions { display:flex; flex-wrap:wrap; gap:8px; }
[data-extras-settings] :is(.extras-collapse-actions, .extras-module:not([data-module="chime"])) button:not([aria-expanded]) {
  justify-self:start; box-sizing:border-box; max-width:100%; padding:6px 11px; font:inherit; white-space:normal; overflow-wrap:anywhere;
  border:1px solid var(--extras-line); border-radius:var(--dsw-radius-md,8px); background:var(--extras-control); color:var(--extras-label); cursor:pointer;
}
[data-extras-settings] .extras-module:not([data-module="chime"]) button.extras-primary:not(:disabled) { background:var(--dsw-alias-button-primary-fill); color:var(--dsw-alias-label-primary-foreground); border-color:transparent; }
[data-extras-settings] :is(.extras-collapse-actions, .extras-module:not([data-module="chime"])) button:not(:disabled, [aria-expanded]):hover { border-color:var(--extras-accent); }
[data-extras-settings] :is(input, textarea, select, button, summary):focus-visible { outline:2px solid var(--extras-accent); outline-offset:2px; }
[data-extras-settings] .extras-module:not([data-module="chime"]) :disabled { opacity:.55; cursor:not-allowed; }

/* Pair only related fields sharing a save boundary, never unrelated policy actions. */
@container extras-settings (min-width:640px) {
  [data-extras-settings] :is([data-group="retry-policy"], [data-group="retry-refresh"], [data-group="compact-timeouts"], [data-collapse-group="workspace-models"] .extras-group, .extras-provider) { grid-template-columns:repeat(2,minmax(0,1fr)); }
  [data-extras-settings] :is([data-group], .extras-provider, [data-collapse-group="workspace-models"] .extras-group) > * { grid-column:1/-1; }
  [data-extras-settings] [data-group] > :is([data-field="errorCodes"], [data-field="providers"], [data-field="refreshErrorCodes"], [data-field="refreshUpstreamCodes"], [data-field="retryAttempts"], [data-field="retryDelayMs"]),
  [data-extras-settings] [data-collapse-group="workspace-models"] .extras-group > fieldset, [data-extras-settings] .extras-provider > label { grid-column:auto; }
}
@container extras-settings (max-width:480px) {
  [data-extras-settings] .extras-module { padding:10px 12px; }
  [data-extras-settings] .extras-collapse-group > [data-collapse-body]:not([hidden]) { padding-inline-start:0; }
}
`;
