<script setup lang="ts">
import pkg from '../../package.json';
import { openUrl } from '../services/tauri/opener';

defineProps<{
  visible: boolean;
}>();

const emit = defineEmits<{
  (e: 'close'): void;
}>();

const appVersion = pkg.version;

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
              <div class="app-version">v{{ appVersion }}</div>
            </div>
            <p class="app-tagline">
              一款高性能、自研内核的 Markdown 编辑器，集成 AI 助手，支持 AI 对话、智能写作、代码补全与多模型接入，让写作与思考一气呵成。
            </p>

            <div class="section-title">开源仓库</div>
            <div class="repo-list">
              <div v-for="repo in repositories" :key="repo.label" class="repo-row">
                <span class="repo-label">{{ repo.label }}</span>
                <button class="repo-link" type="button" @click="openRepo(repo.url)">
                  {{ repo.url }}
                </button>
              </div>
            </div>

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
