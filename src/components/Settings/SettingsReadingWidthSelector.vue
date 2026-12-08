<script setup lang="ts">
const model = defineModel<'narrow' | 'medium' | 'wide'>({ required: true });

const options: { value: 'narrow' | 'medium' | 'wide'; label: string; width: string }[] = [
  { value: 'narrow', label: '窄', width: '窗口 60%' },
  { value: 'medium', label: '中', width: '窗口 75%' },
  { value: 'wide', label: '宽', width: '窗口 95%' },
];
</script>

<template>
  <div class="settings-reading-width-selector">
    <button
      v-for="option in options"
      :key="option.value"
      class="settings-reading-width-selector__option"
      :style="
        model === option.value
          ? 'border-color: var(--primary-color); background-color: rgba(99,102,241,0.08); color: var(--primary-color);'
          : 'border-color: var(--border-color); color: var(--text-color);'
      "
      @click="model = option.value"
    >
      {{ option.label }}
      <span class="settings-reading-width-selector__hint">{{ option.width }}</span>
    </button>
  </div>
</template>

<style scoped>
.settings-reading-width-selector {
  width: 100%;
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 10px;
}

.settings-reading-width-selector__option {
  padding: 12px 14px;
  border: 1px solid var(--border-color);
  border-radius: 16px;
  background: var(--bg-color);
  font-size: 14px;
  font-weight: 600;
  transition:
    border-color 0.15s,
    background-color 0.15s,
    color 0.15s;
}

.settings-reading-width-selector__hint {
  margin-left: 6px;
  font-size: 12px;
  font-weight: 400;
  opacity: 0.65;
}

@media (max-width: 960px) {
  .settings-reading-width-selector {
    grid-template-columns: 1fr;
  }
}
</style>
