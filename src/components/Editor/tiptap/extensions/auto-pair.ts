/**
 * 自动配对括号 / 引号
 *
 * 输入左括号或引号时自动补上右半，光标停在中间；再输入右半时「跳过」已有的
 * 右半而不是重复插入；Backspace 在空对中间时一次删掉左右两半。
 *
 * 设计要点：
 *
 *   1. 只接管 `()[]{}` 与 `"`、`'`。**刻意排除** Markdown 行内定界符
 *      （` `` `、`*`、`_`、`~`、`^`、`=`、`|`）——这些字符在本应用里由
 *      markdown-input / input rules 负责「打字即转格式」，若自动补另一半会
 *      抢在 input rule 之前吞掉闭合定界符，破坏行内语法的实时转换。
 *
 *   2. 决策与执行分离：`decideAutoPair` 是纯函数（便于单测覆盖所有分支），
 *      `createAutoPairPlugin` 只负责把决策翻译成 ProseMirror 事务。
 *
 *   3. 代码上下文（代码块 / Mermaid / 数学块 / Frontmatter / 行内 code mark）
 *      内一律不配对——代码里成对字符是普通字符，补全反而添乱。
 *
 *   4. IME 组合期间（view.composing）不介入，避免与上屏文本抢输入。
 *
 *   5. 功能默认关闭（设置项 `autoPair`），运行时通过 `isEnabled` 闭包读取，
 *      切换设置无需重建编辑器。
 *
 * 已知取舍：跳过右半时走的是「移动选区」事务（不产生文本变更），因此依赖
 * 「右定界符被真实敲入」触发的 Markdown 实时转换（链接 `[文字](url)`、
 * wikilink `[[x]]`、行内代码）在开启本功能后可能不会即时成型——文本内容本身
 * 仍然正确，重新打开或粘贴后照常解析。需要实时 Markdown 直输的用户保持关闭即可。
 */
import { Extension } from '@tiptap/vue-3';
import { Plugin, PluginKey, TextSelection } from '@tiptap/pm/state';
import type { EditorState } from '@tiptap/pm/state';
import type { EditorView } from '@tiptap/pm/view';

/** 左括号 → 右括号 */
export const BRACKET_PAIRS: Record<string, string> = {
  '(': ')',
  '[': ']',
  '{': '}',
};

const CLOSING_BRACKETS = new Set([')', ']', '}']);
const QUOTE_CHARS = new Set(['"', "'"]);
/** 单词字符（含 CJK）：引号前若是这类字符，视为「收尾引号」而非「开启引号」。 */
const WORD_CHAR = /[\p{L}\p{N}_]/u;
/** 代码类块节点名（其 spec.code 可能未覆盖全部，显式兜底）。 */
const CODE_BLOCK_NAMES = new Set(['codeBlock', 'mermaidBlock', 'mathBlock', 'frontmatter']);

export type AutoPairDecision =
  | { kind: 'none' }
  /** 插入左半 + 右半，光标停在中间 */
  | { kind: 'insert-pair'; open: string; close: string }
  /** 只插入单个字符（收尾引号），交给 ProseMirror 默认处理 */
  | { kind: 'insert-single'; text: string }
  /** 跳过已有的右半（仅移动光标） */
  | { kind: 'skip' }
  /** 用左右两半包裹当前选区，并保持选区选中原文本 */
  | { kind: 'wrap'; open: string; close: string };

export interface AutoPairInput {
  /** 即将输入的字符 */
  ch: string;
  /** 光标前紧邻的一个字符（空串表示行首 / 无） */
  charBefore: string;
  /** 光标后紧邻的一个字符（空串表示行尾 / 无） */
  charAfter: string;
  /** 当前是否有非空选区 */
  hasSelection: boolean;
  /** 是否处于代码上下文 */
  inCode: boolean;
  /** 是否启用引号配对（缺省启用） */
  quotes?: boolean;
}

/**
 * 自动配对的纯决策函数：给定输入字符与上下文，返回应执行的动作。
 * 不接触任何 ProseMirror 状态，便于单测覆盖。
 */
export function decideAutoPair(input: AutoPairInput): AutoPairDecision {
  const { ch, charBefore, charAfter, hasSelection, inCode } = input;
  const quotes = input.quotes ?? true;

  if (inCode) return { kind: 'none' };
  if (ch.length !== 1) return { kind: 'none' };

  const isOpeningBracket = BRACKET_PAIRS[ch] !== undefined;
  const isClosingBracket = CLOSING_BRACKETS.has(ch);
  const isQuote = QUOTE_CHARS.has(ch);

  if (!isOpeningBracket && !isClosingBracket && !isQuote) return { kind: 'none' };
  if (isQuote && !quotes) return { kind: 'none' };

  // 右括号：仅当后面紧邻同一个右括号、且无选区时跳过；否则正常输入。
  if (isClosingBracket) {
    if (!hasSelection && charAfter === ch) return { kind: 'skip' };
    return { kind: 'none' };
  }

  // 左括号：有选区则包裹，否则补全右半。
  if (isOpeningBracket) {
    const close = BRACKET_PAIRS[ch];
    if (hasSelection) return { kind: 'wrap', open: ch, close };
    return { kind: 'insert-pair', open: ch, close };
  }

  // 引号（左右同形）。
  if (hasSelection) return { kind: 'wrap', open: ch, close: ch };
  if (charAfter === ch) return { kind: 'skip' };
  if (WORD_CHAR.test(charBefore)) return { kind: 'insert-single', text: ch };
  return { kind: 'insert-pair', open: ch, close: ch };
}

/** 判断前后两个字符是否构成一个可被 Backspace 整体删除的空对。 */
export function isMatchedPair(open: string, close: string): boolean {
  if (BRACKET_PAIRS[open] === close) return true;
  if (QUOTE_CHARS.has(open) && open === close) return true;
  return false;
}

/** 读取光标所在文本块内、光标前后各一个字符。跨块 / 非文本块返回 null。 */
function surroundingChars(
  state: EditorState,
  pos: number,
): { charBefore: string; charAfter: string } | null {
  const $pos = state.doc.resolve(pos);
  if (!$pos.parent.isTextblock) return null;
  const before = $pos.parent.textBetween(0, $pos.parentOffset, undefined, '￼');
  const after = $pos.parent.textBetween(
    $pos.parentOffset,
    $pos.parent.content.size,
    undefined,
    '￼',
  );
  return { charBefore: before.slice(-1), charAfter: after.slice(0, 1) };
}

/** 光标是否位于代码上下文（代码类块内或行内 code mark 内）。 */
function inCodeContext(state: EditorState, pos: number): boolean {
  const $pos = state.doc.resolve(pos);
  for (let depth = $pos.depth; depth > 0; depth -= 1) {
    const node = $pos.node(depth);
    if (node.type.spec.code) return true;
    if (CODE_BLOCK_NAMES.has(node.type.name)) return true;
  }
  return $pos.marks().some((mark) => mark.type.name === 'code');
}

function insertPair(view: EditorView, from: number, to: number, open: string, close: string) {
  const tr = view.state.tr;
  tr.insertText(open + close, from, to);
  tr.setSelection(TextSelection.create(tr.doc, from + open.length));
  view.dispatch(tr);
}

function wrapSelection(view: EditorView, from: number, to: number, open: string, close: string) {
  const tr = view.state.tr;
  tr.insertText(open, from, from);
  // 插入 open 后，原选区右端整体后移 open.length。
  tr.insertText(close, to + open.length, to + open.length);
  tr.setSelection(TextSelection.create(tr.doc, from + open.length, to + open.length));
  view.dispatch(tr);
}

const autoPairPluginKey = new PluginKey('autoPair');

/** 工厂导出，便于测试直接安装到裸 EditorState / EditorView。 */
export function createAutoPairPlugin(isEnabled: () => boolean): Plugin {
  return new Plugin({
    key: autoPairPluginKey,

    props: {
      handleTextInput(view, from, to, text) {
        if (!isEnabled()) return false;
        if (view.composing) return false;
        if (text.length !== 1) return false;
        if (inCodeContext(view.state, from)) return false;

        const hasSelection = from !== to;
        let charBefore = '';
        let charAfter = '';
        if (!hasSelection) {
          const chars = surroundingChars(view.state, from);
          if (!chars) return false;
          charBefore = chars.charBefore;
          charAfter = chars.charAfter;
        }

        const decision = decideAutoPair({
          ch: text,
          charBefore,
          charAfter,
          hasSelection,
          inCode: false,
        });

        switch (decision.kind) {
          case 'none':
            return false;
          case 'skip':
            view.dispatch(
              view.state.tr.setSelection(TextSelection.create(view.state.doc, from + text.length)),
            );
            return true;
          case 'insert-pair':
            insertPair(view, from, to, decision.open, decision.close);
            return true;
          case 'insert-single':
            // 收尾引号：交回 ProseMirror 正常插入单个字符。
            return false;
          case 'wrap': {
            // 跨块选区不做包裹（插入到块边界会产生畸形结构），交回默认替换。
            const $from = view.state.doc.resolve(from);
            const $to = view.state.doc.resolve(to);
            if ($from.parent !== $to.parent || !$from.parent.isTextblock) return false;
            wrapSelection(view, from, to, decision.open, decision.close);
            return true;
          }
        }
        return false;
      },

      handleKeyDown(view, event) {
        if (event.key !== 'Backspace') return false;
        if (!isEnabled()) return false;
        if (view.composing) return false;

        const { state } = view;
        const { selection } = state;
        if (!selection.empty) return false;

        const pos = selection.from;
        if (inCodeContext(state, pos)) return false;

        const chars = surroundingChars(state, pos);
        if (!chars) return false;
        if (!isMatchedPair(chars.charBefore, chars.charAfter)) return false;
        if (pos - 1 < 0 || pos + 1 > state.doc.content.size) return false;

        view.dispatch(state.tr.delete(pos - 1, pos + 1));
        return true;
      },
    },
  });
}

export interface AutoPairOptions {
  /** 运行时读取「自动配对」开关，缺省关闭。 */
  isEnabled: () => boolean;
}

export const AutoPair = Extension.create<AutoPairOptions>({
  name: 'autoPair',

  addOptions() {
    return { isEnabled: () => false };
  },

  addProseMirrorPlugins() {
    return [createAutoPairPlugin(this.options.isEnabled)];
  },
});
