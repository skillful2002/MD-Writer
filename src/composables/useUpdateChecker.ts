import { computed, ref } from 'vue';
import {
  checkUpdate,
  RELEASES_PAGE_URL,
  type UpdateCheckResult,
} from '../services/tauri/update';
import { openUrl } from '../services/tauri/opener';

/**
 * 新版本检查 composable（模块级单例）。
 *
 * 状态栏、标题栏、关于对话框与启动流程共享同一份检查结果，避免多处重复请求。
 * 检查频率、忽略版本、自动检查开关均持久化在 localStorage（纯前端 UI 偏好，
 * 不写入 `~/.md-writer/settings.json`，因此不涉及 settings 结构版本迁移）。
 */

const STORAGE_IGNORED_VERSION = 'md-writer.update.ignoredVersion';
const STORAGE_LAST_CHECK_AT = 'md-writer.update.lastCheckAt';
const STORAGE_AUTO_CHECK = 'md-writer.update.autoCheck';

/** 自动检查的最小间隔：24 小时（手动检查不受此限制）。 */
const CHECK_INTERVAL_MS = 24 * 60 * 60 * 1000;
/** 启动后延迟多久检查（避免与首屏渲染争抢资源）。 */
const STARTUP_DELAY_MS = 3000;

function readStorage(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeStorage(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // localStorage 不可用时静默降级，不影响主流程。
  }
}

function readLastCheckAt(): number {
  const raw = readStorage(STORAGE_LAST_CHECK_AT);
  const value = raw ? Number(raw) : 0;
  return Number.isFinite(value) ? value : 0;
}

function readIgnoredVersion(): string | null {
  const raw = readStorage(STORAGE_IGNORED_VERSION);
  return raw && raw.trim() ? raw.trim() : null;
}

function readAutoCheck(): boolean {
  const raw = readStorage(STORAGE_AUTO_CHECK);
  return raw === null ? true : raw === '1';
}

/** 把未知异常（含 Tauri 结构化错误 `{ code, message }`）转成可展示文案。 */
function describeError(error: unknown): string {
  if (error && typeof error === 'object' && 'message' in error) {
    const message = (error as { message?: unknown }).message;
    if (typeof message === 'string' && message.trim()) {
      return message;
    }
  }
  if (error instanceof Error && error.message) {
    return error.message;
  }
  return '检查更新失败，请稍后重试';
}

const info = ref<UpdateCheckResult | null>(null);
const isChecking = ref(false);
const error = ref<string | null>(null);
const ignoredVersion = ref<string | null>(readIgnoredVersion());
const autoCheckEnabled = ref<boolean>(readAutoCheck());

let inflight: Promise<UpdateCheckResult | null> | null = null;
let autoCheckStarted = false;

/** 是否存在用户可见的更新（已忽略的版本不再提示）。 */
const hasUpdate = computed(() => {
  const current = info.value;
  if (!current || !current.hasUpdate) {
    return false;
  }
  return current.latestVersion !== ignoredVersion.value;
});

/** 是否已经检查过（用于区分「未检查」与「已是最新」）。 */
const hasChecked = computed(() => info.value !== null);

async function runCheck(force: boolean): Promise<UpdateCheckResult | null> {
  const now = Date.now();
  // 非强制检查且距上次检查不足间隔：直接复用已有结果（无结果时放行去请求）。
  if (!force && info.value && now - readLastCheckAt() < CHECK_INTERVAL_MS) {
    return info.value;
  }

  isChecking.value = true;
  error.value = null;
  try {
    const result = await checkUpdate();
    info.value = result;
    writeStorage(STORAGE_LAST_CHECK_AT, String(result.checkedAt || now));
    return result;
  } catch (cause) {
    error.value = describeError(cause);
    return null;
  } finally {
    isChecking.value = false;
  }
}

/** 触发检查。`force=true` 忽略 24 小时间隔（用于「检查更新」按钮）。 */
function check(force = false): Promise<UpdateCheckResult | null> {
  if (inflight) {
    return inflight;
  }
  inflight = runCheck(force).finally(() => {
    inflight = null;
  });
  return inflight;
}

/** 忽略当前发现的新版本：同版本不再提示，出现更高版本时会重新提示。 */
function ignoreCurrentVersion(): void {
  const version = info.value?.latestVersion;
  if (!version) {
    return;
  }
  ignoredVersion.value = version;
  writeStorage(STORAGE_IGNORED_VERSION, version);
}

/** 打开下载页：优先 Release 详情页，缺失时回退到 Release 列表页。 */
async function openReleasePage(): Promise<void> {
  const url = info.value?.releaseUrl || RELEASES_PAGE_URL;
  await openUrl(url);
}

function setAutoCheckEnabled(enabled: boolean): void {
  autoCheckEnabled.value = enabled;
  writeStorage(STORAGE_AUTO_CHECK, enabled ? '1' : '0');
}

/** 启动时调用：延迟后静默检查一次（同一次运行只调度一次）。 */
function startAutoCheck(): void {
  if (autoCheckStarted) {
    return;
  }
  autoCheckStarted = true;
  if (!autoCheckEnabled.value) {
    return;
  }
  window.setTimeout(() => {
    void check();
  }, STARTUP_DELAY_MS);
}

export function useUpdateChecker() {
  return {
    info,
    isChecking,
    error,
    hasUpdate,
    hasChecked,
    ignoredVersion,
    autoCheckEnabled,
    check,
    ignoreCurrentVersion,
    openReleasePage,
    setAutoCheckEnabled,
    startAutoCheck,
  };
}
