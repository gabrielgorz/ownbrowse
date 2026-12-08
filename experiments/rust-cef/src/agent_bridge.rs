//! Native-only client for the bundled agent sidecar (macOS and Linux).
#![cfg(unix)]

use serde::Serialize;
use serde_json::Value;
use std::collections::{HashMap, VecDeque};
use std::io::{self, Read, Write};
use std::os::fd::OwnedFd;
use std::os::unix::{net::UnixStream, process::CommandExt};
use std::path::Path;
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Mutex};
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
                    Ok((mut child, input, output)) => {
                        let reason = exchange(&shared, input, output);
                        shared.lock().unwrap().stop(reason);
                        reap(&mut child);
                    }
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

fn open(
    node: &Path,
    bundle: &Path,
    root: &Path,
    provider: Provider,
) -> io::Result<(Child, UnixStream, UnixStream)> {
    let bundle = bundle.canonicalize()?;
    let script = bundle.join("agents/bridge.cjs").canonicalize()?;
    if !script.starts_with(&bundle) || !script.is_file() {
        return Err(io::ErrorKind::InvalidInput.into());
    }
    let (input, child_input) = UnixStream::pair()?;
    let (output, child_output) = UnixStream::pair()?;
    input.set_nonblocking(true)?;
    output.set_nonblocking(true)?;
    let mut command = Command::new(node);
    // Keep the provider's environment, but never allow Node injection or redirected coverage.
    for (key, _) in
        std::env::vars_os().filter(|(key, _)| key.as_encoded_bytes().starts_with(b"NODE_"))
    {
        command.env_remove(key);
    }
    let child = command
        .arg(script)
        .arg(root)
        .arg(provider.name())
        .current_dir(bundle)
        .stdin(OwnedFd::from(child_input))
        .stdout(OwnedFd::from(child_output))
        .stderr(Stdio::null())
        .process_group(0)
        .spawn()?;
    Ok((child, input, output))
}

fn exchange(shared: &Mutex<State>, mut input: UnixStream, mut output: UnixStream) -> BridgeError {
    let mut line = Vec::new();
    let mut chunk = [0; 8192];
    let mut frame = Vec::new();
    let mut sent = 0;
    let mut frame_id = 0;
    let mut last_sent = 0;
    loop {
        let next = {
            let mut state = shared.lock().unwrap();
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
            if sent == frame.len() {
                state.queue.pop_front()
            } else {
                None
            }
        };
        if let Some((id, payload)) = next {
            frame_id = id;
            frame = format!("{{\"id\":{id},").into_bytes();
            frame.extend_from_slice(&payload[1..]);
            frame.push(b'\n');
            sent = 0;
        }
        let mut progress = false;
        if sent < frame.len() {
            match input.write(&frame[sent..]) {
                Ok(0) => return BridgeError::Exited,
                Ok(n) => {
                    sent += n;
                    if sent == frame.len() {
                        last_sent = frame_id;
                    }
                    progress = true;
                }
                Err(e)
                    if matches!(
                        e.kind(),
                        io::ErrorKind::WouldBlock | io::ErrorKind::Interrupted
                    ) => {}
                Err(e) => return BridgeError::Io(e.kind()),
            }
        }
        match output.read(&mut chunk) {
            Ok(0) => {
                return if line.is_empty() {
                    BridgeError::Exited
                } else {
                    BridgeError::Protocol
                };
            }
            Ok(n) => {
                progress = true;
                for part in chunk[..n].split_inclusive(|b| *b == b'\n') {
                    if line.len() + part.len() > MAX_RESPONSE {
                        return BridgeError::Protocol;
                    }
                    line.extend_from_slice(part);
                    if part.ends_with(b"\n") {
                        if let Err(reason) = receive(shared, last_sent, &line) {
                            return reason;
                        }
                        line.clear();
                    }
                }
            }
            Err(e)
                if matches!(
                    e.kind(),
                    io::ErrorKind::WouldBlock | io::ErrorKind::Interrupted
                ) => {}
            Err(e) => return BridgeError::Io(e.kind()),
        }
        if !progress {
            thread::park_timeout(Duration::from_millis(10));
        }
    }
}

fn receive(shared: &Mutex<State>, last_sent: RequestId, line: &[u8]) -> Result<(), BridgeError> {
    let Value::Object(mut envelope) =
        serde_json::from_slice(line).map_err(|_| BridgeError::Protocol)?
    else {
        return Err(BridgeError::Protocol);
    };
    let id = envelope
        .remove("id")
        .and_then(|v| v.as_u64())
        .filter(|id| (1..=last_sent).contains(id))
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

fn reap(child: &mut Child) {
    // EOF gives bridge.cjs time to cancel the provider before force-stopping its group.
    let deadline = Instant::now() + STOP_GRACE;
    while Instant::now() < deadline {
        match child.try_wait() {
            Ok(Some(_)) => return,
            Ok(None) => thread::sleep(Duration::from_millis(20)),
            Err(_) => break,
        }
    }
    unsafe extern "C" {
        fn kill(pid: i32, sig: i32) -> i32;
    }
    // The child was started as the group leader and has not yet been reaped.
    unsafe { kill(-(child.id() as i32), 9) };
    let _ = child.kill();
    let _ = child.wait();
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
