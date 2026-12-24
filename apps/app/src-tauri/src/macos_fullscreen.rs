//! Native fullscreen transitions on macOS.
//!
//! At the start of a native fullscreen transition AppKit gives the window the
//! frame and the full-screen style bit of its destination before it re-lays out
//! the title bar container. For less than a millisecond `contentLayoutRect` then
//! still describes the window as it was. WebKit observes the property and, a turn
//! of the main run loop later, derives the page's top inset from the rect it finds
//! there. If that turn falls inside this window, the page is laid out with a wrong
//! inset: the old window height counts as covered when entering, and the title bar
//! is forgotten when leaving.
//!
//! The page is laid out again once the rect is corrected, but it is suspended for
//! the Space animation within tens of milliseconds of the resize, and a page with
//! enough layout work does not get the corrected frame committed by then. The
//! animation shows the wrong layout and snaps to the real one at the end.
//!
//! While AppKit's `contentLayoutRect` is such a leftover, the window reports the
//! rect it is heading for instead. It is derived from the window's own frame and
//! style, and reported only for as long as AppKit's value disagrees with it.
//!
//! A transition is announced to this module by the window's `WillEnterFullScreen`
//! or `WillExitFullScreen` notification and forgotten on the matching `Did` one
//! and on `WillClose`. AppKit has no notification for a transition that fails, so
//! the full-screen style bit decides as well: it already names the destination
//! when the window is resized, and a window whose transition failed keeps the bit
//! of its starting side, where its announcement no longer matches.
//!
//! Scope: the transitions of a window are only watched if the window existed when
//! [`install`] ran; a window created later gets the override but no announcement,
//! so it is left alone. The destination rect accounts for the title bar and
//! nothing else, which is exact for a window whose content is covered by nothing
//! but its title bar. A window with a toolbar also loses that height from its
//! layout rect, and on its way out of fullscreen AppKit's value would then never
//! match the computed one, so the stand-in would answer for the whole transition.
//! Such windows have not been tried. Nothing here helps a page whose inset is
//! right but reaches the web process only after its frame for the new size was
//! committed.

use std::cell::RefCell;
use std::collections::HashMap;
use std::ptr::NonNull;
use std::sync::OnceLock;

use block2::RcBlock;
use objc2::ffi;
use objc2::runtime::{AnyClass, AnyObject, Imp, Sel};
use objc2::{ClassType, MainThreadMarker, sel};
use objc2_app_kit::{
    NSWindow, NSWindowDidEnterFullScreenNotification, NSWindowDidExitFullScreenNotification,
    NSWindowStyleMask, NSWindowWillCloseNotification, NSWindowWillEnterFullScreenNotification,
    NSWindowWillExitFullScreenNotification,
};
use objc2_foundation::{
    NSNotification, NSNotificationCenter, NSNotificationName, NSPoint, NSRect, NSSize,
};
use tauri::{Manager, Runtime};

/// A fullscreen transition AppKit has announced for a window, and the frame the
/// window had when it did.
#[derive(Clone, Copy, Debug, PartialEq)]
enum Transition {
    /// The title bar inset is going away.
    Entering { start: NSRect },
    /// The title bar inset is coming back.
    Exiting { start: NSRect },
}

impl Transition {
    fn start(self) -> NSRect {
        match self {
            Transition::Entering { start } | Transition::Exiting { start } => start,
        }
    }

    fn enters(self) -> bool {
        matches!(self, Transition::Entering { .. })
    }
}

thread_local! {
    /// Announced transitions that have not finished, by window address. AppKit
    /// calls into this module on the main thread only.
    static TRANSITIONS: RefCell<HashMap<usize, Transition>> = RefCell::new(HashMap::new());
}

type ContentLayoutRectFn = unsafe extern "C-unwind" fn(&NSWindow, Sel) -> NSRect;

/// NSWindow's own `contentLayoutRect`, for every call the stand-in has nothing to say about.
static APPKIT_CONTENT_LAYOUT_RECT: OnceLock<ContentLayoutRectFn> = OnceLock::new();

/// Keeps the stand-in from being added to the window class twice.
static OVERRIDE: OnceLock<()> = OnceLock::new();

/// The layout rect the window is heading for, in window coordinates.
fn destination_layout_rect(
    content: NSRect,
    title_bar_height: f64,
    transition: Transition,
) -> NSRect {
    let inset = if transition.enters() {
        0.0
    } else {
        title_bar_height
    };
    NSRect::new(
        NSPoint::new(0.0, 0.0),
        NSSize::new(content.size.width, (content.size.height - inset).max(0.0)),
    )
}

/// What a window looks like at the moment its layout rect is asked for.
#[derive(Clone, Copy, Debug, PartialEq)]
struct WindowState {
    frame: NSRect,
    content: NSRect,
    full_size_content: bool,
    full_screen: bool,
}

/// Whether AppKit's `appkit` layout rect for the window is a leftover from before
/// `transition` was announced, and so must give way to `destination`.
///
/// Every rule here rules out a moment or a window in which AppKit's own value is
/// the right one; the module docs say where the leftover comes from.
fn is_stale_layout_rect(
    transition: Option<Transition>,
    state: &WindowState,
    appkit: NSRect,
    destination: NSRect,
) -> bool {
    let Some(transition) = transition else {
        return false;
    };
    // Until the window leaves the frame it was announced in, AppKit's value
    // describes what is still on screen.
    if state.frame == transition.start() {
        return false;
    }
    // Only a window whose content runs under the title bar lets the page be told
    // about that inset at all.
    if !state.full_size_content {
        return false;
    }
    // The full-screen bit already names the destination. A transition that failed
    // leaves the window on its starting side, so its announcement stops matching.
    if state.full_screen != transition.enters() {
        return false;
    }
    // Once AppKit has caught up there is nothing left to stand in for.
    appkit != destination
}

fn address(window: &NSWindow) -> usize {
    window as *const NSWindow as usize
}

/// The destination layout rect, if AppKit's `appkit` value for this window is a leftover.
fn stale_layout_rect(window: &NSWindow, appkit: NSRect) -> Option<NSRect> {
    let transition =
        TRANSITIONS.with(|transitions| transitions.borrow().get(&address(window)).copied())?;
    let main_thread = MainThreadMarker::new()?;
    let mask = window.styleMask();
    let frame = window.frame();
    let content = window.contentRectForFrameRect(frame);
    let state = WindowState {
        frame,
        content,
        full_size_content: mask.contains(NSWindowStyleMask::FullSizeContentView),
        full_screen: mask.contains(NSWindowStyleMask::FullScreen),
    };
    // The height the title bar takes once the window is an ordinary one again.
    let windowed =
        mask.difference(NSWindowStyleMask::FullScreen | NSWindowStyleMask::FullSizeContentView);
    let title_bar_height = content.size.height
        - NSWindow::contentRectForFrameRect_styleMask(frame, windowed, main_thread)
            .size
            .height;
    let destination = destination_layout_rect(content, title_bar_height, transition);
    is_stale_layout_rect(Some(transition), &state, appkit, destination).then_some(destination)
}

/// Stands in for NSWindow's `contentLayoutRect` on the app's window class.
unsafe extern "C-unwind" fn content_layout_rect(window: &NSWindow, selector: Sel) -> NSRect {
    // Set before the method is added. Should that ever change, a wrong answer is
    // still better here than a panic in one of AppKit's own layout queries.
    debug_assert!(APPKIT_CONTENT_LAYOUT_RECT.get().is_some());
    let Some(appkit) = APPKIT_CONTENT_LAYOUT_RECT.get() else {
        return NSRect::new(NSPoint::new(0.0, 0.0), NSSize::new(0.0, 0.0));
    };
    let reported = unsafe { appkit(window, selector) };
    stale_layout_rect(window, reported).unwrap_or(reported)
}

/// The class the window was created with: the nearest subclass of NSWindow,
/// skipping the dynamic classes Key-Value Observing puts in between.
fn app_window_class(class: &'static AnyClass) -> Option<&'static AnyClass> {
    if class == NSWindow::class() {
        return None;
    }
    match class.superclass() {
        Some(parent) if parent == NSWindow::class() => Some(class),
        Some(parent) => app_window_class(parent),
        None => None,
    }
}

/// Adds the `contentLayoutRect` stand-in to the class the window was created with.
fn add_override(window: &NSWindow) {
    let Some(class) =
        app_window_class(unsafe { &*(window as *const NSWindow as *const AnyObject) }.class())
    else {
        log::warn!(
            "fullscreen transitions: the window has no class of its own; contentLayoutRect is left alone"
        );
        return;
    };
    let selector = sel!(contentLayoutRect);
    let (Some(method), Some(appkit)) = (
        class.instance_method(selector),
        NSWindow::class().instance_method(selector),
    ) else {
        log::warn!(
            "fullscreen transitions: contentLayoutRect was not found on the window class; it is left alone"
        );
        return;
    };
    if !std::ptr::fn_addr_eq(method.implementation(), appkit.implementation()) {
        log::warn!(
            "fullscreen transitions: the window class overrides contentLayoutRect itself; it is left alone"
        );
        return;
    }
    if APPKIT_CONTENT_LAYOUT_RECT
        .set(unsafe { std::mem::transmute::<Imp, ContentLayoutRectFn>(appkit.implementation()) })
        .is_err()
    {
        return;
    }
    let added = unsafe {
        ffi::class_addMethod(
            class as *const AnyClass as *mut AnyClass,
            selector,
            std::mem::transmute::<ContentLayoutRectFn, Imp>(content_layout_rect),
            c"{CGRect={CGPoint=dd}{CGSize=dd}}@:".as_ptr(),
        )
    };
    if !added.as_bool() {
        log::warn!(
            "fullscreen transitions: contentLayoutRect could not be overridden on the window class"
        );
    }
}

/// Calls `action` with the window whenever the notification centre posts `name` for it.
///
/// The registration lives as long as the process.
unsafe fn observe(
    window: &NSWindow,
    name: &'static NSNotificationName,
    action: impl Fn(&NSWindow) + Send + 'static,
) {
    // The window is taken from the notification, not from an address noted down
    // here: after a window is gone its registration still fires for whatever
    // object is created at the same address, and only a window is passed on.
    let block = RcBlock::new(move |notification: NonNull<NSNotification>| {
        let Some(object) = (unsafe { notification.as_ref() }).object() else {
            return;
        };
        let Some(window) = object.downcast_ref::<NSWindow>() else {
            return;
        };
        // The centre posts for the window on the main thread, so it is alive here.
        action(window);
    });
    let token = unsafe {
        NSNotificationCenter::defaultCenter().addObserverForName_object_queue_usingBlock(
            Some(name),
            Some(&*(window as *const NSWindow as *const AnyObject)),
            None,
            &block,
        )
    };
    // The centre keeps the block until the observation is removed, and these never
    // are: five blocks per window cost nothing, and the one a closed window leaves
    // behind is harmless, as above.
    std::mem::forget(token);
}

/// Reports the destination layout rect during native fullscreen transitions, for
/// every window the app has.
pub fn install<R: Runtime>(app: &tauri::AppHandle<R>) {
    for window in app.webview_windows().into_values() {
        if let Ok(window) = window.ns_window() {
            let window = unsafe { &*(window as *const NSWindow) };
            OVERRIDE.get_or_init(|| add_override(window));
            for (name, enters) in [
                (unsafe { NSWindowWillEnterFullScreenNotification }, true),
                (unsafe { NSWindowWillExitFullScreenNotification }, false),
            ] {
                unsafe {
                    observe(window, name, move |window| {
                        let start = window.frame();
                        let transition = if enters {
                            Transition::Entering { start }
                        } else {
                            Transition::Exiting { start }
                        };
                        TRANSITIONS.with(|transitions| {
                            transitions.borrow_mut().insert(address(window), transition)
                        });
                    })
                };
            }
            for name in [
                unsafe { NSWindowDidEnterFullScreenNotification },
                unsafe { NSWindowDidExitFullScreenNotification },
                unsafe { NSWindowWillCloseNotification },
            ] {
                unsafe {
                    observe(window, name, |window| {
                        TRANSITIONS
                            .with(|transitions| transitions.borrow_mut().remove(&address(window)));
                    })
                };
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rect(x: f64, y: f64, width: f64, height: f64) -> NSRect {
        NSRect::new(NSPoint::new(x, y), NSSize::new(width, height))
    }

    /// A window that has just been resized for a transition: the frames of this
    /// machine, with a 28pt title bar.
    fn fullscreen_arrival() -> (Transition, WindowState) {
        let transition = Transition::Entering {
            start: rect(135.0, 91.0, 1200.0, 801.0),
        };
        let state = WindowState {
            frame: rect(0.0, 0.0, 1470.0, 919.0),
            content: rect(0.0, 0.0, 1470.0, 919.0),
            full_size_content: true,
            full_screen: true,
        };
        (transition, state)
    }

    fn windowed_arrival() -> (Transition, WindowState) {
        let transition = Transition::Exiting {
            start: rect(0.0, 0.0, 1470.0, 919.0),
        };
        let state = WindowState {
            frame: rect(135.0, 91.0, 1200.0, 801.0),
            content: rect(135.0, 91.0, 1200.0, 801.0),
            full_size_content: true,
            full_screen: false,
        };
        (transition, state)
    }

    #[test]
    fn entering_reports_the_whole_window() {
        let (transition, state) = fullscreen_arrival();
        assert_eq!(
            destination_layout_rect(state.content, 28.0, transition),
            rect(0.0, 0.0, 1470.0, 919.0)
        );
    }

    #[test]
    fn exiting_keeps_room_for_the_title_bar() {
        let (transition, state) = windowed_arrival();
        assert_eq!(
            destination_layout_rect(state.content, 28.0, transition),
            rect(0.0, 0.0, 1200.0, 773.0)
        );
    }

    #[test]
    fn leftover_is_replaced_in_both_directions() {
        let (transition, state) = fullscreen_arrival();
        let destination = destination_layout_rect(state.content, 28.0, transition);
        assert!(is_stale_layout_rect(
            Some(transition),
            &state,
            rect(0.0, 0.0, 1200.0, 801.0),
            destination
        ));

        let (transition, state) = windowed_arrival();
        let destination = destination_layout_rect(state.content, 28.0, transition);
        assert!(is_stale_layout_rect(
            Some(transition),
            &state,
            rect(0.0, 0.0, 1470.0, 891.0),
            destination
        ));
    }

    #[test]
    fn appkit_is_believed_until_the_window_moves() {
        let (transition, mut state) = fullscreen_arrival();
        state.frame = transition.start();
        assert!(!is_stale_layout_rect(
            Some(transition),
            &state,
            rect(0.0, 0.0, 1200.0, 773.0),
            rect(0.0, 0.0, 1470.0, 919.0)
        ));
    }

    #[test]
    fn appkit_is_believed_once_it_has_caught_up() {
        let (transition, state) = fullscreen_arrival();
        assert!(!is_stale_layout_rect(
            Some(transition),
            &state,
            rect(0.0, 0.0, 1470.0, 919.0),
            rect(0.0, 0.0, 1470.0, 919.0)
        ));
    }

    #[test]
    fn announcement_of_a_failed_transition_cannot_match_the_window() {
        let (transition, mut state) = fullscreen_arrival();
        state.full_screen = false;
        assert!(!is_stale_layout_rect(
            Some(transition),
            &state,
            rect(0.0, 0.0, 1470.0, 891.0),
            rect(0.0, 0.0, 1470.0, 919.0)
        ));

        let (transition, mut state) = windowed_arrival();
        state.full_screen = true;
        state.frame = rect(0.0, 0.0, 1728.0, 1084.0);
        assert!(!is_stale_layout_rect(
            Some(transition),
            &state,
            rect(0.0, 0.0, 1728.0, 1056.0),
            rect(0.0, 0.0, 1728.0, 1084.0)
        ));
    }

    #[test]
    fn windows_without_content_under_the_title_bar_are_left_alone() {
        let (transition, mut state) = fullscreen_arrival();
        state.full_size_content = false;
        assert!(!is_stale_layout_rect(
            Some(transition),
            &state,
            rect(0.0, 0.0, 1200.0, 773.0),
            rect(0.0, 0.0, 1470.0, 919.0)
        ));
    }

    #[test]
    fn windows_without_an_announcement_are_left_alone() {
        let (_, state) = fullscreen_arrival();
        assert!(!is_stale_layout_rect(
            None,
            &state,
            rect(0.0, 0.0, 1200.0, 801.0),
            rect(0.0, 0.0, 1470.0, 919.0)
        ));
    }
}
