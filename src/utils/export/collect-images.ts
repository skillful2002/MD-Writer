import type { ExportBlock, ExportDocument, ExportInline } from './model';

function inlinesOf(block: ExportBlock): ExportInline[] {
  if (block.kind === 'paragraph' || block.kind === 'heading') return block.inlines;
  return [];
}

function childrenOf(block: ExportBlock): ExportBlock[] {
  switch (block.kind) {
    case 'blockquote':
    case 'callout':
    case 'footnoteBlock':
    case 'abbreviationBlock':
      return block.blocks;
    case 'bulletList':
    case 'orderedList':
    case 'taskList':
      return block.items.flatMap((item) => item.blocks);
    case 'table':
      return block.rows.flatMap((row) => row.cells.flatMap((cell) => cell.blocks));
    default:
      return [];
  }
}

/** 收集文档中所有图片 src（去重，排除 data: URL）。 */
export function collectImageSources(document: ExportDocument): string[] {
  const sources = new Set<string>();
  const visit = (block: ExportBlock) => {
    for (const inline of inlinesOf(block)) {
      if (inline.kind === 'image' && inline.src && !inline.src.startsWith('data:')) {
        sources.add(inline.src);
      }
    }
    for (const child of childrenOf(block)) visit(child);
  };
  for (const block of document.blocks) visit(block);
  return [...sources];
}
