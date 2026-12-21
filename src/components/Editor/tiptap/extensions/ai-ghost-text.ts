import { Extension } from '@tiptap/core';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import type { EditorState, Transaction } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';
import type { EditorView } from '@tiptap/pm/view';
import {
  buildCompletionContext,
  sanitizeCompletion,
  type AiCompletionScope,
} from '../ai-completion-context';

/**
 * AI 补全 ghost text。
 *
 * 行为：
 * - 代码块内停止输入 / 光标移动后自动请求（可在设置切换为仅手动）
 * - 命令面板 `ai.complete` 发送 meta trigger，手动立即请求
 * - 灰色 inline decoration 展示；Tab 接受、Esc 放弃、任意输入/光标移动丢弃
 * - 请求带 requestId，过期结果丢弃；取消通过 options.cancelRequest 下发 Rust
 *
 * 多标签页：每个编辑器实例创建独立 Plugin state，调度状态全部收在 plugin view 闭包，
 * 不再使用模块级 dirty 标记，避免一个标签的输入触发另一个标签请求。
 */

export interface AiGhostTextStorage {
  ghostText: string | null;
  ghostPos: number | null;
  /** 手动触发序号，由 setMeta({ trigger: true }) 递增。 */
  triggerSeq: number;
  /** 放弃序号，由 setMeta({ discard: true }) 递增。 */
  discardSeq: number;
}

type GhostMeta =
  | { discard?: boolean }
  | { ghost?: { text: string; pos: number } }
  | { trigger?: boolean };

export const AiGhostTextKey = new PluginKey<AiGhostTextStorage>('aiGhostText');

export interface AiCompletionRequestParams {
  requestId: string;
  kind: 'code' | 'markdown';
  blockType?: string;
  code: string;
  offsetInBlock: number;
  language: string;
  prefix: string;
  suffix: string;
  signal: { aborted: boolean };
}

export interface AiGhostTextOptions {
  /** 发起补全请求（由上层注入 aiComplete + provider/model 解析）。 */
  requestCompletion: (params: AiCompletionRequestParams) => Promise<string>;
  /** 取消请求（复用 ai_cancel_chat，幂等）。 */
  cancelRequest?: (requestId: string) => void;
  /** 失败上报（由上层记录到设置面板，输入过程不弹窗）。 */
  onError?: (error: unknown) => void;
  /** 成功回调（清除上次的失败提示）。 */
  onSuccess?: () => void;
  /** 补全总开关（AI 总开关 + 补全开关 + 可用模型）。 */
  isEnabled: () => boolean;
  /** 是否自动触发（false 时只响应手动命令）。 */
  shouldAutoTrigger: () => boolean;
  /** 自动触发停顿，毫秒。 */
  debounceMs: () => number;
  /** 补全范围。 */
  scope: () => AiCompletionScope;
  /** 上下文字符预算。 */
  contextChars: () => number;
  /** 单次补全最多保留行数（缺省 8）。 */
  maxLines?: () => number;
  /** 单次补全最多保留字符数（缺省 2000）。 */
  maxChars?: () => number;
  /** 实例标识，用于 requestId 防串。 */
  instanceId: () => string;
}

function initialStorage(): AiGhostTextStorage {
  return { ghostText: null, ghostPos: null, triggerSeq: 0, discardSeq: 0 };
}

function applyMeta(tr: Transaction, value: AiGhostTextStorage): AiGhostTextStorage {
  const meta = tr.getMeta(AiGhostTextKey) as GhostMeta | undefined;
  if (meta && 'trigger' in meta && meta.trigger) {
    return { ...value, triggerSeq: value.triggerSeq + 1 };
  }
  if (meta && 'discard' in meta && meta.discard) {
    return { ...value, ghostText: null, ghostPos: null, discardSeq: value.discardSeq + 1 };
  }
  if (meta && 'ghost' in meta && meta.ghost) {
    return { ...value, ghostText: meta.ghost.text, ghostPos: meta.ghost.pos };
  }
  if (tr.docChanged || tr.selectionSet) {
    return { ...value, ghostText: null, ghostPos: null };
  }
  return value;
}

export function createAiGhostTextExtension(options: AiGhostTextOptions) {
  return Extension.create<AiGhostTextOptions>({
    name: 'aiGhostText',

    addOptions() {
      return options;
    },

    addProseMirrorPlugins() {
      const getOptions = (): AiGhostTextOptions => this.options;

      return [
        new Plugin<AiGhostTextStorage>({
          key: AiGhostTextKey,
          state: {
            init: initialStorage,
            apply: applyMeta,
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
                span.textContent = storage.ghostText;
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
                event.preventDefault();
                const { ghostText, ghostPos } = storage;
                if (ghostText && ghostPos !== null) {
                  view.dispatch(view.state.tr.insertText(ghostText, ghostPos));
                }
                return true;
              }
              if (event.key === 'Escape') {
                event.preventDefault();
                view.dispatch(view.state.tr.setMeta(AiGhostTextKey, { discard: true }));
                return true;
              }
              return false;
            },
          },
          view(editorView) {
            const opts = getOptions;
            let timer: ReturnType<typeof setTimeout> | null = null;
            let requestSeq = 0;
            let activeRequestId: string | null = null;
            let activeSignal: { aborted: boolean } | null = null;
            let lastTriggerSeq = AiGhostTextKey.getState(editorView.state)?.triggerSeq ?? 0;
            let lastDiscardSeq = AiGhostTextKey.getState(editorView.state)?.discardSeq ?? 0;

            const clearTimer = () => {
              if (timer) {
                clearTimeout(timer);
                timer = null;
              }
            };

            const cancelActive = () => {
              clearTimer();
              if (activeSignal) activeSignal.aborted = true;
              if (activeRequestId) opts().cancelRequest?.(activeRequestId);
              activeRequestId = null;
              activeSignal = null;
            };

            const discardGhost = () => {
              const storage = AiGhostTextKey.getState(editorView.state);
              if (storage?.ghostText) {
                editorView.dispatch(editorView.state.tr.setMeta(AiGhostTextKey, { discard: true }));
              }
            };

            const schedule = (delay: number) => {
              const current = opts();
              if (!current.isEnabled()) {
                cancelActive();
                discardGhost();
                return;
              }
              const state: EditorState = editorView.state;
              const context = buildCompletionContext(state, current.scope(), current.contextChars());
              if (!context) {
                cancelActive();
                discardGhost();
                return;
              }
              cancelActive();
              const seq = ++requestSeq;
              const requestId = `ghost-${current.instanceId()}-${Date.now()}-${seq}`;
              timer = setTimeout(async () => {
                timer = null;
                const signal = { aborted: false };
                activeSignal = signal;
                activeRequestId = requestId;
                try {
                  const suggestion = await current.requestCompletion({
                    requestId,
                    kind: context.kind,
                    blockType: context.blockType,
                    code: context.prefix + context.suffix,
                    offsetInBlock: context.offsetInBlock,
                    language: context.language ?? '',
                    prefix: context.prefix,
                    suffix: context.suffix,
                    signal,
                  });
                  if (signal.aborted || seq !== requestSeq) return;
                  const ghostText = sanitizeCompletion(suggestion, context.prefix, {
                    suffix: context.suffix,
                    // 正文只允许单行续写：多行会破坏 Markdown 结构和撤销粒度。
                    maxLines: context.kind === 'markdown' ? 1 : (current.maxLines?.() ?? 8),
                    maxChars: current.maxChars?.() ?? 2000,
                  });
                  current.onSuccess?.();
                  if (!ghostText) return;
                  const latest = AiGhostTextKey.getState(editorView.state);
                  if (!latest || seq !== requestSeq) return;
                  editorView.dispatch(
                    editorView.state.tr.setMeta(AiGhostTextKey, {
                      ghost: { text: ghostText, pos: editorView.state.selection.from },
                    }),
                  );
                } catch (error) {
                  // 补全失败静默：不打断输入；只把原因记到设置面板。
                  if (!signal.aborted && seq === requestSeq) {
                    current.onError?.(error);
                  }
                } finally {
                  if (activeRequestId === requestId) {
                    activeRequestId = null;
                    activeSignal = null;
                  }
                }
              }, delay);
            };

            return {
              update(view: EditorView, prevState: EditorState) {
                const storage = AiGhostTextKey.getState(view.state);
                if (!storage) return;
                if (!opts().isEnabled()) {
                  cancelActive();
                  discardGhost();
                  return;
                }
                if (storage.discardSeq !== lastDiscardSeq) {
                  lastDiscardSeq = storage.discardSeq;
                  cancelActive();
                  return;
                }
                const manual = storage.triggerSeq !== lastTriggerSeq;
                if (manual) {
                  lastTriggerSeq = storage.triggerSeq;
                  schedule(0);
                  return;
                }
                const changed =
                  view.state.doc !== prevState.doc || view.state.selection !== prevState.selection;
                if (!changed) return;
                if (opts().shouldAutoTrigger()) {
                  schedule(opts().debounceMs());
                } else {
                  cancelActive();
                  discardGhost();
                }
              },
              destroy() {
                cancelActive();
              },
            };
          },
        }),
      ];
    },
  });
}

/** 手动触发：由编辑器暴露给命令面板，派发一次 plugin meta。 */
export function triggerAiCompletion(state: EditorState): Transaction {
  return state.tr.setMeta(AiGhostTextKey, { trigger: true });
}

/** 放弃当前补全（失焦、切标签时调用）。 */
export function discardAiCompletion(state: EditorState): Transaction {
  return state.tr.setMeta(AiGhostTextKey, { discard: true });
}
