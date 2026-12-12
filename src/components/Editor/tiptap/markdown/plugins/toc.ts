/**
 * `[TOC]` 目录占位语法
 *
 * 语法：独占一行的 `[TOC]`（大小写不敏感，允许首尾空白）。
 * 解析：preprocessor 把该行替换为注释占位，token interceptor 在段落位置还原为
 *       atom 节点 tocBlock；序列化时原样输出 `[TOC]`。
 */
import type { Schema } from '@tiptap/pm/model';
import type Token from 'markdown-it/lib/token.mjs';
import type { MarkdownSerializerState, NodeSerializer } from '../serializer';
import type { MarkdownSyntaxPlugin, Preprocessor, TokenInterceptor } from './index';

const TOC_LINE_RE = /^[ \t]*\[TOC\][ \t]*$/i;
const PLACEHOLDER = '<!--MD_WRITER_TOC-->';

export function tocPreprocessor(schema: Schema): Preprocessor | null {
  if (!schema.nodes.tocBlock) return null;
  return {
    name: 'toc',
    preprocess({ content }) {
      const lines = content.split('\n').map((line) =>
        TOC_LINE_RE.test(line.replace(/\r$/, '')) ? PLACEHOLDER : line,
      );
      return { content: lines.join('\n') };
    },
  };
}

export function tocTokenInterceptor(schema: Schema): TokenInterceptor | null {
  if (!schema.nodes.tocBlock) return null;

  const isPlaceholder = (token: Token | undefined): boolean =>
    token?.type === 'inline' && (token.content || '').trim() === PLACEHOLDER;

  return (state, token, tokens, index) => {
    if (token.type === 'inline') {
      return (token.content || '').trim() === PLACEHOLDER;
    }
    if (token.type === 'paragraph_open') {
      if (!isPlaceholder(tokens[index + 1])) return false;
      state.addNode(schema.nodes.tocBlock, {});
      return true;
    }
    if (token.type === 'paragraph_close') {
      return isPlaceholder(tokens[index - 1]);
    }
    return false;
  };
}

export const tocNodeSerializers: Record<string, NodeSerializer> = {
  tocBlock(state: MarkdownSerializerState, node) {
    state.writeLine('[TOC]');
    state.closeBlock(node);
  },
};

export const tocMarkdownPlugin: MarkdownSyntaxPlugin = {
  name: 'toc',
  preprocessor: tocPreprocessor,
  tokenInterceptor: tocTokenInterceptor,
  nodeSerializers: tocNodeSerializers,
};
