<script setup lang="ts">
import { watch } from 'vue';
import pkg from '../../package.json';
import { openUrl } from '../services/tauri/opener';
import { useUpdateChecker } from '../composables/useUpdateChecker';

const props = defineProps<{
  visible: boolean;
}>();

const emit = defineEmits<{
  (e: 'close'): void;
}>();

const appVersion = pkg.version;

const {
  info,
  isChecking,
  error,
  hasUpdate,
  hasChecked,
  autoCheckEnabled,
  check: checkForUpdate,
  ignoreCurrentVersion,
  openReleasePage,
  setAutoCheckEnabled,
} = useUpdateChecker();

// 打开关于对话框时触发一次检查（非强制：24 小时内已检查则复用缓存，不发请求）。
watch(
  () => props.visible,
  (visible) => {
    if (visible) {
      void checkForUpdate();
    }
  },
);

function onCheckUpdate() {
  void checkForUpdate(true);
}

function openRelease() {
  void openReleasePage();
}

function toggleAutoCheck(event: Event) {
  const target = event.target as HTMLInputElement | null;
  setAutoCheckEnabled(Boolean(target?.checked));
}

const repositories = [
  { label: 'GitHub', url: 'https://github.com/skillful2002/MD-Writer' },
  { label: 'Gitee', url: 'https://gitee.com/liuzhengguo/MD-Writer' },
];

function close() {
  emit('close');
}

function onOverlayClick(e: MouseEvent) {
  if (e.target === e.currentTarget) {
    close();
  }
}

function onKeyDown(e: KeyboardEvent) {
  if (e.key === 'Escape') {
    close();
  }
}

function openRepo(url: string) {
  void openUrl(url);
}
</script>

<template>
  <Teleport to="body">
    <Transition name="modal">
      <div
        v-if="visible"
        class="modal-overlay"
        tabindex="-1"
        @click="onOverlayClick"
        @keydown="onKeyDown"
      >
        <div class="modal-container" @click.stop>
          <div class="modal-header">
            <h2 class="modal-title">关于</h2>
            <button class="modal-close-btn" aria-label="关闭" @click="close">
              <svg class="modal-close-icon" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path
                  stroke-linecap="round"
                  stroke-linejoin="round"
                  stroke-width="2"
                  d="M6 18L18 6M6 6l12 12"
                />
              </svg>
            </button>
          </div>

          <div class="modal-body">
            <div class="app-brand">
              <div class="app-name">MD Writer AI</div>
              <div class="app-version">v{{ info?.currentVersion || appVersion }}</div>
              <button
                class="version-check-btn"
                type="button"
                :disabled="isChecking"
                @click="onCheckUpdate"
              >
                {{ isChecking ? '检查中…' : '检查更新' }}
              </button>
            </div>
            <p class="app-tagline">
              一款高性能、自研内核的 Markdown 编辑器，集成 AI 助手，支持 AI 对话、智能写作、代码补全与多模型接入，让写作与思考一气呵成。
            </p>

            <div v-if="hasUpdate" class="update-card">
              <div class="update-card-head">
                <span class="update-badge">发现新版本</span>
                <span class="update-version">v{{ info?.latestVersion }}</span>
                <span v-if="info?.isPrerelease" class="update-prerelease">预览版</span>
              </div>
              <p v-if="info?.releaseName" class="update-name">{{ info.releaseName }}</p>
              <pre v-if="info?.releaseNotes" class="update-notes">{{ info.releaseNotes }}</pre>
              <div class="update-actions">
                <button class="update-download" type="button" @click="openRelease">前往下载</button>
                <button class="update-ignore" type="button" @click="ignoreCurrentVersion">
                  忽略此版本
                </button>
              </div>
            </div>
            <div v-else-if="error" class="update-hint update-hint-error">
              <span>{{ error }}</span>
              <button class="update-retry" type="button" @click="onCheckUpdate">重试</button>
            </div>
            <div v-else-if="hasChecked && !isChecking" class="update-hint">
              当前已是最新版本
            </div>

            <div class="section-title">开源仓库</div>
            <div class="repo-list">
              <div v-for="repo in repositories" :key="repo.label" class="repo-row">
                <span class="repo-label">{{ repo.label }}</span>
                <button class="repo-link" type="button" @click="openRepo(repo.url)">
                  {{ repo.url }}
                </button>
              </div>
            </div>

            <label class="auto-check-row">
              <input type="checkbox" :checked="autoCheckEnabled" @change="toggleAutoCheck" />
              <span>启动时自动检查更新</span>
            </label>

            <div class="app-copyright">© 2026 newxin.tech</div>
          </div>

          <div class="modal-footer">
            <button class="modal-btn-primary" @click="close">关闭</button>
          </div>
        </div>
      </div>
    </Transition>
  </Teleport>
</template>

<style scoped>
.modal-overlay {
  position: fixed;
  inset: 0;
  z-index: 50;
  display: flex;
  align-items: center;
  justify-content: center;
  background-color: var(--modal-overlay);
  backdrop-filter: blur(4px);
}

.modal-container {
  background-color: var(--modal-bg);
  border: 1px solid var(--modal-border);
  border-radius: var(--radius-xl);
  box-shadow: var(--modal-shadow);
  width: 560px;
  max-width: calc(100vw - 48px);
  max-height: 80vh;
  overflow: hidden;
  display: flex;
  flex-direction: column;
}

.modal-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 16px 24px;
  border-bottom: 1px solid var(--border-color);
}

.modal-title {
  font-size: 18px;
  font-weight: 600;
  color: var(--text-color);
}

.modal-close-btn {
  padding: 4px;
  border-radius: var(--radius-md);
  background-color: transparent;
  border: none;
  cursor: pointer;
  transition: background-color 0.15s;
}

.modal-close-btn:hover {
  background-color: var(--hover-bg);
}

.modal-close-icon {
  width: 20px;
  height: 20px;
  color: var(--muted-color);
}

.modal-body {
  flex: 1;
  overflow-y: auto;
  padding: 24px;
}

.app-brand {
  display: flex;
  align-items: baseline;
  gap: 10px;
}

.app-name {
  font-size: 24px;
  font-weight: 700;
  color: var(--text-color);
  letter-spacing: 0.2px;
}

.app-version {
  font-size: 13px;
  color: var(--muted-color);
  font-family: var(--font-mono);
}

.version-check-btn {
  margin-left: auto;
  padding: 3px 12px;
  font-size: 12px;
  font-weight: 500;
  color: var(--primary-color);
  background-color: transparent;
  border: 1px solid var(--border-color);
  border-radius: 999px;
  cursor: pointer;
  transition:
    background-color 0.15s,
    border-color 0.15s;
}

.version-check-btn:hover:not(:disabled) {
  background-color: var(--hover-bg);
  border-color: var(--primary-color);
}

.version-check-btn:disabled {
  opacity: 0.6;
  cursor: default;
}

.update-card {
  margin-top: 16px;
  padding: 14px 16px;
  border: 1px solid rgba(99, 102, 241, 0.35);
  border-radius: var(--radius-md);
  background-color: rgba(99, 102, 241, 0.08);
}

.update-card-head {
  display: flex;
  align-items: center;
  gap: 8px;
}

.update-badge {
  padding: 2px 8px;
  font-size: 11px;
  font-weight: 600;
  color: #fff;
  background-color: var(--primary-color);
  border-radius: 999px;
}

.update-version {
  font-size: 15px;
  font-weight: 600;
  font-family: var(--font-mono);
  color: var(--text-color);
}

.update-prerelease {
  padding: 1px 6px;
  font-size: 11px;
  color: var(--muted-color);
  border: 1px solid var(--border-color);
  border-radius: 999px;
}

.update-name {
  margin: 8px 0 0;
  font-size: 13px;
  color: var(--text-secondary);
}

.update-notes {
  margin: 8px 0 0;
  max-height: 160px;
  overflow-y: auto;
  padding: 10px 12px;
  font-size: 12px;
  line-height: 1.6;
  color: var(--text-secondary);
  background-color: var(--bg-secondary);
  border-radius: var(--radius-sm);
  white-space: pre-wrap;
  word-break: break-word;
  font-family: inherit;
}

.update-actions {
  display: flex;
  gap: 8px;
  margin-top: 12px;
}

.update-download {
  padding: 6px 18px;
  font-size: 13px;
  font-weight: 500;
  color: var(--btn-primary-text);
  background-color: var(--btn-primary-bg);
  border: none;
  border-radius: var(--radius-md);
  cursor: pointer;
  transition: background-color 0.15s;
}

.update-download:hover {
  background-color: var(--btn-primary-hover);
}

.update-ignore {
  padding: 6px 16px;
  font-size: 13px;
  color: var(--muted-color);
  background-color: transparent;
  border: 1px solid var(--border-color);
  border-radius: var(--radius-md);
  cursor: pointer;
  transition: background-color 0.15s;
}

.update-ignore:hover {
  background-color: var(--hover-bg);
}

.update-hint {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-top: 12px;
  font-size: 12px;
  color: var(--muted-color);
}

.update-hint-error {
  color: #ef4444;
}

.update-retry {
  padding: 0;
  font-size: 12px;
  color: var(--primary-color);
  background: none;
  border: none;
  cursor: pointer;
  text-decoration: underline;
}

.auto-check-row {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-top: 18px;
  font-size: 12px;
  color: var(--muted-color);
  cursor: pointer;
}

.auto-check-row input {
  cursor: pointer;
}

.app-tagline {
  margin: 10px 0 0;
  font-size: 14px;
  line-height: 1.6;
  color: var(--text-secondary);
}

.section-title {
  margin: 22px 0 10px;
  font-size: 13px;
  font-weight: 600;
  color: var(--muted-color);
  padding-bottom: 6px;
  border-bottom: 1px solid var(--border-color);
}

.repo-list {
  display: grid;
  gap: 8px;
}

.repo-row {
  display: flex;
  align-items: center;
  gap: 12px;
  min-width: 0;
  overflow-x: auto;
}

.repo-label {
  flex: 0 0 auto;
  width: 56px;
  font-size: 13px;
  font-weight: 600;
  color: var(--text-secondary);
}

.repo-link {
  flex: 0 0 auto;
  padding: 0;
  border: none;
  background: transparent;
  color: var(--primary-color);
  font-size: 13px;
  font-family: var(--font-mono);
  text-align: left;
  white-space: nowrap;
  cursor: pointer;
}

.repo-link:hover {
  text-decoration: underline;
}

.app-copyright {
  margin-top: 22px;
  text-align: center;
  font-size: 12px;
  color: var(--muted-color);
}

.modal-footer {
  padding: 16px 24px;
  border-top: 1px solid var(--border-color);
  background-color: var(--bg-secondary);
}

.modal-btn-primary {
  width: 100%;
  padding: 8px 24px;
  font-size: 14px;
  font-weight: 500;
  background-color: var(--btn-primary-bg);
  color: var(--btn-primary-text);
  border: none;
  border-radius: var(--radius-md);
  cursor: pointer;
  transition: background-color 0.15s;
}

.modal-btn-primary:hover {
  background-color: var(--btn-primary-hover);
}

/* 动画 */
.modal-enter-active,
.modal-leave-active {
  transition: opacity 0.2s ease;
}

.modal-enter-active > .modal-container,
.modal-leave-active > .modal-container {
  transition: transform 0.2s ease, opacity 0.2s ease;
}

.modal-enter-from,
.modal-leave-to {
  opacity: 0;
}

.modal-enter-from > .modal-container,
.modal-leave-to > .modal-container {
  transform: scale(0.95);
  opacity: 0;
}
</style>
