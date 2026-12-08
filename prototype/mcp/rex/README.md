# Rex MCP connector

The connector exposes read operations for selected local Rex sessions. It uses
Rex’s installed CLI and connects to an already-running Rex server. Run it under
the desktop account that owns the Rex socket. Workbench and bridged Codex turns
reach it through the configured external MCP tool path.

## Configure the connector

Install the checkout’s dependencies with `npm ci` at the repository root and
use Node 26. On the desktop, use `rex whoami --json` to identify the local
server. Use `rex ls --json --short=false` and
`rex block ls --session SESSION --json` to obtain full identifiers.

Save a JSON configuration outside the checkout. Replace these example paths
and IDs with the server executable, socket and sessions you want to expose.
Each session maps to the pane IDs that qualify as designated work panes.
Use an empty list to disable designated capture for a session. The example
Workbench policy below asks for approval on all general captures.

```json
{
  "executable": "/absolute/path/to/rex",
  "socket_path": "/absolute/path/to/rex/server.sock",
  "port": 43138,
  "sessions": {
    "session:01934567-89ab-7cde-8000-000000000001": ["block:01934567-89ab-7cde-8000-000000000011"],
    "session:01934567-89ab-7cde-8000-000000000002": []
  }
}
```

Store a dedicated random bearer token in your credential manager. Use 32 to
256 characters from `A-Z a-z 0-9 . _ ~ + / -`, optionally followed by up to two
`=` signs. Supply it in `REX_MCP_BEARER` when starting the connector.
This example uses the 1Password CLI. Substitute your own credential resolver
if you use another manager.

```sh
REX_MCP_BEARER="$(op read 'op://example-vault/rex-mcp/token')" \
  node prototype/mcp/rex/server.ts /path/to/rex-mcp.json
```

The connector binds to `127.0.0.1` on the configured port, which defaults to
`43138`. It requires the bearer for `/mcp` requests. It queries the configured
Unix socket with autostart disabled. Stop the connector with Ctrl-C.

## Configure Workbench

Add a named secret and a server entry to the Workbench configuration. The
secret pointer must resolve to the connector’s bearer token. Merge the named
secret into an existing `[secrets.named]` table if present.

```toml
[secrets.named]
rex_mcp = "op://example-vault/rex-mcp/token"

[[mcp.servers]]
id = "rex"
transport = "streamable_http"
url = "http://127.0.0.1:43138/mcp"
minimum_clearance = "loopback"
auth = { type = "bearer", secret = "rex_mcp" }
tools = [
  { name = "list_sessions", effect = "read", approval = "allow" },
  { name = "inspect_session", effect = "read", approval = "allow" },
  { name = "capture_work_pane", effect = "read", approval = "allow" },
  { name = "capture_pane", effect = "read", approval = "ask" },
]
```

See [configured external MCP tools](../../../docs/configuration-and-security.md#configured-external-mcp-tools)
for the resolver and Workbench startup procedure. With the Codex bridge
enabled, the same Workbench tool policy applies to Codex turns.

| Tool | Result |
| --- | --- |
| `list_sessions` | IDs and labels for exposed sessions. |
| `inspect_session` | Metadata for windows, panes, and focus in the specified exposed session. |
| `capture_work_pane` | Recent plain text from a designated pane, using its full session and pane IDs. |
| `capture_pane` | Recent plain text from a pane in an exposed session. Workbench asks before calling it with the example configuration. |

Both capture tools take `session_id` and `pane_id`, and optionally `lines`.
The line limit defaults to 100 and accepts 1 to 100. The connector takes the
last 16 KiB of Rex output before applying the line limit, so it may return fewer
lines and the first may be partial. Under the example policy, designated panes
can enter model context without a prompt. Workbench asks before calling
`capture_pane` under that policy. Clients that call the connector directly
with its bearer token use the connector's configured session scope.

Each Rex subprocess has a five-second deadline. The connector limits Rex
metadata responses to 128 KiB before filtering them to the configured sessions.
