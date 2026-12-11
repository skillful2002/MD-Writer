/**
 * 统一判定「当前行是否整行被选中」。
 *
 * 规则：选区覆盖到该行内容区的末端（或越过换行符）才算整行；只选中中间文字、
 * 或只选到行首缩进之前，都按局部选区处理。三个视图（正文/标题、代码块、源码）
 * 共用这一口径，决定是否把选区背景铺满编辑区宽度。
 */
export function isWholeLineSelected(options: {
  selectionStart: number;
  selectionEnd: number;
  lineStart: number;
  lineEnd: number;
}): boolean {
  const { selectionStart, selectionEnd, lineStart, lineEnd } = options;
  if (selectionEnd <= selectionStart) return false;
  // 从下一行开始选（本行未被覆盖），或选区未延伸到本行文字末尾
  if (selectionStart >= lineEnd || selectionEnd < lineEnd) return false;
  // 从本行中间开始、结束在本行之前都不算；起点落在本行即可（可含行首缩进）。
  return selectionStart >= lineStart && selectionStart < lineEnd;
}
