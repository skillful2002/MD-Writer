import type { Node as PMNode } from '@tiptap/pm/model';
import { serializeFragment } from './markdown/serializer';

/** 块级父节点（结构最小声明，便于与窄接口类型互用）。 */
type BlockParent = { type: { name: string; spec?: { code?: boolean } } };

/** 选区起止点所在的文档（结构最小声明）。 */
type ResolvableDoc = {
  resolve: (pos: number) => { parent: BlockParent };
};

/** 选区（或光标所在处）是否位于代码块内。
 *  与复制接管同口径：起点或终点落在 codeBlock 内即算（含从代码块内跨出的选区）。 */
export function isRangeInCodeBlock(doc: ResolvableDoc, from: number, to: number): boolean {
  try {
    const startParent = doc.resolve(from).parent;
    const endParent = doc.resolve(to).parent;
    const isCode = (p: BlockParent) => p.type.name === 'codeBlock' || p.type.spec?.code === true;
    return isCode(startParent) || isCode(endParent);
  } catch {
    return false;
  }
}

/** 取选区的 Markdown 文本用于复制：保留 **、# 等正常 Markdown 标记，
 *  但去掉序列化器为了「原样表示字符」而加的反斜杠转义符。
 *  例如 `a \= 1` → `a = 1`、`\[x\]` → `[x]`、`\\` → `\`。
 *  注意：代码块选区仍取原始代码，不能做反转义（否则代码里的 `\n` 会被破坏）。 */
export function getSelectionPlainText(doc: PMNode, from: number, to: number): string {
  if (isRangeInCodeBlock(doc, from, to)) {
    return doc.textBetween(from, to, '\n');
  }
  return serializeFragment(doc.slice(from, to).content).replace(/\\([\\`[\]()*~^=!?|])/g, '$1');
}

/** 取选区的 AI 解析 / @ 引用用文本：
 *  - 代码块内选区 → 原始代码文本（不套 ``` 围栏、不转义反斜杠/引号等字符），
 *    与复制的「原生取节点文本」同口径；
 *  - 其余选区 → 片段级 Markdown 序列化（保留表格/列表等块级语法）。
 *
 *  背景：serializeFragment 会把代码块切片里的裸文本包成段落并走 escapeInline，
 *  代码中的 \n、\[、= 等字符会被加上转义符，因此代码块选区必须绕开序列化器。 */
export function serializeSelection(doc: PMNode, from: number, to: number): string {
  if (isRangeInCodeBlock(doc, from, to)) {
    return doc.textBetween(from, to, '\n');
  }
  return serializeFragment(doc.slice(from, to).content);
}
