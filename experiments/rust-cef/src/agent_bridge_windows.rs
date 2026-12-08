//! Native-only Windows client for the bundled agent sidecar.
#![cfg(windows)]

use serde::Serialize;
use serde_json::Value;
use std::collections::{HashMap, VecDeque};
use std::ffi::c_void;
use std::io::{self, Read, Write};
use std::os::windows::{
    fs::MetadataExt,
    io::{AsRawHandle, FromRawHandle, OwnedHandle, RawHandle},
    process::CommandExt,
};
use std::path::Path;
use std::process::{Child, ChildStdout, Command, Stdio};
use std::sync::{Arc, Mutex, mpsc};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

const MAX_OUTSTANDING: usize = 8;
const MAX_REQUEST: usize = 64 * 1024;
const MAX_RESPONSE: usize = 1024 * 1024;
const MAX_ID: u64 = (1 << 53) - 1;
const CONTROL_TIMEOUT: Duration = Duration::from_secs(15);
const ASK_TIMEOUT: Duration = Duration::from_secs(315);
const STOP_GRACE: Duration = Duration::from_secs(4);

pub type RequestId = u64;
pub type Response = Result<Value, BridgeError>;

#[derive(Clone, Copy)]
pub enum Provider {
    Auto,
    Claude,
    Codex,
    Gemini,
    Copilot,
}

impl Provider {
    fn name(self) -> &'static str {
        match self {
            Self::Auto => "auto",
            Self::Claude => "claude",
            Self::Codex => "codex",
            Self::Gemini => "gemini",
            Self::Copilot => "copilot",
        }
    }
}

#[derive(serde::Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct FollowUp {
    pub question: String,
    pub answer: String,
}

#[derive(Serialize)]
#[serde(tag = "op", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum Request {
    State,
    Prepare,
    Approve {
        token: String,
    },
    Ask {
        text: String,
        follow_ups: Vec<FollowUp>,
        clone_first: bool,
    },
    Cancel,
    Undo {
        change: String,
    },
}

impl Request {
    fn valid(&self) -> bool {
        match self {
            Self::Ask { text, follow_ups, .. } => {
                text.len() <= MAX_REQUEST
                    && follow_ups.len() <= 5
                    && follow_ups
                        .iter()
                        .all(|f| f.question.len() <= 2000 && f.answer.len() <= 4000)
            }
            Self::Approve { token } => token.len() == 36,
            Self::Undo { change } => {
                (10..=16).contains(&change.len()) && change.bytes().all(|b| b.is_ascii_digit())
            }
            _ => true,
        }
    }
}

#[derive(Debug, PartialEq, Eq)]
pub enum SubmitError {
    Invalid,
    Full,
    Closed,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum BridgeError {
    Remote(String),
    Io(io::ErrorKind),
    Exited,
    Protocol,
    Timeout,
    Shutdown,
}

enum Slot {
    Pending(Instant),
    Ready(Response),
}

#[derive(Default)]
struct State {
    next_id: RequestId,
    closed: bool,
    queue: VecDeque<(RequestId, Vec<u8>)>,
    slots: HashMap<RequestId, Slot>,
}

impl State {
    fn stop(&mut self, reason: BridgeError) {
        self.closed = true;
        self.queue.clear();
        for slot in self.slots.values_mut() {
            if matches!(slot, Slot::Pending(_)) {
                *slot = Slot::Ready(Err(reason.clone()));
            }
        }
    }
}

pub struct AgentBridge {
    state: Arc<Mutex<State>>,
    worker: JoinHandle<()>,
    ask_timeout: Duration,
}

impl AgentBridge {
    /// All three paths come from trusted native configuration, never a renderer.
    /// Bundle contains agents/bridge.cjs. The CEF-only root must have an existing
    /// parent and must not be shared with another bridge or the Electron app.
    /// Filesystem checks and child startup happen on the worker.
    pub fn spawn(
        node: &Path,
        bundle: &Path,
        cef_root: &Path,
        provider: Provider,
    ) -> io::Result<Self> {
        Self::launch(node, bundle, cef_root, provider, ASK_TIMEOUT)
    }

    fn launch(
        node: &Path,
        bundle: &Path,
        cef_root: &Path,
        provider: Provider,
        ask_timeout: Duration,
    ) -> io::Result<Self> {
        if !node.is_absolute()
            || !bundle.is_absolute()
            || !cef_root.is_absolute()
            || cef_root.file_name().is_none()
            || cef_root
                .components()
                .any(|part| part == std::path::Component::ParentDir)
        {
            return Err(io::ErrorKind::InvalidInput.into());
        }
        let (node, bundle, cef_root) = (node.to_owned(), bundle.to_owned(), cef_root.to_owned());
        let state = Arc::new(Mutex::new(State::default()));
        let shared = Arc::clone(&state);
        let worker = thread::Builder::new()
            .name("cef-agent-bridge".into())
            .spawn(move || {
                if shared.lock().unwrap().closed {
                    return;
                }
                match open(&node, &bundle, &cef_root, provider) {
                    Ok((mut child, job)) => exchange(&shared, &mut child, job),
                    Err(error) => shared.lock().unwrap().stop(BridgeError::Io(error.kind())),
                }
            })?;
        Ok(Self {
            state,
            worker,
            ask_timeout,
        })
    }

    /// The limit includes completed responses until the caller takes them.
    pub fn submit(&self, request: Request) -> Result<RequestId, SubmitError> {
        if !request.valid() {
            return Err(SubmitError::Invalid);
        }
        let timeout = if matches!(request, Request::Ask { .. }) {
            self.ask_timeout
        } else {
            CONTROL_TIMEOUT.min(self.ask_timeout)
        };
        let capacity = MAX_OUTSTANDING + usize::from(matches!(request, Request::Cancel));
        let payload = serde_json::to_vec(&request).map_err(|_| SubmitError::Invalid)?;
        if payload.len() + 32 > MAX_REQUEST {
            return Err(SubmitError::Invalid);
        }
        let mut state = self.state.lock().unwrap();
        if state.closed || state.next_id >= MAX_ID {
            return Err(SubmitError::Closed);
        }
        if state.slots.len() >= capacity {
            return Err(SubmitError::Full);
        }
        state.next_id += 1;
        let id = state.next_id;
        state
            .slots
            .insert(id, Slot::Pending(Instant::now() + timeout));
        state.queue.push_back((id, payload));
        drop(state);
        self.worker.thread().unpark();
        Ok(id)
    }

    pub(crate) fn pending(&self) -> bool {
        self.state.lock().unwrap().slots.values().any(|slot| matches!(slot, Slot::Pending(_)))
    }

    /// Poll once. A completed response is consumed; unknown and pending IDs return None.
    pub fn take(&self, id: RequestId) -> Option<Response> {
        let mut state = self.state.lock().unwrap();
        if !matches!(state.slots.get(&id), Some(Slot::Ready(_))) {
            return None;
        }
        match state.slots.remove(&id)? {
            Slot::Ready(reply) => Some(reply),
            Slot::Pending(_) => unreachable!(),
        }
    }

    /// Ask the sidecar to cancel its running agent. True means it accepted cancellation.
    pub fn cancel(&self) -> Result<RequestId, SubmitError> {
        self.submit(Request::Cancel)
    }

    /// Close immediately to new work and reap in the background. Pending replies fail.
    pub fn shutdown(&self) {
        self.state.lock().unwrap().stop(BridgeError::Shutdown);
        self.worker.thread().unpark();
    }
}

impl Drop for AgentBridge {
    fn drop(&mut self) {
        self.shutdown();
    }
}

// The fixed bootstrap cannot load the sidecar until Node is in the kill-on-close job.
const BOOTSTRAP: &str = "const input=process.stdin;function start(){const b=input.read(1);if(!b)return;input.off('readable',start);if(b[0]!==1)process.exit(1);require(process.argv[1]);}input.on('readable',start);";

// Node's CommonJS resolver cannot traverse the Rust verbatim drive prefix.
fn ordinary_drive_path(path: &Path) -> io::Result<std::ffi::OsString> {
    use std::os::windows::ffi::{OsStrExt, OsStringExt};
    let wide: Vec<_> = path.as_os_str().encode_wide().collect();
    let prefix: Vec<_> = r"\\?\".encode_utf16().collect();
    if wide.starts_with(&prefix) && wide.get(5) == Some(&(b':' as u16)) {
        Ok(std::ffi::OsString::from_wide(&wide[4..]))
    } else {
        Err(io::ErrorKind::InvalidInput.into())
    }
}

fn open(node: &Path, bundle: &Path, root: &Path, provider: Provider) -> io::Result<(Child, Job)> {
    let node = node.canonicalize()?;
    if !node.is_file()
        || !node
            .extension()
            .is_some_and(|ext| ext.eq_ignore_ascii_case("exe"))
    {
        return Err(io::ErrorKind::InvalidInput.into());
    }
    let bundle = bundle.canonicalize()?;
    let script = bundle.join("agents/bridge.cjs").canonicalize()?;
    if !script.starts_with(&bundle) || !script.is_file() {
        return Err(io::ErrorKind::InvalidInput.into());
    }
    let root = root
        .parent()
        .unwrap()
        .canonicalize()?
        .join(root.file_name().unwrap());
    // Windows junctions can redirect the private state even when a path looks local.
    for path in [
        &root,
        &root.join("cef-config"),
        &root.join("cef-data"),
        &root.join("cef-data/cef-agent-key"),
    ] {
        match path.symlink_metadata() {
            Ok(meta) if meta.file_attributes() & 0x400 != 0 => {
                return Err(io::ErrorKind::InvalidInput.into());
            }
            Ok(_) => {}
            Err(error) if error.kind() == io::ErrorKind::NotFound => {}
            Err(error) => return Err(error),
        }
    }
    let job = Job::new()?;
    let mut command = Command::new(node);
    for (key, _) in std::env::vars_os() {
        if key
            .to_string_lossy()
            .to_ascii_uppercase()
            .starts_with("NODE_")
        {
            command.env_remove(key);
        }
    }
    let mut child = command
        .args(["-e", BOOTSTRAP, "--"])
        .arg(ordinary_drive_path(&script)?)
        .arg(ordinary_drive_path(&root)?)
        .arg(provider.name())
        .current_dir(bundle)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(if cfg!(test) {
            Stdio::inherit()
        } else {
            Stdio::null()
        })
        .creation_flags(0x0800_0000) // CREATE_NO_WINDOW
        .spawn()?;
    if let Err(error) = job
        .assign(&child)
        .and_then(|()| child.stdin.as_mut().unwrap().write_all(&[1]))
    {
        let _ = child.kill();
        let _ = child.wait();
        return Err(error);
    }
    Ok((child, job))
}

fn exchange(shared: &Mutex<State>, child: &mut Child, job: Job) {
    let mut input = child.stdin.take().unwrap();
    let mut output = child.stdout.take().unwrap();
    let (frames, frame_rx) = mpsc::sync_channel::<(RequestId, Vec<u8>)>(1);
    let (acks, ack_rx) = mpsc::sync_channel(1);
    let writer = thread::Builder::new()
        .name("cef-agent-stdin".into())
        .spawn(move || {
            for (id, frame) in frame_rx {
                let result = input
                    .write_all(&frame)
                    .map(|()| id)
                    .map_err(|error| error.kind());
                if acks.send(result).is_err() || result.is_err() {
                    break;
                }
            }
        });
    let reason = match &writer {
        Ok(_) => pump(shared, &frames, &ack_rx, &mut output),
        Err(error) => BridgeError::Io(error.kind()),
    };
    shared.lock().unwrap().stop(reason);
    drop(frames);
    drop(ack_rx);
    drop(output);
    // Closing stdin lets the sidecar cancel normally. A blocked writer only
    // unblocks after the job is killed, so join it after the grace period.
    let deadline = Instant::now() + STOP_GRACE;
    while Instant::now() < deadline {
        if !matches!(child.try_wait(), Ok(None)) {
            break;
        }
        thread::sleep(Duration::from_millis(20));
    }
    drop(job);
    let _ = child.wait();
    if let Ok(writer) = writer {
        let _ = writer.join();
    }
}

fn pump(
    shared: &Mutex<State>,
    frames: &mpsc::SyncSender<(RequestId, Vec<u8>)>,
    acks: &mpsc::Receiver<Result<RequestId, io::ErrorKind>>,
    output: &mut ChildStdout,
) -> BridgeError {
    let mut line = Vec::new();
    let mut chunk = [0; 8192];
    let mut writing = None;
    let mut deferred = None;
    let mut remaining = 0..0;
    let mut last_sent = 0;
    loop {
        {
            let state = shared.lock().unwrap();
            if state.closed {
                return BridgeError::Shutdown;
            }
            let now = Instant::now();
            if state
                .slots
                .values()
                .any(|slot| matches!(slot, Slot::Pending(deadline) if now >= *deadline))
            {
                return BridgeError::Timeout;
            }
        }
        if writing.is_some() {
            match acks.try_recv() {
                Ok(Ok(id)) => {
                    last_sent = id;
                    writing = None;
                    if let Some(reply) = deferred.take()
                        && let Err(reason) = receive(shared, last_sent, reply)
                    {
                        return reason;
                    }
                }
                Ok(Err(error)) => return BridgeError::Io(error),
                Err(mpsc::TryRecvError::Disconnected) => return BridgeError::Exited,
                Err(mpsc::TryRecvError::Empty) => {}
            }
        }

        let mut progress = false;
        if deferred.is_none() {
            if remaining.is_empty() {
                match available(output) {
                    Ok(0) => {}
                    Ok(n) => match output.read(&mut chunk[..n.min(8192)]) {
                        Ok(0) => return BridgeError::Exited,
                        Ok(n) => remaining = 0..n,
                        Err(error) => return BridgeError::Io(error.kind()),
                    },
                    Err(e) if matches!(e.raw_os_error(), Some(109 | 232)) => {
                        return if line.is_empty() {
                            BridgeError::Exited
                        } else {
                            BridgeError::Protocol
                        };
                    }
                    Err(error) => return BridgeError::Io(error.kind()),
                }
            }
            while !remaining.is_empty() {
                let tail = &chunk[remaining.clone()];
                let part = tail.split_inclusive(|b| *b == b'\n').next().unwrap();
                remaining.start += part.len();
                progress = true;
                if line.len() + part.len() > MAX_RESPONSE {
                    return BridgeError::Protocol;
                }
                line.extend_from_slice(part);
                if part.ends_with(b"\n") {
                    let reply = match decode(&line) {
                        Ok(reply) => reply,
                        Err(error) => return error,
                    };
                    line.clear();
                    // A reply may beat the writer's acknowledgment across threads.
                    if writing == Some(reply.0) {
                        deferred = Some(reply);
                        break;
                    }
                    if let Err(reason) = receive(shared, last_sent, reply) {
                        return reason;
                    }
                }
            }
        }
        if writing.is_none() {
            let mut state = shared.lock().unwrap();
            if state.closed {
                return BridgeError::Shutdown;
            }
            if let Some((id, payload)) = state.queue.pop_front() {
                let mut frame = format!("{{\"id\":{id},").into_bytes();
                frame.extend_from_slice(&payload[1..]);
                frame.push(b'\n');
                if frames.try_send((id, frame)).is_err() {
                    return BridgeError::Exited;
                }
                writing = Some(id);
                progress = true;
            }
        }
        if !progress {
            thread::park_timeout(Duration::from_millis(10));
        }
    }
}

fn available(pipe: &ChildStdout) -> io::Result<usize> {
    let mut count = 0;
    win_ok(unsafe {
        PeekNamedPipe(
            pipe.as_raw_handle(),
            std::ptr::null_mut(),
            0,
            std::ptr::null_mut(),
            &mut count,
            std::ptr::null_mut(),
        )
    })?;
    Ok(count as usize)
}

struct Job(OwnedHandle);

impl Job {
    fn new() -> io::Result<Self> {
        let raw = unsafe { CreateJobObjectW(std::ptr::null(), std::ptr::null()) };
        if raw.is_null() {
            return Err(io::Error::last_os_error());
        }
        let job = Self(unsafe { OwnedHandle::from_raw_handle(raw) });
        let limits = ExtendedLimit {
            basic: BasicLimit {
                flags: 0x2000,
                ..BasicLimit::default()
            }, // KILL_ON_JOB_CLOSE
            ..ExtendedLimit::default()
        };
        win_ok(unsafe {
            SetInformationJobObject(
                job.0.as_raw_handle(),
                9,
                (&raw const limits).cast(),
                std::mem::size_of_val(&limits) as u32,
            )
        })?;
        Ok(job)
    }

    fn assign(&self, child: &Child) -> io::Result<()> {
        win_ok(unsafe { AssignProcessToJobObject(self.0.as_raw_handle(), child.as_raw_handle()) })
    }
}

fn win_ok(result: i32) -> io::Result<()> {
    if result == 0 {
        Err(io::Error::last_os_error())
    } else {
        Ok(())
    }
}

#[repr(C)]
#[derive(Default)]
struct BasicLimit {
    process_time: i64,
    job_time: i64,
    flags: u32,
    min_working_set: usize,
    max_working_set: usize,
    active_processes: u32,
    affinity: usize,
    priority: u32,
    scheduling: u32,
}

#[repr(C)]
#[derive(Default)]
struct ExtendedLimit {
    basic: BasicLimit,
    io_counters: [u64; 6],
    process_memory: usize,
    job_memory: usize,
    peak_process_memory: usize,
    peak_job_memory: usize,
}

#[link(name = "kernel32")]
unsafe extern "system" {
    fn CreateJobObjectW(attributes: *const c_void, name: *const u16) -> RawHandle;
    fn SetInformationJobObject(job: RawHandle, class: i32, info: *const c_void, bytes: u32) -> i32;
    fn AssignProcessToJobObject(job: RawHandle, process: RawHandle) -> i32;
    fn PeekNamedPipe(
        pipe: RawHandle,
        buffer: *mut c_void,
        size: u32,
        read: *mut u32,
        available: *mut u32,
        left: *mut u32,
    ) -> i32;
}

fn decode(line: &[u8]) -> Result<(RequestId, Response), BridgeError> {
    let Value::Object(mut envelope) =
        serde_json::from_slice(line).map_err(|_| BridgeError::Protocol)?
    else {
        return Err(BridgeError::Protocol);
    };
    let id = envelope
        .remove("id")
        .and_then(|v| v.as_u64())
        .ok_or(BridgeError::Protocol)?;
    let reply = match envelope.remove("ok") {
        Some(Value::Bool(true)) => Ok(envelope.remove("result").ok_or(BridgeError::Protocol)?),
        Some(Value::Bool(false)) => match envelope.remove("error") {
            Some(Value::String(error)) => Err(BridgeError::Remote(error)),
            _ => return Err(BridgeError::Protocol),
        },
        _ => return Err(BridgeError::Protocol),
    };
    if !envelope.is_empty() {
        return Err(BridgeError::Protocol);
    }
    Ok((id, reply))
}

fn receive(
    shared: &Mutex<State>,
    last_sent: RequestId,
    (id, reply): (RequestId, Response),
) -> Result<(), BridgeError> {
    if !(1..=last_sent).contains(&id) {
        return Err(BridgeError::Protocol);
    }
    let mut state = shared.lock().unwrap();
    if state.closed {
        return Err(BridgeError::Shutdown);
    }
    let Some(slot @ Slot::Pending(_)) = state.slots.get_mut(&id) else {
        return Err(BridgeError::Protocol);
    };
    *slot = Slot::Ready(reply);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fake(source: &str, timeout: Duration) -> (tempfile::TempDir, AgentBridge) {
        let dir = tempfile::tempdir().unwrap();
        let bundle = dir.path().join("bundle");
        std::fs::create_dir_all(bundle.join("agents")).unwrap();
        std::fs::write(bundle.join("agents/bridge.cjs"), source).unwrap();
        let node = std::env::var_os("OWNBROWSE_TEST_NODE")
            .expect("set absolute fake test Node executable");
        let bridge = AgentBridge::launch(
            Path::new(&node),
            &bundle,
            &dir.path().join("cef-only"),
            Provider::Codex,
            timeout,
        )
        .unwrap();
        (dir, bridge)
    }

    fn take(bridge: &AgentBridge, id: RequestId) -> Response {
        let end = Instant::now() + Duration::from_secs(5);
        loop {
            if let Some(reply) = bridge.take(id) {
                return reply;
            }
            assert!(Instant::now() < end, "missing response for {id}");
            thread::sleep(Duration::from_millis(5));
        }
    }

    #[test]
    fn correlates_out_of_order_responses_and_cancel() {
        let (_dir, bridge) = fake(
            r#"
            const [root, provider] = process.argv.slice(2);
            let ask;
            require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
                const request = JSON.parse(line);
                const send = (id, result) => console.log(JSON.stringify({id, ok:true, result}));
                if (request.op === 'ask') ask = request;
                if (request.op === 'state') send(request.id, [provider, require('node:path').basename(root)]);
                if (request.op === 'cancel') {
                    send(request.id, true);
                    send(ask.id, ask.followUps);
                }
            });
        "#,
            Duration::from_secs(3),
        );
        let ask = bridge
            .submit(Request::Ask {
                text: "fixture\ntext".into(),
                clone_first: false,
                follow_ups: vec![FollowUp {
                    question: "q".into(),
                    answer: "a".into(),
                }],
            })
            .unwrap();
        let state = bridge.submit(Request::State).unwrap();
        assert_eq!(
            take(&bridge, state),
            Ok(serde_json::json!(["codex", "cef-only"]))
        );
        assert_eq!(bridge.take(ask), None);
        assert_eq!(
            take(&bridge, bridge.cancel().unwrap()),
            Ok(serde_json::json!(true))
        );
        assert_eq!(
            take(&bridge, ask),
            Ok(serde_json::json!([{"question":"q","answer":"a"}]))
        );
        assert_eq!(bridge.take(ask), None);
    }

    #[test]
    fn bounds_outstanding_requests_and_expires_a_stalled_process() {
        let (_dir, bridge) = fake("setInterval(() => {}, 1000);", Duration::from_millis(400));
        assert_eq!(
            bridge.submit(Request::Undo {
                change: "x".repeat(MAX_REQUEST)
            }),
            Err(SubmitError::Invalid)
        );
        let ids: Vec<_> = (0..MAX_OUTSTANDING)
            .map(|_| bridge.submit(Request::State).unwrap())
            .collect();
        assert_eq!(bridge.submit(Request::State), Err(SubmitError::Full));
        let cancel = bridge.cancel().unwrap();
        assert_eq!(bridge.cancel(), Err(SubmitError::Full));
        for id in ids.into_iter().chain([cancel]) {
            assert_eq!(take(&bridge, id), Err(BridgeError::Timeout));
        }
        assert_eq!(bridge.submit(Request::State), Err(SubmitError::Closed));
        let end = Instant::now() + STOP_GRACE + Duration::from_secs(2);
        while !bridge.worker.is_finished() {
            assert!(Instant::now() < end, "stalled sidecar was not reaped");
            thread::sleep(Duration::from_millis(20));
        }
    }

    #[test]
    fn rejects_oversized_output_and_resolves_pending_on_shutdown() {
        let (_dir, bridge) = fake(
            r#"
            process.stdin.once('data', () => process.stdout.write('x'.repeat(2 * 1024 * 1024)));
        "#,
            Duration::from_secs(3),
        );
        assert_eq!(
            take(&bridge, bridge.submit(Request::State).unwrap()),
            Err(BridgeError::Protocol)
        );

        let (_dir, bridge) = fake("setInterval(() => {}, 1000);", Duration::from_secs(3));
        let state = bridge.submit(Request::State).unwrap();
        bridge.shutdown();
        assert_eq!(take(&bridge, state), Err(BridgeError::Shutdown));
        assert_eq!(bridge.submit(Request::State), Err(SubmitError::Closed));
    }

    #[test]
    fn closes_the_job_even_when_the_sidecar_exits_first() {
        unsafe extern "system" {
            fn OpenProcess(access: u32, inherit: i32, pid: u32) -> RawHandle;
            fn WaitForSingleObject(handle: RawHandle, milliseconds: u32) -> u32;
        }
        let (_dir, bridge) = fake(
            r#"
            const descendant = require('node:child_process').spawn(process.execPath,
                ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore', windowsHide: true });
            descendant.unref();
            require('node:readline').createInterface({ input: process.stdin })
                .on('line', line => console.log(JSON.stringify({
                    id: JSON.parse(line).id, ok: true, result: descendant.pid
                })))
                .on('close', () => process.exit(0));
            "#,
            Duration::from_secs(3),
        );
        let response = take(&bridge, bridge.submit(Request::State).unwrap()).unwrap();
        let pid = response.as_u64().unwrap() as u32;
        let raw = unsafe { OpenProcess(0x0010_0000, 0, pid) }; // SYNCHRONIZE
        assert!(!raw.is_null(), "fixture descendant did not start");
        let descendant = unsafe { OwnedHandle::from_raw_handle(raw) };
        assert_eq!(
            unsafe { WaitForSingleObject(descendant.as_raw_handle(), 0) },
            258
        );
        bridge.shutdown();
        assert_eq!(
            unsafe { WaitForSingleObject(descendant.as_raw_handle(), 6000) },
            0
        );
    }

    #[test]
    fn preserves_remote_errors_but_rejects_unsolicited_ids() {
        let (_dir, bridge) = fake(
            r#"
            require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
                const { id, op } = JSON.parse(line);
                console.log(JSON.stringify({id: op === 'prepare' ? id : id + 1, ok:false, error:"denied"}));
            });
        "#,
            Duration::from_secs(3),
        );
        let id = bridge.submit(Request::Prepare).unwrap();
        assert_eq!(take(&bridge, id), Err(BridgeError::Remote("denied".into())));
        let id = bridge.submit(Request::State).unwrap();
        assert_eq!(take(&bridge, id), Err(BridgeError::Protocol));
    }
}
