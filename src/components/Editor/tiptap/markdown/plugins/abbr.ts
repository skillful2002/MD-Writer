/**
 * 缩写语法插件（markdown-it-abbr 风格）
 *
 * 语法：
 *   - 定义行：`*[标签]: 全称`（独占一行、行首开始；后续 4 空格/tab 缩进行并入
 *     同一定义，与脚注/定义列表一致的多段收集规则，编辑器内 Enter 续行也可往返）；
 *   - 行内引用：正文中的整词 `标签` 包上带 title 的 abbr mark（悬停显示全称）。
 *
 * 解析策略（markdown-it 以 html:false 运行，HTML 注释会被当普通文本，
 * 因此占位不能依赖 html_inline/html_block token）：
 *   1. preprocessor 把定义行摘除，在原位替换为 START/END 注释对（各自独占段落），
 *      全称（去缩进）留在注释对之间走 markdown-it 正常解析——因此全称支持行内
 *      标记（粗体/链接/代码等）；代码围栏内的 `*[x]: y` 是代码内容，不摘除
 *      （与 markdown-it-abbr 的块级行为一致）；
 *   2. preprocessor 同时返回 label → title 映射（同名首个定义生效，与上游一致），
 *      供 inline interceptor 做整词替换；
 *   3. inline interceptor 对 text token 跑「整词边界」正则（Unicode 标点/空白边界 +
 *      长标签优先移植自 markdown-it-abbr），命中段拆出并用 abbr mark 包裹——发生在
 *      token 层，代码块与行内代码天然不受影响，往返不破坏代码内容；
 *   4. START/END 占位段落由 token interceptor 拦掉（打开/关闭 abbreviationBlock）。
 *
 * 序列化：
 *   - abbr mark 不改变文本（无分隔符），定义行由 abbreviationBlock 序列化器输出
 *     `*[label]: 首段全称；后续段落 4 空格缩进`，与 preprocessor 的收集规则闭环。
 *
 * 已知边界（与脚注一致）：定义行只认行首形式，引用块/列表项内的定义行不识别；
 * 标签含双方括号或全称为空的定义行按普通文本处理。
 */
import MarkdownIt from 'markdown-it';
import type { Schema } from '@tiptap/pm/model';
import type { MarkdownSerializerState, NodeSerializer } from '../serializer';
import type { InlineInterceptor, MarkdownSyntaxPlugin, Preprocessor, TokenInterceptor } from './index';

const DEF_START = (label: string) => `<!--ABBR_DEF_START:${label}-->`;
const DEF_END = (label: string) => `<!--ABBR_DEF_END:${label}-->`;

/** 定义行：`*[标签]: 全称`（标签不含双方括号；全称去空白后为空则不识别） */
const DEF_LINE_RE = /^\*\[([^\[\]]+)\]:\s*(.*)$/;
const START_IN_LINE_RE = /<!--ABBR_DEF_START:([^>]+)-->/;
const END_IN_LINE_RE = /<!--ABBR_DEF_END:([^>]+)-->/;

/** 缩进行（4 空格或 tab） */
const INDENT_RE = /^(?: {4}|\t)/;

/** 代码围栏开/闭行（``` 或 ~~~，允许前导空白与语言名） */
const FENCE_RE = /^\s*(`{3,}|~{3,})/;

/** markdown-it-abbr 的「非词字符」边界：Unicode 标点(P) + 分隔符(Z) + 特殊字符 */
const OTHER_CHARS = ' \r\n$+<=>^`|~';

function escapeRE(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const P_SRC = new MarkdownIt().utils.lib.ucmicro.P.source;
const Z_SRC = new MarkdownIt().utils.lib.ucmicro.Z.source;
const OTHER_CLASS = `[${OTHER_CHARS
  .split('')
  .map(escapeRE)
  .join('')}]`;

/** 前边界：行首 ^ 或标点/分隔符/特殊字符 */
const LEADING_BOUNDARY = `(^|${P_SRC}|${Z_SRC}|${OTHER_CLASS})`;
/** 尾边界：行尾 $ 或标点/分隔符/特殊字符（须含 $ 锚点，标签在行尾时才能匹配） */
const TRAILING_BOUNDARY = `($|${P_SRC}|${Z_SRC}|${OTHER_CLASS})`;

/** 编译结果按 defs 对象缓存（同一份映射只编译一次） */
const regexCache = new WeakMap<object, RegExp>();

function buildAbbrRegex(defs: Record<string, string>): RegExp {
  const cached = regexCache.get(defs);
  if (cached) return cached;
  const labels = Object.keys(defs)
    .sort((a, b) => b.length - a.length)
    .map(escapeRE);
  const re = new RegExp(`${LEADING_BOUNDARY}(${labels.join('|')})(${TRAILING_BOUNDARY})`, 'g');
  regexCache.set(defs, re);
  return re;
}

export function abbrPreprocessor(schema: Schema): Preprocessor | null {
  if (!schema.nodes.abbreviationBlock || !schema.marks.abbr) {
    return null;
  }

  return {
    name: 'abbreviation',
    preprocess({ content }) {
      const defs: Record<string, string> = {};
      const lines = content.split('\n');
      const out: string[] = [];
      let i = 0;
      let fenced = false;

      while (i < lines.length) {
        const line = lines[i];

        // 代码围栏跟踪：围栏内的定义行是代码内容，原样保留
        if (FENCE_RE.test(line)) {
          fenced = !fenced;
        }

        const m = DEF_LINE_RE.exec(line);
        if (!m || fenced) {
          out.push(line);
          i++;
          continue;
        }

        const label = m[1].trim();
        const title = m[2].replace(/\s+$/, '');
        if (!label || !title) {
          // 空标签 / 空全称：不识别（与 markdown-it-abbr 一致），按普通文本
          out.push(line);
          i++;
          continue;
        }

        const body: string[] = [title];
        let j = i + 1;
        // 收集缩进行；「空行 + 缩进」的段落间隔保留空行（多段定义 = 多段落）。
        while (j < lines.length) {
          const next = lines[j];
          if (INDENT_RE.test(next)) {
            body.push(next.replace(INDENT_RE, ''));
            j++;
            continue;
          }
          if (next.trim() === '' && j + 1 < lines.length && INDENT_RE.test(lines[j + 1])) {
            body.push(''); // 保留段落间空行
            j++;
            continue;
          }
          break;
        }

        // 同名首个定义生效（与 markdown-it-abbr 的 env 写入语义一致）
        if (typeof defs[label] === 'undefined') {
          defs[label] = title;
        }

        // START/END 各自独占段落（前后空行），全称段落夹在中间正常解析。
        out.push('', DEF_START(label), '', ...body, '', DEF_END(label), '');
        i = j;
      }

      return { content: out.join('\n'), data: defs };
    },
  };
}

/**
 * 行内占位拦截：text token 中含已定义标签（整词边界）→ 拆出并用 abbr mark 包裹。
 * mark 的 title 取自定义映射；边界字符作为普通文本保留在两侧。
 */
export function abbrInlineInterceptor(
  schema: Schema,
): InlineInterceptor | null {
  if (!schema.marks.abbr) return null;
  return (state, token) => {
    if (token.type !== 'text') return false;
    const defs = state.pluginData.abbreviation as Record<string, string> | undefined;
    if (!defs || Object.keys(defs).length === 0) return false;

    const content = token.content;
    const re = buildAbbrRegex(defs);
    re.lastIndex = 0;

    let pos = 0;
    let handled = false;
    let m: RegExpExecArray | null;
    while ((m = re.exec(content))) {
      // m[1] 前边界 + m[2] 标签 + m[3] 后边界；addText 对空串是 no-op
      state.addText(content.slice(pos, m.index + m[1].length));
      state.openMark(schema.marks.abbr, { title: defs[m[2]] });
      state.addText(m[2]);
      state.closeMark(schema.marks.abbr);
      pos = m.index + m[1].length + m[2].length;
      handled = true;
    }
    if (handled && pos < content.length) {
      state.addText(content.slice(pos));
    }
    return handled;
  };
}

/**
 * 块级占位拦截：
 *   - START/END 占位段落的 paragraph_open/close 与 inline（注释文本）
 *     一并拦掉，避免注释文本被 addText 进容器导致节点校验失败；
 *   - START 段落打开 abbreviationBlock，END 段落关闭它。
 */
export function abbrTokenInterceptor(schema: Schema): TokenInterceptor | null {
  if (!schema.nodes.abbreviationBlock) return null;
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
    const end = END_IN_LINE_RE.test(content);

    if (token.type === 'paragraph_open') {
      if (start) {
        state.openNode(schema.nodes.abbreviationBlock, { label: start[1] });
        return true;
      }
      if (end && state.top.type === schema.nodes.abbreviationBlock) {
        state.closeNode();
        return true;
      }
      return false;
    }
    // paragraph_close：跳过占位段落的关闭（其 open 已被拦截）
    return Boolean(start || end);
  };
}

export const abbreviationNodeSerializers: Record<string, NodeSerializer> = {
  abbreviationBlock(state, node) {
    const label = (node.attrs.label as string) || '';
    const InnerState = state.constructor as new () => MarkdownSerializerState;
    const inner = new InnerState();
    inner.renderContent(node);
    const text = inner.output.replace(/\n+$/, '');
    if (!text.trim()) {
      // 空全称：只输出定义行
      state.writeLine(`*[${label}]:`);
      state.closeBlock(node);
      return;
    }
    const lines = text.split('\n');
    lines.forEach((line, index) => {
      if (index === 0) {
        state.writeLine(`*[${label}]: ${line}`);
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

export const abbreviationMarkdownPlugin: MarkdownSyntaxPlugin = {
  name: 'abbreviation',
  preprocessor: abbrPreprocessor,
  tokenInterceptor: abbrTokenInterceptor,
  inlineInterceptor: abbrInlineInterceptor,
  nodeSerializers: abbreviationNodeSerializers,
};
