import { reactive, ref } from 'vue';
import type { Node as PMNode } from '@tiptap/pm/model';
import type { EditorView } from '@tiptap/pm/view';
import type { SidebarOutlineItem } from '../components/Editor/SidebarOutlinePanel.vue';

export type OutlineItem = SidebarOutlineItem;

export type AppEditorExpose = {
  scrollToPos: (pos: number) => void;
  openSearch: (showReplace?: boolean) => void;
  /** 按源码行号定位光标，并把该行滚动到视口约 40% 高度处。 */
  gotoLine?: (line: number) => void;
  getContent?: () => string;
  getDoc?: () => PMNode | null;
  getSelectionMarkdown?: () => string;
  /** 插入 Markdown 文本：有选区则替换，无选区则插入到光标处。 */
  insertMarkdown?: (markdown: string) => Promise<boolean>;
  getEditorView: () => EditorView | null;
  hasFocus?: () => boolean;
  focus: () => void;
  executeCommand?: (commandId: string) => boolean;
};

export type AppEditorUpdatePayload = {
  wordCount?: number;
  cursor?: { line: number; col: number };
  selectionText?: string;
  outline?: OutlineItem[];
};

export function useAppEditorState() {
  const editorRef = ref<AppEditorExpose | null>(null);
  const stats = reactive({
    wordCount: 0,
    cursor: { line: 1, col: 1 },
    selectionText: '',
  });
  const outlineItems = ref<OutlineItem[]>([]);

  function handleEditorUpdate(data: AppEditorUpdatePayload) {
    if (data.wordCount !== undefined) stats.wordCount = data.wordCount;
    if (data.cursor) stats.cursor = data.cursor;
    if (data.selectionText !== undefined) stats.selectionText = data.selectionText;
    if (data.outline) outlineItems.value = data.outline;
  }

  function scrollToHeading(pos: number) {
    editorRef.value?.scrollToPos(pos);
  }

  return {
    editorRef,
    stats,
    outlineItems,
    handleEditorUpdate,
    scrollToHeading,
  };
}
