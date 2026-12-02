// @vitest-environment happy-dom
import { describe, it, expect, vi } from 'vitest';
import { ref } from 'vue';
import { Editor, getSchema } from '@tiptap/core';
import { useAppDomEvents, type AppDomEditorApi } from '../useAppDomEvents';
import { createEditorExtensions } from '../../components/Editor/tiptap/editor-extensions';
import { parseMarkdown } from '../../components/Editor/tiptap/markdown/parser';

/**
 * onCopy 回归：编辑器选区复制默认走 Markdown 序列化（保留标题/列表等语法）。
 * 但代码块内复制必须是「原始代码」——不套 ``` 围栏、不转义引号/反斜杠，
 * 交由 ProseMirror 默认复制处理（其取节点文本，天然无转义）。
 */
describe('useAppDomEvents.onCopy', () => {
  it('lets native copy handle selections inside a code block (no fence, no escaping)', () => {
    const extensions = createEditorExtensions({
      slashMenuRef: ref(null),
      slashMenuItems: ref([]),
      slashMenuCommand: ref(() => {}),
    });
    const doc = parseMarkdown(
      getSchema(extensions),
      '```json\n{\n  "msg": "hi"\n}\n```\n',
    );
    const editor = new Editor({ extensions, content: doc.toJSON() as never });
    const view = editor.view;
    vi.spyOn(view, 'hasFocus').mockReturnValue(true);

    // 找到 codeBlock 节点内的位置并把光标放进去。
    let codePos = -1;
    editor.state.doc.descendants((node, pos) => {
      if (node.type.name === 'codeBlock') {
        codePos = pos + 1;
        return false;
      }
      return true;
    });
    expect(codePos).toBeGreaterThan(0);
    editor.commands.setTextSelection(codePos);

    const editorRef = ref<AppDomEditorApi | null>({
      getEditorView: () => view,
      getSelectionMarkdown: () => '```json\n{\\n  \\"msg\\": \\"hi\\"\\n}\\n```\n',
    });

    const { onCopy } = useAppDomEvents({
      editorRef,
      activeViewMode: ref('editor'),
      isSourceMode: ref(false),
      isFullscreenPreview: ref(false),
      isFocusMode: () => false,
      customShortcuts: () => ({}),
      findCommandByShortcut: () => undefined,
      executeCommand: async () => false,
      clearFullscreenPreview: () => {},
      toggleFocusMode: () => {},
      showImagePasteWarning: () => {},
    });

    // 构造一个落在编辑器 DOM 内的选区，让 isSelectionInsideEditor 通过。
    const textNode = view.dom.querySelector('code')?.firstChild ?? view.dom.firstChild;
    const range = document.createRange();
    range.selectNodeContents(textNode as Node);
    const selection = document.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);

    const preventDefault = vi.fn();
    const setData = vi.fn();
    const event = { clipboardData: { setData }, preventDefault } as unknown as ClipboardEvent;

    onCopy(event);

    // 代码块内复制应放行：既不 preventDefault，也不写入自定义 Markdown。
    expect(preventDefault).not.toHaveBeenCalled();
    expect(setData).not.toHaveBeenCalled();
    editor.destroy();
  });

  it('still serializes normal text selections to markdown', () => {
    const extensions = createEditorExtensions({
      slashMenuRef: ref(null),
      slashMenuItems: ref([]),
      slashMenuCommand: ref(() => {}),
    });
    const doc = parseMarkdown(getSchema(extensions), '# 标题\n\n普通 **加粗** 文本\n');
    const editor = new Editor({ extensions, content: doc.toJSON() as never });
    const view = editor.view;
    vi.spyOn(view, 'hasFocus').mockReturnValue(true);
    editor.commands.setTextSelection({ from: 1, to: doc.content.size });

    const editorRef = ref<AppDomEditorApi | null>({
      getEditorView: () => view,
      getSelectionMarkdown: () => '# 标题\n\n普通 **加粗** 文本\n',
    });

    const { onCopy } = useAppDomEvents({
      editorRef,
      activeViewMode: ref('editor'),
      isSourceMode: ref(false),
      isFullscreenPreview: ref(false),
      isFocusMode: () => false,
      customShortcuts: () => ({}),
      findCommandByShortcut: () => undefined,
      executeCommand: async () => false,
      clearFullscreenPreview: () => {},
      toggleFocusMode: () => {},
      showImagePasteWarning: () => {},
    });

    const textNode = view.dom.querySelector('h1')?.firstChild ?? view.dom.firstChild;
    const range = document.createRange();
    range.selectNodeContents(textNode as Node);
    const selection = document.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);

    const preventDefault = vi.fn();
    const setData = vi.fn();
    onCopy({ clipboardData: { setData }, preventDefault } as unknown as ClipboardEvent);

    expect(preventDefault).toHaveBeenCalled();
    expect(setData).toHaveBeenCalledWith('text/plain', '# 标题\n\n普通 **加粗** 文本\n');
    editor.destroy();
  });
});
