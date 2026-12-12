import { computed, ref } from 'vue';
import { useTabsStore } from '../stores/tabs';
import { toAssetUrl } from '../services/tauri/asset';
import { authorizeImageAsset } from '../services/tauri/document';

/**
 * 图片预览的视图状态（下沉到标签）。
 *
 * 多标签改造后，「是否在看图」不再是全局状态：每个标签各自记录 viewMode 与
 * asset URL，切换标签时图表不会串。打开图片不再是「占用当前文档视图」，
 * 文档内容原样保留在同一个标签里，切回 editor 即可继续编辑。
 *
 * 独立的图片标签（每次看图新建一个标签）属于后续阶段，见
 * docs/MULTI_TAB_DEV_PLAN.md 4.6。
 */
export function useImagePreview() {
  const tabsStore = useTabsStore();

  const activeViewMode = computed(() => tabsStore.activeTab.view.viewMode);
  const imagePreviewUrl = computed(() => tabsStore.activeTab.view.imagePreviewUrl);
  const isFullscreenPreview = ref(false);

  async function handleOpenImage(path?: string) {
    if (!path) {
      isFullscreenPreview.value = false;
      return;
    }
    // 先授权（Tauri asset 协议只放行授权过的路径），拿到规范路径再拼 URL
    const authorized = await authorizeImageAsset(path);
    const url = toAssetUrl(authorized.path);
    tabsStore.setView(tabsStore.activeTabId, {
      viewMode: 'image',
      imagePath: path,
      imagePreviewUrl: url,
    });
    isFullscreenPreview.value = false;
  }

  function closeFullscreenPreview() {
    isFullscreenPreview.value = false;
  }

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
