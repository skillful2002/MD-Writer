/**
 * 脚注（[^label] 引用 + [^label]: 定义）的 Markdown 往返验证
 *
 * 结构不变量：
 *   - 引用是行内 footnoteRef 原子节点（label attr），定义是块容器 footnoteBlock；
 *   - 定义内容留在原位（preprocessor 用 START/END 注释对包裹，内容走 markdown-it
 *     正常解析），因此支持行内标记与多段内容；
 *   - 多行定义（缩进行）序列化时统一按 4 空格缩进输出，与解析收集规则闭环。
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

/** 收集文档中所有 footnoteRef 的 label（按出现顺序） */
function refLabels(doc: PMNode): string[] {
  const labels: string[] = [];
  doc.descendants((node) => {
    if (node.type.name === 'footnoteRef') labels.push(node.attrs.label as string);
    return true;
  });
  return labels;
}

/** 收集文档中所有 footnoteBlock 的 label（按出现顺序） */
function blockLabels(doc: PMNode): string[] {
  const labels: string[] = [];
  doc.descendants((node) => {
    if (node.type.name === 'footnoteBlock') labels.push(node.attrs.label as string);
    return true;
  });
  return labels;
}

const SIMPLE = '正文里有脚注[^foo]。\n\n[^foo]: 这是脚注内容。\n';
const NUMERIC = '文本[^1]。\n\n[^1]: 第一条。\n';
const MULTI_LINE = '首行[^a]。\n\n[^a]: 第一行内容\n    第二行内容\n';
const MULTI_PARA = '前文。\n\n[^b]: 段一\n\n    段二\n';
const INLINE_MARKS = '[^c]: 支持 **粗体** 与 *斜体* 及 `代码`。\n';
const IN_TEXT = '# 标题[^h]\n\n- 列表项[^l]\n\n普通文字[^z]。\n\n[^h]: 标题脚注\n\n[^l]: 列表脚注\n\n[^z]: 文字脚注\n';
const DANGLING = '正文[^missing]。\n';
const EMPTY_DEF = '[^e]:\n';
const NO_FOOTNOTE = '普通段落。\n\n另一段。\n';

describe('footnote parse', () => {
  it('引用是行内 footnoteRef，定义是块 footnoteBlock', () => {
    const doc = parse(SIMPLE);
    expect(childTypes(doc)).toEqual(['paragraph', 'footnoteBlock']);
    expect(refLabels(doc)).toEqual(['foo']);
    expect(blockLabels(doc)).toEqual(['foo']);
    // atom 节点不进 textContent：检查段落内确有 footnoteRef 子节点
    const para = doc.child(0);
    let found = false;
    para.descendants((n) => {
      if (n.type.name === 'footnoteRef') found = true;
      return true;
    });
    expect(found).toBe(true);
  });

  it('数字标签与单词标签均可', () => {
    expect(refLabels(parse(NUMERIC))).toEqual(['1']);
    expect(blockLabels(parse(NUMERIC))).toEqual(['1']);
  });

  it('多行定义（缩进行）并入同一段落', () => {
    const doc = parse(MULTI_LINE);
    const block = doc.child(1);
    expect(block.type.name).toBe('footnoteBlock');
    expect(childTypes(block)).toEqual(['paragraph']);
    expect(block.textContent).toBe('第一行内容\n第二行内容');
  });

  it('多段定义（空行 + 缩进）整块收集为多个段落', () => {
    const block = parse(MULTI_PARA).child(1);
    expect(childTypes(block)).toEqual(['paragraph', 'paragraph']);
    expect(block.textContent).toBe('段一段二');
  });

  it('定义内容走正常解析，行内标记保留', () => {
    const block = parse(INLINE_MARKS).firstChild!;
    expect(block.type.name).toBe('footnoteBlock');
    const marks: string[] = [];
    block.descendants((node) => {
      if (node.isText && node.marks.length) marks.push(node.marks[0].type.name);
      return true;
    });
    expect(marks).toEqual(['bold', 'italic', 'code']);
  });

  it('引用可出现在标题、列表与普通段落', () => {
    const doc = parse(IN_TEXT);
    expect(refLabels(doc)).toEqual(['h', 'l', 'z']);
    expect(blockLabels(doc)).toEqual(['h', 'l', 'z']);
    expect(childTypes(doc)).toEqual([
      'heading',
      'bulletList',
      'paragraph',
      'footnoteBlock',
      'footnoteBlock',
      'footnoteBlock',
    ]);
  });

  it('悬空引用（无定义）仍生成 footnoteRef 节点', () => {
    const doc = parse(DANGLING);
    expect(refLabels(doc)).toEqual(['missing']);
    expect(blockLabels(doc)).toEqual([]);
  });

  it('空定义生成空脚注块', () => {
    const block = parse(EMPTY_DEF).firstChild!;
    expect(block.type.name).toBe('footnoteBlock');
    expect(block.attrs.label).toBe('e');
  });

  it('无脚注文本不受影响', () => {
    expect(childTypes(parse(NO_FOOTNOTE))).toEqual(['paragraph', 'paragraph']);
  });
});

describe('footnote roundtrip', () => {
  const exactCases: [string, string][] = [
    ['单行定义', SIMPLE],
    ['数字标签', NUMERIC],
    ['行内标记', INLINE_MARKS],
    ['引用混排', IN_TEXT],
    ['悬空引用', DANGLING],
    ['无脚注文本', NO_FOOTNOTE],
  ];

  it.each(exactCases)('%s 序列化结果与源码一致', (_name, src) => {
    expect(roundtrip(src)).toBe(src);
  });

  it.each(exactCases)('%s 二次往返稳定', (_name, src) => {
    const once = roundtrip(src);
    expect(roundtrip(once)).toBe(once);
  });

  it('多行定义：首行保真 + 缩进行按 4 空格缩进输出，二次往返稳定', () => {
    const once = roundtrip(MULTI_LINE);
    expect(once).toBe('首行[^a]。\n\n[^a]: 第一行内容\n    第二行内容\n');
    expect(roundtrip(once)).toBe(once);
  });

  it('多段定义：首段直接输出，后续段落 4 空格缩进，二次往返稳定', () => {
    const once = roundtrip(MULTI_PARA);
    expect(once).toBe('前文。\n\n[^b]: 段一\n\n    段二\n');
    expect(roundtrip(once)).toBe(once);
  });

  it('空定义序列化为 [^e]:', () => {
    expect(roundtrip(EMPTY_DEF)).toBe(EMPTY_DEF);
  });
});
