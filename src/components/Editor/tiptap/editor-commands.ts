import type { Editor as TiptapEditor } from '@tiptap/vue-3';
import { collapseAllHeadings, expandAllHeadings } from './extensions/heading-fold';

export interface BubbleMenuActionData {
  href?: string;
}

/** 悬浮菜单「AI 解析」下拉中的一条 AI 命令。
 *  均为选区类功能：选中文字后才可用；命令 id 来自 `src/commands/registry.ts`。 */
export interface BubbleMenuAiCommand {
  id: string;
  title: string;
  icon: string;
  description: string;
}

/** 悬浮菜单 AI 下拉的命令清单（主入口「AI 解析」+ 同级选区命令）。
 *  放在此处而不是组件模板里，便于测试与后续增删命令。 */
export const BUBBLE_MENU_AI_COMMANDS: BubbleMenuAiCommand[] = [
  {
    id: 'ai.understand',
    title: 'AI 解析',
    icon: '🔍',
    description: '说明选段在讲什么、关键概念与整体逻辑结构',
  },
  {
    id: 'ai.rewrite',
    title: '润色改写',
    icon: '✍️',
    description: '润色、扩写、改语气，保持原意与 Markdown 格式',
  },
  {
    id: 'ai.translate',
    title: '翻译选区',
    icon: '🌐',
    description: '中英互译，保持 Markdown 结构与术语一致',
  },
];

/**
 * 把当前选区转换为一个围栏代码块。
 *
 * 跨多个段落选择时，各段落按换行合并进同一个代码块，而不是拆成多个代码块，
 * 因此这里直接构造 codeBlock 节点替换整块区间，而不走 toggleCodeBlock()。
 * 选区位于列表、引用等嵌套结构内时，退回内置的 toggleCodeBlock()。
 */
function convertSelectionToCodeBlock(editor: TiptapEditor): boolean {
  const { state } = editor;
  const { from, to, empty } = state.selection;
  const codeBlockType = state.schema.nodes.codeBlock;

  if (!codeBlockType) return false;
  if (empty) return editor.chain().focus().toggleCodeBlock().run();

  const $from = state.doc.resolve(from);
  const $to = state.doc.resolve(to);

  // 只处理顶层块内的选区；嵌套结构交给内置命令
  if ($from.depth !== 1 || $to.depth !== 1) {
    return editor.chain().focus().toggleCodeBlock().run();
  }

  // 选区扩展到首尾所在整块，块间文本以换行分隔后写进单个代码块
  const blockStart = $from.before(1);
  const blockEnd = $to.after(1);
  const text = state.doc.textBetween(blockStart, blockEnd, '\n', ' ');
  const codeBlock = codeBlockType.create(
    null,
    text ? state.schema.text(text) : null,
  );

  editor.view.dispatch(state.tr.replaceWith(blockStart, blockEnd, codeBlock).scrollIntoView());
  return true;
}

type ColumnAlign = 'left' | 'center' | 'right' | null;

/** 光标是否位于表格单元格内（table > row > header/cell）。 */
function isInTableCell(editor: TiptapEditor): boolean {
  const { $from } = editor.state.selection;
  for (let d = $from.depth; d > 0; d--) {
    const name = $from.node(d).type.name;
    if (name === 'tableHeader' || name === 'tableCell') return true;
  }
  return false;
}

/**
 * 设置光标所在**整列**的对齐。
 *
 * Markdown 的对齐是列级语义（由分隔行 `:---` / `:---:` / `---:` 决定），而 TipTap
 * 的 setCellAttribute 只作用于当前单元格。这里遍历表格每一行，把同一列索引的
 * 单元格 align 一起更新，保证编辑器视觉与序列化出的分隔行一致。
 */
function setColumnAlign(editor: TiptapEditor, align: ColumnAlign): boolean {
  const { state } = editor;
  const { $from } = state.selection;

  let tableDepth = -1;
  for (let d = $from.depth; d > 0; d--) {
    if ($from.node(d).type.name === 'table') {
      tableDepth = d;
      break;
    }
  }
  if (tableDepth < 0 || $from.depth < tableDepth + 2) return false;

  const tableStart = $from.before(tableDepth);
  const tableNode = $from.node(tableDepth);
  const rowStart = $from.before(tableDepth + 1);
  const rowNode = $from.node(tableDepth + 1);
  const cellPos = $from.before(tableDepth + 2);

  // 当前单元格在所在行内的列索引
  let colIndex = -1;
  let cellIdx = 0;
  let cellOffset = 0;
  rowNode.forEach((cell) => {
    if (colIndex < 0 && rowStart + 1 + cellOffset === cellPos) colIndex = cellIdx;
    cellIdx += 1;
    cellOffset += cell.nodeSize;
  });
  if (colIndex < 0) return false;

  const tr = state.tr;
  let rowOffset = 0;
  tableNode.forEach((row) => {
    let idx = 0;
    let offset = 0;
    row.forEach((cell) => {
      if (idx === colIndex) {
        const pos = tableStart + 1 + rowOffset + 1 + offset;
        tr.setNodeMarkup(pos, undefined, { ...cell.attrs, align });
      }
      idx += 1;
      offset += cell.nodeSize;
    });
    rowOffset += row.nodeSize;
  });

  if (!tr.docChanged) return false;
  editor.view.dispatch(tr);
  return true;
}

export function runBubbleMenuAction(
  editor: TiptapEditor | null,
  type: string,
  data?: BubbleMenuActionData,
) {
  if (!editor) return;
  const chain = editor.chain().focus();

  switch (type) {
    case 'bold':
      chain.toggleBold().run();
      break;
    case 'italic':
      chain.toggleItalic().run();
      break;
    case 'code':
      chain.toggleCode().run();
      break;
    case 'link':
      if (data?.href) {
        chain.setLink({ href: data.href }).run();
      }
      break;
    case 'unlink':
      chain.unsetLink().run();
      break;
    case 'h1':
      chain.toggleHeading({ level: 1 }).run();
      break;
    case 'h2':
      chain.toggleHeading({ level: 2 }).run();
      break;
    case 'h3':
      chain.toggleHeading({ level: 3 }).run();
      break;
    case 'h4':
      chain.toggleHeading({ level: 4 }).run();
      break;
    case 'paragraph':
      chain.setParagraph().run();
      break;
    // 转换为代码块：已在代码块内则还原为段落
    case 'codeBlock':
      if (editor.isActive('codeBlock')) {
        chain.setParagraph().run();
      } else {
        convertSelectionToCodeBlock(editor);
      }
      break;
    // ── 表格列/行操作 ──
    case 'table.addColumnBefore':
      chain.addColumnBefore().run();
      break;
    case 'table.addColumnAfter':
      chain.addColumnAfter().run();
      break;
    case 'table.deleteColumn':
      chain.deleteColumn().run();
      break;
    case 'table.addRowBefore':
      chain.addRowBefore().run();
      break;
    case 'table.addRowAfter':
      chain.addRowAfter().run();
      break;
    case 'table.deleteRow':
      chain.deleteRow().run();
      break;
    case 'table.toggleHeaderColumn':
      chain.toggleHeaderColumn().run();
      break;
    case 'table.toggleHeaderRow':
      chain.toggleHeaderRow().run();
      break;
    // ── 列对齐（Markdown :--- / :---: / ---:）──
    case 'table.setColumnAlign.left':
      setColumnAlign(editor, 'left');
      break;
    case 'table.setColumnAlign.center':
      setColumnAlign(editor, 'center');
      break;
    case 'table.setColumnAlign.right':
      setColumnAlign(editor, 'right');
      break;
    case 'table.setColumnAlign.none':
      setColumnAlign(editor, null);
      break;
  }
}

/**
 * 查询某个表格命令当前是否可执行（光标需位于表格单元格内）。
 * 用于在表格工具条上禁用不可用的按钮。
 */
export function canRunTableCommand(editor: TiptapEditor | null, commandId: string): boolean {
  if (!editor) return false;
  switch (commandId) {
    case 'table.addColumnBefore':
      return editor.can().addColumnBefore();
    case 'table.addColumnAfter':
      return editor.can().addColumnAfter();
    case 'table.deleteColumn':
      return editor.can().deleteColumn();
    case 'table.addRowBefore':
      return editor.can().addRowBefore();
    case 'table.addRowAfter':
      return editor.can().addRowAfter();
    case 'table.deleteRow':
      return editor.can().deleteRow();
    case 'table.toggleHeaderColumn':
      return editor.can().toggleHeaderColumn();
    case 'table.toggleHeaderRow':
      return editor.can().toggleHeaderRow();
    case 'table.setColumnAlign.left':
    case 'table.setColumnAlign.center':
    case 'table.setColumnAlign.right':
    case 'table.setColumnAlign.none':
      return isInTableCell(editor);
    default:
      return false;
  }
}

export function executeEditorCommand(editor: TiptapEditor | null, commandId: string): boolean {
  if (!editor) {
    return false;
  }

  const chain = editor.chain().focus();

  switch (commandId) {
    case 'editor.undo':
      return editor.commands.undo();
    case 'editor.redo':
      return editor.commands.redo();
    case 'editor.bold':
      return chain.toggleBold().run();
    case 'editor.italic':
      return chain.toggleItalic().run();
    case 'editor.strike':
      return chain.toggleStrike().run();
    case 'editor.highlight':
      return chain.toggleHighlight().run();
    case 'editor.code':
      return chain.toggleCode().run();
    case 'editor.heading1':
      return chain.toggleHeading({ level: 1 }).run();
    case 'editor.heading2':
      return chain.toggleHeading({ level: 2 }).run();
    case 'editor.heading3':
      return chain.toggleHeading({ level: 3 }).run();
    case 'editor.heading4':
      return chain.toggleHeading({ level: 4 }).run();
    case 'editor.heading5':
      return chain.toggleHeading({ level: 5 }).run();
    case 'editor.heading6':
      return chain.toggleHeading({ level: 6 }).run();
    case 'editor.paragraph':
      return chain.setParagraph().run();
    case 'editor.bulletList':
      return chain.toggleBulletList().run();
    case 'editor.orderedList':
      return chain.toggleOrderedList().run();
    case 'editor.taskList':
      return chain.toggleTaskList().run();
    case 'editor.blockquote':
      return chain.toggleBlockquote().run();
    case 'editor.codeBlock':
      return chain.toggleCodeBlock().run();
    case 'editor.foldAll': {
      const tr = collapseAllHeadings(editor.state);
      if (tr) editor.view.dispatch(tr);
      return !!tr;
    }
    case 'editor.unfoldAll': {
      const tr = expandAllHeadings(editor.state);
      if (tr) editor.view.dispatch(tr);
      return !!tr;
    }
    default:
      return false;
  }
}
