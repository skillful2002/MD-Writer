/**
 * 表格扩展配置
 *
 * 使用 TipTap 官方表格扩展，支持：
 * - 可编辑单元格
 * - Tab/Shift+Tab 单元格导航
 * - 表头行
 * - 列对齐（align 属性，对应 Markdown 分隔行的 :--- / :---: / ---:）
 */
import { Table } from '@tiptap/extension-table';
import TableRow from '@tiptap/extension-table-row';
import TableHeader from '@tiptap/extension-table-header';
import TableCell from '@tiptap/extension-table-cell';

/**
 * 单元格列对齐属性。Markdown 的对齐是**列级**语义（由分隔行决定），但 ProseMirror
 * 没有列节点，因此把对齐存到该列每个单元格上；序列化时读表头行还原分隔行标记。
 * DOM 侧用 `data-align` 承载，避免与 `text-align` 内联样式互相干扰。
 */
const cellAlignAttribute = {
  default: null,
  parseHTML: (element: HTMLElement) => element.getAttribute('data-align'),
  renderHTML: (attributes: Record<string, unknown>) =>
    attributes.align ? { 'data-align': String(attributes.align) } : {},
};

export const CustomTable = Table.configure({
  resizable: false,
  renderWrapper: true,
  HTMLAttributes: {
    class: 'mk-table',
  },
});

export const CustomTableRow = TableRow.configure({
  HTMLAttributes: {},
});

export const CustomTableHeader = TableHeader.extend({
  addAttributes() {
    return {
      ...this.parent?.(),
      align: cellAlignAttribute,
    };
  },
});

export const CustomTableCell = TableCell.extend({
  addAttributes() {
    return {
      ...this.parent?.(),
      align: cellAlignAttribute,
    };
  },
});
