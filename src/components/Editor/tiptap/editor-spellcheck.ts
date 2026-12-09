/**
 * 拼写检查接线。
 *
 * 设置项 `settings.spellCheck` 早已存在（默认开启），但此前从未下发到编辑器的 DOM 上，
 * 导致开关形同虚设。这里把「设置值 → `spellcheck` 属性」的映射集中到一处，
 * 编辑器初始化与设置变更时都走同一条路径，避免两处判断不一致。
 */

/** 把布尔设置转成 DOM `spellcheck` 属性值（HTML 属性只接受字符串）。 */
export function resolveSpellcheckAttribute(enabled: boolean): 'true' | 'false' {
  return enabled ? 'true' : 'false';
}

/**
 * 把拼写检查设置写到目标元素上。
 *
 * 用于：编辑器根元素（ProseMirror `view.dom`）、源码模式 textarea。
 * 传入空值（编辑器尚未创建 / 已销毁）时静默返回，与 TipTap 生命周期解耦。
 */
export function applySpellcheck(target: HTMLElement | null | undefined, enabled: boolean): void {
  if (!target) return;
  target.setAttribute('spellcheck', resolveSpellcheckAttribute(enabled));
}
