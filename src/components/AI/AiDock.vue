<script setup lang="ts">
import { computed, nextTick, onUnmounted, ref, watch } from 'vue';
import { renderAiMessageMarkdown } from '../../utils/ai-markdown';
import { describeDroppedResources, sanitizeMarkdownForAi } from '../../utils/ai-context';
import { useAiStore } from '../../stores/ai';
import { useAiConfigStore } from '../../stores/aiConfig';
import { useAiSession } from '../../composables/useAiSession';
import { useAiModelCatalog } from '../../composables/useAiModelCatalog';
import type { AppEditorExpose } from '../../composables/useAppEditorState';
import type { AiChatMessage, AiMessageDto } from '../../services/tauri/ai';
import { writeText } from '../../services/tauri/clipboard';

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
// 每次打开回到默认宽度，避免拖太窄下次打不开）。默认宽度为屏幕 30%（下限 200px）。
const DOCK_WIDTH_DEFAULT_RATIO = 0.3;
const DOCK_WIDTH_MIN = 200;
const DEFAULT_DOCK_WIDTH = Math.max(
  Math.round(window.innerWidth * DOCK_WIDTH_DEFAULT_RATIO),
  DOCK_WIDTH_MIN,
);
const dockWidth = ref(DEFAULT_DOCK_WIDTH);
/** 左右拖动调整宽度：拖动条状态。 */
const isResizing = ref(false);
// 工作区整理（ai.audit）状态
const isAuditing = ref(false);
const auditIssues = ref<Array<{ kind: string; message: string; detail?: string }>>([]);
/** 当前工作区根路径（props 注入）。 */
const workspaceRootPath = computed(() => props.workspaceRoot ?? null);
const streamingSessionId = ref<string | null>(null);
const streamingMessageId = ref<string | null>(null);
/** 发送链路的用户可见错误（无 Provider、空响应等），发送新指令时清除。 */
const sessionError = ref<string | null>(null);
// ── 输入框「/」命令与「@」引用 ────────────────────────────────
/** 触发模式：null=普通输入，'slash'=已输入 / 前缀，'ref'=已输入 @ 前缀。 */
const triggerMode = ref<'slash' | 'ref' | null>(null);
/** 当前触发词之后的过滤关键词（/ 或 @ 后面的文字）。 */
const triggerQuery = ref('');
/** 弹窗选中索引。 */
const triggerSelectedIndex = ref(0);
const inputFieldRef = ref<HTMLTextAreaElement | null>(null);
/** 弹窗条目：/ 命令列表。 */
const slashItems = [
  { id: 'ai.understand', title: '理解选区', icon: '💡', desc: '解释选中内容的含义、概念与逻辑' },
  { id: 'ai.rewrite', title: '润色选区', icon: '✍️', desc: '润色、扩写、改语气（支持迭代）' },
  { id: 'ai.translate', title: '翻译选区', icon: '🌐', desc: '中英互译，保持 Markdown 结构' },
  { id: 'ai.summarize', title: '总结全文', icon: '✨', desc: '生成全文摘要与要点' },
  { id: 'ai.outline', title: '生成大纲', icon: '📋', desc: '标题层级大纲与结构建议' },
  { id: 'ai.audit', title: '整理工作区', icon: '🧹', desc: '扫描重复文件名与缺失图片' },
];
/** 仅作用于选区的命令：没有选中内容时给出「请先选中」提示。 */
const SELECTION_COMMANDS = new Set(['ai.understand', 'ai.rewrite', 'ai.translate']);
/** @ 引用候选（当前为空数组时提示无选区）。 */
const filteredSlashItems = computed(() => {
  const q = triggerQuery.value.toLowerCase();
  if (!q) return slashItems;
  return slashItems.filter(
    (item) => item.title.toLowerCase().includes(q) || item.desc.toLowerCase().includes(q),
  );
});
/** @ 引用时的选区快照（触发 @ 时实时抓取，发送时以此为准）。 */
const selectionSnapshot = ref('');
/** 是否有可 @ 引用的选区（依据最近一次抓取的快照）。 */
const hasSelection = computed(() => Boolean(selectionSnapshot.value.trim()));

/** 取编辑器当前选区文本（每次触发 @ 时实时读取）。 */
function readEditorSelection(): string {
  return props.editorRef?.getSelectionMarkdown?.() ?? '';
}

/** 多行输入框随内容自动增高（1~6 行，超出内部滚动）。 */
function autoResizeInput() {
  const el = inputFieldRef.value;
  if (!el) {
    return;
  }
  el.style.height = 'auto';
  // scrollHeight 已包含 padding，直接作为目标高度，由 CSS max-height 封顶。
  el.style.height = `${el.scrollHeight}px`;
}

/** 输入变化：检测 / 与 @ 触发并更新弹窗状态。 */
function onInputChange() {
  autoResizeInput();
  const value = instruction.value;
  // 以光标前的文本判断触发词，避免多行输入时匹配到上一行的 / 或 @。
  const caret = inputFieldRef.value?.selectionStart ?? value.length;
  const beforeCaret = value.slice(0, caret);

  // 「/」只在当前行行首触发（命令语义）。
  const lineStart = beforeCaret.lastIndexOf('\n') + 1;
  const currentLine = beforeCaret.slice(lineStart);
  if (currentLine.startsWith('/')) {
    triggerMode.value = 'slash';
    triggerQuery.value = currentLine.slice(1);
    triggerSelectedIndex.value = 0;
    return;
  }

  // 「@」在光标前最近的 @ 之后取关键词；若已用空格收尾则视为引用已完成。
  const atPos = beforeCaret.lastIndexOf('@');
  if (atPos >= 0) {
    const query = beforeCaret.slice(atPos + 1);
    if (!/\s/.test(query)) {
      triggerMode.value = 'ref';
      triggerQuery.value = query;
      triggerSelectedIndex.value = 0;
      // 触发时实时抓取选区快照（发送时以快照为准，避免中途选区变化）。
      selectionSnapshot.value = readEditorSelection();
      return;
    }
  }

  triggerMode.value = null;
  triggerQuery.value = '';
}

/** 应用选中的 / 命令：写入命令 id，进入可再编辑状态。 */
function applySlashItem(item: (typeof slashItems)[number]) {
  instruction.value = `/${item.id} `;
  triggerMode.value = null;
  triggerQuery.value = '';
  inputFieldRef.value?.focus();
  autoResizeInput();
}

/** 应用 @ 引用：把选区快照写入引用缓存，输入框保留 @ 标记占位。 */
function applyRef() {
  const selection = selectionSnapshot.value;
  if (!selection.trim()) {
    // 无选区：给出提示并退出触发态。
    sessionError.value = '编辑器中没有选中的内容，请先在编辑器中选中文字再输入 @ 引用。';
    triggerMode.value = null;
    triggerQuery.value = '';
    return;
  }
  sessionError.value = null;
  // 用光标前的 @ 定位，替换成固定占位符（发送时展开为实际选区内容）。
  const caret = inputFieldRef.value?.selectionStart ?? instruction.value.length;
  const atPos = instruction.value.slice(0, caret).lastIndexOf('@');
  if (atPos >= 0) {
    instruction.value =
      instruction.value.slice(0, atPos) +
      '@选区 ' +
      instruction.value.slice(atPos + 1 + triggerQuery.value.length);
  }
  referencedSelection.value = selection;
  triggerMode.value = null;
  triggerQuery.value = '';
  inputFieldRef.value?.focus();
  autoResizeInput();
}

/** @ 引用的选区内容（applyRef 写入；每次发送后清空）。 */
const referencedSelection = ref('');
/** 输入框内是否存在未展开的 @ 引用占位。 */
const hasRefPlaceholder = computed(() => instruction.value.includes('@选区'));

/** 弹窗确认（回车触发当前高亮项）。 */
function confirmTrigger() {
  if (triggerMode.value === 'slash') {
    const item = filteredSlashItems.value[triggerSelectedIndex.value];
    if (item) applySlashItem(item);
    return;
  }
  if (triggerMode.value === 'ref') {
    applyRef();
  }
}

/** 弹窗键盘导航（输入框 keydown 中调用；返回 true 表示已消费）。 */
function onTriggerKeydown(event: KeyboardEvent): boolean {
  if (!triggerMode.value) {
    return false;
  }
  const count =
    triggerMode.value === 'slash' ? filteredSlashItems.value.length : hasSelection.value ? 1 : 0;
  if (event.key === 'ArrowUp' && count > 0) {
    triggerSelectedIndex.value = (triggerSelectedIndex.value - 1 + count) % count;
    return true;
  }
  if (event.key === 'ArrowDown' && count > 0) {
    triggerSelectedIndex.value = (triggerSelectedIndex.value + 1) % count;
    return true;
  }
  if (event.key === 'Enter' || event.key === 'Tab') {
    confirmTrigger();
    return true;
  }
  if (event.key === 'Escape') {
    triggerMode.value = null;
    triggerQuery.value = '';
    return true;
  }
  return false;
}
/** streaming 卡死看门狗：正常请求结束（含取消/错误）必然经过 finally 复位，
 *  若长时间未复位（如 HMR 替换组件后回调丢失、invoke 悬挂），自动解除禁用并提示。 */
const STREAMING_WATCHDOG_MS = 5 * 60 * 1000;
let streamingWatchdog: ReturnType<typeof setTimeout> | null = null;

watch(
  () => aiStore.streaming,
  (streaming) => {
    if (streamingWatchdog) {
      clearTimeout(streamingWatchdog);
      streamingWatchdog = null;
    }
    if (streaming) {
      streamingWatchdog = setTimeout(() => {
        if (aiStore.streaming) {
          aiStore.setStreaming(false, null);
          streamingSessionId.value = null;
          streamingMessageId.value = null;
          sessionError.value = '请求长时间未响应，已自动恢复输入。可点击「停止」后重试，或重启应用。';
        }
      }, STREAMING_WATCHDOG_MS);
    }
  },
);
const messageAreaRef = ref<HTMLElement | null>(null);
// 历史折叠与版本对比状态
const showAllHistory = ref(false);
const diffMessageId = ref<string | null>(null);
/** 刚复制过的消息 id（短暂显示「已复制」）。 */
const copiedMessageId = ref<string | null>(null);
let copyResetTimer: ReturnType<typeof setTimeout> | null = null;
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

/** 是否处于「请求已发出、还没收到第一个字符」的等待态。
 *  此时 assistant 消息内容为空，若直接渲染气泡就是一个空白框，
 *  因此单独显示等待文案与呼吸点动画。 */
function isAwaitingFirstToken(message: AiMessageDto): boolean {
  return isLiveAssistantMessage(message) && !(message.content ?? '').trim();
}

/** 这条 assistant 消息是否是本次请求进行中的那条。
 *  注意 streamingMessageId 要等第一个增量才拿到，请求刚发出时它还是 null，
 *  所以再补一个兜底：请求进行中且这是活跃会话的最后一条消息，也算进行中，
 *  否则首个 token 之前这条消息会被当成已完成，渲染成一个空白气泡。 */
function isLiveAssistantMessage(message: AiMessageDto): boolean {
  if (message.role !== 'assistant' || message.status !== 'streaming') {
    return false;
  }
  if (streamingMessageId.value === message.id) {
    return true;
  }
  if (!aiStore.streaming) {
    return false;
  }
  const session = activeSession.value;
  const lastMessage = session?.messages[session.messages.length - 1];
  return lastMessage?.id === message.id;
}

/** 是否已经开始收到内容（决定显示光标还是等待态）。 */
function isStreamingMessage(message: AiMessageDto): boolean {
  return message.role === 'assistant' && streamingMessageId.value === message.id;
}

/** 是否走 Markdown 富文本气泡：已结束且有内容。
 *  进行中的消息走纯文本防抖动；等待中/空回复走占位分支，都不渲染空白气泡。 */
function shouldRenderMarkdown(message: AiMessageDto): boolean {
  return (
    message.role === 'assistant' &&
    !isLiveAssistantMessage(message) &&
    (message.content ?? '').trim() !== ''
  );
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
  const providerName =
    aiConfigStore.providerById(session.providerId)?.name ?? session.providerId;
  return `${providerName} · ${session.modelId || '（未选模型）'}`;
});

// ── 会话界面的默认 Provider / 模型切换 ─────────────────────
/** 可选 Provider：已启用的那些（未启用不会出现在会话里）。 */
const dockProviders = computed(() => aiConfigStore.config.providers.filter((p) => p.enabled));
/** 当前生效的 Provider（用户设为默认的那个；否则第一个可用项）。 */
const activeProvider = computed(() => aiConfigStore.activeProvider);
const activeProviderId = computed(() => activeProvider.value?.id ?? '');
/** 模型目录：先命中 model-cache 立即渲染，再后台同步远端（只在有变化时更新）。 */
const modelCatalog = useAiModelCatalog();
/** 模型下拉数据源（Provider 提供的全部模型，不是只有缺省模型）。 */
const dockModels = modelCatalog.models;
const modelSwitchMessage = modelCatalog.message;

/** 收起 / 切 Provider 时都重新加载一遍模型目录。 */
watch(
  () => [isExpanded.value, activeProviderId.value] as const,
  async ([expanded, _providerId]) => {
    if (!expanded) {
      return;
    }
    await modelCatalog.load(activeProvider.value);
  },
  { immediate: true },
);

/** 切换默认 Provider（写入 global.defaultProviderId 并立即落盘）。 */
async function onDockProviderChange(event: Event) {
  const providerId = (event.target as HTMLSelectElement).value;
  const provider = aiConfigStore.providerById(providerId);
  if (!provider || aiConfigStore.isDefaultProvider(providerId)) {
    return;
  }
  aiConfigStore.setDefaultProvider(providerId);
  // 进行中的会话（还没发新指令）也一并切换，下一轮即生效。
  const session = activeSession.value;
  if (session) {
    aiStore.switchSessionProvider(session.id, provider.id, provider.defaultModelId?.trim() ?? '');
  }
  await persistDockSwitch(
    provider.defaultModelId?.trim()
      ? `默认 Provider 已切换为「${provider.name}」`
      : `默认 Provider 已切换为「${provider.name}」，请先选择模型`,
  );
  await modelCatalog.load(provider);
}

/** 切换默认模型（写回该 Provider 的 defaultModelId 并立即落盘）。 */
async function onDockModelChange(event: Event) {
  const modelId = (event.target as HTMLSelectElement).value;
  const provider = activeProvider.value;
  if (!provider || !modelId) {
    return;
  }
  aiConfigStore.updateProvider(provider.id, { defaultModelId: modelId });
  // 当前会话同步换模型（Provider 一致时才改，避免串到别的 Provider）。
  const session = activeSession.value;
  if (session && session.providerId === provider.id) {
    aiStore.switchSessionProvider(session.id, provider.id, modelId);
  }
  await persistDockSwitch(`默认模型已更新为「${modelId}」，下一轮会话生效`);
}

/** ↻：强制重新同步模型列表（忽略节流，并给出可见结果）。
 *  没有默认模型且列表非空时顺带补一个，省得用户再选一次。 */
async function refreshDockModels() {
  const provider = activeProvider.value;
  if (!provider || modelCatalog.isSyncing.value) {
    return;
  }
  await modelCatalog.load(provider, { force: true });
  if (!provider.defaultModelId?.trim() && dockModels.value[0]) {
    const modelId = dockModels.value[0].id;
    aiConfigStore.updateProvider(provider.id, { defaultModelId: modelId });
    const session = activeSession.value;
    if (session && session.providerId === provider.id) {
      aiStore.switchSessionProvider(session.id, provider.id, modelId);
    }
    await persistDockSwitch(`已更新模型列表，默认模型设为「${modelId}」`);
  }
}

/** 落盘并给出可见结果（失败保留本地状态并提示）。 */
async function persistDockSwitch(message: string) {
  try {
    await aiConfigStore.save();
    modelSwitchMessage.value = message;
  } catch {
    modelSwitchMessage.value = `保存失败：${aiConfigStore.lastError ?? '未知错误'}`;
  }
}

/** 模型下拉选项：缓存列表 + 当前手工填写的模型（可能不在缓存里）。 */
const dockModelOptions = computed(() => {
  const options = dockModels.value.map((model) => ({
    id: model.id,
    label: model.displayName || model.id,
  }));
  const current = activeProvider.value?.defaultModelId?.trim();
  if (current && !options.some((option) => option.id === current)) {
    options.unshift({ id: current, label: `${current}（当前）` });
  }
  return options;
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
  const raw = props.editorRef?.getSelectionMarkdown?.() ?? '';
  if (!raw.trim()) {
    return [];
  }
  // 选区内的本地图片/文件引用降级为文本，避免模型分析不可访问资源时忽略整段。
  const cleaned = sanitizeMarkdownForAi(raw);
  const note = describeDroppedResources(cleaned);
  return [
    {
      role: 'user',
      content: `以下是我选中的内容：\n\n${cleaned.markdown}${note ? `\n${note}` : ''}`,
    },
  ];
}

/** 全文上下文（文档级 AI 功能用）：同样降级本地资源引用。 */
function buildDocumentContext(): AiChatMessage[] {
  const raw = props.editorRef?.getContent?.() ?? '';
  if (!raw.trim()) {
    return [];
  }
  const cleaned = sanitizeMarkdownForAi(raw);
  const note = describeDroppedResources(cleaned);
  return [
    {
      role: 'user',
      content: `文档全文：\n\n${cleaned.markdown}${note ? `\n${note}` : ''}`,
    },
  ];
}

async function ensureConfigLoaded() {
  if (!aiConfigStore.isLoaded) {
    await aiConfigStore.load();
  }
}

async function submit() {
  const text = instruction.value.trim();
  if (!text || aiStore.streaming) {
    return;
  }

  // 解析输入：/命令前缀 + @选区 引用 + 自由文本。
  let commandId: string | null = null;
  let body = text;
  const slashMatch = text.match(/^\/(\S+)\s*([\s\S]*)$/);
  if (slashMatch) {
    commandId = slashMatch[1];
    body = slashMatch[2].trim();
  }

  // @选区 占位符展开为引用的选区快照。
  const hasRef = hasRefPlaceholder.value && referencedSelection.value.trim();
  if (hasRefPlaceholder.value && !referencedSelection.value.trim()) {
    // 占位符存在但引用内容为空：恢复输入并提示。
    sessionError.value = '指令中的 @选区 没有对应内容，请重新输入 @ 引用编辑器选区。';
    return;
  }

  // 指令组装：引用内容与正文分开发送（引用进 sourceContext，正文进 instruction）。
  const contextMessages: AiChatMessage[] = [];
  if (hasRef) {
    // @ 引用的选区同样清洗本地资源引用，保证缺失图片/文件不阻断分析。
    const cleaned = sanitizeMarkdownForAi(referencedSelection.value);
    const note = describeDroppedResources(cleaned);
    contextMessages.push({
      role: 'user',
      content: `以下是我引用的选区内容：\n\n${cleaned.markdown}${note ? `\n${note}` : ''}`,
    });
    // 正文里的 @选区 占位符只是 UI 标记，实际内容已在上下文中，发送前去掉。
    body = body.replace(/@选区/g, ' ').replace(/\s+/g, ' ').trim();
  }
  // 未显式 @ 引用时沿用实时选区（原有行为）。
  if (!hasRef) {
    contextMessages.push(...buildSelectionContext());
  }

  // 只有 @选区、没有额外文字时给一条默认指令，避免空指令无法发送。
  const effectiveText =
    body || commandIdTitle(commandId) || (hasRef ? '请分析以上引用的内容。' : '');
  if (!effectiveText) {
    return;
  }

  instruction.value = '';
  sessionError.value = null;
  autoResizeInput();

  // /命令：映射到对应 AI 功能（复用 runFeature 的会话语义）。
  if (commandId) {
    const known = slashItems.some((item) => item.id === commandId);
    if (!known) {
      instruction.value = text;
      autoResizeInput();
      sessionError.value = `未知命令 /${commandId}，可用命令：${slashItems.map((i) => i.id).join('、')}`;
      return;
    }
    // 结束当前会话，命令开启对应功能的全新会话。
    aiStore.setActiveSession(null);
    isExpanded.value = true;
    await ensureConfigLoaded();
    // 只有用户在命令后追加了文字时才覆盖默认指令；否则传 undefined，
    // 让 runFeatureDetailed 使用该功能内置的详细指令（否则会把「理解选区」
    // 这类菜单标题当成指令发给模型，效果大打折扣）。
    const outcome = await runFeatureDetailed(commandId, body || undefined);
    if (!outcome.ok) {
      instruction.value = text;
      autoResizeInput();
      sessionError.value = featureFailureMessage(outcome.reason);
    }
    return;
  }

  // 已有活跃会话 → 迭代轮；否则新会话。
  if (activeSession.value && activeSession.value.status !== 'discarded') {
    const sessionId = activeSession.value.id;
    await session.continueSession({
      sessionId,
      instruction: effectiveText,
      // 每轮取实时选区/引用作为初始上下文：更换选区后旧选区被最新内容覆盖。
      extraContext: contextMessages,
      onDelta: (_delta, sid, mid) => {
        streamingSessionId.value = sid;
        streamingMessageId.value = mid;
        void scrollToBottom();
      },
    });
    streamingSessionId.value = null;
    streamingMessageId.value = null;
    referencedSelection.value = '';
    await scrollToBottom();
  } else {
    const result = await session.startSession({
      feature: 'selectionRewrite',
      title: '选区改写',
      sourceContext: contextMessages,
      instruction: effectiveText,
      onDelta: (_delta, sessionId, messageId) => {
        streamingSessionId.value = sessionId;
        streamingMessageId.value = messageId;
        void scrollToBottom();
      },
    });
    streamingSessionId.value = null;
    streamingMessageId.value = null;
    referencedSelection.value = '';
    if (!result) {
      // 未发起会话（无已启用 Provider）：恢复输入并给出可见提示，避免「点了没反应」。
      instruction.value = text;
      autoResizeInput();
      sessionError.value =
        '未发起会话：请先在设置中启用 AI 功能，并配置至少一个 Provider 与默认模型。';
      return;
    }
    await scrollToBottom();
  }
}

/** /命令 id → 中文标题（命令后无正文时的默认指令文本）。 */
function commandIdTitle(commandId: string | null): string {
  if (!commandId) return '';
  const item = slashItems.find((i) => i.id === commandId);
  return item ? item.title : commandId;
}

/** 输入框键盘处理：弹窗打开时导航优先，否则回车发送。 */
function onInputKeydown(event: KeyboardEvent) {
  if (triggerMode.value && onTriggerKeydown(event)) {
    event.preventDefault();
    return;
  }
  if (event.key === 'Enter') {
    // Shift+Enter（或输入法组合中）换行，其余情况发送。
    if (event.shiftKey || event.isComposing) {
      return;
    }
    event.preventDefault();
    void submit();
  }
}

async function stop() {
  await session.cancelCurrent();
}

/** 新建会话：当前会话保持原样（已持久化），清空活跃指向与输入错误提示，
 *  下一条指令将开启全新会话。 */
function startNewSession() {
  if (aiStore.streaming) {
    return;
  }
  aiStore.setActiveSession(null);
  sessionError.value = null;
  showAllHistory.value = false;
  diffMessageId.value = null;
}

/** 采纳某条 assistant 回复：把该轮内容插入编辑器（有选区则替换，无选区光标处插入），
 *  并标记该消息已采纳。逐条按钮都走这里，不只是最新一轮。 */
async function insertMessage(message: AiChatMessage & { id: string }) {
  const editor = props.editorRef;
  const sessionState = activeSession.value;
  if (!editor || !sessionState) {
    return;
  }
  const content = message.content?.trim();
  if (!content) {
    return;
  }

  // 优先走编辑器暴露的 insertMarkdown（Markdown 感知 + 选区记忆 + 脏状态处理）。
  const inserted = await editor.insertMarkdown?.(content);
  if (!inserted) {
    // 兜底：编辑器尚未提供该方法时，按纯文本插入当前选区。
    const view = editor.getEditorView();
    if (!view) {
      return;
    }
    const { from, to } = view.state.selection;
    view.dispatch(view.state.tr.replaceWith(from, to, view.state.schema.text(content)));
    const { useFileStore } = await import('../../stores/file');
    const fileStore = useFileStore();
    fileStore.markUserEdit();
    fileStore.setContent(editor.getContent?.() ?? '');
  }

  session.acceptMessage(sessionState.id, message.id);
}

/** 复制某条消息内容到剪贴板（纯文本）。 */
async function copyMessage(message: { id: string; content: string }) {
  const text = message.content ?? '';
  if (!text.trim()) {
    return;
  }
  try {
    // Tauri 插件优先，非 Tauri 环境内部回退到 Web Clipboard API。
    await writeText(text);
  } catch (error) {
    console.error('[AiDock] 复制失败:', error);
    sessionError.value = '复制失败，请手动选择文本复制（可直接在对话内容上拖选）。';
    return;
  }
  copiedMessageId.value = message.id;
  // 短暂高亮，提示复制成功。
  if (copyResetTimer) {
    clearTimeout(copyResetTimer);
  }
  copyResetTimer = setTimeout(() => {
    copiedMessageId.value = null;
    copyResetTimer = null;
  }, 1500);
}

// ── 左右拖动调整宽度（右缘贴窗口右边，向左拖变宽） ─────────────
// 最小宽度与默认下限一致：至少 200px。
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

onUnmounted(() => {
  if (streamingWatchdog) {
    clearTimeout(streamingWatchdog);
    streamingWatchdog = null;
  }
  if (copyResetTimer) {
    clearTimeout(copyResetTimer);
    copyResetTimer = null;
  }
});

watch(
  () => isExpanded.value,
  async (expanded) => {
    if (expanded && !aiConfigStore.isLoaded) {
      await ensureConfigLoaded();
    }
  },
);

/** runFeature 的结果：成功返回启动的会话结果，失败返回具体原因。
 *  调用方据此给出准确提示，避免把所有失败都说成「未启用 Provider」。 */
type FeatureOutcome =
  | { ok: true; result: unknown }
  | { ok: false; reason: 'noProvider' | 'noSelection' | 'emptyDocument' | 'unknownCommand' | 'locked' };

/** 是否存在可用的 AI 能力：总开关打开 + 已启用且配置了默认模型的 Provider。
 *  （用于区分「未配置」与其它失败；与悬浮菜单/命令面板的禁用判定一致。） */
function hasEnabledProvider(): boolean {
  return aiConfigStore.isAiUsable;
}

/** 命令面板触发的 AI 功能入口（ai.summarize / ai.translate / ai.outline /
 *  ai.rewrite / ai.dock）。展开 Dock 并直接发起对应功能的会话。
 *  instructionOverride：/命令输入时用户附带的指令文本（覆盖默认指令）。 */
async function runFeatureDetailed(
  commandId: string,
  instructionOverride?: string,
): Promise<FeatureOutcome> {
  isExpanded.value = true;
  await ensureConfigLoaded();

  // 工作区整理（ai.audit）：只读扫描 + 逐项确认清单（不走 AI 会话）。
  if (commandId === 'ai.audit') {
    await runWorkspaceAudit();
    return { ok: true, result: null };
  }

  const selection = props.editorRef?.getSelectionMarkdown?.() ?? '';
  const documentContext = buildDocumentContext();

  const featureMap: Record<
    string,
    { feature: string; title: string; instruction: string; context: AiChatMessage[] }
  > = {
    'ai.summarize': {
      feature: 'summarize',
      title: '全文总结',
      instruction: '请总结这篇文档的核心内容，列出 3-5 个要点，用 Markdown 列表输出。',
      context: documentContext,
    },
    'ai.understand': {
      feature: 'understand',
      title: '理解选区',
      instruction:
        '请解释我选中的内容：说明它在讲什么、关键概念与术语的含义、整体逻辑结构。'
        + '如果包含代码，请说明它的作用与执行流程；如果有隐含前提或需要注意的坑，也一并指出。'
        + '用 Markdown 小标题组织，保持简洁准确。',
      context: selection.trim() ? buildSelectionContext() : [],
    },
    'ai.translate': {
      feature: 'translate',
      title: '选区翻译',
      instruction:
        '请翻译以下内容：中文译英文，英文译中文；保持 Markdown 结构与术语一致性，只输出译文。',
      context: selection.trim() ? buildSelectionContext() : [],
    },
    'ai.outline': {
      feature: 'outline',
      title: '生成大纲',
      instruction: '请为这篇文档生成标题层级大纲，并指出结构上可改进的地方。',
      context: documentContext,
    },
    'ai.rewrite': {
      feature: 'selectionRewrite',
      title: '选区改写',
      instruction: selection.trim()
        ? '请润色选中的内容，使其更流畅、专业，保持原意与 Markdown 格式。'
        : '请告诉我你想改写的内容（先在编辑器中选中文字）。',
      context: selection.trim() ? buildSelectionContext() : [],
    },
  };

  const spec = featureMap[commandId];
  if (!spec) {
    return { ok: false, reason: 'unknownCommand' }; // ai.dock：仅展开
  }
  // 配置级阻塞优先提示：没有任何已启用 Provider 时，选区/文档判断都没有意义。
  if (!hasEnabledProvider()) {
    return { ok: false, reason: 'noProvider' };
  }
  // 选区类功能必须有选区，否则给出「请先选中」而不是误导性的 Provider 提示。
  if (SELECTION_COMMANDS.has(commandId)) {
    if (!selection.trim()) {
      return { ok: false, reason: 'noSelection' };
    }
  }
  // 全文类功能需要文档有内容。
  if ((commandId === 'ai.summarize' || commandId === 'ai.outline') && !documentContext.length) {
    return { ok: false, reason: 'emptyDocument' };
  }

  const result = await session.startSession({
    feature: spec.feature,
    title: spec.title,
    sourceContext: spec.context,
    instruction: instructionOverride?.trim() || spec.instruction,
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
    return { ok: true, result };
  }
  return { ok: false, reason: 'noProvider' };
}

/** 对外入口（命令面板调用）：保留原有签名，结果只用于判断是否发起。 */
async function runFeature(commandId: string, instructionOverride?: string): Promise<unknown> {
  const outcome = await runFeatureDetailed(commandId, instructionOverride);
  return outcome.ok ? outcome.result : null;
}

/** 失败原因 → 用户可读提示文案。 */
function featureFailureMessage(reason: string): string {
  switch (reason) {
    case 'noSelection':
      return '该命令需要先选中内容：请在编辑器中选中文字后再执行（也可在输入框输入 @ 引用选区）。';
    case 'emptyDocument':
      return '当前文档为空，没有可分析的内容。';
    case 'unknownCommand':
      return '未知命令，请输入 / 查看可用命令。';
    case 'locked':
      return '当前有请求正在进行，请稍候或先停止。';
    case 'noProvider':
    default:
      return '未发起会话：请先在设置中启用 AI 功能，并配置至少一个 Provider 与默认模型。';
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
        <button
          class="ai-dock-header-btn"
          type="button"
          title="结束当前会话，开始新会话"
          :disabled="aiStore.streaming"
          @click="startNewSession"
        >
          新建会话
        </button>
        <button class="ai-dock-collapse" type="button" title="收起" @click="isExpanded = false">
          <span class="ai-dock-collapse-icon">⌄</span>
        </button>
      </div>

      <!-- 默认 Provider / 模型切换条：会话界面直接切换默认项，
           切换后立即落盘；对之后的新会话（及当前会话的后续轮次）生效。 -->
      <div class="ai-dock-switcher">
        <label class="ai-dock-switcher-field">
          <span class="ai-dock-switcher-label">Provider</span>
          <select
            class="ai-dock-select"
            :value="activeProviderId"
            :disabled="aiStore.streaming || dockProviders.length === 0"
            title="切换会话默认 Provider"
            @change="onDockProviderChange"
          >
            <option v-if="dockProviders.length === 0" value="">未启用任何 Provider</option>
            <option v-for="provider in dockProviders" :key="provider.id" :value="provider.id">
              {{ provider.name }}{{ aiConfigStore.isDefaultProvider(provider.id) ? '（默认）' : '' }}
            </option>
          </select>
        </label>
        <label class="ai-dock-switcher-field">
          <span class="ai-dock-switcher-label">模型</span>
          <select
            class="ai-dock-select"
            :value="activeProvider?.defaultModelId ?? ''"
            :disabled="aiStore.streaming || !activeProvider"
            title="更新默认模型（下一轮会话生效）"
            @change="onDockModelChange"
          >
            <option value="">未选择模型</option>
            <option v-for="option in dockModelOptions" :key="option.id" :value="option.id">
              {{ option.label }}
            </option>
          </select>
        </label>
        <button
          class="ai-dock-switcher-refresh"
          type="button"
          :disabled="modelCatalog.isSyncing.value || aiStore.streaming || !activeProvider"
          title="从远端重新同步模型列表"
          @click="refreshDockModels"
        >
          {{ modelCatalog.isSyncing.value ? '…' : '↻' }}
        </button>
        <span v-if="modelSwitchMessage" class="ai-dock-switcher-hint">{{ modelSwitchMessage }}</span>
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
              <!-- assistant：Markdown 渲染（流式中纯文本防抖动，完成后富文本）
                   等待首个 token / 结束后仍为空的消息都不走这里，交下面分支处理，
                   避免渲染出一个空白气泡。 -->
              <!-- eslint-disable vue/no-v-html -- 内容经 ai-markdown html:false 转义，无原始 HTML -->
              <div
                v-if="shouldRenderMarkdown(message)"
                class="ai-msg-bubble ai-msg-markdown"
                v-html="renderAiMessageMarkdown(message.content || '')"
              />
              <!-- eslint-enable vue/no-v-html -->
              <!-- user / 流式中 / 等待中：纯文本 -->
              <div v-else class="ai-msg-bubble">
                <!-- 等待首个 token：显示占位文案 + 呼吸点，避免空白气泡 -->
                <span
                  v-if="isAwaitingFirstToken(message)"
                  class="ai-waiting"
                  role="status"
                  aria-live="polite"
                >
                  <span class="ai-waiting-text">正在等待 AI 回复</span>
                  <span class="ai-waiting-dots" aria-hidden="true">
                    <span class="ai-waiting-dot"></span>
                    <span class="ai-waiting-dot"></span>
                    <span class="ai-waiting-dot"></span>
                  </span>
                </span>
                <template v-else-if="isStreamingMessage(message)">
                  {{ message.content }}<span class="ai-cursor">▍</span>
                </template>
                <!-- 已结束却没有内容（例如中途取消）：不留空白气泡，给一句说明 -->
                <span
                  v-else-if="message.role === 'assistant' && !(message.content ?? '').trim()"
                  class="ai-msg-placeholder"
                >
                  本轮没有返回内容
                </span>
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
              <!-- 每条消息的底部操作：用户消息仅复制；assistant 消息复制 + 插入。
                   等待回复时没有内容可复制，先不显示，避免空操作。 -->
              <div v-if="!isAwaitingFirstToken(message)" class="ai-msg-toolbar">
                <button
                  class="ai-msg-tool"
                  type="button"
                  :title="copiedMessageId === message.id ? '已复制' : '复制内容'"
                  @click="copyMessage(message)"
                >
                  {{ copiedMessageId === message.id ? '✓ 已复制' : '⧉ 复制' }}
                </button>
                <button
                  v-if="message.role === 'assistant' && message.status === 'done'"
                  class="ai-msg-tool ai-msg-tool--insert"
                  type="button"
                  title="把这条回复插入编辑器（有选区则替换选区）"
                  @click="insertMessage(message)"
                >
                  ⤵ 插入
                </button>
              </div>
            </div>
          </template>
        </template>
        <div v-else class="ai-dock-empty">
          <p>选中内容后输入指令（如「润色」「改正式」），</p>
          <p>或直接提问开始会话。结果可继续修改，满意后插入。</p>
        </div>
        <div v-if="sessionError" class="ai-session-error">⚠ {{ sessionError }}</div>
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
        <div class="ai-input-wrap">
          <!-- / 命令弹窗 -->
          <div v-if="triggerMode === 'slash'" class="ai-trigger-pop">
            <div
              v-for="(item, index) in filteredSlashItems"
              :key="item.id"
              class="ai-trigger-item"
              :class="{ 'ai-trigger-item--active': index === triggerSelectedIndex }"
              @mouseenter="triggerSelectedIndex = index"
              @mousedown.prevent="applySlashItem(item)"
            >
              <span class="ai-trigger-icon">{{ item.icon }}</span>
              <div class="ai-trigger-text">
                <div class="ai-trigger-title">{{ item.title }}</div>
                <div class="ai-trigger-desc">{{ item.desc }}</div>
              </div>
            </div>
            <div v-if="filteredSlashItems.length === 0" class="ai-trigger-empty">
              没有匹配的命令
            </div>
          </div>
          <!-- @ 引用弹窗 -->
          <div v-else-if="triggerMode === 'ref'" class="ai-trigger-pop">
            <div
              class="ai-trigger-item"
              :class="{
                'ai-trigger-item--active': triggerSelectedIndex === 0,
                'ai-trigger-item--disabled': !hasSelection,
              }"
              @mouseenter="triggerSelectedIndex = 0"
              @mousedown.prevent="applyRef"
            >
              <span class="ai-trigger-icon">📎</span>
              <div class="ai-trigger-text">
                <div class="ai-trigger-title">引用编辑器选区</div>
                <div class="ai-trigger-desc">
                  {{
                    hasSelection
                      ? `已选中 ${selectionSnapshot.length} 字，回车插入引用`
                      : '编辑器中没有选中内容'
                  }}
                </div>
              </div>
            </div>
          </div>
          <textarea
            ref="inputFieldRef"
            v-model="instruction"
            class="ai-dock-input-field"
            rows="1"
            placeholder="输入指令；/ 选命令，@ 引用选区，Shift+Enter 换行"
            @input="onInputChange"
            @keydown="onInputKeydown"
          />
        </div>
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
        <span v-if="!aiConfigStore.config.global.enabled">（AI 功能已在设置中关闭）</span>
        <span v-else-if="!aiConfigStore.isAiUsable">（尚未启用 Provider 或未选择默认模型）</span>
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

/* 拖动中全局反馈：文本不可选、光标保持横向调整。
 * 需同时覆盖面板（面板自身声明了 user-select: text 以支持复制）。 */
.ai-dock--resizing,
.ai-dock--resizing .ai-dock-panel {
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
  /* 应用根节点是 select-none（桌面应用防误选），此处恢复可选中，
   * 让对话内容能像普通文本一样鼠标拖选并复制。 */
  user-select: text;
}

/* 按钮标签不参与文本选择（双击按钮不应选中文字）。 */
.ai-dock-panel button {
  user-select: none;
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

/* 标题栏「新建会话」：紧跟在「AI 助手」标题之后（保持原位置）。
   有会话文案时中间的 .ai-dock-model 以 flex:1 占满剩余空间，
   把「新建会话 + 收起」这一组推到右侧；暂无会话文案时由收起按钮自身的
   margin-left:auto 把收起按钮推到最右。 */
.ai-dock-header-btn {
  flex-shrink: 0;
  padding: 2px 8px;
  border: 1px solid var(--border-color);
  border-radius: 6px;
  font-size: 11px;
  cursor: pointer;
  background-color: transparent;
  color: var(--text-color);
  white-space: nowrap;
}

.ai-dock-header-btn:hover:not(:disabled) {
  background-color: var(--bg-secondary);
}

.ai-dock-header-btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

/* 收起按钮：固定在标题栏最右端，与标题栏垂直居中对齐；
   用定宽定高的方形热区而非行内 padding，保证点击区域够大且不随字号抖动。
   margin-left:auto 在暂无会话文案（没有 flex:1 的 .ai-dock-model）时
   把本按钮单独推到最右；有会话文案时该文案已占满，此 margin 为 0。 */
.ai-dock-collapse {
  flex-shrink: 0;
  margin-left: auto;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  padding: 0;
  border: none;
  border-radius: 6px;
  background-color: transparent;
  color: var(--text-color);
  font-size: 18px;
  line-height: 1;
  cursor: pointer;
  transition: background-color 0.15s;
}

.ai-dock-collapse:hover {
  background-color: var(--bg-secondary);
}

/* 箭头字形本身的视觉中心线略偏下，单独上移 2px 校准；边框/热区不动。 */
.ai-dock-collapse-icon {
  display: inline-block;
  transform: translateY(-2px);
}

/* 默认 Provider / 模型切换条：标题栏下方一行。两个下拉各占一半可用宽度
   （min-width:0 保证长名字省略而不是撑开换行），刷新按钮贴行尾，
   提示文案独占下一行。 */
.ai-dock-switcher {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  padding: 8px 12px;
  border-bottom: 1px solid var(--border-color);
}

.ai-dock-switcher-field {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex: 1 1 0;
  min-width: 0;
}

.ai-dock-switcher-label {
  flex-shrink: 0;
  font-size: 11px;
  color: var(--muted-color);
  white-space: nowrap;
}

.ai-dock-select {
  flex: 1 1 0;
  width: 100%;
  min-width: 0;
  padding: 2px 6px;
  border-radius: 6px;
  border: 1px solid var(--border-color);
  background-color: transparent;
  color: var(--text-color);
  font-size: 11px;
  cursor: pointer;
  text-overflow: ellipsis;
}

.ai-dock-select:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.ai-dock-switcher-refresh {
  flex-shrink: 0;
  padding: 2px 8px;
  border-radius: 6px;
  border: 1px solid var(--border-color);
  background-color: transparent;
  color: var(--text-color);
  font-size: 11px;
  cursor: pointer;
  white-space: nowrap;
}

.ai-dock-switcher-refresh:hover:not(:disabled) {
  background-color: var(--bg-secondary);
}

.ai-dock-switcher-refresh:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.ai-dock-switcher-hint {
  flex: 1 1 100%;
  font-size: 10px;
  color: var(--muted-color);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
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

/* 消息底部操作行：复制 / 插入。用户消息右对齐，assistant 左对齐。 */
.ai-msg-toolbar {
  display: flex;
  gap: 6px;
  margin-top: 4px;
  opacity: 0.8;
}

.ai-msg--user .ai-msg-toolbar {
  justify-content: flex-end;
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

/* 消息操作按钮（复制 / 插入）。 */
.ai-msg-tool {
  padding: 1px 8px;
  border-radius: 6px;
  border: 1px solid var(--border-color);
  font-size: 10px;
  line-height: 1.6;
  cursor: pointer;
  background-color: transparent;
  color: var(--text-color);
  white-space: nowrap;
}

.ai-msg-tool:hover {
  background-color: var(--bg-secondary);
}

.ai-msg-tool--insert {
  border-color: var(--primary-color);
}

.ai-msg--user .ai-msg-tool {
  font-size: 10px;
}

.ai-diff {
  margin: 4px 0 0 12px;
  padding: 8px;
  border-radius: 8px;
  border: 1px solid var(--border-color);
  font-size: calc(var(--mk-font-size, 13px) * 0.92);
  line-height: var(--mk-line-height, 1.5);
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

/* 发送链路错误提示（无 Provider、空响应等）。 */
.ai-session-error {
  margin: 8px 12px 0;
  padding: 8px 10px;
  border: 1px solid #ef4444;
  border-radius: 8px;
  font-size: 12px;
  line-height: 1.5;
  word-break: break-word;
}

/* 每条消息：纵向排列（气泡在上，操作按钮在下）。
 * 用 flex-direction: column 而非 row，保证工具栏落在气泡下方、
 * 不会被排到气泡同一行的右侧。 */
.ai-msg {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
}

.ai-msg--user {
  align-items: flex-end;
}

.ai-msg-bubble {
  max-width: 85%;
  padding: 7px 10px;
  border-radius: 10px;
  /* 排版与阅读：消息正文使用全局字体 / 字号 / 行高，缺失时回退原值。 */
  font-family: var(--mk-font-family, var(--font-text)), system-ui, -apple-system,
    'PingFang SC', 'Microsoft YaHei', sans-serif;
  font-size: var(--mk-font-size, 13px);
  line-height: var(--mk-line-height, 1.5);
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
  font-size: calc(var(--mk-font-size, 13px) * 1.08);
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
  font-size: calc(var(--mk-font-size, 13px) * 0.92);
  line-height: var(--mk-line-height, 1.45);
}

.ai-msg-markdown :deep(pre code) {
  background: none;
  padding: 0;
  font-size: inherit;
}

.ai-msg-markdown :deep(code) {
  padding: 1px 4px;
  border-radius: 4px;
  font-size: calc(var(--mk-font-size, 13px) * 0.92);
  background-color: var(--bg-secondary);
}

.ai-msg-markdown :deep(pre code) {
  background-color: transparent;
}

.ai-msg-markdown :deep(table) {
  border-collapse: collapse;
  margin: 6px 0;
  font-size: calc(var(--mk-font-size, 13px) * 0.92);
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

/* 等待首个 token 的占位：文案 + 三点依次呼吸，提示「正在请求」而不是卡住。
   优先用透明度做动画，避免布局抖动。 */
.ai-waiting {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  opacity: 0.72;
}

.ai-waiting-text {
  animation: ai-waiting-breathe 1.6s ease-in-out infinite;
}

.ai-waiting-dots {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  transform: translateY(-1px);
}

.ai-waiting-dot {
  width: 3px;
  height: 3px;
  border-radius: 50%;
  background-color: currentColor;
  animation: ai-waiting-dot 1.2s ease-in-out infinite;
}

.ai-waiting-dot:nth-child(2) {
  animation-delay: 0.15s;
}

.ai-waiting-dot:nth-child(3) {
  animation-delay: 0.3s;
}

@keyframes ai-waiting-breathe {
  50% {
    opacity: 0.35;
  }
}

@keyframes ai-waiting-dot {
  0%,
  60%,
  100% {
    opacity: 0.25;
    transform: translateY(0);
  }
  30% {
    opacity: 1;
    transform: translateY(-2px);
  }
}

@media (prefers-reduced-motion: reduce) {
  .ai-waiting-text,
  .ai-waiting-dot {
    animation: none;
  }
  .ai-waiting-dot {
    opacity: 0.6;
  }
}

/* 已结束但内容为空的消息占位（如中途取消），避免留下空白气泡。 */
.ai-msg-placeholder {
  opacity: 0.6;
  font-style: italic;
}

.ai-dock-input {
  display: flex;
  align-items: flex-end;
  gap: 8px;
  padding: 10px 12px;
  border-top: 1px solid var(--border-color);
}

/* 输入区包裹层：撑满可用宽度，并承载 / 与 @ 弹窗的相对定位。 */
.ai-input-wrap {
  position: relative;
  flex: 1 1 auto;
  min-width: 0;
}

/* / 命令与 @ 引用弹窗：向上展开（输入框贴近面板底部）。 */
.ai-trigger-pop {
  position: absolute;
  bottom: calc(100% + 6px);
  left: 0;
  right: 0;
  max-height: 220px;
  overflow-y: auto;
  border: 1px solid var(--border-color);
  border-radius: 10px;
  padding: 4px;
  background-color: var(--modal-bg);
  box-shadow: var(--modal-shadow);
  z-index: 10;
}

.ai-trigger-item {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 8px;
  border-radius: 7px;
  cursor: pointer;
}

.ai-trigger-item--active {
  background-color: var(--bg-secondary);
}

.ai-trigger-item--disabled {
  opacity: 0.55;
  cursor: not-allowed;
}

.ai-trigger-icon {
  flex-shrink: 0;
  font-size: 14px;
  width: 20px;
  text-align: center;
}

.ai-trigger-text {
  min-width: 0;
}

.ai-trigger-title {
  font-size: 12px;
  font-weight: 600;
}

.ai-trigger-desc {
  font-size: 10px;
  opacity: 0.65;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ai-trigger-empty {
  padding: 8px;
  font-size: 11px;
  opacity: 0.6;
  text-align: center;
}

/* 多行输入框：随内容自动增高（1~6 行），超出后内部滚动。 */
.ai-dock-input-field {
  display: block;
  width: 100%;
  box-sizing: border-box;
  padding: 7px 10px;
  border-radius: 8px;
  border: 1px solid var(--border-color);
  /* 排版与阅读：输入框同样跟随全局字体设置；缺失时回退原值。 */
  font-family: var(--mk-font-family, var(--font-text)), system-ui, -apple-system,
    'PingFang SC', 'Microsoft YaHei', sans-serif;
  font-size: var(--mk-font-size, 13px);
  line-height: var(--mk-line-height, 1.5);
  min-height: 34px;
  max-height: 132px;
  resize: none;
  overflow-y: auto;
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
