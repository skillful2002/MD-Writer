import { ref, watch } from 'vue';
import { aiGetUsageSummary, type AiUsageSummary } from '../services/tauri/ai';
import { useAiStore } from '../stores/ai';

/** AI 用量徽标 composable：加载今日 token 并在会话用量变化时刷新。
 *  数据源 ai_get_usage_summary 的 todayTokens 字段。 */
export function useAiUsageBadge() {
  const todayTokens = ref(0);
  const summary = ref<AiUsageSummary | null>(null);

  async function refresh() {
    try {
      summary.value = await aiGetUsageSummary();
      todayTokens.value = summary.value?.todayTokens ?? 0;
    } catch {
      // 统计读取失败静默（徽标保持当前值）。
    }
  }

  /** 挂载时加载一次；会话累计变化时（每轮结束）跟随刷新。 */
  function bindAutoRefresh() {
    const aiStore = useAiStore();
    watch(
      () => aiStore.sessions.map((s) => s.totalUsage.totalTokens ?? 0).join(','),
      () => {
        void refresh();
      },
    );
  }

  return { todayTokens, summary, refresh, bindAutoRefresh };
}
