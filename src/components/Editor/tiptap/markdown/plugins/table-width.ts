/**
 * 表格列宽（Markdown 往返保真）
 *
 * 标准 Markdown 没有列宽语法，Tiptap 拖拽产生的 `colwidth` 若只存在 ProseMirror
 * 节点里，保存成 Markdown 后再打开就会丢失。这里用前置 HTML 注释记录列宽：
 *
 *   <!-- md-writer-cols: 120,80,90 -->
 *   | A | B |
 *   | --- | --- |
 *   | 1 | 2 |
 *
 * 预处理摘掉注释并按表格顺序存数；解析表格单元格时按列号回填 colwidth；
 * 序列化时若表格定义了 colwidth 则在表格前写回注释。
 */
import type { Schema } from '@tiptap/pm/model';
import type { MarkdownParseState } from '../parser';
import type { MarkdownSyntaxPlugin, Preprocessor } from './index';

export const COLS_PLACEHOLDER = 'md-writer-cols';
const COLS_RE = /^[ \t]*<!--\s*md-writer-cols:\s*([0-9,\s]+?)\s*-->[ \t]*$/i;

interface TableWidthData {
  widths: number[][];
  cursor: number;
  col: number;
}

function data(state: MarkdownParseState): TableWidthData {
  if (!state.pluginData.tableWidth) {
    state.pluginData.tableWidth = { widths: [], cursor: -1, col: 0 };
  }
  return state.pluginData.tableWidth as TableWidthData;
}

export function tableWidthPreprocessor(schema: Schema): Preprocessor<TableWidthData> | null {
  if (!schema.nodes.tableCell) return null;
  return {
    name: 'tableWidth',
    preprocess({ content }) {
      const widths: number[][] = [];
      const lines = content.split('\n').map((line) => {
        const match = COLS_RE.exec(line);
        if (!match) return line;
        widths.push(
          match[1]
            .split(',')
            .map((value) => parseInt(value.trim(), 10))
            .filter((value) => Number.isFinite(value) && value > 0),
        );
        return '';
      });
      return { content: lines.join('\n'), data: { widths, cursor: -1, col: 0 } };
    },
  };
}

/** 进入一张表格：指向下一组列宽，列号归零。 */
export function beginTableWidths(state: MarkdownParseState): void {
  const store = data(state);
  store.cursor += 1;
  store.col = 0;
}

/** 当前单元格的列宽（没有则为 null），并把列号 +1。 */
export function nextCellWidth(state: MarkdownParseState): number[] | null {
  const store = data(state);
  const width = store.widths[store.cursor]?.[store.col];
  store.col += 1;
  return width ? [width] : null;
}

export function clearTableWidths(state: MarkdownParseState): void {
  data(state).col = 0;
}

/**
 * 生成表格前置列宽注释。传入表格节点，读取第一行各单元格的 colwidth。
 * 用结构化类型避免依赖具体 PMNode 类型，便于纯函数单测。
 */
export function tableWidthComment(rows: Array<Array<{ colwidth?: unknown }>>): string {
  const first = rows[0] ?? [];
  const widths = first.map((cell) =>
    Array.isArray(cell.colwidth) && typeof cell.colwidth[0] === 'number' ? cell.colwidth[0] : 0,
  );
  if (widths.length === 0 || widths.every((width) => width === 0)) return '';
  return `<!-- ${COLS_PLACEHOLDER}: ${widths.join(',')} -->\n`;
}

export const tableWidthMarkdownPlugin: MarkdownSyntaxPlugin = {
  name: 'tableWidth',
  preprocessor: tableWidthPreprocessor,
};
