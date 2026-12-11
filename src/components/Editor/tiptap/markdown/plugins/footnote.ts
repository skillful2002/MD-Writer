/**
 * 脚注语法插件（Pandoc / Obsidian 风格）
 *
 * 语法：
 *   - 行内引用：正文中的 [^label]，label 为非空白字符（数字或单词均可）
 *   - 块定义：  [^label]: 内容（独占一行；后续 4 空格/tab 缩进行并入同一定义，
 *               段间空行 + 缩进的多段内容也可整块摘除）
 *
 * 解析策略（markdown-it 以 html:false 运行，HTML 注释会被当普通文本，
 * 因此占位不能依赖 html_inline/html_block token）：
 *   1. preprocessor 把定义行摘除，在原位替换为 START/END 注释对
 *      （各自独占段落），内容（去缩进）留在注释对之间走 markdown-it
 *      正常解析——因此脚注内容支持行内标记（粗体/链接/代码等）；
 *   2. 行内引用 [^label] 替换为 <!--FOOTNOTE_REF:label--> 注释，
 *      由 inline interceptor 从 text token 中拆分还原为 footnoteRef 节点；
 *   3. START/END 占位段落由 token interceptor 拦截（打开/关闭 footnoteBlock），
 *      中间的内容段落正常解析并落入 footnoteBlock。
 *
 * 序列化：
 *   - footnoteRef → [^label]
 *   - footnoteBlock → [^label]: 首段内容；后续段落按 4 空格缩进输出
 *     （与 preprocessor 的缩进收集规则闭环，多段定义可往返）。
 */
import type { Schema } from '@tiptap/pm/model';
import type Token from 'markdown-it/lib/token.mjs';
import type { MarkdownParseState } from '../parser';
import type { MarkdownSerializerState, NodeSerializer } from '../serializer';
import type { MarkdownSyntaxPlugin, Preprocessor, TokenInterceptor } from './index';

const REF_PLACEHOLDER = (label: string) => `<!--FOOTNOTE_REF:${label}-->`;
const DEF_START = (label: string) => `<!--FOOTNOTE_DEF_START:${label}-->`;
const DEF_END = (label: string) => `<!--FOOTNOTE_DEF_END:${label}-->`;

/** label 字符集：排除空白、右括号与 >（> 会破坏注释占位） */
const LABEL = '[^\\s\\]\\->]+';
const DEF_LINE_RE = new RegExp(`^\\[\\^(${LABEL})\\]:\\s*(.*)$`);
/** 定义起始行：`[^label]: 首行内容` */
const START_IN_LINE_RE = new RegExp(`<!--FOOTNOTE_DEF_START:(${LABEL})-->`);
const END_IN_LINE_RE = new RegExp(`<!--FOOTNOTE_DEF_END:(${LABEL})-->`);

/** 缩进行（4 空格或 tab） */
const INDENT_RE = /^(?: {4}|\t)/;

export function footnotePreprocessor(schema: Schema): Preprocessor | null {
  if (!schema.nodes.footnoteRef || !schema.nodes.footnoteBlock) {
    return null;
  }

  return {
    name: 'footnote',
    preprocess({ content }) {
      // ── 1. 摘除定义块（定义行 + 紧邻缩进行），原位替换为 START/END 注释对 ──
      const lines = content.split('\n');
      const out: string[] = [];
      let i = 0;
      while (i < lines.length) {
        const m = DEF_LINE_RE.exec(lines[i]);
        if (!m) {
          out.push(lines[i]);
          i++;
          continue;
        }
        const label = m[1];
        const body: string[] = [m[2]];
        let j = i + 1;
        // 收集缩进行；「空行 + 缩进」的段落间隔保留空行（多段定义 = 多段落）。
        while (j < lines.length) {
          const line = lines[j];
          if (INDENT_RE.test(line)) {
            body.push(line.replace(INDENT_RE, ''));
            j++;
            continue;
          }
          if (line.trim() === '' && j + 1 < lines.length && INDENT_RE.test(lines[j + 1])) {
            body.push(''); // 保留段落间空行
            j++;
            continue;
          }
          break;
        }
        // START/END 各自独占段落（前后空行），内容段落夹在中间正常解析。
        out.push('', DEF_START(label), '', ...body, '', DEF_END(label), '');
        i = j;
      }
      let processed = out.join('\n');

      // ── 2. 行内引用替换为注释占位（由 inline interceptor 从文本中拆分还原）──
      processed = processed.replace(
        new RegExp(`\\[\\^(${LABEL})\\]`, 'g'),
        (_match, label: string) => REF_PLACEHOLDER(label),
      );

      return { content: processed };
    },
  };
}

/** 行内占位拦截：text token 中含 FOOTNOTE_REF 注释 → 拆分为 footnoteRef 节点 */
export function footnoteInlineInterceptor(
  schema: Schema,
): ((state: MarkdownParseState, token: Token) => boolean) | null {
  if (!schema.nodes.footnoteRef) return null;
  return (state, token) => {
    if (token.type !== 'text') return false;
    const content = token.content;
    if (!content.includes('<!--FOOTNOTE_REF:')) return false;
    const re = new RegExp(`<!--FOOTNOTE_REF:(${LABEL})-->`, 'g');
    let pos = 0;
    let handled = false;
    let m: RegExpExecArray | null;
    while ((m = re.exec(content))) {
      if (m.index > pos) state.addText(content.slice(pos, m.index));
      state.addNode(schema.nodes.footnoteRef, { label: m[1] });
      pos = m.index + m[0].length;
      handled = true;
    }
    if (handled && pos < content.length) state.addText(content.slice(pos));
    return handled;
  };
}

/**
 * 块级占位拦截：
 *   - START/END 占位段落的 paragraph_open/close 与 inline（注释文本）
 *     一并拦掉，避免注释文本被 addText 进容器导致节点校验失败；
 *   - START 段落打开 footnoteBlock，END 段落关闭它。
 */
export function footnoteTokenInterceptor(schema: Schema): TokenInterceptor | null {
  if (!schema.nodes.footnoteBlock) return null;
  return (state, token, tokens, index) => {
    // 占位段落的 inline：整段文本就是注释，直接拦掉
    if (token.type === 'inline') {
      const content = token.content || '';
      return Boolean(START_IN_LINE_RE.test(content) || END_IN_LINE_RE.test(content));
    }
    if (token.type !== 'paragraph_open' && token.type !== 'paragraph_close') {
      return false;
    }
    const neighbor = token.type === 'paragraph_open' ? tokens[index + 1] : tokens[index - 1];
    const content = neighbor?.type === 'inline' ? neighbor.content || '' : '';
    const start = START_IN_LINE_RE.exec(content);
    const end = END_IN_LINE_RE.exec(content);

    if (token.type === 'paragraph_open') {
      if (start) {
        state.openNode(schema.nodes.footnoteBlock, { label: start[1] });
        return true;
      }
      if (end && state.top.type === schema.nodes.footnoteBlock) {
        state.closeNode();
        return true;
      }
      return false;
    }
    // paragraph_close：跳过占位段落的关闭（其 open 已被拦截）
    return Boolean(start || end);
  };
}

export const footnoteNodeSerializers: Record<string, NodeSerializer> = {
  footnoteRef(state, node) {
    state.write(`[^${node.attrs.label}]`);
  },

  footnoteBlock(state, node) {
    const label = (node.attrs.label as string) || '';
    const InnerState = state.constructor as new () => MarkdownSerializerState;
    const inner = new InnerState();
    inner.renderContent(node);
    const text = inner.output.replace(/\n+$/, '');
    if (!text.trim()) {
      // 空脚注：只输出定义行
      state.writeLine(`[^${label}]:`);
      state.closeBlock(node);
      return;
    }
    const lines = text.split('\n');
    lines.forEach((line, index) => {
      if (index === 0) {
        state.writeLine(`[^${label}]: ${line}`);
      } else if (line.trim()) {
        // 后续段落 4 空格缩进（与 preprocessor 的缩进收集规则闭环）
        state.writeLine('    ' + line);
      } else {
        state.writeLine('');
      }
    });
    state.closeBlock(node);
  },
};

export const footnoteMarkdownPlugin: MarkdownSyntaxPlugin = {
  name: 'footnote',
  preprocessor: footnotePreprocessor,
  tokenInterceptor: footnoteTokenInterceptor,
  inlineInterceptor: footnoteInlineInterceptor,
  nodeSerializers: footnoteNodeSerializers,
};
