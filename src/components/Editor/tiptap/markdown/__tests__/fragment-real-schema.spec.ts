// @vitest-environment happy-dom
/**
 * serializeFragment 集成回归（使用真实编辑器 schema）。
 *
 * 背景：AI Dock 的 @ 选区引用依赖 getSelectionMarkdown → serializeFragment。
 * doc.slice() 得到的片段常常缺少外层容器：
 *  - 选区在段落内部 → 片段只有裸行内节点（无 paragraph）
 *  - 选区在表格内部 → 片段是孤立的 tableRow / tableCell（无 table）
 * 早期实现遇到这两类都会输出空串，导致「@ 一直提示没有选中内容」。
 *
 * 本文件用真实 schema 穷举文档中所有 (from, to) 选区组合，断言：
 * 只要选区里有可见文字，序列化结果就不能是空白。
 */
import { describe, it, expect } from 'vitest';
import { getSchema } from '@tiptap/core';
import { ref } from 'vue';
import { parseMarkdown } from '../parser';
import { serializeFragment } from '../serializer';
import { createEditorExtensions } from '../../editor-extensions';

function createRealSchema() {
  return getSchema(
    createEditorExtensions({
      slashMenuRef: ref(null),
      slashMenuItems: ref([]),
      slashMenuCommand: ref(() => {}),
    }),
  );
}

const MIXED_DOC = [
  '# 标题',
  '',
  '普通段落 **加粗** 文本',
  '',
  '- 列表项一',
  '- 列表项二',
  '',
  '> 引用内容',
  '',
  '```ts',
  'const a = 1;',
  '```',
  '',
  '| A | B |',
  '| --- | --- |',
  '| 1 | 2 |',
  '',
  '结尾段落',
  '',
].join('\n');

describe('serializeFragment (real schema)', () => {
  it('never returns blank for any selection containing visible text', () => {
    const schema = createRealSchema();
    const doc = parseMarkdown(schema, MIXED_DOC);
    const size = doc.content.size;
    const blanks: string[] = [];

    for (let from = 1; from <= size; from += 1) {
      for (let to = from; to <= size; to += 1) {
        const output = serializeFragment(doc.slice(from, to).content);
        const text = doc.textBetween(from, to, '\n');
        if (output.trim() === '' && text.trim() !== '') {
          blanks.push(`[${from},${to}] sel=${JSON.stringify(text)}`);
        }
      }
    }

    expect(blanks).toEqual([]);
  });

  it('serializes a selection inside a table cell', () => {
    const schema = createRealSchema();
    const doc = parseMarkdown(schema, '| A | B |\n| --- | --- |\n| 1 | 2 |\n');

    // 找到 "A" 所在位置（首行首格）。
    const text = doc.textBetween(0, doc.content.size, '\n');
    expect(text).toContain('A');
    let pos = -1;
    doc.descendants((node, nodePos) => {
      if (node.isText && node.text === 'A') {
        pos = nodePos;
        return false;
      }
      return true;
    });
    expect(pos).toBeGreaterThan(0);

    const output = serializeFragment(doc.slice(pos, pos + 1).content);
    expect(output.trim()).toBe('A');
  });

  it('serializes a selection spanning table rows', () => {
    const schema = createRealSchema();
    const doc = parseMarkdown(schema, '| A | B |\n| --- | --- |\n| 1 | 2 |\n');
    const output = serializeFragment(doc.slice(0, doc.content.size).content);
    expect(output).toContain('A');
    expect(output).toContain('B');
    expect(output).toContain('1');
    expect(output).toContain('2');
  });
});
