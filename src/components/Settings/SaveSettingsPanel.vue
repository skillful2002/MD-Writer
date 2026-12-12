<script setup lang="ts">
import SettingsRangeField from './SettingsRangeField.vue';
import SettingsSwitch from './SettingsSwitch.vue';

const autoSave = defineModel<boolean>('autoSave', { required: true });
const autoSaveInterval = defineModel<number>('autoSaveInterval', { required: true });
const recentFoldersInSidebar = defineModel<number>('recentFoldersInSidebar', { required: true });
const recentFoldersInMenu = defineModel<number>('recentFoldersInMenu', { required: true });
const recentFilesInSidebar = defineModel<number>('recentFilesInSidebar', { required: true });
const historyEnabled = defineModel<boolean>('historyEnabled', { required: true });
const historyMaxCount = defineModel<number>('historyMaxCount', { required: true });
const historyMaxDays = defineModel<number>('historyMaxDays', { required: true });
</script>

<template>
  <div class="save-settings-panel">
    <section class="settings-section-card settings-section-card--hero">
      <div>
        <div class="settings-section-title">文档保存</div>
        <p class="settings-section-desc">
          自动保存适合持续写作，关闭后会完全改回手动保存模式。
        </p>
      </div>
      <div class="settings-hero-metrics">
        <div class="settings-hero-chip">自动保存：{{ autoSave ? '开启' : '关闭' }}</div>
        <div v-if="autoSave" class="settings-hero-chip">间隔：{{ autoSaveInterval }} 秒</div>
      </div>
    </section>

    <section class="settings-section-card">
      <div class="settings-row">
        <div>
          <label class="settings-row-title">自动保存</label>
          <p class="settings-row-desc">编辑时自动保存文件</p>
        </div>
        <SettingsSwitch v-model="autoSave" label="切换自动保存" />
      </div>

      <div v-if="autoSave" class="settings-row settings-row--column">
        <div>
          <label class="settings-row-title">保存间隔: {{ autoSaveInterval }} 秒</label>
          <p class="settings-row-desc">在不打断写作的前提下平衡安全性与性能。</p>
        </div>
        <SettingsRangeField
          v-model="autoSaveInterval"
          class="w-full"
          label="保存间隔"
          :min="10"
          :max="120"
          :step="10"
          value-suffix=" 秒"
          min-label="10秒"
          max-label="120秒"
        />
      </div>
    </section>

    <section class="settings-section-card">
      <div class="settings-row">
        <div>
          <label class="settings-row-title">版本历史</label>
          <p class="settings-row-desc">
            保存前把磁盘上的旧内容备份到文档同目录的 .md-writer-history 中，可随时预览与恢复。
          </p>
        </div>
        <SettingsSwitch v-model="historyEnabled" label="切换版本历史" />
      </div>

      <template v-if="historyEnabled">
        <div class="settings-row settings-row--column">
          <div>
            <label class="settings-row-title">保留份数: {{ historyMaxCount }} 份</label>
            <p class="settings-row-desc">每个文档最多保留的历史版本数量，超出后删除最早的。</p>
          </div>
          <SettingsRangeField
            v-model="historyMaxCount"
            class="w-full"
            label="保留份数"
            :min="5"
            :max="100"
            :step="5"
            value-suffix=" 份"
            min-label="5份"
            max-label="100份"
          />
        </div>

        <div class="settings-row settings-row--column">
          <div>
            <label class="settings-row-title">保留天数: {{ historyMaxDays }} 天</label>
            <p class="settings-row-desc">超过该天数的历史版本在下次保存时清理。</p>
          </div>
          <SettingsRangeField
            v-model="historyMaxDays"
            class="w-full"
            label="保留天数"
            :min="1"
            :max="90"
            :step="1"
            value-suffix=" 天"
            min-label="1天"
            max-label="90天"
          />
        </div>
      </template>

      <div class="settings-row">
        <div>
          <label class="settings-row-title">备份位置</label>
          <p class="settings-row-desc">当前固定为「文档同目录（隐藏目录）」，全局备份目录在后续版本提供。</p>
        </div>
        <span class="settings-row-tag">同目录（默认）· 全局目录待 S2</span>
      </div>
    </section>

    <section class="settings-section-card">
      <div class="settings-row settings-row--column">
        <div>
          <label class="settings-row-title">文件列表中显示的历史记录条数</label>
          <p class="settings-row-desc">左侧文件列表在初始/关闭文件夹后，显示最近打开文件夹的数量。</p>
        </div>
        <SettingsRangeField
          v-model="recentFoldersInSidebar"
          class="w-full"
          label="文件列表历史条数"
          :min="1"
          :max="40"
          :step="1"
          value-suffix=" 条"
          min-label="1条"
          max-label="40条"
        />
      </div>

      <div class="settings-row settings-row--column">
        <div>
          <label class="settings-row-title">菜单中显示的历史记录条数</label>
          <p class="settings-row-desc">「文件 → 打开历史记录」子菜单中，最近打开的文件夹与文件各自显示的数量。</p>
        </div>
        <SettingsRangeField
          v-model="recentFoldersInMenu"
          class="w-full"
          label="菜单历史条数"
          :min="1"
          :max="20"
          :step="1"
          value-suffix=" 条"
          min-label="1条"
          max-label="20条"
        />
      </div>

      <div class="settings-row settings-row--column">
        <div>
          <label class="settings-row-title">初始界面显示的最近文件条数</label>
          <p class="settings-row-desc">程序启动 / 关闭文件夹后，左侧「最近打开的文件」区域显示的数量。</p>
        </div>
        <SettingsRangeField
          v-model="recentFilesInSidebar"
          class="w-full"
          label="最近文件条数"
          :min="1"
          :max="40"
          :step="1"
          value-suffix=" 条"
          min-label="1条"
          max-label="40条"
        />
      </div>
    </section>
  </div>
</template>

<style scoped>
.save-settings-panel {
  display: flex;
  flex-direction: column;
  gap: 24px;
}

.settings-row-tag {
  font-size: 12px;
  padding: 2px 8px;
  border-radius: 999px;
  color: var(--text-secondary);
  background-color: var(--bg-tertiary, rgba(127, 127, 127, 0.12));
  white-space: nowrap;
}
</style>
