import type { JSONContent } from '@tiptap/core';
import type { Schema } from '@tiptap/pm/model';
import { closeHistory } from '@tiptap/pm/history';
import { EditorState } from '@tiptap/pm/state';
import type { EditorView } from '@tiptap/pm/view';

/**
 * 只需要 Tiptap Editor 的这几个成员，不写成 `Editor` 具体类型：
 * `@tiptap/vue-3` 等框架包装出的子类带泛型，直接当参数类型会互相不兼容。
 */
interface EditorLike {
  isDestroyed: boolean;
  schema: Schema;
  state: EditorState;
  view: EditorView;
}

/**
 * `@tiptap/vue-3` 的 Editor 把 `state` 覆盖成一个防抖 ref（`reactiveState`），
 * 只在 `beforeTransaction` 事件里更新。直接 `view.updateState()` 会绕过这条链路，
 * 导致 `editor.state` / `editor.commands` 仍读到旧状态——于是「重建状态」看着成功、
 * 实际撤销栈和内容都没换。这里在重建后手动补一次同步。
 */
interface ReactiveStateHolder {
  reactiveState?: { value: EditorState };
}

function syncReactiveState(editor: EditorLike, nextState: EditorState): void {
  const holder = editor as EditorLike & ReactiveStateHolder;
  if (holder.reactiveState) {
    holder.reactiveState.value = nextState;
  }
}

/**
 * 用整篇文档替换编辑器内容，同时**不写入 undo 历史**。
 *
 * 为什么不能直接用 `editor.commands.setContent()`：
 * 它内部只是 `tr.replaceWith(0, doc.content.size, 新文档)`，ProseMirror history
 * 会把这次「整篇替换」记成一次可撤销操作。后果是打开文件的流程里
 * （标签先以空 content 挂载编辑器 → 异步读盘 → 灌入内容）用户在文件里
 * 按一次 Cmd/Ctrl+Z 就把整篇内容清空成空白，再撤销也回不来。
 *
 * 这里在同一个事务上打两个 meta：
 * - `addToHistory: false` —— history 插件只更新位置映射，不记录步骤，
 *   因此这次替换不可撤销，也不会污染此前的撤销栈；
 * - `closeHistory` —— 让后续输入另起一个撤销分组，不会和替换前的旧步骤粘在一起。
 *
 * `preventUpdate: true` 与 Tiptap `setContent(content, { emitUpdate: false })` 等价：
 * 替换本身不是用户编辑，不能触发 onUpdate（否则会污染脏判定与防抖回写）。
 *
 * @returns 内容确实发生变化并已应用时返回 true；文档与目标相同则返回 false。
 */
export function replaceDocumentWithoutHistory(
  editor: EditorLike,
  document: JSONContent,
): boolean {
  if (editor.isDestroyed) return false;

  const next = editor.schema.nodeFromJSON(document);
  const { state } = editor;
  if (state.doc.eq(next)) return false;

  const tr = closeHistory(
    state.tr
      .replaceWith(0, state.doc.content.size, next)
      .setMeta('preventUpdate', true)
      .setMeta('addToHistory', false),
  );

  editor.view.dispatch(tr);
  return true;
}

/**
 * 用整篇文档替换编辑器内容，并把撤销栈**清空**。
 *
 * 与 `replaceDocumentWithoutHistory` 的区别：那个只是「本次事务不入历史」，
 * 之前的撤销栈原样保留；这里要的是「恢复到某个历史版本之后，
 * 用户按 Cmd/Ctrl+Z 不能退回到恢复前的状态」。
 *
 * prosemirror-history 没有 clear API，最可靠的做法是重建 EditorState：
 * 插件状态（含 history 的空栈）会重新初始化，而 plugins / schema 沿用现状。
 * 代价是选区、滚动锚点等自定义插件状态一并归零——调用方需要在之后
 * 重新同步大纲并接受光标回到文首。
 *
 * @returns 始终返回 true（内容相同也要重建，否则撤销栈清不掉）。
 */
export function replaceDocumentAndResetHistory(
  editor: EditorLike,
  document: JSONContent,
): boolean {
  if (editor.isDestroyed) return false;

  const next = editor.schema.nodeFromJSON(document);
  const { state } = editor;
  const nextState = EditorState.create({
    schema: editor.schema,
    doc: next,
    plugins: state.plugins,
  });

  editor.view.updateState(nextState);
  syncReactiveState(editor, nextState);
  return true;
}

interface HistoryEditorLike extends EditorLike {
  commands: { undo(): boolean; redo(): boolean };
}
type HistoryKeyEvent = Pick<
  KeyboardEvent,
  'key' | 'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey'
>;

/**
 * 接管 Cmd/Ctrl+Z（以及 Shift 重做），并且**恒返回 true 吃掉按键**。
 *
 * 只把「替换不写历史」修好还不够：history 里没有可撤销步骤时，
 * `editor.commands.undo()` 返回 false，ProseMirror 的 keymap 于是不 preventDefault，
 * WebKit 的原生 undo 会接管 contenteditable，把 DOM 恢复成内容灌入之前的样子——
 * 用户看到的仍然是「撤销一下整篇变空白」。
 *
 * @returns true 表示该按键已被处理（调用方应返回 true / 阻止默认行为）。
 */
export function handleHistoryShortcut(
  editor: HistoryEditorLike | null | undefined,
  event: HistoryKeyEvent,
): boolean {
  const mod = event.metaKey || event.ctrlKey;
  if (!mod || event.altKey) return false;
  if (event.key.toLowerCase() !== 'z') return false;
  if (!editor || editor.isDestroyed) return false;

  if (event.shiftKey) editor.commands.redo();
  else editor.commands.undo();
  return true;
}
