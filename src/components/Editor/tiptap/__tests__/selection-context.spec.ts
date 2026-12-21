// @vitest-environment happy-dom
/**
 * serializeSelection 回归：AI 解析（悬浮菜单 AI 下拉）与 @ 引用选区时，
 * 代码块内的选区必须取「原始代码」——不套 ``` 围栏、不加转义符。
 *
 * 背景：serializeFragment 会把 doc.slice() 得到的代码块切片里的裸文本包成
 * 段落并走 escapeInline，代码中的 `=`、`\`、`[` 等字符会被加上转义符
 * （例如 SQL 的 `a = 1` 变成 `a \= 1`），与「复制代码块得到原始代码」的
 * 既有行为不一致。serializeSelection 对代码块选区直接取节点文本。
 */
import { describe, it, expect } from 'vitest';
import { getSchema } from '@tiptap/core';
import { ref } from 'vue';
import { parseMarkdown } from '../markdown/parser';
import { getSelectionPlainText, serializeSelection } from '../selection-context';
import { createEditorExtensions } from '../editor-extensions';

function createRealSchema() {
  return getSchema(
    createEditorExtensions({
      slashMenuRef: ref(null),
      slashMenuItems: ref([]),
      slashMenuCommand: ref(() => {}),
    }),
  );
}

const DOC_WITH_SQL = [
  '前文段落',
  '',
  '```sql',
  "SELECT * FROM t WHERE a = 1 AND b = '2';",
  'const re = /\\[a\\]/g;',
  '```',
  '',
  '后文段落',
  '',
].join('\n');

/** 定位 codeBlock 内容区间（供选区构造）。 */
function codeBlockRange(doc: ReturnType<typeof parseMarkdown>): { from: number; to: number } {
  let from = -1;
  let to = -1;
  doc.descendants((node, pos) => {
    if (node.type.name === 'codeBlock') {
      from = pos + 1;
      to = pos + node.nodeSize - 1;
      return false;
    }
    return true;
  });
  return { from, to };
}

describe('serializeSelection', () => {
  it('returns raw code for a selection inside a code block (no escaping)', () => {
    const schema = createRealSchema();
    const doc = parseMarkdown(schema, DOC_WITH_SQL);
    const { from, to } = codeBlockRange(doc);

    const out = serializeSelection(doc, from, to);

    // 代码原样保留：= 不转义为 \=，反斜杠序列不加倍，括号/引号不受影响。
    expect(out).toContain('WHERE a = 1');
    expect(out).toContain("b = '2'");
    expect(out).toContain('const re = /\\[a\\]/g;');
    expect(out).not.toContain('\\=');
    expect(out).not.toContain('````');
    expect(out).not.toContain('\\n');
  });

  it('returns raw code for a partial selection inside a code block', () => {
    const schema = createRealSchema();
    const doc = parseMarkdown(schema, DOC_WITH_SQL);
    const { from } = codeBlockRange(doc);
    const text = doc.textBetween(from, from + 20, '\n');

    const out = serializeSelection(doc, from, from + 20);

    expect(out).toBe(text);
    expect(out).toContain('SELECT * FROM');
  });

  it('treats a selection starting inside a code block as raw code (same rule as copy)', () => {
    const schema = createRealSchema();
    const doc = parseMarkdown(schema, DOC_WITH_SQL);
    const { from, to } = codeBlockRange(doc);

    // 选区从代码块内跨到块外：起点在代码块内 → 与复制同口径，按原始代码取。
    const out = serializeSelection(doc, from, to + 2);

    expect(out).toContain('SELECT * FROM t WHERE a = 1');
    expect(out).not.toContain('\\=');
  });

  it('keeps markdown syntax but drops backslash escapes for copy', () => {
    const schema = createRealSchema();
    const doc = parseMarkdown(
      schema,
      '# 标题\n\n普通 **加粗** 文本 a = 1 与 \\[x\\]、反斜杠 \\ 结尾\n',
    );

    const out = getSelectionPlainText(doc, 1, doc.content.size);

    expect(out).toContain('# 标题');
    expect(out).toContain('**加粗**');
    expect(out).toContain('a = 1');
    expect(out).toContain('[x]');
    expect(out).toContain('反斜杠 \\ 结尾');
    expect(out).not.toContain('\\=');
    expect(out).not.toContain('\\\\[');
    expect(out).not.toContain('\\\\');
  });

  it('still serializes non-code selections to markdown', () => {
    const schema = createRealSchema();
    const doc = parseMarkdown(schema, '# 标题\n\n普通 **加粗** 文本\n');
    const size = doc.content.size;

    const out = serializeSelection(doc, 1, size);

    expect(out).toContain('# 标题');
    expect(out).toContain('**加粗**');
  });
});
