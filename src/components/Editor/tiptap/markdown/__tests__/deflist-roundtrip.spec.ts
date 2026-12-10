/**
 * 定义列表（dl / dt / dd）的 Markdown 往返验证
 *
 * 结构不变量：
 *   - dl > (dt, dd+)*；一条术语下的多条定义是**平级的多个 dd**，不是嵌套；
 *   - dt 内是纯行内内容；dd 是块容器，首块固定 paragraph，内部可再放列表/段落；
 *   - 术语之间空行分隔，同一术语的多个 dd 必须紧挨着。
 *
 * 语法由 markdown-it-deflist 提供，token handler 与序列化器在
 * markdown/plugins/deflist.ts，schema 在 compat-schema.ts。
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

const MIN = '术语\n: 定义内容\n';
const MULTI_DD = 'HTML\n: 超文本标记语言\n: 用于描述网页结构\n';
const MULTI_TERM = 'API\n: 应用程序接口\n\nCLI\n: 命令行界面\n';
const DD_BLOCKS = '术语 B\n: 第一条定义\n\n    - 嵌套列表项\n    - 第二项\n\n    第二个段落\n';
const INLINE_MARKS = '**Markdown**\n: 一种 *轻量级* 标记语言，见 `CommonMark`\n';
const MIXED = '1. 第一项\n2. 第二项\n\n术语\n: 紧跟列表之后的定义\n';

describe('deflist parse', () => {
  it('最小结构生成 dl > dt + dd', () => {
    const dl = parse(MIN).firstChild!;
    expect(dl.type.name).toBe('definitionList');
    expect(childTypes(dl)).toEqual(['definitionTerm', 'definitionDescription']);
    expect(dl.child(0).textContent).toBe('术语');
    expect(dl.child(1).textContent).toBe('定义内容');
    // dt 是纯行内文本块，dd 内部才包 paragraph
    expect(childTypes(dl.child(0))).toEqual(['text']);
    expect(childTypes(dl.child(1))).toEqual(['paragraph']);
  });

  it('一条术语的多条定义是平级 dd，不是嵌套', () => {
    const dl = parse(MULTI_DD).firstChild!;
    expect(childTypes(dl)).toEqual([
      'definitionTerm',
      'definitionDescription',
      'definitionDescription',
    ]);
    expect(dl.child(1).childCount).toBe(1);
    expect(dl.child(2).childCount).toBe(1);
  });

  it('多术语按 dt / dd 交替排列', () => {
    const dl = parse(MULTI_TERM).firstChild!;
    expect(childTypes(dl)).toEqual([
      'definitionTerm',
      'definitionDescription',
      'definitionTerm',
      'definitionDescription',
    ]);
    expect(dl.child(0).textContent).toBe('API');
    expect(dl.child(2).textContent).toBe('CLI');
  });

  it('dd 是块容器：列表与后续段落都嵌在 dd 内部', () => {
    const dl = parse(DD_BLOCKS).firstChild!;
    const dd = dl.child(1);
    expect(dd.type.name).toBe('definitionDescription');
    expect(childTypes(dd)).toEqual(['paragraph', 'bulletList', 'paragraph']);
    expect(childTypes(dd.child(1))).toEqual(['listItem', 'listItem']);
    expect(dd.child(2).textContent).toBe('第二个段落');
  });

  it('dt 与 dd 都保留行内标记', () => {
    const dl = parse(INLINE_MARKS).firstChild!;
    expect(dl.child(0).firstChild?.marks.map((m) => m.type.name)).toEqual(['bold']);
    const marks = dl.child(1).firstChild!.content.content
      .filter((n) => n.marks.length > 0)
      .map((n) => n.marks[0].type.name);
    expect(marks).toEqual(['italic', 'code']);
  });

  it('与有序列表混排时是并列的顶层块', () => {
    expect(childTypes(parse(MIXED))).toEqual(['orderedList', 'definitionList']);
  });

  it('普通段落与含冒号的文本不受影响', () => {
    const doc = parse('普通段落\n\n另一段 : 带冒号\n');
    expect(childTypes(doc)).toEqual(['paragraph', 'paragraph']);
    expect(doc.child(1).textContent).toBe('另一段 : 带冒号');
  });
});

describe('deflist roundtrip', () => {
  const cases: [string, string][] = [
    ['最小结构', MIN],
    ['一术语多定义', MULTI_DD],
    ['多术语空行分隔', MULTI_TERM],
    ['dd 内嵌块', DD_BLOCKS],
    ['行内标记', INLINE_MARKS],
    ['与有序列表混排', MIXED],
  ];

  it.each(cases)('%s 序列化结果与源码一致', (_name, src) => {
    expect(roundtrip(src)).toBe(src);
  });

  it.each(cases)('%s 二次往返稳定', (_name, src) => {
    const once = roundtrip(src);
    expect(roundtrip(once)).toBe(once);
  });

  it('普通段落往返不受影响', () => {
    expect(roundtrip('普通段落\n\n另一段 : 带冒号\n')).toBe('普通段落\n\n另一段 : 带冒号\n');
  });
});
