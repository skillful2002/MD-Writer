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
  /** 收起全部标题。 */
  collapseAllHeadings?: () => boolean;
  /** 展开全部标题。 */
  expandAllHeadings?: () => boolean;
};

export type AppEditorUpdatePayload = {
  wordCount?: number;
  cursor?: { line: number; col: number };
  selectionText?: string;
  outline?: OutlineItem[];
  /** 大纲反向高亮：当前视口顶部对应的标题 pos。 */
  activeOutlinePos?: number | null;
};

export function useAppEditorState() {
  const editorRef = ref<AppEditorExpose | null>(null);
  const stats = reactive({
    wordCount: 0,
    cursor: { line: 1, col: 1 },
    selectionText: '',
  });
  const outlineItems = ref<OutlineItem[]>([]);
  const activeOutlinePos = ref<number | null>(null);

  function handleEditorUpdate(data: AppEditorUpdatePayload) {
    if (data.wordCount !== undefined) stats.wordCount = data.wordCount;
    if (data.cursor) stats.cursor = data.cursor;
    if (data.selectionText !== undefined) stats.selectionText = data.selectionText;
    if (data.outline) {
      outlineItems.value = data.outline;
      // 切换文档或删除标题后旧 pos 已失效，清掉避免高亮残留；后续滚动会上报新的值
      if (activeOutlinePos.value !== null && !data.outline.some((i) => i.pos === activeOutlinePos.value)) {
        activeOutlinePos.value = null;
      }
    }
    if (data.activeOutlinePos !== undefined) activeOutlinePos.value = data.activeOutlinePos;
  }

  function scrollToHeading(pos: number) {
    activeOutlinePos.value = pos;
    editorRef.value?.scrollToPos(pos);
  }

  /** 收起全部标题（经编辑器扩展）。 */
  function collapseAllHeadings() {
    return editorRef.value?.collapseAllHeadings?.() ?? false;
  }

  /** 展开全部标题（经编辑器扩展）。 */
  function expandAllHeadings() {
    return editorRef.value?.expandAllHeadings?.() ?? false;
  }

  return {
    editorRef,
    stats,
    outlineItems,
    activeOutlinePos,
    handleEditorUpdate,
    scrollToHeading,
    collapseAllHeadings,
    expandAllHeadings,
  };
}
