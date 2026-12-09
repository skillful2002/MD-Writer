import type { Ref } from 'vue';
import StarterKit from '@tiptap/starter-kit';
import Highlight from '@tiptap/extension-highlight';
import Link from '@tiptap/extension-link';
import TaskList from '@tiptap/extension-task-list';
import TaskItem from '@tiptap/extension-task-item';
import Placeholder from '@tiptap/extension-placeholder';
import type { SuggestionKeyDownProps, SuggestionProps } from '@tiptap/suggestion';
import { CustomCodeBlock } from './extensions/code-block';
import { SemanticHeading } from './extensions/semantic-heading';
import { TabIndent } from './extensions/tab-indent';
import {
  CustomTable,
  CustomTableRow,
  CustomTableHeader,
  CustomTableCell,
} from './extensions/table';
import { CustomImage } from './extensions/image';
import { MathBlock } from './extensions/math-block';
import { MathInline } from './extensions/math-inline';
import { MermaidBlock } from './extensions/mermaid-block';
import { createAiGhostTextExtension } from './extensions/ai-ghost-text';
import { Callout } from './extensions/callout';
import { Frontmatter } from './extensions/frontmatter';
import { MarkdownInput } from './extensions/markdown-input';
import { MarkdownPaste } from './extensions/markdown-paste';
import { Superscript, Subscript } from './extensions/sub-sup';
import { Wikilink } from './extensions/wikilink';
import {
  SlashCommands,
  slashCommandItems,
  type SlashCommandItem,
} from './extensions/slash-commands';
import { DragHandle } from './extensions/drag-handle';
import { SearchHighlight } from './extensions/search-highlight';
import { SelectionBackground } from './extensions/selection-background';
import { SourceLineNumbers } from './extensions/source-line-numbers';
import { LineFocus } from './extensions/line-focus';

type SlashCommandSuggestionProps = SuggestionProps<SlashCommandItem, SlashCommandItem>;

export interface SlashMenuController {
  show: (position: { top: number; left: number }) => void;
  hide: () => void;
  onKeyDown: (event: KeyboardEvent) => boolean;
}

interface EditorExtensionOptions {
  slashMenuRef: Ref<SlashMenuController | null>;
  slashMenuItems: Ref<SlashCommandItem[]>;
  slashMenuCommand: Ref<(item: SlashCommandItem) => void>;
  /** AI ghost text 补全请求（步骤 18；未启用时不注入扩展）。 */
  aiGhostRequest?: (params: {
    code: string;
    offsetInBlock: number;
    language: string;
    signal: { aborted: boolean };
  }) => Promise<string>;
  /** AI ghost text 是否启用。 */
  aiGhostEnabled?: () => boolean;
  /** 当前 Tab 宽度（空格数），供 TabIndent 运行时读取设置；缺省 4。 */
  tabWidth?: () => number;
  /** 当前行高亮开关（缺省开启）。 */
  lineFocus?: () => boolean;
}

export function createEditorExtensions(options: EditorExtensionOptions) {
  const { slashMenuRef, slashMenuItems, slashMenuCommand } = options;

  const extensions = [
    StarterKit.configure({
      // 禁用 StarterKit 内置节点，使用自定义扩展处理 Markdown fidelity 和 IME 行为。
      codeBlock: false,
      link: false,
      heading: false,
    }),
    // 注册在表格与 AI ghost 之前：表格单元格内与 ghost 补全存在时自行让位。
    TabIndent.configure(options.tabWidth ? { tabWidth: options.tabWidth } : {}),
    SemanticHeading,
    CustomCodeBlock,
    CustomTable,
    CustomTableRow,
    CustomTableHeader,
    CustomTableCell,
    CustomImage,
    Highlight.configure({ multicolor: false }),
    Link.configure({
      openOnClick: false,
      HTMLAttributes: { class: '' },
    }),
    TaskList,
    TaskItem.configure({ nested: true }),
    Placeholder.configure({
      placeholder: '开始写作...',
    }),
    MathBlock,
    MathInline,
    MermaidBlock,
    Callout,
    Frontmatter,
    MarkdownInput,
    MarkdownPaste,
    Superscript,
    Subscript,
    Wikilink,
    SlashCommands.configure({
      suggestion: {
        char: '/',
        startOfLine: false,
        items: ({ query }: { query: string }) => {
          const q = query.toLowerCase();
          return slashCommandItems.filter(
            (item) =>
              item.title.toLowerCase().includes(q) || item.description.toLowerCase().includes(q),
          );
        },
        render: () => ({
          onStart: (props: SlashCommandSuggestionProps) => {
            slashMenuItems.value = props.items;
            slashMenuCommand.value = props.command;
            const rect = props.clientRect?.();
            if (rect) slashMenuRef.value?.show({ top: rect.bottom + 4, left: rect.left });
          },
          onUpdate: (props: SlashCommandSuggestionProps) => {
            slashMenuItems.value = props.items;
            slashMenuCommand.value = props.command;
            const rect = props.clientRect?.();
            if (rect) slashMenuRef.value?.show({ top: rect.bottom + 4, left: rect.left });
          },
          onKeyDown: (props: SuggestionKeyDownProps) => {
            const { event } = props;
            if (event.key === 'Escape') {
              slashMenuRef.value?.hide();
              return true;
            }
            return slashMenuRef.value?.onKeyDown(event) ?? false;
          },
          onExit: () => {
            slashMenuRef.value?.hide();
          },
        }),
      },
    }),
    DragHandle,
    SearchHighlight,
    SelectionBackground,
    SourceLineNumbers,
    LineFocus.configure({
      isEnabled: options.lineFocus ? () => options.lineFocus!() : () => true,
    }),
  ];

  // AI ghost text 代码补全（步骤 18）：仅在显式启用时注入。
  if (options.aiGhostRequest && options.aiGhostEnabled?.()) {
    extensions.push(
      createAiGhostTextExtension({
        requestCompletion: options.aiGhostRequest,
        isEnabled: options.aiGhostEnabled,
      }),
    );
  }

  return extensions;
}
