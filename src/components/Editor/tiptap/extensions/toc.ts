/**
 * `[TOC]` 目录节点：只显示目录，不存储正文内容。
 * 点击条目跳转到对应标题；文档变化时重建目录。
 */
import { Node, mergeAttributes } from '@tiptap/vue-3';
import type { Node as PMNode } from '@tiptap/pm/model';
import { slugifyHeading } from '../../../../utils/heading-id';

interface HeadingEntry {
  text: string;
  level: number;
  pos: number;
}

function collectHeadings(doc: PMNode): HeadingEntry[] {
  const entries: HeadingEntry[] = [];
  doc.descendants((node, pos) => {
    if (node.type.name === 'heading') {
      entries.push({ text: node.textContent, level: Number(node.attrs.level) || 1, pos });
    }
  });
  return entries;
}

export const TableOfContents = Node.create({
  name: 'tocBlock',
  group: 'block',
  atom: true,
  selectable: true,
  isolating: true,

  parseHTML() {
    return [{ tag: 'div[data-type="toc"]' }];
  },

  renderHTML({ HTMLAttributes }) {
    return [
      'div',
      mergeAttributes(HTMLAttributes, { 'data-type': 'toc', class: 'mk-toc' }),
    ];
  },

  addNodeView() {
    return ({ editor }) => {
      const dom = document.createElement('div');
      dom.className = 'mk-toc';

      const header = document.createElement('div');
      header.className = 'mk-toc-header';
      header.textContent = '目录';
      dom.appendChild(header);

      const list = document.createElement('div');
      list.className = 'mk-toc-list';
      dom.appendChild(list);

      function renderToc() {
        list.replaceChildren();
        const headings = collectHeadings(editor.state.doc);
        if (headings.length === 0) {
          const empty = document.createElement('span');
          empty.className = 'mk-toc-empty';
          empty.textContent = '（暂无标题）';
          list.appendChild(empty);
          return;
        }

        const minLevel = Math.min(...headings.map((entry) => entry.level));
        const used = new Set<string>();
        for (const entry of headings) {
          const item = document.createElement('button');
          item.type = 'button';
          item.className = 'mk-toc-item';
          item.style.paddingLeft = `${(entry.level - minLevel) * 14}px`;
          item.textContent = entry.text || '（无标题）';
          const base = slugifyHeading(entry.text);
          let id = base;
          let index = 1;
          while (used.has(id)) id = `${base}-${index++}`;
          used.add(id);
          item.title = `#${id}`;
          item.addEventListener('click', (event) => {
            event.preventDefault();
            event.stopPropagation();
            editor.chain().focus().setTextSelection(entry.pos + 1).scrollIntoView().run();
          });
          list.appendChild(item);
        }
      }

      renderToc();

      return {
        dom,
        contentDOM: undefined,
        update() {
          renderToc();
          return true;
        },
        stopEvent(event: Event) {
          return event.type === 'mousedown' || event.type === 'click';
        },
        ignoreMutation() {
          return true;
        },
      };
    };
  },
});
