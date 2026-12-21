<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { useAiConfigStore } from '../../stores/aiConfig';
import SettingsSwitch from './SettingsSwitch.vue';
import type { AiProviderConfig } from '../../services/tauri/ai';

const aiConfigStore = useAiConfigStore();

const selectedProviderId = ref<string | null>(null);
const isFetchingModels = ref(false);
const fetchModelsError = ref<string | null>(null);
const fetchedModels = ref<Array<{ id: string; displayName: string }>>([]);
const fetchedAt = ref<number>(0);
const newProviderCounter = ref(0);

const selectedProvider = computed<AiProviderConfig | null>(
  () => aiConfigStore.providerById(selectedProviderId.value ?? '') ?? null,
);

const selectedPreset = computed(() => {
  if (!selectedProvider.value) {
    return null;
  }
  return aiConfigStore.presetById(selectedProvider.value.presetId) ?? null;
});

onMounted(() => {
  if (!aiConfigStore.isLoaded) {
    void aiConfigStore.load();
  }
  void refreshUsageSummary();
  void refreshSessionsStats();
});

function selectProvider(id: string) {
  selectedProviderId.value = id;
  fetchModelsError.value = null;
  fetchedModels.value = [];
  fetchedAt.value = 0;
  // stale-while-revalidate「立即显示旧缓存」路径。
  void showCachedModels(id);
}

/** 立即显示缓存列表（不阻塞），随后后台刷新。 */
async function showCachedModels(providerId: string) {
  try {
    const { aiGetCachedModels, aiGetCachedModelsFetchedAt } = await import(
      '../../services/tauri/ai'
    );
    const [cached, at] = await Promise.all([
      aiGetCachedModels(providerId),
      aiGetCachedModelsFetchedAt(providerId),
    ]);
    if (selectedProviderId.value === providerId && cached.length > 0) {
      fetchedModels.value = cached;
      fetchedAt.value = at;
    }
  } catch {
    // 缓存读取失败静默忽略（首拉场景正常）。
  }
}

function addProvider(presetId: string) {
  newProviderCounter.value += 1;
  const id = `${presetId}-${Date.now()}-${newProviderCounter.value}`;
  aiConfigStore.addProviderFromPreset(presetId, id);
  selectProvider(id);
}

function resetBaseUrl() {
  if (selectedProvider.value && selectedPreset.value) {
    aiConfigStore.updateProvider(selectedProvider.value.id, {
      baseUrl: selectedPreset.value.defaultBaseUrl,
    });
  }
}

async function save() {
  await aiConfigStore.save();
}

async function fetchModels() {
  const provider = selectedProvider.value;
  if (!provider) {
    return;
  }
  isFetchingModels.value = true;
  fetchModelsError.value = null;
  try {
    const { aiListModels, aiGetCachedModelsFetchedAt } = await import('../../services/tauri/ai');
    // provider.id 作缓存键，presetId 决定协议与默认地址。
    fetchedModels.value = await aiListModels(
      provider.id,
      provider.presetId,
      provider.baseUrl,
      provider.apiKeyRef,
    );
    // 成功后刷新显示拉取时间（缓存已被 Rust 端更新）。
    fetchedAt.value = await aiGetCachedModelsFetchedAt(provider.id);
  } catch (error) {
    fetchModelsError.value = describeAiError(error);
    // 失败保留旧缓存列表（本面板内存态），不清空已获取的模型。
  } finally {
    isFetchingModels.value = false;
  }
}

/** 把任意错误归一化为可读文本（结构化 TauriAppError → message）。 */
function describeAiError(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }
  if (typeof error === 'string') {
    return error;
  }
  const record = error as { message?: unknown; code?: unknown };
  if (record && typeof record.message === 'string') {
    return record.message;
  }
  return '未知错误';
}

/** 拉取时间的本地展示格式。 */
function formatFetchedAt(ms: number): string {
  if (!ms) {
    return '未知时间';
  }
  const date = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** 整数输入钳制（非法输入回退默认值）。 */
function clampInt(raw: string, min: number, max: number, fallback: number): number {
  const parsed = Number.parseInt(raw, 10);
  if (Number.isNaN(parsed)) {
    return fallback;
  }
  return Math.min(max, Math.max(min, parsed));
}

// ── Token 统计（C 分区） ──────────────────────────────────
const usageSummary = ref<Awaited<ReturnType<typeof loadUsageSummary>> | null>(null);
const isExportingCsv = ref(false);
const exportCsvMessage = ref<string | null>(null);

type AiUsageSummaryType = {
  daily: Array<{ date: string; calls: number; promptTokens: number; completionTokens: number; totalTokens: number; failures: number }>;
  byModel: Array<{ key: string; calls: number; totalTokens: number }>;
  totalCalls: number;
  totalTokens: number;
  todayTokens: number;
};

async function loadUsageSummary(): Promise<AiUsageSummaryType> {
  const { aiGetUsageSummary } = await import('../../services/tauri/ai');
  return aiGetUsageSummary();
}

function formatTokens(value: number): string {
  if (value >= 1_000_000) {
    return `${(value / 1_000_000).toFixed(1)}M`;
  }
  if (value >= 1000) {
    return `${(value / 1000).toFixed(1)}k`;
  }
  return String(value);
}

async function refreshUsageSummary() {
  try {
    usageSummary.value = await loadUsageSummary();
  } catch {
    // 统计读取失败不阻塞设置面板。
  }
}

async function exportCsv() {
  isExportingCsv.value = true;
  exportCsvMessage.value = null;
  try {
    const { save } = await import('../../services/tauri/dialog');
    const { aiExportUsageCsv } = await import('../../services/tauri/ai');
    const path = await save({
      title: '导出 Token 用量 CSV',
      defaultPath: `md-writer-ai-usage-${new Date().toISOString().slice(0, 10)}.csv`,
      filters: [{ name: 'CSV', extensions: ['csv'] }],
    });
    if (!path) {
      return; // 用户取消
    }
    const rows = await aiExportUsageCsv(path);
    exportCsvMessage.value = `已导出 ${rows} 条记录到 ${path}`;
  } catch (error) {
    exportCsvMessage.value = describeAiError(error);
  } finally {
    isExportingCsv.value = false;
  }
}

// ── 数据管理（D 分区） ─────────────────────────────────────
const sessionsStats = ref<Awaited<ReturnType<typeof loadSessionsStats>> | null>(null);
const isCleaningUp = ref(false);
const cleaningDays = ref<number | null>(30);
const cleanupMessage = ref<string | null>(null);

type AiSessionsStatsType = {
  fileCount: number;
  totalBytes: number;
  olderThan30d: number;
  olderThan90d: number;
};

async function loadSessionsStats(): Promise<AiSessionsStatsType> {
  const { aiGetSessionsStats } = await import('../../services/tauri/ai');
  return aiGetSessionsStats();
}

function formatBytes(bytes: number): string {
  if (bytes >= 1024 * 1024) {
    return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  }
  if (bytes >= 1024) {
    return `${(bytes / 1024).toFixed(1)} KB`;
  }
  return `${bytes} B`;
}

async function refreshSessionsStats() {
  try {
    sessionsStats.value = await loadSessionsStats();
  } catch {
    // 统计读取失败静默。
  }
}

async function cleanupSessions(days: number) {
  const { confirm } = await import('../../services/tauri/dialog');
  const stats = sessionsStats.value;
  const affected = days >= 90 ? stats?.olderThan90d ?? 0 : stats?.olderThan30d ?? 0;
  const confirmed = await confirm(
    `将删除 ${days} 天前的会话文件（预计 ${affected} 个）。此操作不可恢复，ai-usage.json 统计不受影响。确定继续吗？`,
    { title: '清理会话', kind: 'warning', okLabel: '清理', cancelLabel: '取消' },
  );
  if (!confirmed) {
    return;
  }
  isCleaningUp.value = true;
  cleaningDays.value = days;
  cleanupMessage.value = null;
  try {
    const { aiCleanupSessions } = await import('../../services/tauri/ai');
    const deleted = await aiCleanupSessions(days);
    cleanupMessage.value = `已清理 ${deleted} 个会话文件`;
    await refreshSessionsStats();
  } catch (error) {
    cleanupMessage.value = describeAiError(error);
  } finally {
    isCleaningUp.value = false;
    cleaningDays.value = null;
  }
}

function setDefaultModel(modelId: string) {
  if (selectedProvider.value) {
    aiConfigStore.updateProvider(selectedProvider.value.id, { defaultModelId: modelId });
  }
}

/** Provider 列表的操作反馈（设为默认 / 删除后的结果提示）。 */
const providerListMessage = ref<string | null>(null);

/** 「设为默认」：写入 global.defaultProviderId 并立即落盘，
 *  这样切到会话界面时默认 Provider 就已经生效，不需要再点一次保存。 */
async function setDefaultProvider(provider: AiProviderConfig) {
  if (aiConfigStore.isDefaultProvider(provider.id)) {
    return;
  }
  aiConfigStore.setDefaultProvider(provider.id);
  providerListMessage.value = null;
  try {
    await aiConfigStore.save();
    providerListMessage.value = `已将「${provider.name}」设为默认 Provider`;
  } catch {
    // save() 已把错误写进 lastError，并保持本地状态不覆盖；此处只提示。
    providerListMessage.value = `设为默认失败：${aiConfigStore.lastError ?? '未知错误'}`;
  }
}

/** 「删除」：二次确认后移除该 Provider 并落盘（不可恢复）。 */
async function removeProvider(provider: AiProviderConfig) {
  const { confirm } = await import('../../services/tauri/dialog');
  const confirmed = await confirm(
    `确定删除 Provider「${provider.name}」？删除后需重新配置才能使用。`,
    { title: '删除 Provider', kind: 'warning', okLabel: '删除', cancelLabel: '取消' },
  );
  if (!confirmed) {
    return;
  }
  const wasSelected = selectedProviderId.value === provider.id;
  aiConfigStore.removeProvider(provider.id);
  if (wasSelected) {
    // 清空编辑区与模型列表，避免继续编辑一个已不存在的 Provider。
    selectedProviderId.value = null;
    fetchedModels.value = [];
    fetchedAt.value = 0;
    fetchModelsError.value = null;
  }
  providerListMessage.value = null;
  try {
    await aiConfigStore.save();
    providerListMessage.value = `已删除 Provider「${provider.name}」`;
  } catch {
    providerListMessage.value = `删除失败：${aiConfigStore.lastError ?? '未知错误'}`;
  }
}

/** 总开关：立即落盘，避免「开了但没保存」导致入口仍不可用。
 *  关闭时不清理任何 Provider 配置，重新开启即可继续使用。 */
async function onToggleAiEnabled(value: boolean) {
  aiConfigStore.updateGlobal({ enabled: value });
  try {
    await aiConfigStore.save();
  } catch {
    // save() 已写入 lastError；开关状态保留在本地，用户可再次尝试保存。
  }
}

// ── 自动补全（P0） ───────────────────────────────────────────
/** 补全设置改动后立即落盘：编辑器通过 store 读取，改完无需重开文档。 */
async function saveCompletion(patch: Record<string, unknown>) {
  aiConfigStore.updateGlobal({
    completion: { ...aiConfigStore.config.global.completion, ...patch },
  } as never);
  try {
    await aiConfigStore.save();
  } catch {
    // save() 已写入 lastError；本地状态保留，用户可再次保存。
  }
}

function clampCompletionInt(value: string, min: number, max: number, fallback: number): number {
  return clampInt(value, min, max, fallback);
}
</script>

<template>
  <div class="ai-settings-panel">
    <!-- 总开关置顶：关闭时下面的 Provider / 参数 / 统计都不需要设置，
         因此整块收起，只留一句说明，避免一屏无效配置干扰。 -->
    <section class="settings-section-card settings-section-card--hero">
      <div>
        <div class="settings-section-title">启用 AI 功能</div>
        <p class="settings-section-desc">
          总开关。开启后才能使用编辑器内的 AI 命令、AI 助手与代码补全；
          关闭时相关入口一律禁用，且无需配置下方任何内容。
        </p>
        <p v-if="!aiConfigStore.config.global.enabled" class="ai-empty-hint">
          当前已关闭。开启后即可配置 Provider、默认模型与会话参数。
        </p>
      </div>
      <SettingsSwitch
        :model-value="aiConfigStore.config.global.enabled"
        label="启用 AI 功能"
        @update:model-value="onToggleAiEnabled"
      />
    </section>

    <section v-if="aiConfigStore.config.global.enabled" class="settings-section-card">
      <div>
        <div class="settings-section-title">AI Provider 配置</div>
        <p class="settings-section-desc">
          选择内置预设创建 Provider，默认地址与名称均可修改；API Key 保存在系统钥匙串，不写入配置目录。
        </p>
      </div>

      <div class="ai-provider-preset-row">
        <button
          v-for="preset in aiConfigStore.presets"
          :key="preset.presetId"
          class="ai-preset-chip"
          type="button"
          @click="addProvider(preset.presetId)"
        >
          + {{ preset.displayName }}
        </button>
      </div>

      <div v-if="aiConfigStore.config.providers.length === 0" class="ai-empty-hint">
        尚未添加 Provider。点击上方预设卡片开始配置。
      </div>

      <div class="ai-provider-list">
        <div
          v-for="provider in aiConfigStore.config.providers"
          :key="provider.id"
          class="ai-provider-item"
        >
          <button
            class="ai-provider-card"
            :class="{ 'ai-provider-card--active': selectedProviderId === provider.id }"
            type="button"
            @click="selectProvider(provider.id)"
          >
            <span class="ai-provider-card-name">
              {{ provider.name }}
              <span
                v-if="aiConfigStore.isDefaultProvider(provider.id)"
                class="ai-provider-default-tag"
                title="会话默认使用的 Provider"
              >
                默认
              </span>
            </span>
            <span class="ai-provider-card-meta">
              {{ aiConfigStore.presetById(provider.presetId)?.displayName ?? provider.presetId }}
              · {{ provider.enabled ? '已启用' : '未启用' }}
              <template v-if="provider.defaultModelId"> · 默认模型 {{ provider.defaultModelId }}</template>
            </span>
          </button>
          <!-- 悬停（或键盘聚焦）时浮出的操作：设为默认 / 删除。
               两个按钮都在卡片按钮之外，避免嵌套 button 造成的点击错乱；
               已是默认时「设为默认」按钮保留（置灰禁用），保证两按钮尺寸一致。 -->
          <div class="ai-provider-actions">
            <button
              class="ai-provider-action"
              type="button"
              :disabled="aiConfigStore.isDefaultProvider(provider.id)"
              :title="
                aiConfigStore.isDefaultProvider(provider.id)
                  ? '当前已是默认 Provider'
                  : '将此 Provider 设为会话默认'
              "
              @click.stop="setDefaultProvider(provider)"
            >
              {{ aiConfigStore.isDefaultProvider(provider.id) ? '当前默认' : '设为默认' }}
            </button>
            <button
              class="ai-provider-action ai-provider-action--danger"
              type="button"
              title="删除此 Provider"
              @click.stop="removeProvider(provider)"
            >
              删除
            </button>
          </div>
        </div>
      </div>
      <p v-if="providerListMessage" class="ai-fetched-at ai-provider-list-hint">
        {{ providerListMessage }}
      </p>
    </section>

    <section
      v-if="aiConfigStore.config.global.enabled && selectedProvider"
      class="settings-section-card"
    >
      <div class="settings-section-title">编辑：{{ selectedProvider.name }}</div>

      <div class="settings-row">
        <div>
          <label class="settings-row-title">名称</label>
          <p class="settings-row-desc">展示用名称，可修改</p>
        </div>
        <input
          class="ai-text-input"
          :value="selectedProvider.name"
          type="text"
          @input="aiConfigStore.updateProvider(selectedProvider.id, { name: ($event.target as HTMLInputElement).value })"
        />
      </div>

      <div class="settings-row settings-row--column">
        <div>
          <label class="settings-row-title">Base URL</label>
          <p class="settings-row-desc">
            预设默认：{{ selectedPreset?.defaultBaseUrl || '（无默认，必须手填）' }}
          </p>
        </div>
        <div class="ai-url-row">
          <input
            class="ai-text-input ai-text-input--url"
            :value="selectedProvider.baseUrl"
            type="text"
            placeholder="http:// 或 https://"
            @input="aiConfigStore.updateProvider(selectedProvider.id, { baseUrl: ($event.target as HTMLInputElement).value })"
          />
          <button class="ai-secondary-btn" type="button" @click="resetBaseUrl">重置为默认</button>
        </div>
      </div>

      <div class="settings-row">
        <div>
          <label class="settings-row-title">启用此 Provider</label>
          <p class="settings-row-desc">远程 Provider 启用前需先配置 API Key</p>
        </div>
        <SettingsSwitch
          :model-value="selectedProvider.enabled"
          label="启用 Provider"
          @update:model-value="(value: boolean) => aiConfigStore.updateProvider(selectedProvider!.id, { enabled: value })"
        />
      </div>

      <div v-if="selectedPreset?.requiresApiKey" class="settings-row settings-row--column">
        <div>
          <label class="settings-row-title">API Key</label>
          <p class="settings-row-desc">直接保存在本地配置文件 ~/.md-writer/ai-config.json 中</p>
        </div>
        <input
          class="ai-text-input"
          :value="selectedProvider.apiKeyRef ?? ''"
          type="password"
          placeholder="sk-..."
          @input="aiConfigStore.updateProvider(selectedProvider.id, { apiKeyRef: ($event.target as HTMLInputElement).value })"
        />
      </div>

      <div class="settings-row settings-row--column">
        <div>
          <label class="settings-row-title">模型列表</label>
          <p class="settings-row-desc">按当前 Base URL 拉取可用模型，并选择缺省模型</p>
        </div>
        <div class="ai-model-actions">
          <button class="ai-secondary-btn" type="button" :disabled="isFetchingModels" @click="fetchModels">
            {{ isFetchingModels ? '获取中…' : '获取模型列表' }}
          </button>
          <span v-if="fetchedAt > 0" class="ai-fetched-at">
            拉取于 {{ formatFetchedAt(fetchedAt) }} · 切换 Provider 时自动显示缓存并后台更新
          </span>
        </div>
        <p v-if="fetchModelsError" class="ai-fetch-error">
          获取失败：{{ fetchModelsError }}（已保留上次列表）
        </p>
        <div v-if="fetchedModels.length > 0" class="ai-model-list">
          <button
            v-for="model in fetchedModels"
            :key="model.id"
            class="ai-model-item"
            :class="{ 'ai-model-item--default': selectedProvider.defaultModelId === model.id }"
            type="button"
            @click="setDefaultModel(model.id)"
          >
            {{ model.displayName }}
            <span v-if="selectedProvider.defaultModelId === model.id" class="ai-model-default-tag">默认</span>
          </button>
        </div>
        <div class="settings-row settings-row--column">
          <label class="settings-row-desc">或手动输入模型 ID（自定义网关场景）</label>
          <input
            class="ai-text-input"
            :value="selectedProvider.defaultModelId ?? ''"
            type="text"
            placeholder="model-id"
            @input="setDefaultModel(($event.target as HTMLInputElement).value)"
          />
        </div>
      </div>

      <div class="ai-save-row">
        <span v-if="aiConfigStore.lastError" class="ai-fetch-error">{{ aiConfigStore.lastError }}</span>
        <button class="ai-primary-btn" type="button" :disabled="aiConfigStore.isSaving" @click="save">
          {{ aiConfigStore.isSaving ? '保存中…' : '保存 AI 配置' }}
        </button>
      </div>
    </section>

    <!-- B 默认参数分区 -->
    <section v-if="aiConfigStore.config.global.enabled" class="settings-section-card">
      <div>
        <div class="settings-section-title">默认参数</div>
        <p class="settings-section-desc">
          AI 会话的全局行为参数；保存后写入 ai-config.json。
        </p>
      </div>

      <div v-if="!aiConfigStore.isAiUsable" class="ai-empty-hint">
        还没有可用的模型：请在上方启用一个 Provider 并选择默认模型，否则 AI 命令仍保持禁用。
      </div>

      <div class="settings-row settings-row--column">
        <div>
          <label class="settings-row-title">单会话保留轮次：{{ aiConfigStore.config.global.historyRounds }}</label>
          <p class="settings-row-desc">超出后从最早一轮开始丢弃（默认 10）</p>
        </div>
        <input
          class="ai-text-input"
          type="number"
          min="1"
          max="50"
          :value="aiConfigStore.config.global.historyRounds"
          @change="aiConfigStore.updateGlobal({ historyRounds: clampInt(($event.target as HTMLInputElement).value, 1, 50, 10) })"
        />
      </div>

      <div class="settings-row settings-row--column">
        <div>
          <label class="settings-row-title">会话保留天数：{{ aiConfigStore.config.global.sessionRetentionDays }}</label>
          <p class="settings-row-desc">超过天数的会话文件可被清理（默认 30，清理在「数据管理」中执行）</p>
        </div>
        <input
          class="ai-text-input"
          type="number"
          min="1"
          max="365"
          :value="aiConfigStore.config.global.sessionRetentionDays"
          @change="aiConfigStore.updateGlobal({ sessionRetentionDays: clampInt(($event.target as HTMLInputElement).value, 1, 365, 30) })"
        />
      </div>

      <div class="settings-row settings-row--column">
        <div>
          <label class="settings-row-title">单次请求 token 预算：{{ aiConfigStore.config.global.perRequestTokenBudget }}</label>
          <p class="settings-row-desc">超出预算的请求在发送前提示（默认 8192）</p>
        </div>
        <input
          class="ai-text-input"
          type="number"
          min="256"
          max="131072"
          :value="aiConfigStore.config.global.perRequestTokenBudget"
          @change="aiConfigStore.updateGlobal({ perRequestTokenBudget: clampInt(($event.target as HTMLInputElement).value, 256, 131072, 8192) })"
        />
      </div>

      <div class="settings-row settings-row--column">
        <div>
          <label class="settings-row-title">日/月用量告警阈值</label>
          <p class="settings-row-desc">仅提醒，不阻断（状态栏徽标用）</p>
        </div>
        <div class="ai-budget-row">
          <input
            class="ai-text-input"
            type="number"
            min="1000"
            :value="aiConfigStore.config.global.dailyWarningTokenBudget"
            @change="aiConfigStore.updateGlobal({ dailyWarningTokenBudget: clampInt(($event.target as HTMLInputElement).value, 1000, 100000000, 200000) })"
          />
          <input
            class="ai-text-input"
            type="number"
            min="10000"
            :value="aiConfigStore.config.global.monthlyWarningTokenBudget"
            @change="aiConfigStore.updateGlobal({ monthlyWarningTokenBudget: clampInt(($event.target as HTMLInputElement).value, 10000, 1000000000, 2000000) })"
          />
        </div>
      </div>

      <div class="ai-save-row">
        <button class="ai-primary-btn" type="button" :disabled="aiConfigStore.isSaving" @click="save">
          {{ aiConfigStore.isSaving ? '保存中…' : '保存默认参数' }}
        </button>
      </div>
    </section>

    <!-- 自动补全分区 -->
    <section v-if="aiConfigStore.config.global.enabled" class="settings-section-card">
      <div>
        <div class="settings-section-title">自动补全</div>
        <p class="settings-section-desc">
          编辑时以灰色 ghost text 提示续写内容，Tab 接受、Esc 放弃；改动即时生效，无需重开文档。
        </p>
      </div>

      <div v-if="!aiConfigStore.isAiUsable" class="ai-empty-hint">
        还没有可用模型：请先在上方启用 Provider 并选择默认模型。
      </div>
      <p v-if="aiConfigStore.lastCompletionError" class="ai-fetch-error">
        最近一次补全失败：{{ aiConfigStore.lastCompletionError }}
      </p>

      <div class="settings-row">
        <div>
          <label class="settings-row-title">启用自动补全</label>
          <p class="settings-row-desc">独立于 AI 总开关，默认关闭</p>
        </div>
        <SettingsSwitch
          :model-value="aiConfigStore.config.global.completion.enabled"
          :disabled="!aiConfigStore.isAiUsable"
          label="启用自动补全"
          @update:model-value="(value: boolean) => saveCompletion({ enabled: value })"
        />
      </div>

      <div class="settings-row">
        <div>
          <label class="settings-row-title">补全范围</label>
          <p class="settings-row-desc">代码块 / Markdown 正文 / 两者</p>
        </div>
        <select
          class="ai-text-input"
          :value="aiConfigStore.config.global.completion.scope"
          @change="saveCompletion({ scope: ($event.target as HTMLSelectElement).value })"
        >
          <option value="code">仅代码块</option>
          <option value="markdown">仅 Markdown 正文（单行续写）</option>
          <option value="both">代码块 + Markdown 正文</option>
        </select>
      </div>

      <div class="settings-row">
        <div>
          <label class="settings-row-title">触发方式</label>
          <p class="settings-row-desc">手动触发通过命令面板 ai.complete；用户可自行绑定快捷键</p>
        </div>
        <select
          class="ai-text-input"
          :value="aiConfigStore.config.global.completion.trigger"
          @change="saveCompletion({ trigger: ($event.target as HTMLSelectElement).value })"
        >
          <option value="manual">仅手动</option>
          <option value="auto">停顿后自动</option>
          <option value="off">关闭触发</option>
        </select>
      </div>

      <div class="settings-row settings-row--column">
        <div>
          <label class="settings-row-title">自动触发延迟：{{ aiConfigStore.config.global.completion.debounceMs }} ms</label>
          <p class="settings-row-desc">仅自动触发生效，范围 300–3000</p>
        </div>
        <input
          class="ai-text-input"
          type="number"
          min="300"
          max="3000"
          :value="aiConfigStore.config.global.completion.debounceMs"
          @change="saveCompletion({ debounceMs: clampCompletionInt(($event.target as HTMLInputElement).value, 300, 3000, 800) })"
        />
      </div>

      <div class="settings-row settings-row--column">
        <div>
          <label class="settings-row-title">上下文字符预算：{{ aiConfigStore.config.global.completion.contextChars }}</label>
          <p class="settings-row-desc">控制单次补全发送的上下文长度，范围 500–16000</p>
        </div>
        <input
          class="ai-text-input"
          type="number"
          min="500"
          max="16000"
          :value="aiConfigStore.config.global.completion.contextChars"
          @change="saveCompletion({ contextChars: clampCompletionInt(($event.target as HTMLInputElement).value, 500, 16000, 4000) })"
        />
      </div>

      <div class="settings-row settings-row--column">
        <div>
          <label class="settings-row-title">补全超时：{{ aiConfigStore.config.global.completion.timeoutMs }} ms</label>
          <p class="settings-row-desc">补全请求独立超时，范围 2000–30000</p>
        </div>
        <input
          class="ai-text-input"
          type="number"
          min="2000"
          max="30000"
          :value="aiConfigStore.config.global.completion.timeoutMs"
          @change="saveCompletion({ timeoutMs: clampCompletionInt(($event.target as HTMLInputElement).value, 2000, 30000, 8000) })"
        />
      </div>
    </section>

    <!-- C Token 统计 + CSV 导出分区 -->
    <section v-if="aiConfigStore.config.global.enabled" class="settings-section-card">
      <div>
        <div class="settings-section-title">Token 统计</div>
        <p class="settings-section-desc">
          本地统计，不上传；只记 token 用量，不涉及费用。
        </p>
      </div>

      <div class="ai-usage-cards">
        <div class="ai-usage-card">
          <div class="ai-usage-value">{{ formatTokens(usageSummary?.todayTokens ?? 0) }}</div>
          <div class="ai-usage-label">今日 tokens</div>
        </div>
        <div class="ai-usage-card">
          <div class="ai-usage-value">{{ formatTokens(usageSummary?.totalTokens ?? 0) }}</div>
          <div class="ai-usage-label">累计 tokens</div>
        </div>
        <div class="ai-usage-card">
          <div class="ai-usage-value">{{ usageSummary?.totalCalls ?? 0 }}</div>
          <div class="ai-usage-label">调用次数</div>
        </div>
      </div>

      <div class="ai-usage-block">
        <div class="ai-usage-block-title">按日期统计</div>
        <div v-if="(usageSummary?.daily.length ?? 0) > 0" class="ai-usage-table-wrap">
          <table class="ai-usage-table">
            <thead>
              <tr>
                <th>日期</th>
                <th>调用</th>
                <th>输入</th>
                <th>输出</th>
                <th>合计</th>
                <th>失败</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="row in usageSummary?.daily" :key="row.date">
                <td>{{ row.date }}</td>
                <td>{{ row.calls }}</td>
                <td>{{ formatTokens(row.promptTokens) }}</td>
                <td>{{ formatTokens(row.completionTokens) }}</td>
                <td>{{ formatTokens(row.totalTokens) }}</td>
                <td>{{ row.failures > 0 ? row.failures : '—' }}</td>
              </tr>
            </tbody>
          </table>
        </div>
        <p v-else class="ai-empty-hint">尚无用量记录。发起一次 AI 会话后这里会出现按日统计。</p>
      </div>

      <div class="ai-usage-block">
        <div class="ai-usage-block-title">按模型统计</div>
        <div v-if="(usageSummary?.byModel.length ?? 0) > 0" class="ai-usage-table-wrap">
          <table class="ai-usage-table">
            <thead>
              <tr>
                <th>Model</th>
                <th>调用</th>
                <th>合计 tokens</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="row in usageSummary?.byModel" :key="row.key">
                <td>{{ row.key }}</td>
                <td>{{ row.calls }}</td>
                <td>{{ formatTokens(row.totalTokens) }}</td>
              </tr>
            </tbody>
          </table>
        </div>
        <p v-else class="ai-empty-hint">尚无模型维度的记录。</p>
      </div>

      <div class="ai-save-row ai-save-row--left">
        <button class="ai-secondary-btn" type="button" :disabled="isExportingCsv" @click="exportCsv">
          {{ isExportingCsv ? '导出中…' : '导出 CSV（仅 token 字段）' }}
        </button>
        <span v-if="exportCsvMessage" class="ai-fetched-at">{{ exportCsvMessage }}</span>
      </div>

      <!-- D 数据管理分区 -->
      <section class="ai-data-section">
        <div>
          <div class="settings-section-title">数据管理</div>
          <p class="settings-section-desc">
            会话数据存储于 ~/.md-writer/sessions/；清理只作用于会话文件，
            ai-usage.json 统计与设置不受影响。
          </p>
        </div>

        <div class="ai-usage-cards">
          <div class="ai-usage-card">
            <div class="ai-usage-value">{{ sessionsStats?.fileCount ?? 0 }}</div>
            <div class="ai-usage-label">会话文件</div>
          </div>
          <div class="ai-usage-card">
            <div class="ai-usage-value">{{ formatBytes(sessionsStats?.totalBytes ?? 0) }}</div>
            <div class="ai-usage-label">占用空间</div>
          </div>
          <div class="ai-usage-card">
            <div class="ai-usage-value">{{ sessionsStats?.olderThan30d ?? 0 }} / {{ sessionsStats?.olderThan90d ?? 0 }}</div>
            <div class="ai-usage-label">超 30 / 90 天</div>
          </div>
        </div>

        <div class="ai-save-row ai-save-row--left">
          <button
            class="ai-secondary-btn"
            type="button"
            :disabled="isCleaningUp || cleaningDays === null"
            @click="cleanupSessions(30)"
          >
            清理 30 天前会话
          </button>
          <button
            class="ai-secondary-btn"
            type="button"
            :disabled="isCleaningUp || cleaningDays === null"
            @click="cleanupSessions(90)"
          >
            清理 90 天前会话
          </button>
          <span v-if="cleanupMessage" class="ai-fetched-at">{{ cleanupMessage }}</span>
        </div>
        <p class="ai-empty-hint">清理前请确认：被清理会话无法恢复。Token使用统计不受影响。</p>
      </section>
    </section>
  </div>
</template>

<style scoped>
/* 设置项卡片 / 标题 / 说明文字的通用样式来自 assets/styles/settings.css，
   与其他设置面板共用同一份，此处只保留 AI 面板特有的部分。 */
.ai-settings-panel {
  display: flex;
  flex-direction: column;
  gap: 24px;
}

.ai-provider-preset-row {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.ai-preset-chip {
  padding: 6px 12px;
  border-radius: 999px;
  border: 1px solid var(--border-color);
  font-size: 12px;
  cursor: pointer;
}

.ai-empty-hint {
  font-size: 13px;
  opacity: 0.7;
  padding: 8px 0;
}

.ai-provider-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
  /* 第一个 Provider 卡片与上方预设按钮行之间留出间距。 */
  margin-top: 12px;
}

/* 卡片 + 浮层操作：两个等宽按钮绝对定位浮在卡片内右侧、上下均匀排列，
   不占卡片宽度，也不越过卡片描边（右侧留出安全内边距）。 */
.ai-provider-item {
  position: relative;
}

.ai-provider-item .ai-provider-card {
  width: 100%;
  /* 预留右侧操作区（两个按钮竖排所需宽度），文字不被浮层压住；
     同时保证高度足够容纳上下排列的两个按钮。 */
  padding-right: 108px;
  min-height: 70px;
  justify-content: center;
}

.ai-provider-actions {
  position: absolute;
  top: 8px;
  right: 10px;
  bottom: 8px;
  display: flex;
  flex-direction: column;
  align-items: stretch;
  justify-content: center;
  gap: 6px;
  opacity: 0;
  visibility: hidden;
  pointer-events: none;
  transition: opacity 0.15s;
}

.ai-provider-item:hover .ai-provider-actions,
.ai-provider-item:focus-within .ai-provider-actions {
  opacity: 1;
  visibility: visible;
  pointer-events: auto;
}

/* 两个操作按钮尺寸完全一致（同宽同高、文字居中）。 */
.ai-provider-action {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 88px;
  height: 24px;
  padding: 0 10px;
  border-radius: 8px;
  border: 1px solid var(--border-color);
  font-size: 12px;
  line-height: 1;
  cursor: pointer;
  white-space: nowrap;
  background-color: var(--bg-color);
  color: var(--text-color);
  transition: border-color 0.15s, color 0.15s;
}

.ai-provider-action:hover:not(:disabled) {
  border-color: var(--primary-color);
}

.ai-provider-action:disabled {
  cursor: default;
  opacity: 0.6;
}

.ai-provider-action--danger:hover {
  border-color: #e5484d;
  color: #e5484d;
}

.ai-provider-default-tag {
  margin-left: 6px;
  padding: 1px 6px;
  border-radius: 999px;
  border: 1px solid var(--primary-color);
  font-size: 10px;
  font-weight: 500;
}

.ai-provider-list-hint {
  display: block;
  margin-top: 8px;
}

.ai-provider-card {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 4px;
  padding: 10px 12px;
  border-radius: 10px;
  border: 1px solid var(--border-color);
  cursor: pointer;
  text-align: left;
}

.ai-provider-card--active {
  border-color: var(--primary-color);
}

.ai-provider-card-name {
  font-size: 14px;
  font-weight: 600;
}

.ai-provider-card-meta {
  font-size: 12px;
  opacity: 0.7;
}

.ai-text-input {
  padding: 6px 10px;
  border-radius: 8px;
  border: 1px solid var(--border-color);
  font-size: 13px;
  min-width: 200px;
}

.ai-text-input--url {
  flex: 1;
  min-width: 280px;
}

.ai-url-row {
  display: flex;
  gap: 8px;
  width: 100%;
}

.ai-secondary-btn {
  padding: 6px 14px;
  border-radius: 8px;
  border: 1px solid var(--border-color);
  font-size: 13px;
  cursor: pointer;
  white-space: nowrap;
  transition: border-color 0.15s, opacity 0.15s;
}

.ai-secondary-btn:hover:not(:disabled) {
  border-color: var(--primary-color);
}

.ai-secondary-btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.ai-primary-btn {
  padding: 7px 18px;
  border-radius: 8px;
  border: 1px solid var(--primary-color);
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
  transition: opacity 0.15s;
  color: #ffffff;
  background-color: var(--primary-color);
}
.ai-primary-btn:hover:not(:disabled) {
  opacity: 0.88;
}

.ai-primary-btn:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}

.ai-model-actions {
  display: flex;
  gap: 8px;
}

.ai-model-list {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.ai-model-item {
  padding: 5px 10px;
  border-radius: 8px;
  border: 1px solid var(--border-color);
  font-size: 12px;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.ai-model-item--default {
  border-color: var(--primary-color);
}

.ai-model-default-tag {
  font-size: 10px;
  padding: 1px 6px;
  border-radius: 999px;
  border: 1px solid var(--primary-color);
}

.ai-fetch-error {
  font-size: 12px;
  opacity: 0.8;
}

.ai-save-row {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 12px;
  margin-top: 8px;
}

.ai-fetched-at {
  font-size: 11px;
  opacity: 0.6;
  align-self: center;
}

.ai-budget-row {
  display: flex;
  gap: 8px;
}

.ai-budget-row .ai-text-input {
  flex: 1;
}

.ai-usage-cards {
  display: flex;
  gap: 10px;
}

.ai-usage-card {
  flex: 1;
  padding: 10px 12px;
  border-radius: 10px;
  border: 1px solid var(--border-color);
  text-align: center;
}

.ai-usage-value {
  font-size: 18px;
  font-weight: 700;
}

.ai-usage-label {
  font-size: 11px;
  opacity: 0.65;
  margin-top: 2px;
}

/* 按日期 / 按模型两组统计：各自成块，块与块之间用分隔线隔开。
   上方与统计卡片之间留出间距，避免小标题贴着卡片。 */
.ai-usage-block {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin-top: 16px;
}

.ai-usage-block + .ai-usage-block {
  margin-top: 0;
  padding-top: 16px;
  border-top: 1px solid var(--border-light);
}

.ai-usage-block-title {
  font-size: 13px;
  font-weight: 600;
  opacity: 0.8;
}

.ai-usage-table-wrap {
  overflow-x: auto;
}

.ai-usage-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 12px;
}

.ai-usage-table th,
.ai-usage-table td {
  padding: 5px 8px;
  border-bottom: 1px solid var(--border-color);
  text-align: left;
}

.ai-usage-table th {
  font-weight: 600;
  opacity: 0.75;
}

.ai-save-row--left {
  justify-content: flex-start;
}

.ai-data-section {
  margin-top: 20px;
  padding-top: 18px;
  width: 100%;
  border-top: 1px solid var(--border-light);
}
</style>
