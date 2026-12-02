// 夹具应用的取词入口：真实产品里这一层会接响应式 store；
// 扫描器只关心调用形态 t('key')，不执行本文件。
import { bundles } from './table.mjs';

export function t(key, vars = {}, locale = 'zh-CN') {
  const raw = bundles[locale]?.[key] ?? bundles['zh-CN'][key] ?? key;
  return raw.replace(/\{(\w+)\}/g, (_, name) => (vars[name] ?? `{${name}}`));
}
