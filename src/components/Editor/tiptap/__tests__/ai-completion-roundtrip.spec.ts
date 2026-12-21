import { EditorState, TextSelection } from '@tiptap/pm/state';
import { describe, expect, it } from 'vitest';
import { serializeMarkdown } from '../markdown/serializer';
import { createMarkdownCompatSchema } from '../markdown/compat-schema';
import { buildCompletionContext, sanitizeCompletion } from '../ai-completion-context';

const schema = createMarkdownCompatSchema();

/**
 * 多行补全接受后：代码块语言属性不变，序列化结果仍可按 Markdown 往返。
 * 这里模拟插件的 tr.insertText 路径，不启动真实编辑器和 decoration。
 */
describe('AI 多行补全与 Markdown 往返', () => {
  it('正文单行补全插入段落不引入 Markdown 结构', () => {
    const text = '今天天气';
    const node = schema.nodes.paragraph.create(null, [schema.text(text)]);
    const doc = schema.nodes.doc.create(null, [node]);
    const state = EditorState.create({ schema, doc });
    const positioned = state.apply(
      state.tr.setSelection(TextSelection.near(state.doc.resolve(2 + text.length), -1)),
    );
    const context = buildCompletionContext(positioned, 'markdown', 4000);
    expect(context?.kind).toBe('markdown');

    // 插件对正文用 maxLines=1 清洗，模型即便输出多行也只留首行。
    const ghost = sanitizeCompletion('很好\n# 不该出现的标题', context!.prefix, { maxLines: 1 });
    expect(ghost).toBe('很好');

    const inserted = positioned.apply(positioned.tr.insertText(ghost!, positioned.selection.from));
    const markdown = serializeMarkdown(inserted.doc);
    expect(markdown.trim()).toBe('今天天气很好');
    expect(markdown).not.toContain('#');
  });

  it('多行 ghost text 插入代码块后语言与内容保真', () => {
    const code = 'const a = 1;\n';
    const node = schema.nodes.codeBlock.create({ language: 'typescript' }, [schema.text(code)]);
    const doc = schema.nodes.doc.create(null, [node]);
    const state = EditorState.create({ schema, doc });
    const cursor = state.tr.setSelection(
      TextSelection.near(state.doc.resolve(2 + code.length), -1),
    );
    const positioned = state.apply(cursor);

    const context = buildCompletionContext(positioned, 'code', 4000);
    expect(context?.language).toBe('typescript');

    const ghost = sanitizeCompletion('```ts\nconst b = 2;\nconsole.log(b);\n```', context!.prefix);
    expect(ghost).toBe('const b = 2;\nconsole.log(b);');

    const inserted = positioned.apply(positioned.tr.insertText(ghost!, positioned.selection.from));
    const markdown = serializeMarkdown(inserted.doc);

    expect(markdown).toContain('```typescript');
    expect(markdown).toContain('const b = 2;');
    expect(markdown).toContain('console.log(b);');
    expect(inserted.doc.firstChild?.attrs.language).toBe('typescript');
  });
});
