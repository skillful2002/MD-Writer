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
import type { Schema } from '@tiptap/pm/model';
import type { MarkdownSerializerState, NodeSerializer } from '../serializer';
import { findAbbrSpans } from '../abbr-match';
import type { InlineInterceptor, MarkdownSyntaxPlugin, Preprocessor, TokenInterceptor } from './index';

const DEF_START = (label: string) => `<!--ABBR_DEF_START:${label}-->`;
const DEF_END = (label: string) => `<!--ABBR_DEF_END:${label}-->`;

/**
 * 定义行：`*[标签]: 全称`（标签不含双方括号；全称去空白后为空则不识别）。
 *
 * 冒号同时接受半角 `:` 与全角 `：`——中文输入法下敲 `*[HTML]：全称` 极常见，
 * 只认半角会让整行退化成普通文本（且再保存时被转义成 `\*\[HTML\]`，彻底丢掉）。
 * 冒号后不强制空格，`*[HTML]:全称` 同样识别。
 *
 * 允许 0–3 个前导空格：markdown-it 对 4 空格以下的行首空白直接忽略，正文里
 * 「看起来顶格」的定义行可能带一两个空格（从别的编辑器、网页复制粘贴尤其常见）。
 * 之前只认绝对行首，这类文件打开时认不出定义，但一敲字 markdown-it 已把空格
 * 去掉、输入链路的 pending 转换又能成功——于是表现为「输入一两个字符才正常」。
 */
const DEF_LINE_RE = /^ {0,3}\*\[([^[\]]+)\]\s*[:：]\s*(.*)$/;

/**
 * 修回被序列化器转义的定义行：`\*\[API\]: 全称` → `*[API]: 全称`。
 *
 * 历史版本里，定义行一旦没被识别（冒号后无空格、全角冒号、CRLF 等），就会以普通
 * 段落形态保存，序列化器的 `escapeInline` 把 `*`、`[`、`]` 一并转义。用户重开
 * 看到的是一堆 `\*\[API\]`，从此再也变不回定义。
 *
 * 关键是**打开路径必须和打字路径用同一套判据**：打字路径看到的是 markdown-it
 * 反转义之后的 textContent（`\*[API]: X` → `*[API]: X`），所以只要文字形如定义行
 * 就能被 pending 转换吃掉；打开路径此前只看原始行，于是 `\*[API]: X` 这类
 * 「星号被转义、方括号没被转义」的写法打开时认不出、一敲字却好了。
 *
 * 这里逐个反斜杠对还原（`\*` / `\[` / `\]` 各自独立），不要求三者都带转义。
 */
/**
 * 把一行里「被转义的 Markdown 符号」还原，交给 DEF_LINE_RE 判定。
 *
 * 只剥 `\*` `\[` `\]` 三种转义——它们正是序列化器 escapeInline 会加的那三种，
 * 不会碰到正文里其它反斜杠。循环剥壳是因为旧版本每次「打开→保存」都会再转义
 * 一层，文件里可能出现 `\\*\\[API\\]`（两层）甚至更深；上限只是防御，正常文件
 * 一层就收敛。
 *
 * 不用正则：两层转义剥掉一层后是 `\*`，而「行首」锚点已经被前导反斜杠占住，
 * 正则匹配会失配；逐字符扫描对层数不敏感。
 */
function unescapeDefinitionLine(line: string): string {
  let out = line;
  for (let depth = 0; depth < 4; depth += 1) {
    const before = out;
    out = out
      .replace(/\\\*/g, '*')
      .replace(/\\\[/g, '[')
      .replace(/\\\]/g, ']');
    if (out === before) break;
  }
  return out;
}

const START_IN_LINE_RE = /<!--ABBR_DEF_START:([^>]+)-->/;
const END_IN_LINE_RE = /<!--ABBR_DEF_END:([^>]+)-->/;

/** 缩进行（4 空格或 tab） */
const INDENT_RE = /^(?: {4}|\t)/;

/**
 * 代码围栏开/闭行（``` 或 ~~~）。
 *
 * 必须与 markdown-it 的判定一致，否则围栏状态会错位、把后面整篇正文都当成代码：
 *   - 只认行首（最多 3 个前导空格）的围栏，不是「行内任意位置的 ```」；
 *   - 关闭围栏后面只允许空白，不能跟其它字符。
 *
 * 反例（真实文件里出现过）：一行 JSON 字符串里嵌着字面量
 * `` ```json\n{...}\n```", `` —— 旧正则用 `^\s*` 且不校验行尾，把它当成关闭围栏，
 * 围栏状态自此翻转，后面所有 `*[标签]: 全称` 定义都被误判为「在代码块内」，
 * 打开文档后缩写定义全部退化成普通段落。
 */
const FENCE_OPEN_RE = /^ {0,3}(`{3,}|~{3,})/;
/** 关闭围栏：与开启围栏同字符、长度不短于开启围栏，且行尾只有空白 */
function isClosingFence(line: string, marker: string): boolean {
  const m = /^ {0,3}(`{3,}|~{3,})\s*$/.exec(line);
  if (!m) return false;
  return m[1][0] === marker[0] && m[1].length >= marker.length;
}
/** 开启围栏：行首围栏 + 可选信息串；关闭围栏也算（由调用方按 marker 区分） */
function fenceMarker(line: string): string | null {
  const m = FENCE_OPEN_RE.exec(line);
  return m ? m[1] : null;
}

export function abbrPreprocessor(schema: Schema): Preprocessor | null {
  if (!schema.nodes.abbreviationBlock || !schema.marks.abbr) {
    return null;
  }

  return {
    name: 'abbreviation',
    preprocess({ content }) {
      const defs: Record<string, string> = {};
      // Windows 换行（CRLF）下每行行尾会残留 `\r`：定义行正则的 `$` 之后还有字符，
      // 匹配直接失败，整个定义被当成普通段落。先统一成 LF 再切行。
      // BOM 同理：U+FEFF 挂在第一行行首，会顶掉「行首」锚点，让文件里的第一个
      // 定义行（往往是最重要的那个）永远认不出来。Windows 记事本等编辑器会写 BOM。
      const lines = content
        .replace(/^\uFEFF/, '')
        .replace(/\r\n?/g, '\n')
        .split('\n');
      const out: string[] = [];
      let i = 0;
      /** 当前围栏标记（null = 不在围栏内） */
      let fence: string | null = null;

      while (i < lines.length) {
        const line = lines[i];

        // 代码围栏跟踪：围栏内的定义行是代码内容，原样保留。
        // 开启只认行首围栏，关闭必须是同字符且不短于开启长度、行尾只有空白。
        const marker = fenceMarker(line);
        if (fence === null) {
          if (marker) fence = marker;
        } else if (marker && isClosingFence(line, fence)) {
          fence = null;
        }
        const fenced = fence !== null;

        // 先按原样判定；失败再尝试还原被转义的符号（历史坏文件）。
        // 两条路径最终都走同一份 DEF_LINE_RE，保证「打开」与「打字」口径一致。
        const m = fenced ? null : (DEF_LINE_RE.exec(line) ?? DEF_LINE_RE.exec(unescapeDefinitionLine(line)));
        if (!m) {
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
    const spans = findAbbrSpans(content, defs);
    if (spans.length === 0) return false;

    let pos = 0;
    for (const span of spans) {
      state.addText(content.slice(pos, span.start));
      state.openMark(schema.marks.abbr, { title: span.title });
      state.addText(content.slice(span.start, span.end));
      state.closeMark(schema.marks.abbr);
      pos = span.end;
    }
    if (pos < content.length) {
      state.addText(content.slice(pos));
    }
    return true;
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
