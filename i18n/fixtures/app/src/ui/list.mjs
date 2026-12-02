// 夹具：消息列表。加载失败文案被硬编码，分页信息走模板拼接。
import { t } from '../i18n/index.mjs';

export function buildMessageList({ page = 1, pages = 1 } = {}) {
  return {
    emptyText: t('empty_list'),
    retryLabel: t('retry'),
    loadingText: t('loading'),
    // 硬编码：表中 load_failed 已存在，这里绕过了翻译表
    failedText: '加载失败，请重试',
    // 动态模板（含斜杠与两个插值）
    pagerText: `第 ${page} / ${pages} 页`,
  };
}
