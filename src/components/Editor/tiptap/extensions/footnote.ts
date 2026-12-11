/**
 * 脚注节点扩展
 *
 * - FootnoteRef：行内原子节点，渲染为上标 `[^label]`；
 *   输入规则把打出的 `[^label]` 文本转为节点；单击滚动到对应脚注块。
 * - FootnoteBlock：块容器，渲染为带标签的脚注区，内容走正常块渲染。
 *
 * Markdown 语法由 markdown/plugins/footnote.ts 插件负责解析与序列化，
 * 本扩展只负责编辑器内的渲染与交互。
 */
import { Node, mergeAttributes, InputRule } from '@tiptap/vue-3';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import { TextSelection } from '@tiptap/pm/state';

export const FootnoteRef = Node.create({
  name: 'footnoteRef',
  group: 'inline',
  inline: true,
  atom: true,

  addAttributes() {
    return {
      label: { default: '' },
    };
  },

  parseHTML() {
    return [{ tag: 'sup[data-type="footnote-ref"]' }];
  },

  renderHTML({ node, HTMLAttributes }) {
    const label = (node.attrs.label as string) || '';
    return [
      'sup',
      mergeAttributes(HTMLAttributes, {
        'data-type': 'footnote-ref',
        class: 'mk-footnote-ref',
        title: `跳转到脚注 [^${label}]`,
      }),
      `[${label}]`,
    ];
  },

  addInputRules() {
    return [
      new InputRule({
        find: /\[\^([^\s\]]+)\]$/,
        handler: ({ state, range, match }) => {
          const label = match[1]?.trim() || '';
          if (!label) return;
          state.tr.replaceWith(range.from, range.to, this.type.create({ label }));
        },
      }),
    ];
  },

  addProseMirrorPlugins() {
    return [
      new Plugin({
        key: new PluginKey('footnoteRefClick'),
        props: {
          /** 单击引用：滚动定位到同 label 的脚注块 */
          handleClick(view, pos) {
            const node = view.state.doc.nodeAt(pos);
            if (!node || node.type.name !== 'footnoteRef') return false;
            const label = node.attrs.label as string;
            let target = -1;
            view.state.doc.descendants((n, offset) => {
              if (
                target < 0 &&
                n.type.name === 'footnoteBlock' &&
                (n.attrs.label as string) === label
              ) {
                target = offset;
              }
              return target < 0;
            });
            if (target < 0) return false;
            const tr = view.state.tr.setSelection(
              TextSelection.near(view.state.doc.resolve(target + 1)),
            );
            tr.scrollIntoView();
            view.dispatch(tr);
            return true;
          },
        },
      }),
    ];
  },
});

export const FootnoteBlock = Node.create({
  name: 'footnoteBlock',
  group: 'block',
  content: 'block*',
  defining: true,

  addAttributes() {
    return {
      label: { default: '' },
    };
  },

  parseHTML() {
    return [{ tag: 'div[data-type="footnote-block"]' }];
  },

  renderHTML({ node, HTMLAttributes }) {
    const label = (node.attrs.label as string) || '';
    // content hole 必须是所在元素的唯一子节点，故包进独立 body div
    return [
      'div',
      mergeAttributes(HTMLAttributes, {
        'data-type': 'footnote-block',
        class: 'mk-footnote-block',
      }),
      ['span', { class: 'mk-footnote-label' }, `[^${label}]:`],
      ['div', { class: 'mk-footnote-body' }, 0],
    ];
  },
});
