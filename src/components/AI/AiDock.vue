<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue';
import { renderAiMessageMarkdown } from '../../utils/ai-markdown';
import { useAiStore } from '../../stores/ai';
import { useAiConfigStore } from '../../stores/aiConfig';
import { useAiSession } from '../../composables/useAiSession';
import type { AppEditorExpose } from '../../composables/useAppEditorState';
import type { AiChatMessage } from '../../services/tauri/ai';

const props = defineProps<{
  editorRef: AppEditorExpose | null;
  /** 当前工作区根路径（ai.audit 扫描用；未打开为 null）。 */
  workspaceRoot?: string | null;
}>();

const aiStore = useAiStore();
const aiConfigStore = useAiConfigStore();
const session = useAiSession();

const isExpanded = ref(false);
const instruction = ref('');
// Dock 宽度（px）：左缘拖动调整，右缘贴窗口右边。本地状态即可（不持久化，
// 每次打开回到默认宽度，避免拖太窄下次打不开）。
const dockWidth = ref(380);
/** 左右拖动调整宽度：拖动条状态。 */
const isResizing = ref(false);
// 工作区整理（ai.audit）状态
const isAuditing = ref(false);
const auditIssues = ref<Array<{ kind: string; message: string; detail?: string }>>([]);
/** 当前工作区根路径（props 注入）。 */
const workspaceRootPath = computed(() => props.workspaceRoot ?? null);
const streamingSessionId = ref<string | null>(null);
const streamingMessageId = ref<string | null>(null);
const messageAreaRef = ref<HTMLElement | null>(null);
// 历史折叠与版本对比状态
const showAllHistory = ref(false);
const diffMessageId = ref<string | null>(null);
/** 默认可见的最近消息条数（其余折叠）。 */
const RECENT_VISIBLE_COUNT = 12;

const activeSession = computed(() => aiStore.activeSession);

/** 被折叠的早期消息（showAllHistory=false 时不可见）。 */
const hiddenOldMessages = computed(() => {
  const session = activeSession.value;
  if (!session || showAllHistory.value) {
    return [];
  }
  const overflow = session.messages.length - RECENT_VISIBLE_COUNT;
  return overflow > 0 ? session.messages.slice(0, overflow) : [];
});

/** 当前可见消息：折叠时只展示最近 N 条。 */
const visibleMessages = computed(() => {
  const session = activeSession.value;
  if (!session) {
    return [];
  }
  if (showAllHistory.value || session.messages.length <= RECENT_VISIBLE_COUNT) {
    return session.messages;
  }
  return session.messages.slice(-RECENT_VISIBLE_COUNT);
});

/** 取指定 assistant 消息的上一版内容（同会话前一个 assistant done 消息）。 */
function previousAssistantContent(messageId: string): string | null {
  const session = activeSession.value;
  if (!session) {
    return null;
  }
  const assistants = session.messages.filter(
    (m) => m.role === 'assistant' && (m.status === 'done' || m.status === 'error'),
  );
  const index = assistants.findIndex((m) => m.id === messageId);
  if (index <= 0) {
    return null; // 第一版没有上一版
  }
  const previous = assistants[index - 1];
  return previous && previous.content ? previous.content : null;
}

function toggleDiff(messageId: string) {
  diffMessageId.value = diffMessageId.value === messageId ? null : messageId;
}

/** 行级 Diff：按行对齐新旧文本，标 remove/add/same。 */
function diffLines(
  oldText: string,
  newText: string,
): Array<{ type: 'remove' | 'add' | 'same'; text: string }> {
  const oldLines = oldText.split('\n');
  const newLines = newText.split('\n');
  const result: Array<{ type: 'remove' | 'add' | 'same'; text: string }> = [];
  const maxLen = Math.max(oldLines.length, newLines.length);
  for (let i = 0; i < maxLen; i += 1) {
    const oldLine = oldLines[i];
    const newLine = newLines[i];
    if (oldLine === newLine) {
      if (newLine !== undefined) {
        result.push({ type: 'same', text: newLine });
      }
    } else {
      if (oldLine !== undefined) {
        result.push({ type: 'remove', text: oldLine });
      }
      if (newLine !== undefined) {
        result.push({ type: 'add', text: newLine });
      }
    }
  }
  return result;
}

const sessionModelLabel = computed(() => {
  const session = activeSession.value;
  if (!session) {
    return '';
  }
  return `${session.providerId} · ${session.modelId || '（未选模型）'}`;
});

const sessionTotalTokens = computed(() => {
  const total = activeSession.value?.totalUsage.totalTokens ?? 0;
  if (total >= 1000) {
    return `${(total / 1000).toFixed(1)}k`;
  }
  return String(total);
});

/** 选区上下文（每轮发送时取实时选区）。 */
function buildSelectionContext(): AiChatMessage[] {
  const selection = props.editorRef?.getSelectionMarkdown?.() ?? '';
  if (selection.trim()) {
    return [{ role: 'user', content: `以下是我选中的内容：\n\n${selection}` }];
  }
  return [];
}

async function ensureConfigLoaded() {
  if (!aiConfigStore.isLoaded) {
    await aiConfigStore.load();
  }
}

async function startRewrite(instructionText: string) {
  await ensureConfigLoaded();
  const context = buildSelectionContext();
  const result = await session.startSession({
    feature: 'selectionRewrite',
    title: '选区改写',
    sourceContext: context,
    instruction: instructionText,
    onDelta: (_delta, sessionId, messageId) => {
      streamingSessionId.value = sessionId;
      streamingMessageId.value = messageId;
      void scrollToBottom();
    },
  });
  streamingSessionId.value = null;
  streamingMessageId.value = null;
  if (result) {
    await scrollToBottom();
  }
}

async function submit() {
  const text = instruction.value.trim();
  if (!text || aiStore.streaming) {
    return;
  }
  instruction.value = '';

  // 已有活跃会话 → 迭代轮；否则新会话。
  if (activeSession.value && activeSession.value.status !== 'discarded') {
    const sessionId = activeSession.value.id;
    await session.continueSession({
      sessionId,
      instruction: text,
      onDelta: (_delta, sid, mid) => {
        streamingSessionId.value = sid;
        streamingMessageId.value = mid;
        void scrollToBottom();
      },
    });
    streamingSessionId.value = null;
    streamingMessageId.value = null;
    await scrollToBottom();
  } else {
    await startRewrite(text);
    await scrollToBottom();
  }
}

async function stop() {
  await session.cancelCurrent();
}

async function discard() {
  if (activeSession.value) {
    session.discardCurrentRound(activeSession.value.id);
  }
}

/** 采纳最新 assistant 轮：以 transaction 插入替换选区（或光标处插入），
 *  走 markUserEdit 进入正常脏状态与保存流程。 */
async function acceptLatest() {
  const editor = props.editorRef;
  const sessionState = activeSession.value;
  if (!editor || !sessionState) {
    return;
  }
  const latest = [...sessionState.messages]
    .reverse()
    .find((m) => m.role === 'assistant' && m.status === 'done' && !m.accepted);
  if (!latest || !latest.content.trim()) {
    return;
  }

  const view = editor.getEditorView();
  if (view) {
    const { from, to } = view.state.selection;
    view.dispatch(
      view.state.tr.replaceWith(from, to, view.state.schema.text(latest.content)),
    );
    // AI 插入属于用户确认的编辑动作，走正常脏状态。
    const { useFileStore } = await import('../../stores/file');
    const fileStore = useFileStore();
    fileStore.markUserEdit();
    fileStore.setContent(editor.getContent?.() ?? '');
  }

  session.acceptMessage(sessionState.id, latest.id);
}

// ── 左右拖动调整宽度（右缘贴窗口右边，向左拖变宽） ─────────────
const DOCK_WIDTH_MIN = 300;
const DOCK_WIDTH_MAX_RATIO = 0.9; // 不超过窗口宽度 90%

function clampDockWidth(width: number): number {
  const max = Math.round(window.innerWidth * DOCK_WIDTH_MAX_RATIO);
  return Math.min(Math.max(Math.round(width), DOCK_WIDTH_MIN), max);
}

function onResizeStart(event: PointerEvent) {
  event.preventDefault();
  isResizing.value = true;
  const startX = event.clientX;
  const startWidth = dockWidth.value;
  const onMove = (moveEvent: PointerEvent) => {
    // 向左拖（clientX 变小）= 变宽
    dockWidth.value = clampDockWidth(startWidth + (startX - moveEvent.clientX));
  };
  const onUp = () => {
    isResizing.value = false;
    window.removeEventListener('pointermove', onMove);
    window.removeEventListener('pointerup', onUp);
  };
  window.addEventListener('pointermove', onMove);
  window.addEventListener('pointerup', onUp);
}

async function scrollToBottom() {
  await nextTick();
  if (messageAreaRef.value) {
    messageAreaRef.value.scrollTop = messageAreaRef.value.scrollHeight;
  }
}

watch(
  () => isExpanded.value,
  async (expanded) => {
    if (expanded && !aiConfigStore.isLoaded) {
      await ensureConfigLoaded();
    }
  },
);

/** 命令面板触发的 AI 功能入口（ai.summarize / ai.translate / ai.outline /
 *  ai.rewrite / ai.dock）。展开 Dock 并直接发起对应功能的会话。 */
async function runFeature(commandId: string) {
  isExpanded.value = true;
  await ensureConfigLoaded();

  // 工作区整理（ai.audit）：只读扫描 + 逐项确认清单（不走 AI 会话）。
  if (commandId === 'ai.audit') {
    await runWorkspaceAudit();
    return;
  }

  const selection = props.editorRef?.getSelectionMarkdown?.() ?? '';
  const document = props.editorRef?.getContent?.() ?? '';

  const featureMap: Record<
    string,
    { feature: string; title: string; instruction: string; context: AiChatMessage[] }
  > = {
    'ai.summarize': {
      feature: 'summarize',
      title: '全文总结',
      instruction: '请总结这篇文档的核心内容，列出 3-5 个要点，用 Markdown 列表输出。',
      context: document.trim() ? [{ role: 'user', content: `文档全文：\n\n${document}` }] : [],
    },
    'ai.translate': {
      feature: 'translate',
      title: '选区翻译',
      instruction:
        '请翻译以下内容：中文译英文，英文译中文；保持 Markdown 结构与术语一致性，只输出译文。',
      context: selection.trim() ? [{ role: 'user', content: `待翻译内容：\n\n${selection}` }] : [],
    },
    'ai.outline': {
      feature: 'outline',
      title: '生成大纲',
      instruction: '请为这篇文档生成标题层级大纲，并指出结构上可改进的地方。',
      context: document.trim() ? [{ role: 'user', content: `文档全文：\n\n${document}` }] : [],
    },
    'ai.rewrite': {
      feature: 'selectionRewrite',
      title: '选区改写',
      instruction: selection.trim()
        ? '请润色选中的内容，使其更流畅、专业，保持原意与 Markdown 格式。'
        : '请告诉我你想改写的内容（先在编辑器中选中文字）。',
      context: selection.trim() ? [{ role: 'user', content: `选中内容：\n\n${selection}` }] : [],
    },
  };

  const spec = featureMap[commandId];
  if (!spec) {
    return; // ai.dock：仅展开
  }
  if (commandId === 'ai.translate' || commandId === 'ai.rewrite') {
    if (!selection.trim()) {
      return; // 选区类功能无选区时不发起
    }
  }

  const result = await session.startSession({
    feature: spec.feature,
    title: spec.title,
    sourceContext: spec.context,
    instruction: spec.instruction,
    onDelta: (_delta, sessionId, messageId) => {
      streamingSessionId.value = sessionId;
      streamingMessageId.value = messageId;
      void scrollToBottom();
    },
  });
  streamingSessionId.value = null;
  streamingMessageId.value = null;
  if (result) {
    await scrollToBottom();
  }
}

/** 工作区整理：只读扫描（ai_run_tool workspace.audit）+ 逐项确认清单。
 *  不静默应用任何修改——问题清单展示后由用户逐项处理。 */
async function runWorkspaceAudit() {
  const { aiRunTool } = await import('../../services/tauri/ai');
  try {
    isAuditing.value = true;
    auditIssues.value = [];
    // 当前工作区根目录：从文件树 store 获取（App 级注入），此处经 Pinia。
    const rootPath = workspaceRootPath.value;
    if (!rootPath) {
      auditIssues.value = [
        { kind: 'info', message: '未打开工作区文件夹，无法扫描。请先打开一个文件夹。' },
      ];
      return;
    }
    const result = await aiRunTool({ tool: 'workspace.audit', args: { rootPath } });
    const issues: Array<{ kind: string; message: string; detail?: string }> = [];
    const payload = result.payload as {
      duplicateStems?: Array<{ stem: string; paths: string[] }>;
      missingImages?: Array<{ doc: string; reference: string }>;
    } | undefined;
    for (const dup of payload?.duplicateStems ?? []) {
      issues.push({
        kind: 'duplicate',
        message: `重复文件名「${dup.stem}」存在于 ${dup.paths.length} 个位置`,
        detail: dup.paths.join('\n'),
      });
    }
    for (const miss of payload?.missingImages ?? []) {
      issues.push({
        kind: 'missingImage',
        message: `缺失图片引用：${miss.reference}（引用于 ${miss.doc}）`,
        detail: miss.doc,
      });
    }
    auditIssues.value = issues.length > 0 ? issues : [{ kind: 'ok', message: '扫描完成，未发现问题。' }];
  } catch (error) {
    auditIssues.value = [
      { kind: 'error', message: error instanceof Error ? error.message : String(error) },
    ];
  } finally {
    isAuditing.value = false;
  }
}

defineExpose({ runFeature });
</script>

<template>
  <div class="ai-dock" :class="{ 'ai-dock--expanded': isExpanded, 'ai-dock--resizing': isResizing }">
    <!-- 展开态：左缘拖动条（宽度调整，右缘贴窗口右边） -->
    <div
      v-if="isExpanded"
      class="ai-dock-resizer"
      title="拖动调整宽度"
      @pointerdown="onResizeStart"
    />
    <!-- 收起态：胶囊 -->
    <button
      v-if="!isExpanded"
      class="ai-dock-pill"
      type="button"
      title="AI 助手"
      @click="isExpanded = true"
    >
      <span>✨ AI</span>
      <span v-if="sessionTotalTokens !== '0'" class="ai-dock-pill-badge">{{ sessionTotalTokens }}</span>
    </button>

    <!-- 展开态：面板 -->
    <div v-else class="ai-dock-panel">
      <div class="ai-dock-header">
        <span class="ai-dock-title">✨ AI 助手</span>
        <span v-if="activeSession" class="ai-dock-model">{{ sessionModelLabel }}</span>
        <button class="ai-dock-collapse" type="button" title="收起" @click="isExpanded = false">
          ⌄
        </button>
      </div>

      <div ref="messageAreaRef" class="ai-dock-messages">
        <template v-if="activeSession">
          <!-- 历史轮次折叠：超出 recentVisibleRounds 的早期消息折叠为一行 -->
          <button
            v-if="hiddenOldMessages.length > 0"
            class="ai-history-toggle"
            type="button"
            @click="showAllHistory = !showAllHistory"
          >
            {{ showAllHistory ? '收起历史' : `展开更早的 ${hiddenOldMessages.length} 条消息` }}
          </button>
          <template v-for="message in visibleMessages" :key="message.id">
            <div class="ai-msg" :class="`ai-msg--${message.role}`">
              <!-- assistant：Markdown 渲染（流式中纯文本防抖动，完成后富文本） -->
              <!-- eslint-disable vue/no-v-html -- 内容经 ai-markdown html:false 转义，无原始 HTML -->
              <div
                v-if="message.role === 'assistant' && streamingMessageId !== message.id"
                class="ai-msg-bubble ai-msg-markdown"
                v-html="renderAiMessageMarkdown(message.content || '')"
              />
              <!-- eslint-enable vue/no-v-html -->
              <!-- user / 流式中：纯文本 -->
              <div v-else class="ai-msg-bubble">
                <template v-if="message.role === 'assistant' && streamingMessageId === message.id">
                  {{ message.content }}<span class="ai-cursor">▍</span>
                </template>
                <template v-else>{{ message.content }}</template>
                <span v-if="message.usage?.totalTokens" class="ai-msg-tokens">
                  {{ message.usage.estimated ? '~' : '' }}{{ message.usage.totalTokens }} tokens
                </span>
                <!-- assistant 轮操作行：对比上一版 -->
                <span
                  v-if="message.role === 'assistant' && previousAssistantContent(message.id)"
                  class="ai-msg-actions"
                >
                  <button
                    class="ai-msg-action-btn"
                    type="button"
                    @click="toggleDiff(message.id)"
                  >
                    {{ diffMessageId === message.id ? '收起对比' : '对比上一版' }}
                  </button>
                </span>
              </div>
              <!-- 行内 Diff 视图（行级 + - 标记） -->
              <div v-if="diffMessageId === message.id" class="ai-diff">
                <div
                  v-for="(line, index) in diffLines(previousAssistantContent(message.id) ?? '', message.content)"
                  :key="index"
                  class="ai-diff-line"
                  :class="`ai-diff-line--${line.type}`"
                >
                  {{ line.text }}
                </div>
              </div>
            </div>
          </template>
        </template>
        <div v-else class="ai-dock-empty">
          <p>选中内容后输入指令（如「润色」「改正式」），</p>
          <p>或直接提问开始会话。结果可继续修改，满意后采纳。</p>
        </div>
      </div>

      <div v-if="activeSession && !aiStore.streaming" class="ai-dock-actions">
        <button
          class="ai-dock-btn ai-dock-btn--primary"
          type="button"
          :disabled="!activeSession.messages.some((m) => m.role === 'assistant' && m.status === 'done' && !m.accepted)"
          @click="acceptLatest"
        >
          采纳此版
        </button>
        <button class="ai-dock-btn" type="button" @click="discard">放弃本轮</button>
      </div>

      <!-- 工作区整理结果清单（逐项确认，不静默应用） -->
      <div v-if="isAuditing || auditIssues.length > 0" class="ai-audit-panel">
        <div class="ai-audit-header">
          <span>🧹 工作区整理{{ isAuditing ? '（扫描中…）' : `（${auditIssues.length} 项）` }}</span>
          <button class="ai-msg-action-btn" type="button" @click="auditIssues = []">关闭</button>
        </div>
        <div v-for="(issue, index) in auditIssues" :key="index" class="ai-audit-item">
          <span
            class="ai-audit-kind"
            :class="`ai-audit-kind--${issue.kind}`"
          >{{ issue.kind === 'duplicate' ? '重名' : issue.kind === 'missingImage' ? '缺图' : issue.kind === 'ok' ? '✓' : issue.kind === 'info' ? 'ℹ' : '⚠' }}</span>
          <div class="ai-audit-body">
            <div class="ai-audit-message">{{ issue.message }}</div>
            <div v-if="issue.detail" class="ai-audit-detail">{{ issue.detail }}</div>
          </div>
        </div>
        <p class="ai-audit-note">整理建议仅作提示；修改需你在编辑器中手动完成，AI 不会静默改动文件。</p>
      </div>

      <div class="ai-dock-input">
        <input
          v-model="instruction"
          class="ai-dock-input-field"
          type="text"
          placeholder="输入指令（/润色 /翻译 /总结 或自然语言）"
          :disabled="aiStore.streaming"
          @keydown.enter.prevent="submit"
        />
        <button
          v-if="aiStore.streaming"
          class="ai-dock-btn ai-dock-btn--stop"
          type="button"
          @click="stop"
        >
          停止
        </button>
        <button
          v-else
          class="ai-dock-btn ai-dock-btn--primary"
          type="button"
          :disabled="!instruction.trim()"
          @click="submit"
        >
          发送
        </button>
      </div>

      <div class="ai-dock-footer">
        <span>会话累计 {{ sessionTotalTokens }} tokens</span>
        <span v-if="!aiConfigStore.enabledProviders.length">（尚未启用任何 AI Provider）</span>
      </div>
    </div>
  </div>
</template>

<style scoped>
/* 展开：右缘贴齐窗口右边界、底边落在状态栏上方，右下角不圆角。 */
.ai-dock {
  position: fixed;
  right: 0;
  bottom: 24px; /* 状态栏 h-6 = 24px */
  z-index: 60;
  display: flex;
  align-items: stretch;
}

/* 左缘拖动条：垂直细条，悬停加宽高亮。 */
.ai-dock-resizer {
  width: 6px;
  cursor: ew-resize;
  border-radius: 4px 0 0 4px;
  background-color: transparent;
  transition: background-color 0.15s;
  flex-shrink: 0;
  touch-action: none;
}

.ai-dock-resizer:hover,
.ai-dock--resizing .ai-dock-resizer {
  background-color: var(--primary-color);
  opacity: 0.55;
}

/* 拖动中全局反馈：文本不可选、光标保持横向调整。 */
.ai-dock--resizing {
  user-select: none;
}

.ai-dock-pill {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 8px 14px;
  /* 右缘贴边：右侧角不圆，左侧保持胶囊圆角。 */
  border-radius: 999px 0 0 999px;
  border: 1px solid var(--border-color);
  border-right: none;
  cursor: pointer;
  font-size: 13px;
  font-weight: 600;
  background-color: var(--modal-bg);
  color: var(--text-color);
  box-shadow: var(--modal-shadow);
}

.ai-dock-pill-badge {
  font-size: 11px;
  padding: 1px 7px;
  border-radius: 999px;
  border: 1px solid var(--border-color);
  font-weight: 400;
}

.ai-dock-panel {
  /* 宽度由拖动条调整（inline style 绑定 dockWidth）；上限在拖动时钳制。 */
  width: v-bind('`${dockWidth}px`');
  /* 高度随内容自适应；下限 45vh、上限 85vh（计划 80–90% 区间）。 */
  min-height: 45vh;
  max-height: 85vh;
  display: flex;
  flex-direction: column;
  /* 右缘贴边：右上/右下角不圆角。 */
  border-radius: 12px 0 0 12px;
  border: 1px solid var(--border-color);
  border-right: none;
  overflow: hidden;
  background-color: var(--modal-bg);
  color: var(--text-color);
  box-shadow: var(--modal-shadow);
}

.ai-dock-header {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 10px 12px;
  border-bottom: 1px solid var(--border-color);
}

.ai-dock-title {
  font-size: 13px;
  font-weight: 700;
}

.ai-dock-model {
  font-size: 11px;
  opacity: 0.7;
  flex: 1;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ai-dock-collapse {
  border: none;
  cursor: pointer;
  font-size: 14px;
  padding: 2px 8px;
  background-color: transparent;
  color: var(--text-color);
}

.ai-dock-messages {
  flex: 1 1 auto;
  overflow-y: auto;
  padding: 12px;
  display: flex;
  flex-direction: column;
  gap: 8px;
  /* min-height 由面板 45vh 下限保证，这里不另设。 */
}

.ai-history-toggle {
  align-self: center;
  padding: 4px 12px;
  border-radius: 999px;
  border: 1px dashed var(--border-color);
  font-size: 11px;
  cursor: pointer;
  background-color: transparent;
  color: var(--text-color);
  opacity: 0.75;
}

.ai-msg-actions {
  display: inline-flex;
  gap: 8px;
  margin-left: 8px;
}

.ai-msg-action-btn {
  padding: 1px 8px;
  border-radius: 6px;
  border: 1px solid var(--border-color);
  font-size: 10px;
  cursor: pointer;
  background-color: transparent;
  color: var(--text-color);
}

.ai-diff {
  margin: 4px 0 0 12px;
  padding: 8px;
  border-radius: 8px;
  border: 1px solid var(--border-color);
  font-size: 12px;
  line-height: 1.5;
  max-height: 200px;
  overflow-y: auto;
  white-space: pre-wrap;
  word-break: break-word;
  background-color: var(--input-bg);
}

.ai-diff-line {
  padding: 0 4px;
  border-radius: 3px;
}

.ai-diff-line--remove {
  text-decoration: line-through;
  opacity: 0.6;
}

.ai-diff-line--add {
  font-weight: 600;
}

.ai-dock-empty {
  font-size: 12px;
  opacity: 0.6;
  text-align: center;
  /* 45vh 面板下垂直居中。 */
  margin: auto 0;
  padding: 0 12px;
}

.ai-msg {
  display: flex;
}

.ai-msg--user {
  justify-content: flex-end;
}

.ai-msg-bubble {
  max-width: 85%;
  padding: 7px 10px;
  border-radius: 10px;
  font-size: 13px;
  line-height: 1.5;
  white-space: pre-wrap;
  word-break: break-word;
  border: 1px solid var(--border-color);
  background-color: var(--input-bg);
}

/* Markdown 渲染气泡：改用块级排版（关闭 pre-wrap 避免双重换行）。 */
.ai-msg-markdown {
  white-space: normal;
  max-width: 92%;
}

.ai-msg-markdown :deep(p) {
  margin: 0 0 6px;
}

.ai-msg-markdown :deep(p:last-child) {
  margin-bottom: 0;
}

.ai-msg-markdown :deep(h1),
.ai-msg-markdown :deep(h2),
.ai-msg-markdown :deep(h3),
.ai-msg-markdown :deep(h4) {
  font-size: 14px;
  font-weight: 700;
  margin: 8px 0 4px;
}

.ai-msg-markdown :deep(h1:first-child),
.ai-msg-markdown :deep(h2:first-child),
.ai-msg-markdown :deep(h3:first-child) {
  margin-top: 0;
}

.ai-msg-markdown :deep(ul),
.ai-msg-markdown :deep(ol) {
  margin: 4px 0;
  padding-left: 20px;
}

.ai-msg-markdown :deep(pre) {
  margin: 6px 0;
  padding: 8px 10px;
  border-radius: 8px;
  overflow-x: auto;
  background-color: var(--bg-secondary);
  font-size: 12px;
  line-height: 1.45;
}

.ai-msg-markdown :deep(pre code) {
  background: none;
  padding: 0;
  font-size: inherit;
}

.ai-msg-markdown :deep(code) {
  padding: 1px 4px;
  border-radius: 4px;
  font-size: 12px;
  background-color: var(--bg-secondary);
}

.ai-msg-markdown :deep(pre code) {
  background-color: transparent;
}

.ai-msg-markdown :deep(table) {
  border-collapse: collapse;
  margin: 6px 0;
  font-size: 12px;
  max-width: 100%;
  display: block;
  overflow-x: auto;
}

.ai-msg-markdown :deep(th),
.ai-msg-markdown :deep(td) {
  padding: 3px 8px;
  border: 1px solid var(--border-color);
  text-align: left;
}

.ai-msg-markdown :deep(blockquote) {
  margin: 6px 0;
  padding: 2px 10px;
  border-left: 3px solid var(--primary-color);
  opacity: 0.85;
}

.ai-msg-markdown :deep(a) {
  color: var(--primary-color);
}

.ai-msg-markdown :deep(hr) {
  border: none;
  border-top: 1px solid var(--border-color);
  margin: 8px 0;
}

.ai-msg--user .ai-msg-bubble {
  border-radius: 10px 10px 2px 10px;
  background-color: var(--bg-secondary);
}

.ai-msg--assistant .ai-msg-bubble {
  border-radius: 10px 10px 10px 2px;
}

.ai-msg-tokens {
  display: inline-block;
  margin-left: 6px;
  font-size: 10px;
  opacity: 0.55;
}

.ai-cursor {
  display: inline-block;
  animation: ai-blink 0.9s step-end infinite;
}

@keyframes ai-blink {
  50% { opacity: 0; }
}

.ai-dock-actions {
  display: flex;
  gap: 8px;
  padding: 8px 12px;
  border-top: 1px solid var(--border-color);
}

.ai-dock-input {
  display: flex;
  gap: 8px;
  padding: 10px 12px;
  border-top: 1px solid var(--border-color);
}

.ai-dock-input-field {
  flex: 1;
  padding: 7px 10px;
  border-radius: 8px;
  border: 1px solid var(--border-color);
  font-size: 13px;
  min-width: 0;
  background-color: var(--input-bg);
  color: var(--text-color);
}

.ai-dock-btn {
  padding: 6px 12px;
  border-radius: 8px;
  border: 1px solid var(--border-color);
  font-size: 12px;
  cursor: pointer;
  white-space: nowrap;
  background-color: var(--input-bg);
  color: var(--text-color);
}

.ai-dock-btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.ai-dock-btn--primary {
  font-weight: 600;
  background-color: var(--primary-color);
  color: #ffffff;
  border-color: var(--primary-color);
}

.ai-dock-btn--primary:disabled {
  background-color: var(--input-bg);
  color: var(--text-color);
}

.ai-dock-btn--stop {
  color: #d03050;
}

.ai-dock-footer {
  display: flex;
  justify-content: space-between;
  padding: 6px 12px;
  font-size: 11px;
  opacity: 0.65;
  border-top: 1px solid var(--border-color);
}

/* 工作区整理清单 */
.ai-audit-panel {
  border-top: 1px solid var(--border-color);
  max-height: 40%;
  overflow-y: auto;
  padding: 8px 12px;
}

.ai-audit-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 12px;
  font-weight: 600;
  margin-bottom: 6px;
}

.ai-audit-item {
  display: flex;
  gap: 8px;
  padding: 4px 0;
  border-bottom: 1px dashed var(--border-color);
}

.ai-audit-kind {
  flex-shrink: 0;
  font-size: 10px;
  padding: 1px 6px;
  border-radius: 999px;
  border: 1px solid var(--border-color);
  height: fit-content;
}

.ai-audit-kind--duplicate {
  border-color: #f59e0b;
}

.ai-audit-kind--missingImage {
  border-color: #ef4444;
}

.ai-audit-kind--ok {
  border-color: #22c55e;
}

.ai-audit-message {
  font-size: 12px;
  line-height: 1.4;
}

.ai-audit-detail {
  font-size: 10px;
  opacity: 0.6;
  white-space: pre-wrap;
  word-break: break-all;
  margin-top: 2px;
}

.ai-audit-note {
  font-size: 10px;
  opacity: 0.55;
  margin-top: 6px;
}
</style>
