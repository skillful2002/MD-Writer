import type { Ref } from 'vue';
import { onMounted, onUnmounted } from 'vue';
import type { CommandDefinition } from '../commands/registry';

export interface AppDomEditorApi {
  getEditorView?: () => {
    hasFocus: () => boolean;
    dom?: HTMLElement;
    /** ProseMirror EditorState；用于判断选区是否位于代码块内。 */
    state?: {
      selection: { from: number; to: number; empty: boolean };
      doc: {
        resolve: (pos: number) => {
          parent: { type: { name: string; spec?: { code?: boolean } } };
        };
      };
    };
  } | null;
  getSelectionMarkdown?: () => string;
}

export interface AppDomEventsOptions {
  editorRef: Ref<AppDomEditorApi | null>;
  activeViewMode: Ref<'editor' | 'image'>;
  isSourceMode: Ref<boolean>;
  isFullscreenPreview: Ref<boolean>;
  isFocusMode: () => boolean;
  customShortcuts: () => Record<string, string>;
  findCommandByShortcut: (
    event: KeyboardEvent,
    customShortcuts: Record<string, string>,
  ) => CommandDefinition | undefined;
  executeCommand: (commandId: string, source: 'shortcut') => Promise<boolean>;
  clearFullscreenPreview: () => void;
  toggleFocusMode: () => void | Promise<void>;
  showImagePasteWarning: (message: string) => void;
}

export function useAppDomEvents(options: AppDomEventsOptions) {
  /** 当前 DOM 选区是否位于编辑器内部（用于排除在 AI 面板等区域拖选后复制）。 */
  function isSelectionInsideEditor(view: { dom?: HTMLElement }): boolean {
    const dom = view.dom;
    if (!dom) {
      return false;
    }
    const selection = document.getSelection();
    if (!selection || selection.rangeCount === 0) {
      return false;
    }
    const { anchorNode, focusNode } = selection;
    if (!anchorNode || !focusNode) {
      return false;
    }
    return dom.contains(anchorNode) && dom.contains(focusNode);
  }

  /** 选区（或光标所在处）是否位于代码块内。 */
  function isSelectionInCodeBlock(view: {
    state?: {
      selection: { from: number; to: number; empty: boolean };
      doc: {
        resolve: (pos: number) => {
          parent: { type: { name: string; spec?: { code?: boolean } } };
        };
      };
    };
  }): boolean {
    const state = view.state;
    if (!state) return false;
    const { from, to } = state.selection;
    try {
      const start = state.doc.resolve(from).parent;
      const end = state.doc.resolve(to).parent;
      const isCode = (p: typeof start) =>
        p.type.name === 'codeBlock' || p.type.spec?.code === true;
      return isCode(start) || isCode(end);
    } catch {
      return false;
    }
  }

  function onCopy(event: ClipboardEvent) {
    if (
      !options.editorRef.value ||
      options.isSourceMode.value ||
      options.activeViewMode.value !== 'editor'
    ) {
      return;
    }

    const view = options.editorRef.value.getEditorView?.();
    if (!view || !view.hasFocus()) return;
    // hasFocus 可能滞后；且 getSelectionMarkdown 会在失焦时回退到记忆选区，
    // 因此必须确认实际 DOM 选区在编辑器内，才接管复制。
    // 否则在 AI 对话面板里拖选文字复制会被错误替换成旧的编辑器选区内容。
    if (!isSelectionInsideEditor(view)) return;

    // 代码块内复制应得到「原始代码」：不套 ``` 围栏、不转义引号/反斜杠等字符。
    // 这里放行给 ProseMirror 的默认复制处理（它取节点文本，天然无转义）。
    if (isSelectionInCodeBlock(view)) return;

    const markdown = options.editorRef.value.getSelectionMarkdown?.() || '';
    if (!markdown) return;
    event.clipboardData?.setData('text/plain', markdown);
    event.preventDefault();
  }

  const handleImagePasteWarning = (event: Event) => {
    const detail = (event as CustomEvent).detail as string | undefined;
    if (detail) {
      options.showImagePasteWarning(detail);
    }
  };

  async function handleKeyDown(event: KeyboardEvent) {
    const target = event.target as HTMLElement | null;
    if (target?.closest('[data-shortcut-capture="true"]')) {
      return;
    }

    const command = options.findCommandByShortcut(event, options.customShortcuts());
    if (command) {
      if (
        target?.closest('.tiptap-editor') &&
        (command.id === 'editor.undo' || command.id === 'editor.redo')
      ) {
        return;
      }

      const handled = await options.executeCommand(command.id, 'shortcut');
      if (handled) {
        event.preventDefault();
        return;
      }
    }

    if (event.key === 'Escape') {
      if (options.isFullscreenPreview.value) {
        options.clearFullscreenPreview();
      } else if (options.isFocusMode()) {
        await options.toggleFocusMode();
      }
    }
  }

  onMounted(() => {
    document.addEventListener('copy', onCopy);
    window.addEventListener('image-paste-warning', handleImagePasteWarning as EventListener);
    window.addEventListener('keydown', handleKeyDown);
  });

  onUnmounted(() => {
    document.removeEventListener('copy', onCopy);
    window.removeEventListener('keydown', handleKeyDown);
    window.removeEventListener('image-paste-warning', handleImagePasteWarning as EventListener);
  });

  return {
    handleKeyDown,
    onCopy,
  };
}
