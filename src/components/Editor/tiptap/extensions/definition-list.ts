/**
 * 定义列表扩展（Markdown `术语` / `: 定义`，来自 markdown-it-deflist）
 *
 * 与有序列表不同，定义列表是「术语 → 一条或多条解释」的异构配对结构：
 *   dl > (dt, dd+)*
 * 每条 dd 都是 dt 的平级兄弟（不是嵌套在 dt 里），dd 自身才是块容器，
 * 内部可放段落、列表、代码块等块级内容。
 *
 * 节点名与 markdown/compat-schema.ts 保持一致，parseMarkdown 生成的文档
 * 可直接被真实编辑器加载；序列化由 markdown/plugins/deflist.ts 还原源码。
 * 节点本身不注册 input rule：输入期的即时转换统一由 MarkdownInput 的
 * pending definition list 编排接管（段落保留字面 `: ` 前缀直到输入稳定），
 * 避免 IME 在空 dt/dd 上错位（与 pending list 是同一类风险）。
 */
import { Node, mergeAttributes } from '@tiptap/vue-3';

export const DefinitionList = Node.create({
  name: 'definitionList',
  group: 'block',
  content: '(definitionTerm definitionDescription+)+',
  defining: true,

  parseHTML() {
    return [{ tag: 'dl' }];
  },

  renderHTML({ HTMLAttributes }) {
    return ['dl', mergeAttributes(HTMLAttributes, { class: 'mk-deflist' }), 0];
  },
});

export const DefinitionTerm = Node.create({
  name: 'definitionTerm',
  content: 'inline*',
  defining: true,

  parseHTML() {
    return [{ tag: 'dt' }];
  },

  renderHTML({ HTMLAttributes }) {
    return ['dt', mergeAttributes(HTMLAttributes, { class: 'mk-deflist-term' }), 0];
  },
});

export const DefinitionDescription = Node.create({
  name: 'definitionDescription',
  // 首块固定为 paragraph：deflist 语法要求 `: ` 后跟一段文本，
  // 「空 : 行 + 缩进块」不是合法定义列表（实测会被解析成普通段落）。
  content: 'paragraph block*',
  defining: true,

  parseHTML() {
    return [{ tag: 'dd' }];
  },

  renderHTML({ HTMLAttributes }) {
    return ['dd', mergeAttributes(HTMLAttributes, { class: 'mk-deflist-desc' }), 0];
  },
});
