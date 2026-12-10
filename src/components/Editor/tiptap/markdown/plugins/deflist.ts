/**
 * 定义列表语法插件（`术语` / `: 定义`，由 markdown-it-deflist 产出 token）
 *
 * 结构：dl > (dt, dd+)*
 *   - dt 内是纯行内内容（markdown-it 直接给 inline token，没有 paragraph 包裹）；
 *   - dd 内是块级内容（首块固定 paragraph，后续块可为列表/代码块/段落）；
 *   - 一条术语下的多条定义是**平级的多个 dd**，不是嵌套。
 *
 * 第一版只做解析与序列化，不注册输入规则：输入 `: ` 仍是普通段落文本，
 * 避免 IME composition 落在刚创建的空块上（与 pending list 同一类问题）。
 */
import type { Schema } from '@tiptap/pm/model';
import type { MarkdownParseState, TokenHandler } from '../parser';
import type { MarkdownSerializerState, NodeSerializer } from '../serializer';
import type { MarkdownSyntaxPlugin } from './index';

/** schema 未注册定义列表节点时静默跳过，保证自建最小 schema 的测试不会崩。 */
export function deflistTokenHandlers(schema: Schema): Record<string, TokenHandler> {
  const { definitionList, definitionTerm, definitionDescription } = schema.nodes;
  if (!definitionList || !definitionTerm || !definitionDescription) return {};

  const handlers: Record<string, TokenHandler> = {};
  handlers.dl_open = (state: MarkdownParseState) => {
    state.openNode(definitionList);
  };
  handlers.dl_close = (state: MarkdownParseState) => {
    state.closeNode();
  };
  handlers.dt_open = (state: MarkdownParseState) => {
    state.openNode(definitionTerm);
  };
  handlers.dt_close = (state: MarkdownParseState) => {
    state.closeNode();
  };
  handlers.dd_open = (state: MarkdownParseState) => {
    state.openNode(definitionDescription);
  };
  handlers.dd_close = (state: MarkdownParseState) => {
    state.closeNode();
  };
  return handlers;
}

export const deflistNodeSerializers: Record<string, NodeSerializer> = {
  definitionList(state: MarkdownSerializerState, node) {
    state.flushClose();
    const listAbsPos = state.activeAbsPos;
    node.forEach((child, offset) => {
      // 术语之间用空行分隔；同一术语的多个 dd 必须紧挨着，不能插空行。
      if (offset > 0 && child.type.name === 'definitionTerm') state.blankLine();
      const childAbsPos = listAbsPos + 1 + offset;
      state.activeAbsPos = childAbsPos;
      state.renderNode(child, childAbsPos);
    });
  },

  definitionTerm(state: MarkdownSerializerState, node) {
    state.writeLine(state.renderSubNode(node));
  },

  definitionDescription(state: MarkdownSerializerState, node) {
    const lines = state.renderSubNode(node).split('\n');
    lines.forEach((line, index) => {
      if (index === 0) {
        state.writeLine(': ' + line);
      } else {
        // 续行用 4 空格缩进，空行保持为空（deflist 靠缩进判断归属）。
        state.writeLine(line.trim() ? '    ' + line : '');
      }
    });
  },
};

export const deflistMarkdownPlugin: MarkdownSyntaxPlugin = {
  name: 'deflist',
  tokenHandlers: deflistTokenHandlers,
  nodeSerializers: deflistNodeSerializers,
};
