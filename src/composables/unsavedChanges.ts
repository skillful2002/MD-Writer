import { message } from '../services/tauri/dialog';

/**
 * 「未保存的更改」三按钮确认框（保存 / 不保存 / 取消）。
 *
 * 单独成模块的原因：关闭窗口（useAppWindowSession）与关闭标签 / 关闭文件夹
 * （useDocumentSession）都要用同一套文案与返回值映射，抽出来也便于单测。
 */
export async function confirmUnsavedChanges(
  files: string[] = [],
): Promise<'save' | 'discard' | 'cancel'> {
  const SAVE_LABEL = '保存';
  const DISCARD_LABEL = '不保存';
  const CANCEL_LABEL = '取消';

  // 注意：tauri-plugin-dialog 对自定义按钮返回的是「被点按钮的标签文本」
  // （desktop.rs 将 rfd 结果映射为 Custom(label)），因此按标签比较；
  // 同时保留 'yes'/'no' 等 key 形式作为防御。
  const fileList =
    files.length === 0
      ? ''
      : `以下文件有未保存的更改：\n${files.slice(0, 3).join('、')}${
          files.length > 3 ? ` 等 ${files.length} 个文件` : ''
        }\n\n`;

  const result = await message(
    `${fileList}是否保存后再继续？\n\n选择"保存"保存文件，选择"不保存"放弃更改，选择"取消"返回编辑。`,
    {
      title: '未保存的更改',
      kind: 'warning',
      buttons: { yes: SAVE_LABEL, no: DISCARD_LABEL, cancel: CANCEL_LABEL },
    },
  );

  if (result === SAVE_LABEL || result === 'yes' || result === 'Yes') {
    return 'save';
  }
  if (result === DISCARD_LABEL || result === 'no' || result === 'No') {
    return 'discard';
  }
  return 'cancel';
}
