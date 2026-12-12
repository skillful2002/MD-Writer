//! macOS 拖放分流：外部文件拖入转成 `app-drop-paths` 事件，应用内 HTML5 拖放
//! （文件树拖拽、标签栏排序、编辑器拖放）继续交给 WKWebView。
//!
//! 背景：wry 的 `WryWebView` 覆盖了 draggingEntered: / draggingUpdated: /
//! performDragOperation: / draggingExited: 四个 NSDraggingDestination 方法。
//! 开启 `dragDropEnabled` 后，tauri-runtime-wry 注册的 handler **无条件返回 true**，
//! wry 因此返回 Copy/YES 且不调用 super，WKWebView 不再派发 HTML5 drag 事件，
//! 应用内所有拖放随之失效。前端无法补救。
//!
//! 这里保持 `dragDropEnabled: false`（wry 默认实现调 super，HTML5 拖放正常），
//! 在运行时把四个方法替换为分流实现，按拖拽 pasteboard 是否含
//! NSFilenamesPboardType 区分来源：
//! - Finder 拖入文件 → 收集路径、发出 `app-drop-paths`，不调用 super（避免导航到 file://）；
//! - 其余拖放 → 直接调用 WKWebView 的原始实现，与 `dragDropEnabled: false` 等价。
//!
//! 设计上是 fail-safe：即使分流安装失败，也只是没有「窗口级文件拖入」，
//! 不会破坏既有 HTML5 拖放。替换的是类方法，wry 只注册一个 WryWebView 类，
//! 因此安装一次即覆盖所有窗口。

// Finder 拖文件实际提供的仍是 NSFilenamesPboardType（wry 自身也依赖它读取路径）。
#![allow(deprecated)]

use std::collections::HashMap;
use std::ffi::CStr;
use std::sync::{Mutex, Once, OnceLock};

use objc2::runtime::{AnyClass, AnyObject, Imp, ProtocolObject, Sel};
use objc2_app_kit::{NSDraggingInfo, NSDragOperation, NSFilenamesPboardType, NSView};
use objc2_foundation::{NSArray, NSString};
use tauri::webview::PlatformWebview;
use tauri::{AppHandle, Emitter, Wry};

/// draggingEntered: / draggingUpdated: 返回 NSDragOperation(NSUInteger)，
/// performDragOperation: 返回 BOOL（调用方只读低 8 位，高位不影响 ABI）。
type DragImp = unsafe extern "C-unwind" fn(*mut AnyObject, Sel, *mut AnyObject) -> usize;
/// draggingExited: 返回 void。
type VoidImp = unsafe extern "C-unwind" fn(*mut AnyObject, Sel, *mut AnyObject);

static INSTALL: Once = Once::new();
static APP_HANDLE: OnceLock<AppHandle<Wry>> = OnceLock::new();
/// NSWindow 指针 → Tauri 窗口 label，用于把拖放事件只发给被拖入的窗口。
static WINDOW_LABELS: OnceLock<Mutex<HashMap<usize, String>>> = OnceLock::new();
static ENTER_IMP: OnceLock<DragImp> = OnceLock::new();
static UPDATE_IMP: OnceLock<DragImp> = OnceLock::new();
static OPERATION_IMP: OnceLock<DragImp> = OnceLock::new();
static EXIT_IMP: OnceLock<VoidImp> = OnceLock::new();

/// 事件名与前端 APP_EVENT_NAMES.appDropPaths 保持一致。
pub const DROP_PATHS_EVENT: &str = "app-drop-paths";

/// 拖放光标使用的 NSDragOperation：Copy 会显示绿色「+」徽章，容易被误读成
/// 「复制一份文件」，而这里的操作实际是打开文档 / 导入图片 / 移动文件树条目。
/// Generic 与 Move 在 macOS 上都不带徽章，选 Generic 是因为它语义中性，
/// 不会把「打开/导入」反过来暗示为「移动」。同时它是非零值，
/// 能满足 wry 对 draggingUpdated: 的要求（返回 None 会导致无法 drop）。
const DROP_OPERATION: NSDragOperation = NSDragOperation::Generic;

pub fn set_app_handle(app: &AppHandle<Wry>) {
  let _ = APP_HANDLE.set(app.clone());
}

/// 每个窗口创建后登记一次 NSWindow → label 映射（类方法只需替换一次）。
/// `with_webview` 保证闭包在主线程执行。
pub fn register_window(webview: &PlatformWebview, label: &str) {
  let ns_window = webview.ns_window() as usize;
  if ns_window != 0 {
    WINDOW_LABELS
      .get_or_init(Default::default)
      .lock()
      .unwrap_or_else(|error| error.into_inner())
      .insert(ns_window, label.to_string());
  }
}

/// 在主窗口创建后调用一次：登记映射并安装类方法分流。
pub fn install(webview: &PlatformWebview, label: &str) {
  register_window(webview, label);
  INSTALL.call_once(|| {
    let ptr = webview.inner() as *mut AnyObject;
    if ptr.is_null() {
      eprintln!("[drag-drop] empty WKWebView handle, skip macOS drag-drop split");
      return;
    }
    // SAFETY: inner() 返回 wry 持有的 WKWebView 子类实例，主线程有效。
    unsafe { install_for_class((*ptr).class()) };
  });
}

/// 从 NSDraggingDestination 的视图反查所属窗口的 Tauri label。
/// SAFETY: this 必须是主线程上的 WryWebView 实例。
unsafe fn target_label(this: *mut AnyObject) -> Option<String> {
  let view = &*(this as *const NSView);
  let window = view.window()?;
  let key = &*window as *const objc2_app_kit::NSWindow as usize;
  WINDOW_LABELS.get()?.lock().ok()?.get(&key).cloned()
}

/// Finder 拖文件的 pasteboard 一定带 NSFilenamesPboardType；应用内 HTML5 拖拽
/// 只写 text/plain 与自定义 MIME，映射不到这个类型，因此不会误判。
fn is_file_drag(info: *mut AnyObject) -> bool {
  if info.is_null() {
    return false;
  }
  unsafe {
    let dragging = &*(info as *const ProtocolObject<dyn NSDraggingInfo>);
    let pasteboard = dragging.draggingPasteboard();
    let types = NSArray::arrayWithObject(NSFilenamesPboardType);
    pasteboard.availableTypeFromArray(&types).is_some()
  }
}

/// 读取 Finder 拖入的文件路径列表（与 wry collect_paths 相同的 pasteboard 类型）。
fn collect_paths(info: *mut AnyObject) -> Vec<String> {
  let mut result = Vec::new();
  if info.is_null() {
    return result;
  }
  unsafe {
    let dragging = &*(info as *const ProtocolObject<dyn NSDraggingInfo>);
    let pasteboard = dragging.draggingPasteboard();
    let Some(plist) = pasteboard.propertyListForType(NSFilenamesPboardType) else {
      return result;
    };
    let Ok(paths) = plist.downcast::<NSArray>() else {
      return result;
    };
    for path in &*paths {
      let Ok(name) = path.downcast::<NSString>() else {
        continue;
      };
      result.push(CStr::from_ptr(name.UTF8String()).to_string_lossy().into_owned());
    }
  }
  result
}

/// SAFETY: cls 必须是 wry 的 WryWebView 类，且在主线程调用。
unsafe fn super_imp(cls: &'static AnyClass, sel: Sel) -> Option<Imp> {
  Some(cls.superclass()?.instance_method(sel)?.implementation())
}

/// SAFETY: 只在 install() 的 Once 中、主线程调用一次。
unsafe fn install_for_class(cls: &'static AnyClass) {
  let entered = super_imp(cls, Sel::register(c"draggingEntered:"));
  let updated = super_imp(cls, Sel::register(c"draggingUpdated:"));
  let operation = super_imp(cls, Sel::register(c"performDragOperation:"));
  let exited = super_imp(cls, Sel::register(c"draggingExited:"));
  let (Some(entered), Some(updated), Some(operation), Some(exited)) =
    (entered, updated, operation, exited)
  else {
    eprintln!("[drag-drop] missing NSDraggingDestination methods, skip macOS drag-drop split");
    return;
  };

  let _ = ENTER_IMP.set(std::mem::transmute::<Imp, DragImp>(entered));
  let _ = UPDATE_IMP.set(std::mem::transmute::<Imp, DragImp>(updated));
  let _ = OPERATION_IMP.set(std::mem::transmute::<Imp, DragImp>(operation));
  let _ = EXIT_IMP.set(std::mem::transmute::<Imp, VoidImp>(exited));

  for (sel, replacement) in [
    (
      Sel::register(c"draggingEntered:"),
      md_dragging_entered as DragImp,
    ),
    (
      Sel::register(c"draggingUpdated:"),
      md_dragging_updated as DragImp,
    ),
    (
      Sel::register(c"performDragOperation:"),
      md_perform_drag_operation as DragImp,
    ),
  ] {
    if let Some(method) = cls.instance_method(sel) {
      method.set_implementation(std::mem::transmute::<DragImp, Imp>(replacement));
    }
  }
  if let Some(method) = cls.instance_method(Sel::register(c"draggingExited:")) {
    method.set_implementation(std::mem::transmute::<VoidImp, Imp>(
      md_dragging_exited as VoidImp,
    ));
  }
}

unsafe extern "C-unwind" fn md_dragging_entered(
  this: *mut AnyObject,
  sel: Sel,
  info: *mut AnyObject,
) -> usize {
  if is_file_drag(info) {
    return DROP_OPERATION.0;
  }
  let Some(imp) = ENTER_IMP.get() else {
    return NSDragOperation::None.0;
  };
  imp(this, sel, info)
}

unsafe extern "C-unwind" fn md_dragging_updated(
  this: *mut AnyObject,
  sel: Sel,
  info: *mut AnyObject,
) -> usize {
  if is_file_drag(info) {
    return DROP_OPERATION.0;
  }
  let Some(imp) = UPDATE_IMP.get() else {
    return NSDragOperation::None.0;
  };
  let operation = imp(this, sel, info);
  // 与 wry 在 dragDropEnabled=false 时的处理一致：WKWebView 在页面任意位置
  // 会返回 None，需改成非零 operation 才能让 HTML5 drop 生效。
  // 这里特意选无徽章的 Generic 而非 Copy：文件树条目拖到文件夹是「移动」，
  // 绿色 + 会被误读成复制。WKWebView 自己返回非 None 时（如 <input type=file>）
  // 保留原值，避免破坏其既有行为。
  if operation == NSDragOperation::None.0 {
    DROP_OPERATION.0
  } else {
    operation
  }
}

unsafe extern "C-unwind" fn md_perform_drag_operation(
  this: *mut AnyObject,
  sel: Sel,
  info: *mut AnyObject,
) -> usize {
  if is_file_drag(info) {
    let paths = collect_paths(info);
    if !paths.is_empty() {
      if let Some(app) = APP_HANDLE.get() {
        // 只发给被拖入的窗口，避免多窗口时每个窗口都打开同一批文件。
        let target = target_label(this);
        let result = match target.as_deref() {
          Some(label) => app.emit_to(label, DROP_PATHS_EVENT, paths),
          None => app.emit(DROP_PATHS_EVENT, paths),
        };
        if let Err(error) = result {
          eprintln!("[drag-drop] failed to emit drop paths: {error}");
        }
      } else {
        eprintln!("[drag-drop] app handle not ready, dropped {} path(s)", paths.len());
      }
    }
    return 1; // YES，拖拽由应用消费，不落到 WKWebView 导航
  }
  let Some(imp) = OPERATION_IMP.get() else {
    return 0;
  };
  imp(this, sel, info)
}

unsafe extern "C-unwind" fn md_dragging_exited(
  this: *mut AnyObject,
  sel: Sel,
  info: *mut AnyObject,
) {
  if is_file_drag(info) {
    return;
  }
  if let Some(imp) = EXIT_IMP.get() {
    imp(this, sel, info);
  }
}
