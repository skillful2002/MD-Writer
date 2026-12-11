/**
 * 缩写扩展
 *
 * - Abbr：行内 mark（attrs.title 为全称），渲染为带虚线下划线的 `abbr`，
 *   悬停显示全称；文本本身可正常编辑与选取；
 * - AbbreviationBlock：块容器，对应定义行 `*[标签]: 全称`，渲染为词条式
 *   的定义块（标签 + 全称），全称内容走正常块渲染。
 *
 * Markdown 语法由 markdown/plugins/abbr.ts 插件负责解析与序列化，
 * 本扩展只负责编辑器内的渲染。
 */
import { Mark, Node, mergeAttributes } from '@tiptap/vue-3';

export const Abbr = Mark.create({
  name: 'abbr',

  addAttributes() {
    return {
      title: { default: '' },
    };
  },

  parseHTML() {
    return [{ tag: 'abbr' }];
  },

  renderHTML({ HTMLAttributes }) {
    return ['abbr', mergeAttributes(HTMLAttributes, { class: 'mk-abbr' }), 0];
  },
});

export const AbbreviationBlock = Node.create({
  name: 'abbreviationBlock',
  group: 'block',
  content: 'block*',
  defining: true,

  addAttributes() {
    return {
      label: { default: '' },
    };
  },

  parseHTML() {
    return [{ tag: 'div[data-type="abbreviation-block"]' }];
  },

  renderHTML({ node, HTMLAttributes }) {
    const label = (node.attrs.label as string) || '';
    // content hole 必须是所在元素的唯一子节点，故包进独立 body div
    return [
      'div',
      mergeAttributes(HTMLAttributes, {
        'data-type': 'abbreviation-block',
        class: 'mk-abbreviation-block',
      }),
      ['span', { class: 'mk-abbreviation-label' }, `${label}:`],
      ['div', { class: 'mk-abbreviation-body' }, 0],
    ];
  },
});
