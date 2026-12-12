/**
 * Emoji 短码（`:smile:`）
 *
 * 用行内 atom 节点承载：markdown 里始终是 `:shortcode:` 字面文本，
 * 编辑器里渲染为 Emoji 字形，因此往返保真、导出也只输出短码。
 */
import type { Schema } from '@tiptap/pm/model';
import type Token from 'markdown-it/lib/token.mjs';
import type { MarkdownParseState } from '../parser';
import type { MarkdownSerializerState, NodeSerializer } from '../serializer';
import type { MarkdownSyntaxPlugin } from './index';
import { EMOJI_CODE_PATTERN, emojiFor } from '../../../../../utils/emoji-shortcodes';

const EMOJI_RE = /:([a-z0-9_+-]+):/gi;

/** 把一段文本里的已知短码拆成 text + emoji 节点。 */
function parseEmojiText(state: MarkdownParseState, content: string): boolean {
  EMOJI_RE.lastIndex = 0;
  let lastIndex = 0;
  let matched = false;
  let match: RegExpExecArray | null;

  while ((match = EMOJI_RE.exec(content)) !== null) {
    const code = match[1];
    if (!EMOJI_CODE_PATTERN.test(code) || !emojiFor(code)) continue;
    if (match.index > lastIndex) state.addText(content.slice(lastIndex, match.index));
    state.addNode(state.schema.nodes.emoji, { shortcode: code });
    lastIndex = match.index + match[0].length;
    matched = true;
  }
  // 关键：未命中时绝不能碰 state。拦截器返回 false 后解析器会按普通 text
  // 再处理同一 token，提前 addText 会让文本被写两遍（曾导致冒号文本重复）。
  if (matched && lastIndex < content.length) state.addText(content.slice(lastIndex));
  return matched;
}

export function emojiInlineInterceptor(schema: Schema) {
  if (!schema.nodes.emoji) return null;
  return (state: MarkdownParseState, token: Token): boolean => {
    if (token.type !== 'text' || !token.content.includes(':')) return false;
    return parseEmojiText(state, token.content);
  };
}

export const emojiNodeSerializers: Record<string, NodeSerializer> = {
  emoji(state: MarkdownSerializerState, node) {
    state.write(`:${node.attrs.shortcode}:`);
  },
};

export const emojiMarkdownPlugin: MarkdownSyntaxPlugin = {
  name: 'emoji',
  inlineInterceptor: emojiInlineInterceptor,
  nodeSerializers: emojiNodeSerializers,
};
