/** AI 全局参数缺省值（与 Rust `AiGlobalConfig::default()` 保持一致）。 */
export const DEFAULT_AI_GLOBAL_CONFIG = {
  autoTrigger: false,
  historyRounds: 10,
  sessionRetentionDays: 30,
  perRequestTokenBudget: 8192,
  dailyWarningTokenBudget: 200_000,
  monthlyWarningTokenBudget: 2_000_000,
} as const;
