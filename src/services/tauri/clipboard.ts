import {
  readText as tauriReadText,
  writeHtml as tauriWriteHtml,
  writeText as tauriWriteText,
} from '@tauri-apps/plugin-clipboard-manager';

export async function writeHtml(html: string, altText?: string) {
  return tauriWriteHtml(html, altText);
}

/** 读取剪贴板中的纯文本。
 *  菜单项 / 命令面板没法拿到原生 paste 事件里的 clipboardData，
 *  只能异步读取；非 Tauri 环境回退到 Web Clipboard API（需要焦点与权限）。 */
export async function readText(): Promise<string> {
  try {
    return (await tauriReadText()) ?? '';
  } catch (error) {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.readText) {
      try {
        return (await navigator.clipboard.readText()) ?? '';
      } catch (fallbackError) {
        console.warn('读取剪贴板失败', fallbackError);
        return '';
      }
    }
    // 既非 Tauri 环境也没有 Web Clipboard（如单元测试的 node 环境）：
    // 视为空剪贴板，由调用方按「没有可粘贴内容」处理。
    console.warn('读取剪贴板失败', error);
    return '';
  }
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
