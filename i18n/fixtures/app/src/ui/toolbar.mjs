// 夹具：工具栏。部分按钮走翻译表，部分文案直接写死，还有运行时拼接。
import { t } from '../i18n/index.mjs';

export function buildToolbar({ count = 0, selectedCount = 0 } = {}) {
  const buttons = [
    { id: 'save', label: t('save') },
    { id: 'delete', label: t('delete') },
    { id: 'settings', label: t('settings') },
    { id: 'search', label: t('search') },
    { id: 'language', label: t('language') },
  ];
  // 动态拼接（模板插值）：最终字符串在运行时才拼出来，静态扫描看不到成品
  const messageCount = `共 ${count} 条消息`;
  // 动态拼接（字符串 + 变量 + 字符串）
  const selected = '已选 ' + selectedCount + ' 项';
  // 硬编码：没有经过 t()，切英文时这两句仍是中文
  const wipTip = '工具栏还在开发中';
  const defaultDocName = '新文档';
  return { buttons, messageCount, selected, wipTip, defaultDocName };
}
