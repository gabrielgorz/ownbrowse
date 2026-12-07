// CEF requires its application protocol on the NSApplication singleton.
use cef::application_mac::{CefAppProtocol, CrAppControlProtocol, CrAppProtocol};
use objc2::{
    DefinedClass, define_class, extern_methods, msg_send,
    rc::Retained,
    runtime::{AnyObject, Bool},
};
use objc2_app_kit::{NSApplication, NSEvent};
use std::cell::Cell;

define_class! {
    #[unsafe(super(NSApplication))]
    #[ivars = Cell<Bool>]
    struct OwnbrowseApplication;

    impl OwnbrowseApplication {
        #[unsafe(method(sendEvent:))]
        unsafe fn send_event(&self, event: &NSEvent) {
            let prior = self.ivars().replace(Bool::YES);
            let _: () = msg_send![super(self), sendEvent: event];
            self.ivars().set(prior);
        }

        #[unsafe(method(terminate:))]
        unsafe fn terminate(&self, _sender: &AnyObject) {
            crate::host::close_window();
        }
    }

    unsafe impl CrAppControlProtocol for OwnbrowseApplication {
        #[unsafe(method(setHandlingSendEvent:))]
        unsafe fn set_handling(&self, handling: Bool) {
            self.ivars().set(handling);
        }
    }

    unsafe impl CrAppProtocol for OwnbrowseApplication {
        #[unsafe(method(isHandlingSendEvent))]
        unsafe fn is_handling(&self) -> Bool {
            self.ivars().get()
        }
    }

    unsafe impl CefAppProtocol for OwnbrowseApplication {}
}

impl OwnbrowseApplication {
    extern_methods! {
        #[unsafe(method(sharedApplication))]
        fn shared_application() -> Retained<Self>;
    }
}

pub fn setup() {
    let _ = OwnbrowseApplication::shared_application();
}
