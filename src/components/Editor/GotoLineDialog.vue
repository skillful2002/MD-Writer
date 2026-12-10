<script setup lang="ts">
import { nextTick, ref, watch } from 'vue';

const props = defineProps<{
  visible: boolean;
  totalLines: number;
  currentLine: number;
}>();

const emit = defineEmits<{
  (e: 'close'): void;
  (e: 'confirm', line: number): void;
}>();

const inputRef = ref<HTMLInputElement | null>(null);
const draft = ref('');
const error = ref('');

watch(
  () => props.visible,
  (visible) => {
    if (!visible) return;
    // 打开时用当前行预填，用户直接回车即可定位到当前位置
    draft.value = String(props.currentLine || 1);
    error.value = '';
    void nextTick(() => {
      const input = inputRef.value;
      if (!input) return;
      input.focus();
      input.select();
    });
  },
);

function normalize(raw: string): number | null {
  const text = raw.trim();
  if (!text) return null;
  if (!/^\d+$/.test(text)) return null;
  const value = Number.parseInt(text, 10);
  if (!Number.isInteger(value) || value < 1) return null;
  return value;
}

function confirm() {
  const value = normalize(draft.value);
  if (value == null) {
    error.value = '请输入大于 0 的整数行号';
    return;
  }
  if (value > props.totalLines) {
    error.value = `行号超出范围，当前文档共 ${props.totalLines} 行`;
    return;
  }
  emit('confirm', value);
}

function close() {
  emit('close');
}

function onInput() {
  error.value = '';
}

function onOverlayClick(e: MouseEvent) {
  if (e.target === e.currentTarget) {
    close();
  }
}

function onKeyDown(e: KeyboardEvent) {
  if (e.key === 'Escape') {
    e.stopPropagation();
    close();
  }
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
            <span class="modal-title">跳转到行</span>
            <button class="modal-close-btn" title="关闭" @click="close">
              <svg
                class="modal-close-icon"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                stroke-width="2"
              >
                <path d="M18 6L6 18M6 6l12 12" />
              </svg>
            </button>
          </div>

          <div class="modal-body">
            <input
              ref="inputRef"
              v-model="draft"
              class="goto-line-input"
              type="text"
              inputmode="numeric"
              placeholder="输入行号"
              data-shortcut-capture="true"
              @input="onInput"
              @keydown.enter.prevent="confirm"
            />
            <p v-if="error" class="goto-line-error">{{ error }}</p>
            <p v-else class="goto-line-hint">
              共 {{ totalLines }} 行，当前第 {{ currentLine }} 行；回车跳转，Esc 取消
            </p>
          </div>

          <div class="modal-footer">
            <button class="modal-btn-ghost" @click="close">取消</button>
            <button class="modal-btn-primary" @click="confirm">跳转</button>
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
  z-index: 60;
  display: flex;
  align-items: flex-start;
  justify-content: center;
  padding-top: 18vh;
  background-color: var(--modal-overlay);
  backdrop-filter: blur(4px);
}

.modal-container {
  background-color: var(--modal-bg);
  border: 1px solid var(--modal-border);
  border-radius: var(--radius-xl);
  box-shadow: var(--modal-shadow);
  width: 360px;
  overflow: hidden;
}

.modal-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 14px 20px;
  border-bottom: 1px solid var(--border-color);
}

.modal-title {
  font-size: 15px;
  font-weight: 600;
  color: var(--text-color);
}

.modal-close-btn {
  padding: 4px;
  border-radius: var(--radius-md);
  background-color: transparent;
  border: none;
  cursor: pointer;
}

.modal-close-btn:hover {
  background-color: var(--hover-bg);
}

.modal-close-icon {
  width: 18px;
  height: 18px;
  color: var(--muted-color);
}

.modal-body {
  padding: 20px;
}

.goto-line-input {
  width: 100%;
  height: 38px;
  padding: 0 12px;
  font-size: 15px;
  font-family: var(--font-mono);
  color: var(--text-color);
  background-color: var(--input-bg);
  border: 1px solid var(--input-border);
  border-radius: var(--radius-md);
  outline: none;
}

.goto-line-input:focus {
  border-color: var(--input-focus-border);
}

.goto-line-hint,
.goto-line-error {
  margin-top: 10px;
  font-size: 12px;
  color: var(--muted-color);
}

.goto-line-error {
  color: var(--error-color);
}

.modal-footer {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  padding: 14px 20px;
  border-top: 1px solid var(--border-color);
  background-color: var(--bg-secondary);
}

.modal-btn-ghost,
.modal-btn-primary {
  padding: 7px 18px;
  font-size: 13px;
  border-radius: var(--radius-md);
  cursor: pointer;
  border: 1px solid transparent;
}

.modal-btn-ghost {
  color: var(--text-secondary);
  background-color: transparent;
  border-color: var(--border-color);
}

.modal-btn-ghost:hover {
  background-color: var(--hover-bg);
}

.modal-btn-primary {
  font-weight: 500;
  color: var(--btn-primary-text);
  background-color: var(--btn-primary-bg);
  border: none;
}

.modal-btn-primary:hover {
  background-color: var(--btn-primary-hover);
}

.modal-enter-active,
.modal-leave-active {
  transition: opacity 0.18s ease;
}

.modal-enter-active > .modal-container,
.modal-leave-active > .modal-container {
  transition:
    transform 0.18s ease,
    opacity 0.18s ease;
}

.modal-enter-from,
.modal-leave-to {
  opacity: 0;
}

.modal-enter-from > .modal-container,
.modal-leave-to > .modal-container {
  transform: scale(0.96);
  opacity: 0;
}
</style>
