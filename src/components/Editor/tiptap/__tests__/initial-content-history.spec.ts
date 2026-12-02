import { describe, expect, it } from 'vitest';
import { EditorState } from '@tiptap/pm/state';
import { history, undo } from '@tiptap/pm/history';
import { Schema } from '@tiptap/pm/model';

const schema = new Schema({
  nodes: {
    doc: { content: 'block+' },
    paragraph: { content: 'text*', group: 'block' },
    text: { group: 'inline' },
  },
});

/**
 * 回归：打开文件时按撤消快捷键不应清空编辑区。
 *
 * `setContent` 会派发一个替换整篇文档的事务，ProseMirror history 会把它记成
 * 一次可撤消操作；而把内容作为 EditorState 的初始 doc 则不会进入历史。
 * 这里用真实的 prosemirror-history 插件固定住这一行为差异。
 */

function paragraphDoc(text: string) {
  return schema.node('doc', null, [schema.node('paragraph', null, [schema.text(text)])]);
}

const fileText = '新打开的文件内容';

function stateWithInitialDoc() {
  return EditorState.create({
    schema,
    doc: paragraphDoc(fileText),
    plugins: [history()],
  });
}

function stateWithSetContentLikeTransaction() {
  let state = EditorState.create({ schema, plugins: [history()] });
  // 模拟 TipTap setContent：replaceWith(0, doc.content.size, 新文档)
  const tr = state.tr.replaceWith(0, state.doc.content.size, paragraphDoc(fileText).content);
  state = state.apply(tr);
  return state;
}

describe('打开文件初始内容的 undo 历史', () => {
  it('作为初始 doc 提供时，撤消命令没有可撤消步骤，内容保持不变', () => {
    const state = stateWithInitialDoc();
    expect(undo(state)).toBe(false);
    expect(state.doc.textContent).toBe(fileText);
  });

  it('若通过替换事务写入（旧做法），撤消会把整篇内容清空', () => {
    const state = stateWithSetContentLikeTransaction();
    expect(state.doc.textContent).toBe(fileText);
    expect(undo(state)).toBe(true);
  });
});
