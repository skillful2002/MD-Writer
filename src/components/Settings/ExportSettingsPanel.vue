<script setup lang="ts">
import WechatThemeSelector from './WechatThemeSelector.vue';

const wechatTheme = defineModel<string>('wechatTheme', { required: true });
const exportHtmlTemplate = defineModel<string>('exportHtmlTemplate', { default: '' });
const exportImageWidth = defineModel<number>('exportImageWidth', { default: 880 });
const exportImageScale = defineModel<number>('exportImageScale', { default: 2 });

const TEMPLATE_PLACEHOLDERS = '可用占位符：{{title}}、{{content}}、{{themeVars}}、{{date}}、{{metaTags}}、{{defaultStyles}}。留空使用内置模板。';
</script>

<template>
  <div class="export-settings-panel">
    <section class="settings-section-card settings-section-card--hero">
      <div>
        <div class="settings-section-title">导出主题</div>
        <p class="settings-section-desc">控制复制到微信等场景时的排版风格和主色表现。</p>
      </div>
    </section>

    <section class="settings-section-card">
      <div class="settings-section-heading">
        <div>
          <div class="settings-section-title">主题选择</div>
          <p class="settings-section-desc">当前为复制到微信的富文本导出提供单独的排版主题。</p>
        </div>
      </div>
      <WechatThemeSelector v-model="wechatTheme" />
    </section>

    <section class="settings-section-card">
      <div class="settings-section-heading">
        <div>
          <div class="settings-section-title">自定义 HTML 模板</div>
          <p class="settings-section-desc">{{ TEMPLATE_PLACEHOLDERS }}</p>
        </div>
      </div>
      <textarea
        v-model="exportHtmlTemplate"
        class="export-template-input"
        rows="8"
        spellcheck="false"
        placeholder="留空使用内置模板，例如：&#10;&lt;html&gt;&lt;head&gt;{{themeVars}}&lt;/head&gt;&lt;body&gt;{{content}}&lt;/body&gt;&lt;/html&gt;"
      />
    </section>

    <section class="settings-section-card">
      <div class="settings-section-heading">
        <div>
          <div class="settings-section-title">长图导出</div>
          <p class="settings-section-desc">控制长图的排版宽度与清晰度（宽度 × 倍数为最终像素）。</p>
        </div>
      </div>
      <div class="export-image-options">
        <label>
          <span>宽度（px）</span>
          <input v-model.number="exportImageWidth" type="number" min="480" max="1600" step="20" />
        </label>
        <label>
          <span>清晰度倍数</span>
          <select v-model.number="exportImageScale">
            <option :value="1">1x</option>
            <option :value="2">2x（推荐）</option>
            <option :value="3">3x</option>
          </select>
        </label>
      </div>
    </section>
  </div>
</template>

<style scoped>
.export-settings-panel {
  display: flex;
  flex-direction: column;
  gap: 24px;
}

.export-template-input {
  width: 100%;
  box-sizing: border-box;
  padding: 10px 12px;
  border: 1px solid var(--border-color);
  border-radius: 6px;
  background: var(--code-bg);
  color: var(--text-color);
  font-family: var(--font-mono);
  font-size: 12px;
  line-height: 1.6;
  resize: vertical;
  outline: none;
}

.export-image-options {
  display: flex;
  flex-wrap: wrap;
  gap: 16px;
}

.export-image-options label {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 13px;
}

.export-image-options input,
.export-image-options select {
  padding: 6px 8px;
  border: 1px solid var(--border-color);
  border-radius: 6px;
  background: var(--code-bg);
  color: var(--text-color);
}

</style>
