import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  authorizeImageAssetMock: vi.fn(),
  toAssetUrlMock: vi.fn(),
}));

const tabsState = vi.hoisted(() => ({
  activeTabId: 'tab-1',
  activeTab: {
    id: 'tab-1',
    view: {
      viewMode: 'editor' as 'editor' | 'image',
      isSourceMode: false,
      imagePath: null as string | null,
      imagePreviewUrl: null as string | null,
    },
  },
  setViewMock: vi.fn(),
}));

vi.mock('../../services/tauri/asset', () => ({
  toAssetUrl: mocks.toAssetUrlMock,
}));

vi.mock('../../services/tauri/document', () => ({
  authorizeImageAsset: mocks.authorizeImageAssetMock,
}));

vi.mock('../../stores/tabs', () => ({
  useTabsStore: () => ({
    get activeTabId() {
      return tabsState.activeTabId;
    },
    get activeTab() {
      return tabsState.activeTab;
    },
    setView: tabsState.setViewMock,
  }),
}));

describe('useImagePreview', () => {
  beforeEach(() => {
    tabsState.activeTab.view = {
      viewMode: 'editor',
      isSourceMode: false,
      imagePath: null,
      imagePreviewUrl: null,
    };
    mocks.authorizeImageAssetMock.mockReset();
    mocks.toAssetUrlMock.mockReset();
    tabsState.setViewMock.mockReset();
  });

  it('authorizes image assets before creating preview URLs', async () => {
    mocks.authorizeImageAssetMock.mockResolvedValue({ path: '/canonical/cover.png' });
    mocks.toAssetUrlMock.mockReturnValue('asset://localhost/canonical/cover.png');

    const { useImagePreview } = await import('../useImagePreview');
    const preview = useImagePreview();

    await preview.handleOpenImage('/workspace/cover.png');

    expect(mocks.authorizeImageAssetMock).toHaveBeenCalledWith('/workspace/cover.png');
    expect(mocks.toAssetUrlMock).toHaveBeenCalledWith('/canonical/cover.png');
    expect(tabsState.setViewMock).toHaveBeenCalledWith('tab-1', {
      viewMode: 'image',
      imagePath: '/workspace/cover.png',
      imagePreviewUrl: 'asset://localhost/canonical/cover.png',
    });
  });

  it('resets the active tab back to the editor view', async () => {
    tabsState.activeTab.view.viewMode = 'image';
    tabsState.activeTab.view.imagePreviewUrl = 'asset://localhost/a.png';

    const { useImagePreview } = await import('../useImagePreview');
    const preview = useImagePreview();

    preview.resetToEditor();

    expect(tabsState.setViewMock).toHaveBeenCalledWith('tab-1', {
      viewMode: 'editor',
      imagePath: null,
      imagePreviewUrl: null,
    });
  });
});
