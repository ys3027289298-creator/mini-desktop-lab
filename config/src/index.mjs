// config 子系统统一出口：启动配置解析链、打包门禁、版本协商、历史回滚。
export * from './config.mjs';
export * from './negotiation.mjs';
export * from './history.mjs';

// 常见命名别名，方便启动壳与打包脚本按直觉引用。
export { resolveConfig as resolveStartupConfig } from './config.mjs';
export { loadStartupConfig as loadConfig } from './config.mjs';
export { validateBakedConfig as validatePackageConfig } from './config.mjs';
export { planRetention as retainVersions } from './negotiation.mjs';
export { createConfigHistory as createHistory } from './history.mjs';
