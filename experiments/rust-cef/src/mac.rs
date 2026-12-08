// CEF requires its application protocol on the NSApplication singleton.
use cef::application_mac::{CefAppProtocol, CrAppControlProtocol, CrAppProtocol};
use objc2::{
    DefinedClass, define_class, extern_methods, msg_send,
    rc::Retained, sel,
    runtime::{AnyClass, AnyObject, Bool},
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

        #[unsafe(method(ownbrowseOpenURL:reply:))]
        unsafe fn receive_url(&self, event: &AnyObject, _reply: &AnyObject) {
            let descriptor: Option<Retained<AnyObject>> = unsafe { msg_send![event, paramDescriptorForKeyword: u32::from_be_bytes(*b"----")] };
            let Some(descriptor) = descriptor else { return };
            let text: Option<Retained<AnyObject>> = unsafe { msg_send![&*descriptor, stringValue] };
            let Some(text) = text else { return };
            let raw: *const std::ffi::c_char = unsafe { msg_send![&*text, UTF8String] };
            let len: usize = unsafe { msg_send![&*text, lengthOfBytesUsingEncoding: 4usize] };
            if !raw.is_null() && len <= crate::policy::MAX_WEB_URL {
                let bytes = unsafe { std::slice::from_raw_parts(raw.cast::<u8>(), len) };
                if let Ok(address) = std::str::from_utf8(bytes) { crate::host::queue_external_url(address); }
            }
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
    let app = OwnbrowseApplication::shared_application();
    if let Some(class) = AnyClass::get(c"NSAppleEventManager") {
        unsafe {
            let manager: Retained<AnyObject> = msg_send![class, sharedAppleEventManager];
            let get_url = u32::from_be_bytes(*b"GURL");
            let _: () = msg_send![&*manager, setEventHandler: &*app, andSelector: sel!(ownbrowseOpenURL:reply:),
                forEventClass: get_url, andEventID: get_url];
        }
    }
}
