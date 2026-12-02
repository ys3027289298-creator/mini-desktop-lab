// 夹具：删除确认对话框。表里已有对应词条，但这里仍写死了两句中文。
import { t } from '../i18n/index.mjs';

export function buildDeleteDialog({ name = '', seconds = 0 } = {}) {
  return {
    title: t('delete_confirm'),
    okLabel: t('ok'),
    cancelLabel: t('cancel'),
    tableWarning: t('delete_warning'),
    // 硬编码完整句：与表中 delete_warning 同文，属于「表里有、代码里又抄了一遍」
    hardWarning: '删除后不可恢复',
    hardConfirm: '确定要删除这篇文档吗？',
    // 动态模板：文案骨架 + 运行时变量，扫描器只能看到静态片段
    namedTitle: `删除「${name}」？`,
    // 动态拼接链
    countdown: '剩余 ' + seconds + ' 秒',
  };
}
