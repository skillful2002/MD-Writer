import { writeHtml as tauriWriteHtml, writeText as tauriWriteText } from '@tauri-apps/plugin-clipboard-manager';

export async function writeHtml(html: string, altText?: string) {
  return tauriWriteHtml(html, altText);
}

/** 写入纯文本到剪贴板。
 *  优先使用 Tauri 插件（桌面端权限模型下最可靠），
 *  非 Tauri 环境（浏览器调试）回退到 Web Clipboard API。 */
export async function writeText(text: string): Promise<void> {
  try {
    await tauriWriteText(text);
  } catch (error) {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return;
    }
    throw error;
  }
}
