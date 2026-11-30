<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue';
import { useAiStore } from '../../stores/ai';
import { useAiConfigStore } from '../../stores/aiConfig';
import { useAiSession } from '../../composables/useAiSession';
import type { AppEditorExpose } from '../../composables/useAppEditorState';
import type { AiChatMessage } from '../../services/tauri/ai';

const props = defineProps<{
  editorRef: AppEditorExpose | null;
}>();

const aiStore = useAiStore();
const aiConfigStore = useAiConfigStore();
const session = useAiSession();

const isExpanded = ref(false);
const instruction = ref('');
const streamingSessionId = ref<string | null>(null);
const streamingMessageId = ref<string | null>(null);
const messageAreaRef = ref<HTMLElement | null>(null);

const activeSession = computed(() => aiStore.activeSession);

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
</script>

<template>
  <div class="ai-dock" :class="{ 'ai-dock--expanded': isExpanded }">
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
          <template v-for="message in activeSession.messages" :key="message.id">
            <div class="ai-msg" :class="`ai-msg--${message.role}`">
              <div class="ai-msg-bubble">
                <template v-if="message.role === 'assistant' && streamingMessageId === message.id">
                  {{ message.content }}<span class="ai-cursor">▍</span>
                </template>
                <template v-else>{{ message.content }}</template>
                <span v-if="message.usage?.totalTokens" class="ai-msg-tokens">
                  {{ message.usage.estimated ? '~' : '' }}{{ message.usage.totalTokens }} tokens
                </span>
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
  width: 380px;
  max-width: 90vw;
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
</style>
