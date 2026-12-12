import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  authorizeImageAssetMock: vi.fn(),
  toAssetUrlMock: vi.fn(),
  messageMock: vi.fn(),
}));

const tabsState = vi.hoisted(() => ({
  activeTabId: 'tab-1',
  tabs: [] as { id: string; view: { viewMode: string; imagePath: string | null } }[],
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
  createImageTabMock: vi.fn(),
  activateMock: vi.fn(),
}));

vi.mock('../../services/tauri/asset', () => ({
  toAssetUrl: mocks.toAssetUrlMock,
}));

vi.mock('../../services/tauri/document', () => ({
  authorizeImageAsset: mocks.authorizeImageAssetMock,
}));

vi.mock('../../services/tauri/dialog', () => ({
  message: mocks.messageMock,
}));

vi.mock('../../stores/tabs', () => ({
  MAX_OPEN_TABS: 30,
  useTabsStore: () => ({
    get activeTabId() {
      return tabsState.activeTabId;
    },
    get activeTab() {
      return tabsState.activeTab;
    },
    get tabs() {
      return tabsState.tabs;
    },
    setView: tabsState.setViewMock,
    createImageTab: tabsState.createImageTabMock,
    activate: tabsState.activateMock,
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
    tabsState.tabs = [];
    mocks.authorizeImageAssetMock.mockReset();
    mocks.toAssetUrlMock.mockReset();
    mocks.messageMock.mockReset();
    tabsState.setViewMock.mockReset();
    tabsState.createImageTabMock.mockReset();
    tabsState.activateMock.mockReset();
  });

  it('authorizes image assets before creating preview URLs', async () => {
    mocks.authorizeImageAssetMock.mockResolvedValue({ path: '/canonical/cover.png' });
    mocks.toAssetUrlMock.mockReturnValue('asset://localhost/canonical/cover.png');
    tabsState.createImageTabMock.mockReturnValue('tab-image');

    const { useImagePreview } = await import('../useImagePreview');
    const preview = useImagePreview();

    await preview.handleOpenImage('/workspace/cover.png');

    expect(mocks.authorizeImageAssetMock).toHaveBeenCalledWith('/workspace/cover.png');
    expect(mocks.toAssetUrlMock).toHaveBeenCalledWith('/canonical/cover.png');
    expect(tabsState.createImageTabMock).toHaveBeenCalledWith(
      '/workspace/cover.png',
      'asset://localhost/canonical/cover.png',
    );
  });

  it('opens the image in its own tab instead of taking over the document view', async () => {
    mocks.authorizeImageAssetMock.mockResolvedValue({ path: '/canonical/a.png' });
    mocks.toAssetUrlMock.mockReturnValue('asset://localhost/a.png');
    tabsState.createImageTabMock.mockReturnValue('tab-image');

    const { useImagePreview } = await import('../useImagePreview');
    await useImagePreview().handleOpenImage('/workspace/a.png');

    // 文档标签的视图状态不能被改写
    expect(tabsState.setViewMock).not.toHaveBeenCalled();
  });

  it('activates the existing tab when the same image is opened twice', async () => {
    tabsState.tabs = [
      { id: 'tab-image', view: { viewMode: 'image', imagePath: '/workspace/a.png' } },
    ];

    const { useImagePreview } = await import('../useImagePreview');
    await useImagePreview().handleOpenImage('/workspace/a.png');

    expect(tabsState.activateMock).toHaveBeenCalledWith('tab-image');
    expect(tabsState.createImageTabMock).not.toHaveBeenCalled();
    expect(mocks.authorizeImageAssetMock).not.toHaveBeenCalled();
  });

  it('reports authorization failures instead of throwing', async () => {
    mocks.authorizeImageAssetMock.mockRejectedValue(new Error('denied'));

    const { useImagePreview } = await import('../useImagePreview');
    await expect(useImagePreview().handleOpenImage('/workspace/a.png')).resolves.toBeUndefined();

    expect(mocks.messageMock).toHaveBeenCalled();
    expect(tabsState.createImageTabMock).not.toHaveBeenCalled();
  });

  it('warns when the tab limit is reached', async () => {
    mocks.authorizeImageAssetMock.mockResolvedValue({ path: '/canonical/a.png' });
    mocks.toAssetUrlMock.mockReturnValue('asset://localhost/a.png');
    tabsState.createImageTabMock.mockReturnValue('');

    const { useImagePreview } = await import('../useImagePreview');
    await useImagePreview().handleOpenImage('/workspace/a.png');

    expect(mocks.messageMock).toHaveBeenCalled();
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
