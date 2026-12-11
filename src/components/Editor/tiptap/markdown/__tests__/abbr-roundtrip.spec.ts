/**
 * 缩写（*[标签]: 全称 定义 + 正文整词引用）的 Markdown 往返验证
 *
 * 结构不变量：
 *   - 引用是行内 abbr mark（attrs.title 为全称），文本本身不变；
 *   - 定义是块容器 abbreviationBlock（label attr），全称留在块内走正常解析，
 *     因此支持行内标记与多段内容；
 *   - 整词边界移植自 markdown-it-abbr（Unicode 标点/空白 + 长标签优先），
 *     代码块与行内代码不受影响，往返不破坏代码内容。
 */
import { describe, expect, it } from 'vitest';
import type { Node as PMNode } from '@tiptap/pm/model';
import { createMarkdownCompatSchema } from '../compat-schema';
import { parseMarkdown } from '../parser';
import { serializeMarkdown } from '../serializer';

const schema = createMarkdownCompatSchema();

function parse(src: string): PMNode {
  return parseMarkdown(schema, src);
}

function roundtrip(src: string): string {
  return serializeMarkdown(parse(src));
}

function childTypes(node: PMNode): string[] {
  const types: string[] = [];
  node.forEach((child) => types.push(child.type.name));
  return types;
}

/** 收集文档中所有 abbr mark 的 {text, title}（按出现顺序） */
function abbrMarks(doc: PMNode): Array<{ text: string; title: string }> {
  const marks: Array<{ text: string; title: string }> = [];
  doc.descendants((node) => {
    if (!node.isText) return true;
    const abbr = node.marks.find((mark) => mark.type.name === 'abbr');
    if (abbr) {
      marks.push({ text: node.text ?? '', title: (abbr.attrs.title as string) || '' });
    }
    return true;
  });
  return marks;
}

const SIMPLE = '正文里的 HTML 指 Hyper Text Markup Language。\n\n*[HTML]: Hyper Text Markup Language\n';
const DEF_FIRST = '*[W3C]: World Wide Web Consortium\n\nW3C 维护着相关标准。\n';
const MULTI_DEF = 'HTML 与 W3C。\n\n*[HTML]: Hyper Text Markup Language\n\n*[W3C]: World Wide Web Consortium\n';
const INLINE_MARKS = '*[W3C]: World Wide Web **C**onsortium\n';
const IN_TEXT = '# 标题 HTML\n\n- 列表 W3C\n\n普通 CSS。\n\n*[HTML]: Hyper Text Markup Language\n\n*[W3C]: World Wide Web Consortium\n';
const MULTI_LINE = '*[API]: Application Programming Interface\n    第二行续写\n';
const CODE_SPAN = 'Use `HTML` now.\n\n*[HTML]: Hyper Text Markup Language\n';
const FENCE_DEF = '```md\n*[HTML]: not a def\n```\n';
const EMPTY_TITLE = '*[HTML]:\n';
const NO_ABBR = '普通段落。\n\n另一段。\n';
const CJK_ADJACENT = '中文HTML内容。\n\n*[HTML]: Hyper Text Markup Language\n';

describe('abbr parse', () => {
  it('正文整词包 abbr mark（title=全称），定义是 abbreviationBlock', () => {
    const doc = parse(SIMPLE);
    expect(childTypes(doc)).toEqual(['paragraph', 'abbreviationBlock']);
    expect(abbrMarks(doc)).toEqual([{ text: 'HTML', title: 'Hyper Text Markup Language' }]);
    const block = doc.child(1);
    expect(block.type.name).toBe('abbreviationBlock');
    expect(block.attrs.label).toBe('HTML');
    expect(childTypes(block)).toEqual(['paragraph']);
    expect(block.textContent).toBe('Hyper Text Markup Language');
  });

  it('定义在正文之前同样生效', () => {
    const doc = parse(DEF_FIRST);
    expect(abbrMarks(doc)).toEqual([{ text: 'W3C', title: 'World Wide Web Consortium' }]);
    expect(childTypes(doc)).toEqual(['abbreviationBlock', 'paragraph']);
  });

  it('多定义各自成块，同名首个定义生效', () => {
    const doc = parse('HTML。\n\n*[HTML]: 首个\n\n*[HTML]: 第二个\n');
    expect(childTypes(doc)).toEqual(['paragraph', 'abbreviationBlock', 'abbreviationBlock']);
    expect(abbrMarks(doc)).toEqual([{ text: 'HTML', title: '首个' }]);
  });

  it('全称走正常解析，行内标记保留', () => {
    const block = parse(INLINE_MARKS).firstChild!;
    expect(block.type.name).toBe('abbreviationBlock');
    const marks: string[] = [];
    block.descendants((node) => {
      if (node.isText && node.marks.length) marks.push(node.marks[0].type.name);
      return true;
    });
    expect(marks).toEqual(['bold']);
  });

  it('引用可出现在标题、列表与普通段落', () => {
    const doc = parse(IN_TEXT);
    expect(abbrMarks(doc)).toEqual([
      { text: 'HTML', title: 'Hyper Text Markup Language' },
      { text: 'W3C', title: 'World Wide Web Consortium' },
    ]);
    expect(childTypes(doc)).toEqual([
      'heading',
      'bulletList',
      'paragraph',
      'abbreviationBlock',
      'abbreviationBlock',
    ]);
  });

  it('多行定义（缩进行）并入同一定义块', () => {
    const block = parse(MULTI_LINE).firstChild!;
    expect(block.type.name).toBe('abbreviationBlock');
    expect(childTypes(block)).toEqual(['paragraph']);
    expect(block.textContent).toBe('Application Programming Interface\n第二行续写');
  });

  it('行内代码中的标签不被替换', () => {
    const doc = parse(CODE_SPAN);
    // 唯一的 HTML 出现在行内代码里 → 不包 mark
    expect(abbrMarks(doc)).toEqual([]);
    // 代码内容保持字面文本（code mark、无 abbr mark）
    const codeTexts: string[] = [];
    doc.child(0).descendants((node) => {
      if (node.isText && node.marks.some((m) => m.type.name === 'code')) {
        codeTexts.push(node.text ?? '');
      }
      return true;
    });
    expect(codeTexts).toEqual(['HTML']);
  });

  it('代码围栏内的定义行按代码保留', () => {
    const doc = parse(FENCE_DEF);
    expect(childTypes(doc)).toEqual(['codeBlock']);
    expect(doc.firstChild!.textContent).toBe('*[HTML]: not a def');
  });

  it('空全称的定义行不识别，按普通文本', () => {
    const doc = parse(EMPTY_TITLE);
    expect(childTypes(doc)).toEqual(['paragraph']);
    expect(doc.firstChild!.textContent).toBe('*[HTML]:');
  });

  it('CJK 紧邻的标签不匹配（与 markdown-it-abbr 一致：汉字是词字符）', () => {
    expect(abbrMarks(parse(CJK_ADJACENT))).toEqual([]);
  });

  it('无缩写文本不受影响', () => {
    expect(childTypes(parse(NO_ABBR))).toEqual(['paragraph', 'paragraph']);
  });
});

describe('abbr roundtrip', () => {
  const exactCases: [string, string][] = [
    ['单定义', SIMPLE],
    ['定义在前', DEF_FIRST],
    ['多定义', MULTI_DEF],
    ['行内标记全称', INLINE_MARKS],
    ['引用混排', IN_TEXT],
    ['多行定义', MULTI_LINE],
    ['行内代码不受影响', CODE_SPAN],
    ['围栏内定义', FENCE_DEF],
    ['无缩写文本', NO_ABBR],
  ];

  it.each(exactCases)('%s 序列化结果与源码一致', (_name, src) => {
    expect(roundtrip(src)).toBe(src);
  });

  it.each(exactCases)('%s 二次往返稳定', (_name, src) => {
    const once = roundtrip(src);
    expect(roundtrip(once)).toBe(once);
  });

  it('空全称定义行往返稳定（保持字面文本）', () => {
    const once = roundtrip(EMPTY_TITLE);
    expect(roundtrip(once)).toBe(once);
  });
});
