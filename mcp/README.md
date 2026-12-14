# Claude connector for Rumbo

This folder is an MCP server that lets Claude read and update your tracker. Once it's connected, you can say things like these in any Claude chat or Claude Code session:

| You say | Claude does |
| --- | --- |
| "Send this proposal to my tracker" | Saves the full proposal as `proposal.md` in your data repo and files it under **Docs → To read**. |
| "Send the artifact to my tracker" | Saves the artifact file (`.html`, `.md`, code…) with a short summary. |
| "Update tasks on my tracker: the sync work is done, add a task to write docs" | Finds the existing items, marks them done and adds the new task, all in one commit. |
| "Log this session as Claude work on my tracker" | Adds a *Claude work* item with the session or PR link. |
| "For this conversation use project Platform and tag with the repos you touch" | Files everything it adds or sends from then on under **Platform**, tagged with each repository involved. It creates the project (asking whether it's work or personal) and new tags as needed. |
| "What's on my tracker?" | Gives you an overview: counts, what's in progress, what's due soon and what's waiting for your review. |
| "Check my tracker for feedback on the proposal and revise it" | Reads your decision and feedback, then sends a new version back into your review queue. |
| "Check my tracker for comments" | Finds the items (any type) whose latest comment is yours, reads them, acts on them and replies in the comments. |
| "Look at my comments on plan.md in Tinta" | Reads the note with your comments, answers them in their threads, resolves the ones it dealt with, and can add its own comments on exact words. |

The review loop works like this:

1. Claude sends a proposal or artifact.
2. You open it in the Rumbo app on your PC or phone. The files are rendered there, and HTML gets a safe preview with scripts turned off.
3. You pick **Approve**, **Request changes** or **Reject** and write your feedback.
4. Claude reads your decision and feedback back from any session.

Any item, not only documents, also has **comments**: write one in the app ("also handle SSO", "why this order?") and Claude reads it, acts on it and answers in the same thread.

## Where things go

Everything lives in the same private data repository the app syncs to:

```
tracker.json                                     items (the app's data file)
devices.json                                     phones/browsers that want push notifications
boards/<project>.json                            a project's release board (boards/<project>/log-<month>.json: its older log)
files/2026-10-20-offline-sync-proposal-1a2b3c/   one folder per document
  proposal.md                                    the file Claude sent
  mockup.html                                    more files or later versions
files/2026-10-30-checkout-page-4d5e6f/           an item's pictures and files (the app's and Claude's)
  checkout.png                                   a screenshot Claude attached
```

Every change is a git commit, for example `Tracker: add proposal “Offline sync” (via Claude)`, so you can see and undo anything Claude did. Sending a new version of a file overwrites it, and the old version stays in the git history.

## Set it up (about 10 minutes, once)

You need:

- The **data repository** and app sync from the main README.
- A free **Cloudflare** account. The connector runs there as a Worker, because Claude must reach it over HTTPS.

### 1. Create a token for the connector

Create a GitHub **fine-grained personal access token** that only covers your data repository:

1. Go to GitHub → Settings → Developer settings → Personal access tokens → **Fine-grained tokens**.
2. Under *Repository access*, choose only your data repo (for example `tracker-data`).
3. Under permissions, set **Contents: Read and write**.

Use a separate token from the one in the app, so you can revoke either without affecting the other.

### 2. Choose a connector password

You'll type this password once on a sign-in page when you connect Claude. The connector also derives its signing keys from it. Generate a strong one and keep it in your password manager:

```sh
node -e "console.log(require('crypto').randomBytes(24).toString('hex'))"
```

### 3. Deploy

First check the `[vars]` in [`wrangler.toml`](wrangler.toml). `TRACKER_REPO` must be your data repository (`owner/repo`), and `TRACKER_BRANCH`/`TRACKER_PATH` must match the app's sync settings.

**Option A: from your computer.** Run this from the repository root:

```sh
npx wrangler@4 login
npx wrangler@4 deploy -c mcp/wrangler.toml
npx wrangler@4 secret put GITHUB_TOKEN -c mcp/wrangler.toml   # paste the token from step 1
npx wrangler@4 secret put MCP_SECRET -c mcp/wrangler.toml     # paste the password from step 2
```

**Option B: from GitHub, no installs.** Works from your phone too.

1. In Cloudflare, create an API token with the **Edit Cloudflare Workers** template, and note your **Account ID**.
2. In this repository, go to **Settings → Secrets and variables → Actions** and add these secrets:
   - `CLOUDFLARE_API_TOKEN`
   - `CLOUDFLARE_ACCOUNT_ID`
   - `TRACKER_GITHUB_TOKEN`: the token from step 1
   - `MCP_SECRET`: the password from step 2
3. Optionally, add a **variable** `TRACKER_REPO` instead of editing `wrangler.toml`.
4. Run **Actions → Deploy Claude connector → Run workflow**.

Wrangler prints the Worker's address, for example `https://tracker-mcp.<your-subdomain>.workers.dev`. The connector's MCP address is that plus `/mcp`.

### 4. Add it to Claude

1. In Claude (claude.ai or the desktop app), go to **Customize → Connectors → Add custom connector**.
2. Name it **Rumbo** and paste `https://tracker-mcp.<your-subdomain>.workers.dev/mcp`.
3. Claude opens the connector's sign-in page. Enter your connector password and press **Allow**.
4. In a chat, make sure **Rumbo** is enabled under **+ → Connectors**.

A connector added this way is available in Claude on the web, desktop and mobile. It also works in **Claude Code**, both the CLI and Claude Code on the web, when you sign in with the same Claude account. There's nothing to install per machine, and Claude renews its access automatically.

### 5. Turn on notifications (optional)

- **Phone:** open the Rumbo web app installed on your Home Screen, go to **Settings → Notifications**, enter the connector address (without `/mcp`) and tap **Turn on notifications**.
  - On iPhone this needs iOS 16.4 or later, and the app must be opened from its Home Screen icon.
  - Do this on each phone or browser you want notified.
- **Desktop app:** notifications are on by default. It checks for changes every minute and can keep running in the system tray.

You then get a notification when Claude sends a document to review (or a new version), stores a file, or adds, updates, completes or deletes items. Choose which of these you want in the same settings card. Tapping a notification opens the item.

## How sign-in works (OAuth)

The connector is its own OAuth 2.1 authorization server, following the MCP authorization spec:

- **Discovery:** an unauthenticated request to `/mcp` gets `401` with `WWW-Authenticate: Bearer resource_metadata=…`. That points to `/.well-known/oauth-protected-resource/mcp`, which points to `/.well-known/oauth-authorization-server`.
- **Registration:** clients register through `/register` (dynamic client registration). By default only Claude's callback (`https://claude.ai/api/mcp/auth_callback`) and loopback addresses for Claude Code (`http://localhost:<any port>/callback`) are accepted. Add other hosts with `OAUTH_REDIRECT_HOSTS`.
- **Approval:** `/authorize` shows which app is asking and where you'll be sent back, and asks for the connector password. Codes require PKCE (S256).
- **Tokens:** `/token` issues access tokens that last 1 hour and refresh tokens that last 90 days. They're bound to this server's `/mcp` address. Claude refreshes them on its own.
- **No database:** clients, codes and tokens are signed with a key derived from `MCP_SECRET`, so nothing has to be stored.
- **Revoking access:** change `MCP_SECRET`. That signs out every client, and phones need to turn notifications on again.

**Hardening:** `wrangler.toml` binds a KV namespace as `OAUTH_KV`, which makes codes single-use and detects refresh-token reuse. Wrangler creates it (`tracker-mcp-oauth-kv`) on the first deploy and reuses it after that. Remove the `[[kv_namespaces]]` lines to run without it.

## Other ways to connect

**Claude Code without the claude.ai connector.** `claude mcp add` runs the same OAuth sign-in through your browser:

```sh
claude mcp add --transport http --scope user tracker https://tracker-mcp.<your-subdomain>.workers.dev/mcp
```

Then run `/mcp` in Claude Code and choose **Authenticate**. For scripts, you can skip OAuth by sending the password as a bearer token: add `--header "Authorization: Bearer <MCP_SECRET>"`.

**Older setups.** The secret URL `…/mcp/<MCP_SECRET>` still works for clients that can only take a URL. It's the same password, sent in the address instead of on a sign-in page.

**Fully local, nothing hosted.** This uses stdio and only works on the machine where you run it. Add `--env MCP_SECRET=…` (the same password as the Worker) if it should also send push notifications.

```sh
claude mcp add --scope user \
  --env GITHUB_TOKEN=github_pat_… --env TRACKER_REPO=owner/tracker-data \
  --transport stdio tracker -- node /path/to/tracking_app/mcp/stdio.js
```

**Self-hosted HTTP.** You can also run the HTTP server on your own machine:

```sh
MCP_SECRET=… GITHUB_TOKEN=… TRACKER_REPO=owner/repo MCP_PUBLIC_URL=https://tracker.example.com node mcp/http.js
```

It listens on `127.0.0.1:8787` by default. Put it behind HTTPS (a reverse proxy or a tunnel) and set `MCP_PUBLIC_URL` to the public origin, so the sign-in links are right.

## Configuration

| Variable | Required | Meaning |
| --- | --- | --- |
| `GITHUB_TOKEN` | yes | Fine-grained token with Contents read/write on the data repo (a Worker **secret**). |
| `TRACKER_REPO` | yes | `owner/repo` of the data repository. |
| `MCP_SECRET` | HTTP, push | Connector password, 16+ characters (a Worker **secret**). OAuth and push keys are derived from it. |
| `TRACKER_BRANCH` | no | Branch the app syncs to. Blank means the default branch. |
| `TRACKER_PATH` | no | Data file. Default `tracker.json`. `devices.json` sits next to it. |
| `TRACKER_FILES_DIR` | no | Folder for documents. Default `files`. |
| `TRACKER_DEVICE` | no | Name used in commit messages. Default `Claude`. |
| `TRACKER_APP_URL` | no | Web app address, so replies include links that open the item, e.g. `https://you.github.io/tracking_app/`. |
| `TRACKER_EDITOR_URL` | no | Tinta address for links to editor files. Default `https://divaor.github.io/tracker-editor/`. |
| `OAUTH_REDIRECT_HOSTS` | no | Extra hosts allowed as OAuth redirect targets (comma-separated; `*` allows any https host). |
| `MCP_PUBLIC_URL` | no | Public origin when self-hosting behind a proxy. |
| `VAPID_SUBJECT` | no | Contact URL or `mailto:` for push services. Default: `TRACKER_APP_URL`. |
| `MCP_ALLOWED_ORIGINS` | no | Extra browser origins allowed to call `/mcp` (comma-separated). |
| `OAUTH_KV` | no | KV namespace binding for single-use codes and refresh-token reuse detection. |

## What the connector offers

Tools:

- **`get_overview`**: counts, pinned items, comments waiting for a reply, in progress, due soon, awaiting review, recent decisions, each release board in a line or two (what comes next, what waits on the user, open decisions, comments), active projects.
- **`list_projects`**: projects (area, counts) and tags in use, so Claude reuses the exact spellings.
- **`save_project`**: create a project, set its area (work/personal), color or description, rename it (items move along) or delete it.
- **`list_items`**: search and filter by type, status, tag, one or more projects, area, kind, decision, pinned, or comments (`unanswered`: waiting for Claude's reply).
- **`get_item`**: full details with the comments, optionally including the attached files' contents.
- **`read_file`**: reads an attached file, in pages for long files.
- **`add_items`**: adds several items in one commit.
- **`update_items`**: changes status, fields and tags, can append notes, records review fields, and adds Claude's comment (`comment`).
- **`delete_items`**: only used when you explicitly ask.
- **`send_document`**: saves a proposal or artifact as a file and files it as a doc, or adds a new version to an existing doc.
- **`attach_file`**: attaches a picture, PDF or any other file (up to 10 MB) to an item, as the app does: downloaded from a public https link (`source_url`), given as base64 (`content_base64`, small files), or, with neither, through an upload link that a shell sends the file to (in Claude Code: `curl -sS -T screenshot.png '<link>'`). A file of the same name on the item is replaced.
- **`get_board`**, **`get_board_records`**, **`update_board`**, **`set_session`**, **`import_board`**, **`export_board`**: a project's release board (`boards/<project>.json`: releases, features, tests, decisions, events, sessions, repos, actions, briefs, log). `get_board` says where it stands in a few lines (and what changed since a time); `update_board` changes records by id with only the fields given (dotted paths reach inside), adds a log line and says which session did it, in one commit that is redone on the newer version when another writer got there first; `import_board` brings in a release board page or its data file (an upload link for big ones), `export_board` gives it back in that format (a download link for big ones). The user ticks steps, commands and actions, decides decisions and comments on records in the app; `get_board` lists the comments Claude has not answered (`commentsAwaiting`) and `update_board` answers with `{ part, id, comment }` (on a command: `command`). Board changes that matter (a test failed, a release's status, a new decision or step for the user, a comment) are pushed to devices that chose **Release boards**.
- **`list_editor_files`**, **`search_editor_files`**, **`read_editor_file`**, **`save_editor_file`**: your Tinta files (`editor/index.json` and `editor/files/<id>/<name>` in the data repo). Search covers the 60 most recently changed files. Saving creates a file or replaces its text, name, project or tags; the editor picks it up on its next sync. Files encrypted in the editor are never read or changed.
- **`comment_editor_file`**: comments on a Tinta note (Tinta 0.65 keeps them in the note's record in `editor/index.json`). `read_editor_file` returns them (their lines found again in the text as it is now, those not resolved first) and lists show how many are open; this tool adds Claude's comment on the first place of some exact words, replies in a thread, or resolves a comment. Only the record's comments change, never the text, and every comment and note already there is written back as it was, so Tinta joins them with what its devices wrote. Encrypted and locked files have none.

Prompts (slash commands in Claude Code): `use_project`, `send_proposal`, `release_board`, `update_tracker`, `check_feedback`.

The server also sends Claude short instructions that explain these conventions, so you don't have to.

HTTP endpoints:

| Endpoint | Purpose |
| --- | --- |
| `/mcp` | MCP (Streamable HTTP), with an OAuth access token. |
| `/.well-known/oauth-protected-resource[/mcp]`, `/.well-known/oauth-authorization-server` | OAuth discovery. |
| `/register`, `/authorize`, `/token` | OAuth. |
| `/push/config` | Public key for push subscriptions (used by the app). |
| `/push/test` | Sends a test notification. The app authenticates with its GitHub token, and the connector checks that it can access the data repo. |
| `/upload/<token>` | A file for `attach_file` or `import_board` (PUT, the raw bytes). The token is the permission: signed with a key from `MCP_SECRET`, for one item and file name (or one project's board), good for 15 minutes, and with `OAUTH_KV` usable once. |
| `/download/<token>` | A release board's data script for `export_board` (GET), for one project, good for 15 minutes. |

## Security notes

- **The password is the key.** Anyone with your connector password can connect a client, so keep it in a password manager.
  - The sign-in page shows which app is asking and where it will send you back.
  - Redirect targets are limited to Claude and localhost unless you add more.
- **Rotating** `MCP_SECRET` revokes every token at once.
- **Push privacy:** notifications are end-to-end encrypted to each device (Web Push, RFC 8291). Push services only see when a notification was sent, not what it says.
- **Downloads for `attach_file`** go only to public https addresses (not localhost, private networks or link-local addresses such as cloud metadata; each redirect is checked again), carry no credentials, and stop at 10 MB.
- **Limited reach.** The connector can only touch the data file, `devices.json`, the `files/` folder and the editor's `editor/` folder of the one repository its token allows. Scripts in HTML artifacts never run in the app's preview.
- **Easy to undo.** Claude is told never to delete without you asking, and every change is a revertible commit.

## Development

```sh
npm test                                   # includes MCP, OAuth and push tests
npm run mcp:stdio                          # stdio server (needs GITHUB_TOKEN, TRACKER_REPO)
npm run mcp:http                           # HTTP server (also needs MCP_SECRET)
npx wrangler@4 dev -c mcp/wrangler.toml    # the Worker locally
```

The server code has no dependencies and uses only web-standard APIs, so it runs on Workers and Node:

- `protocol.js`: JSON-RPC and MCP.
- `router.js`: HTTP routes and authentication.
- `oauth.js`: the authorization server.
- `tools.js`: tool and prompt definitions, plus the instructions Claude sees.
- `tracker.js`: reads and writes the data repo, using the app's `model.js` and `github.js`.
- `editor.js`: Tinta files, in the editor's index format; `editorComments.js`: their comments (functions copied from Tinta's `comments.js`).
- `notify.js` and `push.js`: push notifications (VAPID, encryption).
