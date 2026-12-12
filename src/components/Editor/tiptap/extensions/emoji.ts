/**
 * Emoji 短码节点：输入 `:smile:` 立即渲染为 😄，底层 Markdown 仍是 `:smile:`。
 */
import { Node, mergeAttributes } from '@tiptap/vue-3';
import { InputRule } from '@tiptap/core';
import { emojiFor } from '../../../../utils/emoji-shortcodes';

export const Emoji = Node.create({
  name: 'emoji',
  group: 'inline',
  inline: true,
  atom: true,
  selectable: false,

  addAttributes() {
    return {
      shortcode: {
        default: '',
        parseHTML: (element: HTMLElement) => element.getAttribute('data-emoji') || '',
        renderHTML: (attributes: Record<string, unknown>) =>
          attributes.shortcode ? { 'data-emoji': String(attributes.shortcode) } : {},
      },
    };
  },

  parseHTML() {
    return [{ tag: 'span[data-emoji]' }];
  },

  renderHTML({ node, HTMLAttributes }) {
    const glyph = emojiFor(String(node.attrs.shortcode)) || `:${node.attrs.shortcode}:`;
    return [
      'span',
      mergeAttributes(HTMLAttributes, {
        'data-type': 'emoji',
        class: 'mk-emoji',
        title: `:${node.attrs.shortcode}:`,
      }),
      glyph,
    ];
  },

  addInputRules() {
    return [
      new InputRule({
        // 仅匹配已知短码，避免把普通冒号文本（如时间 12:30:00）误转。
        find: /:([a-z0-9_+-]+):$/i,
        handler: ({ state, range, match }) => {
          const code = match[1];
          if (!emojiFor(code)) return;
          state.tr.replaceWith(range.from, range.to, this.type.create({ shortcode: code }));
        },
      }),
    ];
  },
});
