import { Extension } from '@tiptap/core';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';
import type { EditorView } from '@tiptap/pm/view';

/**
 * AI 代码补全 ghost text（步骤 18）。
 *
 * 行为：
 * - 光标位于代码块内且停顿（debounce）时，取光标前上下文调 `ai_complete`
 * - 补全以行内灰色 ghost decoration 展示
 * - Tab 接受（插入文本）、Esc 放弃、任意输入丢弃当前补全
 * - 仅在代码块内激活（手动优先），不自动插入文档
 *
 * 安全/边界：
 * - 请求携带 requestId；新请求到来丢弃旧请求结果（过期丢弃）
 * - 补全失败静默（不打断输入）
 */

export interface AiGhostTextStorage {
  /** 当前 ghost 文本（null = 无补全）。 */
  ghostText: string | null;
  /** ghost 插入位置（光标处）。 */
  ghostPos: number | null;
  /** 进行中的请求序号（过期丢弃用）。 */
  requestSeq: number;
  /** debounce 定时器。 */
  timer: ReturnType<typeof setTimeout> | null;
}

export const AiGhostTextKey = new PluginKey<AiGhostTextStorage>('aiGhostText');

/** apply 与 plugin view 之间的触发信号（模块级 dirty 标记，单编辑器实例）。 */
let pendingTriggerFlag = false;

const DEBOUNCE_MS = 800;

/** 从 ProseMirror 文档提取光标所在代码块的文本与光标偏移。 */
function getCodeBlockContext(
  state: import('@tiptap/pm/state').EditorState,
): { text: string; offsetInBlock: number; blockStart: number; language: string } | null {
  const { $from } = state.selection;
  // 代码块节点：type.name === 'codeBlock'
  const parent = $from.parent;
  if (parent.type.name !== 'codeBlock') {
    return null;
  }
  const text = parent.textContent;
  const offsetInBlock = $from.parentOffset;
  const language = (parent.attrs.language as string) ?? '';
  return { text, offsetInBlock, blockStart: $from.start(), language };
}

export interface AiGhostTextOptions {
  /** 发起补全请求（由上层注入 aiComplete + provider/model 解析）。 */
  requestCompletion: (params: {
    code: string;
    offsetInBlock: number;
    language: string;
    signal: { aborted: boolean };
  }) => Promise<string>;
  /** 是否启用（默认关闭，用户在设置中显式开启后传入 true）。 */
  isEnabled: () => boolean;
}

export function createAiGhostTextExtension(options: AiGhostTextOptions) {
  return Extension.create<{
    requestCompletion: AiGhostTextOptions['requestCompletion'];
    isEnabled: AiGhostTextOptions['isEnabled'];
  }>({
    name: 'aiGhostText',

    addOptions() {
      return {
        requestCompletion: options.requestCompletion,
        isEnabled: options.isEnabled,
      };
    },

    addProseMirrorPlugins() {
      const getOptions = () => ({
        requestCompletion: this.options.requestCompletion,
        isEnabled: this.options.isEnabled,
      });

      type PluginStorage = AiGhostTextStorage;

      return [
        new Plugin<PluginStorage>({
          key: AiGhostTextKey,
          state: {
            init(): PluginStorage {
              return { ghostText: null, ghostPos: null, requestSeq: 0, timer: null };
            },
            apply(tr, value): PluginStorage {
              // 文档变更即丢弃 ghost（用户输入/编辑）。
              const meta = tr.getMeta(AiGhostTextKey) as
                | { discard?: boolean; ghost?: { text: string; pos: number }; timer?: ReturnType<typeof setTimeout> }
                | undefined;
              if (tr.docChanged) {
                // 文档变化：丢弃当前 ghost 并通知 view 重新调度（选区也变）。
                pendingTriggerFlag = true;
                return { ...value, ghostText: null, ghostPos: null, timer: value.timer };
              }
              if (meta?.discard) {
                return { ...value, ghostText: null, ghostPos: null, timer: null };
              }
              if (meta?.ghost) {
                return { ...value, ghostText: meta.ghost.text, ghostPos: meta.ghost.pos };
              }
              if (meta?.timer !== undefined) {
                return { ...value, timer: meta.timer };
              }
              if (tr.selectionSet) {
                // 光标移动：重新调度（丢弃旧 ghost）。
                pendingTriggerFlag = true;
                return { ...value, ghostText: null, ghostPos: null };
              }
              return value;
            },
          },
          props: {
            decorations(state) {
              const storage = AiGhostTextKey.getState(state);
              if (!storage?.ghostText || storage.ghostPos === null) {
                return DecorationSet.empty;
              }
              const widget = Decoration.widget(storage.ghostPos, () => {
                const span = document.createElement('span');
                span.className = 'ai-ghost-text';
                span.textContent = storage.ghostText ?? '';
                return span;
              });
              return DecorationSet.create(state.doc, [widget]);
            },
            handleKeyDown(view: EditorView, event: KeyboardEvent) {
              const storage = AiGhostTextKey.getState(view.state);
              if (!storage?.ghostText) {
                return false;
              }
              if (event.key === 'Tab') {
                // 接受：在光标处插入 ghost 文本。
                event.preventDefault();
                const { ghostText, ghostPos } = storage;
                if (ghostText && ghostPos !== null) {
                  const tr = view.state.tr.insertText(ghostText, ghostPos);
                  view.dispatch(tr);
                }
                return true;
              }
              if (event.key === 'Escape') {
                event.preventDefault();
                view.dispatch(
                  view.state.tr.setMeta(AiGhostTextKey, { discard: true }),
                );
                return true;
              }
              return false;
            },
          },
          view(editorView) {
            const scheduleCompletion = () => {
              const opts = getOptions();
              if (!opts.isEnabled()) {
                return;
              }
              const storage = AiGhostTextKey.getState(editorView.state);
              if (!storage) {
                return;
              }
              if (storage.timer) {
                clearTimeout(storage.timer);
              }
              const context = getCodeBlockContext(editorView.state);
              if (!context || context.text.trim() === '') {
                editorView.dispatch(editorView.state.tr.setMeta(AiGhostTextKey, { discard: true }));
                return;
              }
              const seq = storage.requestSeq + 1;
              const timer = setTimeout(async () => {
                const signal = { aborted: false };
                const current = AiGhostTextKey.getState(editorView.state);
                if (!current) {
                  return;
                }
                current.requestSeq = seq;
                const mySeq = seq;
                try {
                  const suggestion = await opts.requestCompletion({
                    code: context.text,
                    offsetInBlock: context.offsetInBlock,
                    language: context.language,
                    signal,
                  });
                  // 过期请求丢弃：期间光标又动了（seq 已变）。
                  const latest = AiGhostTextKey.getState(editorView.state);
                  if (!latest || latest.requestSeq !== mySeq || signal.aborted) {
                    return;
                  }
                  const trimmed = suggestion.replace(/\s+$/, '');
                  if (!trimmed) {
                    return;
                  }
                  // 仅接受首行补全（ghost text 行内展示）。
                  const firstLine = trimmed.split('\n')[0];
                  if (!firstLine) {
                    return;
                  }
                  editorView.dispatch(
                    editorView.state.tr.setMeta(AiGhostTextKey, {
                      ghost: { text: firstLine, pos: editorView.state.selection.from },
                    }),
                  );
                } catch {
                  // 补全失败静默。
                }
              }, DEBOUNCE_MS);
              editorView.dispatch(editorView.state.tr.setMeta(AiGhostTextKey, { timer }));
            };

            return {
              update(view: EditorView) {
                // plugin.apply 在每个事务后设置 pendingTriggerFlag。
                if (pendingTriggerFlag) {
                  pendingTriggerFlag = false;
                  scheduleCompletion();
                }
                void view;
              },
            };
          },
        }),
      ];
    },
  });
}
