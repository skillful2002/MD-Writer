import { ref } from 'vue';

export function useAppUiState() {
  const isSidebarOpen = ref(true);
  // 面板显隐是独立手动开关；「大纲默认展开」设置控制的是大纲树层级展开程度，
  // 由 SidebarOutlinePanel 内部依据 settings.outlineExpanded 套用。
  const isOutlineOpen = ref(true);

  const imagePasteWarning = ref<string | null>(null);
  const isCommandPaletteOpen = ref(false);
  const isShortcutsModalOpen = ref(false);

  function toggleSidebar() {
    isSidebarOpen.value = !isSidebarOpen.value;
  }

  /** 显式设置侧栏显隐：命令入口（如全文搜索）需要强制打开，而不是翻转。 */
  function setSidebarOpen(open: boolean) {
    isSidebarOpen.value = open;
  }

  function toggleOutline() {
    isOutlineOpen.value = !isOutlineOpen.value;
  }

  function openCommandPalette() {
    isCommandPaletteOpen.value = true;
  }

  function openShortcutsModal() {
    isShortcutsModalOpen.value = true;
  }

  function showImagePasteWarning(message: string) {
    imagePasteWarning.value = message;
    setTimeout(() => {
      imagePasteWarning.value = null;
    }, 3000);
  }

  return {
    isSidebarOpen,
    isOutlineOpen,
    imagePasteWarning,
    isCommandPaletteOpen,
    isShortcutsModalOpen,
    toggleSidebar,
    setSidebarOpen,
    toggleOutline,
    openCommandPalette,
    openShortcutsModal,
    showImagePasteWarning,
  };
}
