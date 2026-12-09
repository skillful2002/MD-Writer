/**
 * 编辑器内链接点击。
 *
 * 此前 `Link` 配置为 `openOnClick: false` 且没有任何 click 处理，导致正文里的链接
 * 在编辑器内点击毫无反应，只能手动复制地址。这里把「什么情况下打开、打开哪个地址」
 * 收拢成两个可独立测试的判定函数，DOM 事件接线放在编辑器里。
 *
 * 交互取舍：
 * - 一律要求 ⌘/Ctrl + 单击才打开。
 * - 本应用的「阅读模式」只是放宽留白并淡化其它行，编辑器仍可编辑，没有只读预览态；
 *   若在阅读模式下让普通单击打开，就会抢走「点一下放光标」这个高频操作。
 *   因此不按模式分流，始终保留普通单击用于定位光标。
 */
import { openUrl } from '../../../services/tauri/opener';

/** 只有能交给系统浏览器的协议才外开；`#锚点`、相对路径、javascript: 一律不处理。 */
export function isExternalHref(href: string): boolean {
  const trimmed = href.trim();
  if (!trimmed || trimmed.startsWith('#')) return false;
  return /^(https?:|mailto:)/i.test(trimmed);
}

export interface LinkClickIntent {
  href: string;
  /** macOS ⌘ 键 */
  metaKey: boolean;
  /** Windows/Linux Ctrl 键 */
  ctrlKey: boolean;
}

/** 本次点击是否应该交给系统浏览器打开。 */
export function shouldOpenLink(intent: LinkClickIntent): boolean {
  if (!isExternalHref(intent.href)) return false;
  return intent.metaKey || intent.ctrlKey;
}

/** 从事件目标向上找到最近的 `<a href>`，找不到返回 null。 */
export function findLinkHref(target: EventTarget | null): string | null {
  if (!(target instanceof Element)) return null;
  const anchor = target.closest('a[href]');
  const href = anchor?.getAttribute('href');
  return href ? href : null;
}

/**
 * 处理编辑器内的一次点击。
 *
 * @returns 是否已接管（true 表示不该再让 ProseMirror 处理该点击）
 */
export function handleEditorLinkClick(event: MouseEvent): boolean {
  const href = findLinkHref(event.target);
  if (!href) return false;
  if (!shouldOpenLink({ href, metaKey: event.metaKey, ctrlKey: event.ctrlKey })) {
    return false;
  }
  void openUrl(href).catch((error: unknown) => {
    // 非 Tauri 环境（如纯浏览器里跑 dev server）没有 IPC，静默降级即可。
    console.warn('[Editor] 打开链接失败:', href, error);
  });
  return true;
}
