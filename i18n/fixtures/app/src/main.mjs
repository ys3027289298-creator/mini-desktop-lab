// 夹具：应用入口，组合各界面片段。
import { buildToolbar } from './ui/toolbar.mjs';
import { buildDeleteDialog } from './ui/dialog.mjs';
import { buildMessageList } from './ui/list.mjs';

export function bootstrap({ version = '1.0.0' } = {}) {
  // 硬编码欢迎语：表中 welcome 已存在
  const welcomeText = '欢迎使用迷你桌面';
  // 动态拼接：版本号来自构建元数据
  const versionLine = '版本 v' + version;
  return {
    welcomeText,
    versionLine,
    toolbar: buildToolbar(),
    dialog: buildDeleteDialog(),
    list: buildMessageList(),
  };
}
