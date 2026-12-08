# CEF agent sidecar experiment

Run one persistent plain Node process per dedicated CEF agent root:
`node experiments/rust-cef/agents/bridge.cjs /absolute/cef-agent-root [provider]`.
The parent directory must exist. The root and its `cef-config` and `cef-data`
children must be private, real directories. Use a root reserved for this
sidecar, never an Electron directory or any renderer-controlled location.
The sidecar does not use Electron or consult `OWNBROWSE_HOME` / `OWNBROWSE_DATA`
to resolve its paths. The provider defaults to `auto` (existing discovery rules).
The CEF host starts the packaged bridge for approved shell actions.

Send UTF-8 JSON objects terminated by LF (up to 64 Ki UTF-16 code units per
line). Each request has a positive safe integer `id` and an `op`. Use unique
IDs for concurrent calls. Results are `{id,ok:true,result}`, errors are
`{id,ok:false,error}`, and errors before ID validation use `id:null`.
Responses can arrive out of order so cancellation can run while an ask is pending.

| Operation | Extra fields | Result |
| --- | --- | --- |
| `state` | none | Existing agent state |
| `prepare` | none | Command review including `folder` and opaque `token` |
| `approve` | `token` from displayed review | `true` |
| `ask` | `text`, optional `followUps` (up to five question/answer objects), optional boolean `cloneFirst` | Existing ask result, including `needsApproval`, diff or undo ID |
| `cancel` | none | Whether a running request was cancelled |
| `undo` | `change` (string ID from `ask`) | Restore counts |

The native caller must present the review and require a human decision before
sending its token. Repeated prepare returns the same pending review until it
is consumed. Approval rechecks discovery in the existing core. Tokens are
one-shot and process-local, but the sealed approval, key and undo history
survive restart under `cef-data`. Do not run two sidecars for the same root.
A result containing `question` or `needsClone` waits for the person. After explicit
clone confirmation the host retries the request with `cloneFirst`. The bridge
copies the bundled factory files into `cef-config/interface` inside the agent
snapshot, so Undo also restores the previous interface.

The CLI remains an external program with the caller's OS identity. Directory
separation and the existing CLI flags are not an OS sandbox or a network
policy. Approvals bind the discovered executable path and the existing
command policy, not the executable's contents. Undo has the existing core's
filesystem assumptions, including a trusted customization tree. Do not expose
stdio (including approval and undo) to pages, plugins or the network.

Run the synthetic test with
`node --test experiments/rust-cef/agents/bridge.test.cjs`. The explicit
`--test` switch takes an absolute `OWNBROWSE_FAKE_AGENT` script and uses separate
`cef-test-config` and `cef-test-data` directories. No login or network is needed.
