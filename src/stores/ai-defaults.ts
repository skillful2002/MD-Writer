/** AI 自动补全缺省值（与 Rust `AiCompletionConfig::default()` 保持一致）。 */
export const DEFAULT_AI_COMPLETION_CONFIG = {
  enabled: false,
  scope: 'code',
  trigger: 'manual',
  debounceMs: 800,
  contextChars: 4000,
  timeoutMs: 8000,
} as const;

/** AI 全局参数缺省值（与 Rust `AiGlobalConfig::default()` 保持一致）。 */
export const DEFAULT_AI_GLOBAL_CONFIG = {
  // AI 功能总开关：关闭后悬浮菜单等所有 AI 入口禁用。
  // 首次运行（还没有配置文件）默认关闭，用户主动开启后才需要配置 Provider。
  enabled: false,
  autoTrigger: false,
  historyRounds: 10,
  sessionRetentionDays: 30,
  perRequestTokenBudget: 8192,
  dailyWarningTokenBudget: 200_000,
  monthlyWarningTokenBudget: 2_000_000,
  completion: DEFAULT_AI_COMPLETION_CONFIG,
} as const;
