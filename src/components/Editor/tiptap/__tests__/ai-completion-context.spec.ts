import type { Node as PMNode } from '@tiptap/pm/model';
import { EditorState, TextSelection } from '@tiptap/pm/state';
import { describe, expect, it } from 'vitest';
import { buildCompletionContext, sanitizeCompletion } from '../ai-completion-context';
import { createMarkdownCompatSchema } from '../markdown/compat-schema';

const schema = createMarkdownCompatSchema();

function codeState(code: string, offset: number, language = 'typescript'): EditorState {
  const node: PMNode = schema.nodes.codeBlock.create(
    { language },
    code ? [schema.text(code)] : [],
  );
  const doc = schema.nodes.doc.create(null, [node]);
  const state = EditorState.create({ schema, doc });
  if (!code) return state;
  return state.apply(
    state.tr.setSelection(TextSelection.create(state.doc, Math.min(offset, 2 + code.length))),
  );
}

function stateAt(doc: PMNode, pos: number): EditorState {
  const state = EditorState.create({ schema, doc });
  return state.apply(state.tr.setSelection(TextSelection.near(state.doc.resolve(pos), -1)));
}

function blockState(block: PMNode, textLength: number): EditorState {
  return stateAt(schema.nodes.doc.create(null, [block]), 2 + textLength);
}

function paragraphState(text: string): EditorState {
  return blockState(schema.nodes.paragraph.create(null, [schema.text(text)]), text.length);
}

describe('buildCompletionContext', () => {
  it('extracts code context with prefix/suffix around cursor', () => {
    const state = codeState('const a = 1;\nconst b = 2;', 14);
    const context = buildCompletionContext(state, 'code', 24);
    expect(context).not.toBeNull();
    expect(context!.kind).toBe('code');
    expect(context!.language).toBe('typescript');
    expect(context!.prefix).toContain('a = 1');
    expect(context!.suffix).toContain('b = 2');
    expect(context!.prefix.length + context!.suffix.length).toBeLessThanOrEqual(24);
  });

  it('extracts markdown paragraph context for markdown/both scopes', () => {
    const state = paragraphState('hello world');
    const context = buildCompletionContext(state, 'markdown', 4000);
    expect(context?.kind).toBe('markdown');
    expect(context?.blockType).toBe('paragraph');
    expect(context?.prefix).toBe('hello world');
    expect(buildCompletionContext(state, 'both', 4000)).not.toBeNull();
    expect(buildCompletionContext(state, 'code', 4000)).toBeNull();
  });

  it('extracts heading and list item block types', () => {
    const heading = blockState(
      schema.nodes.heading.create({ level: 2 }, [schema.text('Title')]),
      5,
    );
    expect(buildCompletionContext(heading, 'markdown', 4000)?.blockType).toBe('heading');

    const listItem = schema.nodes.listItem.create(null, [
      schema.nodes.paragraph.create(null, [schema.text('item text')]),
    ]);
    const doc = schema.nodes.doc.create(null, [listItem]);
    const state = stateAt(doc, 3 + 'item text'.length);
    expect(buildCompletionContext(state, 'markdown', 4000)?.blockType).toBe('listItem');
  });

  it('does not trigger in excluded raw blocks or inline code', () => {
    const math = blockState(schema.nodes.mathBlock.create(null, [schema.text('x=1')]), 3);
    expect(buildCompletionContext(math, 'both', 4000)).toBeNull();

    const frontmatter = blockState(
      schema.nodes.frontmatter.create(null, [schema.text('title: x')]),
      8,
    );
    expect(buildCompletionContext(frontmatter, 'both', 4000)).toBeNull();

    const codeMark = blockState(
      schema.nodes.paragraph.create(null, [
        schema.text('const', [schema.marks.code.create()]),
      ]),
      5,
    );
    expect(buildCompletionContext(codeMark, 'both', 4000)).toBeNull();
  });

  it('does not trigger in very short markdown text', () => {
    expect(buildCompletionContext(paragraphState('a'), 'markdown', 4000)).toBeNull();
  });

  it('does not trigger in empty code blocks', () => {
    expect(buildCompletionContext(codeState('', 0), 'code', 4000)).toBeNull();
  });

  it('does not trigger with a non-empty selection', () => {
    const state = codeState('abc', 1);
    const selected = state.apply(
      state.tr.setSelection(TextSelection.create(state.doc, 2, 4)),
    );
    expect(buildCompletionContext(selected, 'code', 4000)).toBeNull();
  });
});

describe('sanitizeCompletion', () => {
  it('removes fenced code wrappers', () => {
    expect(sanitizeCompletion('```ts\nconst x = 1;\n```', '')).toBe('const x = 1;');
  });

  it('removes echoed prefix and keeps only first line', () => {
    expect(sanitizeCompletion('const a = 1;\nconst b = 2;', 'const a = 1;')).toBe('const b = 2;');
  });

  it('keeps multiple lines and trims trailing whitespace', () => {
    expect(sanitizeCompletion('const b = 2;  \nconsole.log(b);\n', '')).toBe(
      'const b = 2;\nconsole.log(b);',
    );
  });

  it('removes echoed suffix and enforces limits', () => {
    expect(
      sanitizeCompletion('console.log(b);\nconst c = 3;', '', {
        suffix: '\nconst c = 3;',
      }),
    ).toBe('console.log(b);');
    expect(
      sanitizeCompletion('a\nb\nc\nd', '', { maxLines: 2 }),
    ).toBe('a\nb');
    expect(sanitizeCompletion('abcdef', '', { maxChars: 3 })).toBe('abc');
  });

  it('returns null for empty output', () => {
    expect(sanitizeCompletion('  \n', '')).toBeNull();
  });
});
