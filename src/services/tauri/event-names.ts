export const APP_EVENT_NAMES = {
  menu: 'menu-event',
  windowCloseRequested: 'window-close-requested',
  appOpenPaths: 'app-open-paths',
  /** macOS 原生拖放分流：Finder 拖入窗口的文件绝对路径列表。 */
  appDropPaths: 'app-drop-paths',
  workspaceChanged: 'workspace-changed',
} as const;
