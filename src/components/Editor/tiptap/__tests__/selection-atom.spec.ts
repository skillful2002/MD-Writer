import type { Node as PMNode } from '@tiptap/pm/model';
import { EditorState, TextSelection } from '@tiptap/pm/state';
import { describe, expect, it } from 'vitest';
import { createMarkdownCompatSchema } from '../markdown/compat-schema';

const schema = createMarkdownCompatSchema();

/** 回归：ProseMirror 的 TextNode 也带 isAtom=true，atom 判定必须先排除文本节点。 */
describe('selection atom detection', () => {
  it('text nodes are atom leaves but must not block completion', () => {
    const text = 'hello world';
    const block: PMNode = schema.nodes.paragraph.create(null, [schema.text(text)]);
    const doc = schema.nodes.doc.create(null, [block]);
    const state = EditorState.create({ schema, doc });
    const positioned = state.apply(
      state.tr.setSelection(TextSelection.near(state.doc.resolve(2 + text.length), -1)),
    );
    const { $from } = positioned.selection;

    expect($from.parent.type.name).toBe('paragraph');
    expect($from.nodeBefore?.isText).toBe(true);
    expect($from.nodeBefore?.isAtom).toBe(true);
  });
});
