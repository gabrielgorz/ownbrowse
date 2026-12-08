# Declarative plugin execution contract

## Review and approval

Run `node experiments/rust-cef/plugins/export.cjs /canonical/private/staging`
with the packaged, trusted review code. Pass a caller-controlled snapshot in a
private staging location, not a live source directory. The exporter does not
run plugin JavaScript. The JSON shape is:

```json
{
  "review": {
    "hash": "<64 lowercase hex digits>",
    "manifest": {"api":0,"id":"demo","name":"Demo","version":"1.0.0","permissions":[]},
    "warnings": [],
    "files": [{"rel":"plugin.json","sha256":"<64 lowercase hex digits>"}],
    "bytes": 75,
    "level": "none"
  },
  "files": [{"rel":"plugin.json","hex":"<complete UTF-8 manifest bytes in lowercase hex>"}]
}
```

This is a schematic example. Run the exporter against a staged copy of
`examples/plugins/clock-panel` for a complete example. Keep the pending
bundle on the trusted side, show its review, and associate the user's decision
with that exact hash. On reopening a saved bundle, verify the sealed approval
separately. Never take the approval hash from the bundle being loaded or from
the shell request. Pass the trusted hash to
`ApprovedPlugin::from_bundle(&bytes, approved_hash)`. It recomputes the hash
from every path and file, derives capabilities from the approved manifest
bytes, and owns the resulting bytes without accessing the source folder. Use
`id()`, `name()`, `commands()` and `panels()` to build the shell list. Commands
and panels provide public `id` and `title` fields. Feed IDs back through the
trusted registry, not URLs, paths, scripts or permissions provided by the shell.
The App, not these modules, owns sealed storage, approval revocation, and UI.

## CEF

- `plugin_cef::panel(&plugin, panel_id)` returns `PluginView { context, client, url }`.
  Use all three in a separate CEF view. The URL uses an unguessable host of the
  already registered `ownbrowse` scheme. There is no DNS or fallback to a web
  origin. The factory is installed in that ephemeral context before view creation.
  Only the declared panel HTML is served. It supports inline JS/CSS, but not
  external assets, subframes or a bridge.
- `plugin_cef::command(Arc<ApprovedPlugin>, command_id, dispatch)` creates the
  equivalent context for an invisible, one-invocation view. For
  `plugin_cef::command_frame(frame)`, register the renderer message router in
  `on_context_created` before script execution and route browser replies through
  it. Do not install the shell bridge there. No router hooks for panel frames.
  The browser-side client validates the renderer, browser, main-frame identity
  and exact URL. The dispatch callback takes the reviewed plugin name and
  `PluginOperation`. Prefix notices with that name. Apply the normal host tab
  policy to the typed operations and do not expose other tab or profile data.
  Close the invocation at a bounded timeout and when revoked. Discard any live
  views/snapshots on revocation and track view closure on app shutdown.
- `theme_css()` returns only the approved CSS bytes. If installed, apply on the
  offline shell with its existing restrictions and before user CSS. Never put
  a plugin URL in the shell or reuse a plugin context for shell or site views.

The route test exercises deny-by-default resolution, not actual Chromium
egress. Keep execution disabled in the product until the CEF build verifies
that custom-scheme CSP and Connection-Allowlist apply, including WebRTC (which
fetch CSP alone does not cover). Verify that attempted fetch, WebSocket, WebRTC,
navigation, popup, subframes and bridge access fail in a synthetic browser
profile, and that allowed local command scripts and panel inline scripts run.
