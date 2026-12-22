import { computed, ref } from 'vue';
import { MAX_OPEN_TABS, useTabsStore } from '../stores/tabs';
import { toAssetUrl } from '../services/tauri/asset';
import { authorizeImageAsset } from '../services/tauri/document';
import { message } from '../services/tauri/dialog';

/**
 * 图片预览（一张图一个独立标签）。
 *
 * 侧栏点图片不再「占用当前文档视图」，而是新建一个图片标签：文档标签的内容、
 * 撤销栈、滚动位置原样保留，切回即可继续编辑。同一张图重复打开时激活已有标签。
 *
 * 图片标签的 `view.viewMode === 'image'` 在生命周期内不变，App 侧据此判定该标签
 * 不需要挂载 MarkdownEditor 实例。
 */
export interface ImagePreviewOptions {
  /** 复用现有标签时走统一激活入口（由 App 注入，避免图片预览依赖 documentSession）。 */
  activateTab?: (id: string) => void;
}

export function useImagePreview(options: ImagePreviewOptions = {}) {
  const tabsStore = useTabsStore();

  const activeViewMode = computed(() => tabsStore.activeTab.view.viewMode);
  const imagePreviewUrl = computed(() => tabsStore.activeTab.view.imagePreviewUrl);
  const isFullscreenPreview = ref(false);

  async function handleOpenImage(path?: string) {
    if (!path) {
      isFullscreenPreview.value = false;
      return;
    }

    // 同一张图已打开：激活而不是再开一个标签
    const existing = tabsStore.tabs.find(
      (tab) => tab.view.viewMode === 'image' && tab.view.imagePath === path,
    );
    if (existing) {
      // 图片标签无磁盘内容，activateTab 入口内部会直接放行。
      if (options.activateTab) {
        options.activateTab(existing.id);
      } else {
        tabsStore.activate(existing.id);
      }
      isFullscreenPreview.value = false;
      return;
    }

    let url: string;
    try {
      // 先授权（Tauri asset 协议只放行授权过的路径），拿到规范路径再拼 URL
      const authorized = await authorizeImageAsset(path);
      url = toAssetUrl(authorized.path);
    } catch (error) {
      await message(`无法打开图片: ${String(error)}`, { title: '错误', kind: 'error' });
      return;
    }

    const id = tabsStore.createImageTab(path, url);
    if (!id) {
      await message(`最多同时打开 ${MAX_OPEN_TABS} 个标签，请先关闭一些标签。`, {
        title: '标签数量已达上限',
        kind: 'warning',
      });
      return;
    }
    isFullscreenPreview.value = false;
  }

  function closeFullscreenPreview() {
    isFullscreenPreview.value = false;
  }

  /** 把活动标签切回编辑器视图（关闭工作区等场景复用）。 */
  function resetToEditor() {
    tabsStore.setView(tabsStore.activeTabId, {
      viewMode: 'editor',
      imagePath: null,
      imagePreviewUrl: null,
    });
  }

  return {
    activeViewMode,
    imagePreviewUrl,
    isFullscreenPreview,
    handleOpenImage,
    closeFullscreenPreview,
    resetToEditor,
  };
}
