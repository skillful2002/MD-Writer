import type { EditorState } from '@tiptap/pm/state';

/**
 * AI 补全上下文提取（纯函数，不依赖 Vue / TipTap 实例）。
 *
 * P0 只支持代码块：Markdown 正文保留接口，P2 再接入。
 * 预算裁剪优先保留光标附近文本，避免整篇文档进入 prompt。
 */

export type AiCompletionScope = 'code' | 'markdown' | 'both';

export interface AiCompletionContext {
  kind: 'code' | 'markdown';
  language?: string;
  /** 正文补全所在的语义块：paragraph / heading / listItem / blockquote。 */
  blockType?: string;
  prefix: string;
  suffix: string;
  offsetInBlock: number;
}

/** 这些块的内部文本不参与自动补全（结构特殊或本身就是原始代码/数据）。 */
const EXCLUDED_BLOCK_NODES = new Set([
  'codeBlock',
  'frontmatter',
  'mathBlock',
  'mermaidBlock',
  'tocBlock',
  'footnoteBlock',
  'abbreviationBlock',
]);

/** 允许正文续写的文本块（列表项 / 引用内的实际文本仍落在 paragraph）。 */
const TEXT_BLOCK_NODES = new Set([
  'paragraph',
  'heading',
  'definitionTerm',
  'definitionDescription',
]);

function clipAround(text: string, offset: number, budget: number): { prefix: string; suffix: string } {
  const clamped = Math.max(0, Math.min(offset, text.length));
  // 前后各占一半预算；一侧不足时让给另一侧。
  const half = Math.floor(budget / 2);
  let prefixStart = Math.max(0, clamped - half);
  let suffixEnd = Math.min(text.length, clamped + half);
  if (clamped - prefixStart < half) {
    suffixEnd = Math.min(text.length, suffixEnd + (half - (clamped - prefixStart)));
  }
  if (suffixEnd - clamped < half) {
    prefixStart = Math.max(0, prefixStart - (half - (suffixEnd - clamped)));
  }
  return {
    prefix: text.slice(prefixStart, clamped),
    suffix: text.slice(clamped, suffixEnd),
  };
}

/** 从 ProseMirror 状态提取补全上下文；返回 null 表示当前位置不应补全。 */
export function buildCompletionContext(
  state: EditorState,
  scope: AiCompletionScope,
  contextChars = 4000,
): AiCompletionContext | null {
  if (scope !== 'code' && scope !== 'markdown' && scope !== 'both') {
    return null;
  }
  if (!state.selection.empty) {
    return null;
  }
  const { $from } = state.selection;
  const parent = $from.parent;

  // 祖先链（不含光标所在块本身）里出现原始块（Frontmatter / 数学 / Mermaid / 目录 / 脚注等）时不补全。
  // 代码块本身由下面的 codeBlock 分支识别，不能在这里被排除。
  for (let depth = $from.depth - 1; depth > 0; depth -= 1) {
    if (EXCLUDED_BLOCK_NODES.has($from.node(depth).type.name)) {
      return null;
    }
  }
  // 行内 code mark / 紧邻 atom（Emoji、Wikilink、引用节点）也不在中间插入文本。
  if ($from.marks().some((mark) => mark.type.name === 'code')) {
    return null;
  }
  // TextNode 本身也是 atom leaf；只有「非文本的 atom 节点」（Emoji / 公式 / 链接卡片等）才跳过。
  const before = $from.nodeBefore;
  const after = $from.nodeAfter;
  if ((before && !before.isText && before.isAtom) || (after && !after.isText && after.isAtom)) {
    return null;
  }

  if (parent.type.name === 'codeBlock') {
    if (scope === 'markdown') return null;
    const text = parent.textContent;
    if (text.trim() === '') return null;
    const { prefix, suffix } = clipAround(text, $from.parentOffset, contextChars);
    const language = (parent.attrs.language as string | undefined)?.trim();
    return {
      kind: 'code',
      language: language || undefined,
      prefix,
      suffix,
      offsetInBlock: $from.parentOffset,
    };
  }

  if (scope === 'code' || !TEXT_BLOCK_NODES.has(parent.type.name)) {
    return null;
  }
  const text = parent.textContent;
  // 正文续写至少留 2 个字符，避免刚开一个空行就弹建议。
  if (text.trim().length < 2) return null;
  const { prefix, suffix } = clipAround(text, $from.parentOffset, contextChars);
  let blockType = parent.type.name;
  for (let depth = $from.depth - 1; depth > 0; depth -= 1) {
    const name = $from.node(depth).type.name;
    if (name === 'listItem' || name === 'taskItem' || name === 'blockquote') {
      blockType = name;
      break;
    }
  }
  return {
    kind: 'markdown',
    blockType,
    prefix,
    suffix,
    offsetInBlock: $from.parentOffset,
  };
}

export interface SanitizeCompletionOptions {
  /** 最多保留多少行补全（防止模型输出整段解释）。 */
  maxLines?: number;
  /** 最多保留多少字符（防止一次补全塞进整篇代码）。 */
  maxChars?: number;
  /** 光标后上下文，用于剔除模型回显的 suffix。 */
  suffix?: string;
}

/**
 * 清洗模型输出：去代码围栏、去回显的前后文、限制行数与字符数。
 *
 * 不在这里改文档结构：返回的多行文本由 ghost text 插件原样插入光标处；
 * 代码块内不会破坏 Markdown，正文多行插入留到 P2 时再单独评估。
 */
export function sanitizeCompletion(
  raw: string,
  prefix: string,
  options: SanitizeCompletionOptions = {},
): string | null {
  let text = raw.trim();
  if (text.startsWith('```')) {
    const lines = text.split('\n');
    if (lines[0].trim().startsWith('```')) lines.shift();
    if (lines.length > 0 && lines[lines.length - 1].trim() === '```') lines.pop();
    text = lines.join('\n').trim();
  }
  // 模型偶尔会把上下文整段回显：去掉与前缀重合的开头。
  if (prefix && text.startsWith(prefix)) {
    text = text.slice(prefix.length).trimStart();
  }
  // 反过来也可能回显光标后的上下文，去掉尾部重合部分。
  const suffix = options.suffix?.trim();
  if (suffix && text.endsWith(suffix)) {
    text = text.slice(0, text.length - suffix.length).trimEnd();
  }
  const maxLines = options.maxLines ?? 8;
  const maxChars = options.maxChars ?? 2000;
  let lines = text.split('\n');
  if (lines.length > maxLines) lines = lines.slice(0, maxLines);
  let result = lines.map((line) => line.trimEnd()).join('\n');
  if (result.length > maxChars) result = result.slice(0, maxChars);
  return result.trim() || null;
}
