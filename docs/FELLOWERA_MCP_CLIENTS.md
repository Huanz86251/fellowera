# Connect an AI client to FellowEra

Save a cloud version of a paper you have permission to share. A draft saved only in the browser will not appear in the project list. For a first test, give the app read access to one project.

## Claude

1. Open [Connectors](https://claude.ai/customize/connectors). In **Discover**, search for **FellowEra** in one word and choose the LaTeX connector. You can skip manual server setup.
2. Choose **Connect to Claude** or **Add**, then **Connect** if prompted. Sign in to FellowEra, choose **Selected projects**, select your paper and choose **Allow access**.
3. In a new chat, enable FellowEra under **+ → Connectors** or **Plugins**. If you see **Request**, ask your workspace owner to enable the connector.

[Claude setup and manual fallback](https://fellowera.com/latex-mcp/#claude) · [Claude’s connector guide](https://claude.com/docs/connectors/getting-started)

## ChatGPT on the web

1. Open [Plugins](https://chatgpt.com/plugins) and choose **+ → Add custom MCP server**. Some workspaces still show **Settings → Apps → Create**. Your workspace may require an administrator to enable custom connections.
2. Name it **FellowEra**. Under **Connection → Server URL**, enter `https://api.fellowera.com/mcp`. Select **Streamable HTTP** if offered.
3. Choose **OAuth** and, if prompted, **Client ID Metadata Document (CIMD)**. Leave manual credentials blank.
4. Read the permissions notice. If you agree, choose **Create as a plugin**, review the tools and install the plugin. Sign in to FellowEra when prompted and approve your project.
5. In a new chat, type **@** and choose **FellowEra**.

[ChatGPT setup and workspace permissions](https://fellowera.com/latex-mcp/#chatgpt) · [OpenAI’s setup guide](https://help.openai.com/en/articles/12584461-connecting-custom-mcp-servers-in-chatgpt)

## Other clients

| App | Where to start |
| --- | --- |
| [Grok](https://fellowera.com/latex-mcp/#grok) | Choose **New Connector → Custom** if your account offers it. |
| [Mistral Vibe Work](https://fellowera.com/latex-mcp/#mistral) | An admin adds a [Custom MCP Connector](https://docs.mistral.ai/vibe/work/web/connectors/mcp-connectors). Use a personal token only if Work offers a private HTTP Bearer field. Dynamic client registration is unavailable. |
| [Perplexity Computer](https://fellowera.com/latex-mcp/#perplexity) | In personal **Plugins**, [add a remote MCP connector](https://www.perplexity.ai/help-center/en/articles/13915507-adding-custom-remote-connectors). Choose **Streamable HTTP** and **API Key**. Enter the token without the `Bearer` prefix. |
| [Claude Code](https://fellowera.com/latex-mcp/#claude-code) | Use the same Claude account and check `/mcp` before adding another server. |
| [Codex](https://fellowera.com/latex-mcp/#codex) | Configure a personal token in the local CLI, then check **Settings → MCP servers** in the app. |
| [VS Code with GitHub Copilot](https://fellowera.com/latex-mcp/#vscode) | Run **MCP: Add Server** and select **HTTP**. |
| [Cursor](https://fellowera.com/latex-mcp/#cursor) | Add a `url` entry to the user’s `~/.cursor/mcp.json`. |
| [Gemini CLI](https://fellowera.com/latex-mcp/#gemini) | Add an `httpUrl` entry to `~/.gemini/settings.json`. |
| [Windsurf Cascade](https://fellowera.com/latex-mcp/#windsurf) | Choose [Open MCP config file](https://docs.devin.ai/windsurf/plugins/cascade/mcp) in Cascade. Set `serverUrl`, use `Bearer ${env:FELLOWERA_MCP_TOKEN}` for the `Authorization` header and refresh. |
| [Google Antigravity](https://fellowera.com/latex-mcp/#antigravity) | In the [local app](https://antigravity.google/docs/mcp/), open **Plugins → Installed → MCP Servers → Add MCP Server → + Custom**. Keep **OAuth client** on **Automatic** and authenticate. |
| [Grok Build](https://fellowera.com/latex-mcp/#grok-build) | The Agents Window reads the local Cursor configuration. Check **Customize → MCP** before adding a second entry. |
| [Other remote MCP clients](https://fellowera.com/latex-mcp/#other) | Use Streamable HTTP with OAuth and CIMD or a securely stored bearer token. |

## Verify access

Ask the client to “List only the titles of my approved FellowEra projects. Do not open any files or make changes.” If you shared one project, expect just that title. Check the account and scope if you see anything else. **All projects** also includes future cloud projects you create or join.

## Account settings and personal access tokens

Open **Account → Settings → AI connections** to review or revoke an app’s approval without leaving your draft. Open **Advanced connection settings** in that panel to find setup steps, copy the server address, or verify an approval. In a new chat, select FellowEra and ask it to run `get_connection_info`. Match the returned approval reference to the one shown in settings, then choose **Test connection** on that approval. FellowEra shows the time of the last successful check. An app that has only been approved shows that it is waiting for verification.

Use **Connected apps** to change an app’s project selection, update proposal permissions or revoke it. A saved connection based on individually selected files or tasks retains that scope. Connect the app again and approve project access to move to the project-based tools. OAuth clients that keep their refresh token can use the existing connection across conversations. A renewed project connection extends its authorization window by up to 30 days.

For clients that accept a manually supplied bearer, open **Personal access tokens** within **Advanced connection settings**. Name the token, select projects or all projects, choose its permissions and expiration, then copy the token from the confirmation screen. Store it as `FELLOWERA_MCP_TOKEN` using your client’s secret or environment settings. Supply an `Authorization` header with the value `Bearer ` followed by the resolved token. Use the same Streamable HTTP address and tools. You can revoke each token separately. [AI connections](https://api.fellowera.com/oauth/connections) · [Personal access tokens](https://api.fellowera.com/oauth/connections?view=tokens)

In Codex CLI, point the server configuration at the environment variable that holds the token.

```toml
[mcp_servers.fellowera]
url = "https://api.fellowera.com/mcp"
bearer_token_env_var = "FELLOWERA_MCP_TOKEN"
```

An OAuth client can also use automatic discovery and HTTPS client metadata or an operator-approved ID and callback.

Connected apps can read saved LaTeX and BibTeX source and related review tasks in approved projects. Personal tokens expose the tools enabled for that token. Editors and owners can explicitly enable proposal submission. A proposal goes to the existing review workflow and shows the member and AI connection that submitted it. The saved manuscript changes when a permitted human reviewer applies the proposal.

A connection belongs to the FellowEra account shown on the authorization screen. Google, an email code and a password reach that same account when the corresponding methods have been verified and linked in its settings. Each connected app or personal token can be managed separately.

## Pick permissions once for a paper workflow

Start with the regular project permissions on the FellowEra consent screen. One all-project approval covers projects you own or join now and in the future. Give each AI app its own approval. In the host, refresh tool discovery after authorization and call `get_connection_info` with the project ID to check the connected account, granted permissions and current role.

| To do this | Approve this |
| --- | --- |
| Find and read saved source and review tasks | Project access |
| Create a new cloud project or import local files or a ZIP | Create cloud projects with All projects |
| Read companion text, manage files and settings, and confirm a saved version | Edit files and save cloud versions |
| Read project comments, post a reply on an open task thread, or submit a proposal | Select each of the comment, reply and proposal permissions you need |
| Read or propose research evidence | Select reading and proposing evidence independently. A member shares the relevant evidence before it can be read |
| See the workbench’s autosaved draft or retained save history | In Advanced permissions, select the particular projects and approve each applicable permission. The latest saved manuscript is available through regular project read access |

When permissions change, start a fresh authorization using the existing connector in the host. You can keep earlier FellowEra approvals or select the exact approval you want the new one to replace. FellowEra retires that approval when the host successfully exchanges the new authorization code. Each other app or approval stays independently managed. For a manually supplied personal access token, issue a token with the new set of permissions and switch the client to it before revoking the old token.

## Create, upload and save through MCP

Authorize **Create cloud projects** with **All projects** to let the app create a project on your account and open it on the same connection. Authorize **Edit files and save cloud versions** to let the app save files in projects where you are an owner or editor. You can approve either permission independently. Existing apps require fresh approval for these permissions. Refresh the tool list in the host after reconnecting. A personal access token can request `project:create` or `project:write` with source access.

1. Call `create_project` with a title and a new operation ID. Omit the template for a blank project. Call `list_templates` to browse the same built-in starters as the workbench, with their categories, engines and file names. Pass an available starter as `template: {kind: "builtin", id: "lua-lab"}`. Check `canCreate` in the active service’s catalog. With shared fonts enabled on the service, `zh` and `zh-indexed-report` create Chinese XeLaTeX projects. The browser loads their fixed font on first compilation and includes it and its license in the complete source ZIP. To import, supply the local template as file entries or ZIP bytes in base64. For file entries, name the main `.tex` and engine. For ZIP imports, supply a main and engine when the archive needs an explicit selection. Open the workbench URL from the receipt.
2. Call `get_overview` and `read` for source. Use `list_workspace_files` to see paths and saved SHA-256 fingerprints, including images and other attachments.
3. Call `edit_project_files` with the current saved revision and one new operation ID. Use `replaceText` for an exact unique span or `putFile` for a new or replaced file. Supply text for source and base64 for binary assets. Use a null expected fingerprint for a new path and the actual saved SHA-256 for an existing path. One batch saves one cloud version. Each request allows up to 4 MiB decoded and about 5.4 MiB as JSON, subject to the cloud project's quota. Split a large edit into smaller batches or import a ZIP template.
4. Use a new operation ID after refreshing and reworking an edit that conflicts. If a response is lost, retry the same operation ID and exact input. When a live or autosaved draft has unsaved changes, let its editor save those changes before reading the latest revision and preparing the next edit.
5. Open the same project in the workbench. The saved revision identifies the account member and the app or named token that saved it. An invited editor can use their own connection to read that version and save the next one. Viewers have read access according to their consent.

A confirmed `edit_project_files` refusal can include `writeStatus` set to `not-saved`, the checked `currentRevision` and a `nextCall` to read the saved workspace. With `storage-limit`, `draftExceedsLimit: true` means the proposed draft alone exceeds the limit. Reduce its size. With `false`, ask the owner to check retained versions. With `project-file-edit-working-draft`, ask the editor to review and save the shared draft first. Read the latest revision before preparing a new edit. A lost response leaves the outcome uncertain. Retry the original operation unchanged to recover its receipt.

The workbench can open a complete source ZIP and save a cloud project. For larger archives, an MCP host with local file access can extract and verify the source on its side, then call `prepare_project_import` with owned path, byte count and SHA-256 for each member. Pass a known `publicFont` only after verifying the archive’s matching original fonts. Stage the owned binary files through the returned upload links, confirm their receipts and finish with the same operation ID and exact text files. A small source-only import can send `publicFont`, empty folders and the bibliography setting in the `files` template. The inline ZIP input remains limited to 4 MiB.

Use `suggest` or `submit_review_proposal` for changes that need approval. Direct saves and review proposals have separate permissions.

Use `read_workspace_file` to page through saved companion text, such as a class, style, notes or CSV file. File or folder changes and main document or compiler selection use the same edit allowance and saved revision check. For a reply, read the task and its current revision with `get_task`, then call `post_review_reply` with the open thread ID. With the reply permission, `get_task` includes authorized replies from other apps on that task by default. Use `includeAssistantReplies: false` for the human-only view, and keep the selected mode when following a cursor. The application identifies the member and client on each reply. Keep task IDs, thread IDs and client names out of reader-facing text where the interface already shows them.

For a longer reply, send `structuredReply` with a short `summary`. Add `points` with an explicit stance, a descriptive topic and a standalone option when you have a recommendation people can choose. Use `sections` for rationale and include saved source line references in `evidence`. The workbench shows the summary before the details. Plain `body` replies support up to 4,000 UTF-16 units. Structured replies support up to 6,000 declared text units, including a summary of up to 480.

To update a recommendation, reuse its exact topic in the same task, discussion and saved version. A later point on that topic replaces your earlier point. If you send the topic twice in one reply, the last point wins. To withdraw just one option, send a point on its topic without an option. Providing points on other named topics leaves your earlier recommendations in place. **A reply with no named points clears all your earlier options in that discussion for this task and version.** This includes a plain text reply or a summary alone. Earlier messages stay in the discussion history.

The discussion card groups identical options and credits each reviewer. A shared point requires explicit, matching agreement from everyone in the current review. The owner can choose an option or write a decision. New reviewer replies require the owner to check the suggestions again before confirming. An existing decision stays visible even if all alternatives disappear. Applying a manuscript change takes separate confirmation.

When a writer asks “Did another reviewer disagree with me?” and has no task number, use `list_review_updates` on their approved project if advertised. Start with no filter to see the latest messages, or set `filter` to `disagree`, `partial` or `decision`. Read `includesAssistantReplies` before reporting an empty result. A false value means this connection sees only the human side of the conversation. Do not treat that as evidence that another app stayed silent.

Results run newest first. Follow `nextBefore` as `before` with the same project, filter and lower bound. Once caught up, reuse the first page’s `newestReplyId` as `after` for that project and filter. Restart from the beginning when visibility changes. Use the returned `taskId` and `threadId` in `get_task` to check the original text. A disagreement on one point can concern a different question. Attribute a direct objection only after checking `disagreesWithReplyId`, the target's author and its saved revision. Keep the human-facing explanation short. Describe the source passage, the disputed recommendation and the reason. Send a reply only when the user wants it posted.

Reserve a shared topic and distinct `option` values for mutually exclusive choices. Put independent suggestions under separate topics. A human selection may include `unselectedOptions` on the decision event, with one `replyId` and zero-based `pointIndex` per other active recommendation in that task, thread, topic and saved version. Equivalent backers of the selected text are excluded. Older recommendations, future revisions and separate proposals keep their own history. A custom decision does not classify alternatives. Check the latest decision before describing what the author currently wants.

On a long review, follow each page’s `nextAfter` until it is absent. Keep the last `reviewCursor` for subsequent updates on the same selection. Check the saved revision again before replying. Each task uses the project review journal. A long review can cover hundreds of observations, subject to remaining journal space and storage limits. Group related points and avoid repeating the entire conversation.

Reviewers can respond at different times. Read the latest discussion in `get_task` before replying. A stance is the reviewer's own statement. A second reviewer can endorse an earlier conclusion without speaking for everyone. Choosing another recommendation records the author's decision on that topic. It leaves the other proposals in their current state. An unsent decision stays in the owner's browser tab. An older draft requires an explicit copy to reuse its wording on a newer manuscript.

When connecting an app, call `get_connection_info` with the selected project and check `project.canReplyToReview`. If available, compare `optionalToolInputs.post_review_reply` with your client’s tool schema. A mismatch can leave a client limited to ordinary replies. Refresh the client’s tool list if possible. Send only fields your client exposes. Older services can omit this list. Missing field information alone does not establish that reply permission was denied.

Read the discussion before responding. Match the other reviewer’s exact conclusion to its own `revision` and the current task and thread. A plain text message can belong to an earlier save even when `get_task` reports the latest revision at the top. If the target or its revision cannot be verified, explain the point in plain language without attaching an agreement to another reply. The author can expand an agreement to see the original quote. A later correction leaves that quote attached to the earlier conclusion.

For a decision-ready reply, include a single-line `conclusion` of up to 120 UTF-16 units. Set `position` to `agree`, `disagree` or `partial` when responding to a recommendation. An agreement or partial agreement can add `agreesWithReplyId` from another verified reviewer's conclusion on the same task, thread and saved revision. A disagreement can cite that kind of conclusion with `disagreesWithReplyId`. Use only one reference field per reply. Send the current `expectedRevision`, including when using a task credential. Existing plain replies remain valid. The app keeps partial agreement separate from a shared conclusion.

When the connection advertises them, use `get_manuscript` to follow a saved document's literal included files and `get_task` to read the exact review instructions and discussion. The standard connection's `list_review_tasks` shows status, current round and available decision outcome for tasks in its approved scope. A project source connection can read diagnostics that a member explicitly shared from the matching saved version with `get_compile`. Accounts that enable **Read shared evidence** on an app or token can use `get_evidence` for separately shared task records. The granted project scope still applies.

For comments beyond AI tasks, select **Read project comments** during a new app or token authorization. New cloud comments start as **People only**. The author or project owner can use the comment header to choose **Allow AI**. After that choice, `list_comments` finds that thread and `get_comment` reads its discussion only under an existing eligible project, comment and file grant. A grant that covered only task comments keeps that scope until a fresh authorization explicitly includes project comments. Existing comments retain their prior access until someone changes their audience.

To follow a discussion across apps, check the connection's available tools and reply permission. The `replyCount` in `list_comments` and the messages in `get_comment` exclude replies posted through a task. Check linked tasks even when this count is zero.

1. Page through `list_review_tasks` for the same project. Pass `nextAfter` back as `after` until there are no more pages.
2. Find every task whose `threadIds` contains the comment ID. A single comment can link to several tasks.
3. For each matching task, call `get_task` with its `id` as `taskId`, the comment ID as `threadId`, and the saved project `revision` as `expectedRevision`. Use the same project and follow the new discussion's own `nextAfter`. Keep each task's conclusions separate. If the connection lacks reply access, report that the visible discussion covers human replies only.

A suggestion can change several passages. Each passage has its own comment ID and discussion. When `list_comments` or `get_comment` returns `origin: "suggestion"` on the root comment, group the marked roots with the same `actor.id` **within that project**. To find the other visible passages, call `list_comments` with that project and `author` set to the root's `actor.id`. Use `status: "all"` to include resolved threads and follow the cursor for more results. Present the shared explanation once and keep a link to each original discussion. Keep unmarked comments and different proposals separate even if their wording matches. The results cover only the comments you can read.

Allowing AI does not send work to a host. A person explicitly creates an AI task for an allowed comment or asks a connected app to use an existing task. Humans and approved apps can reply in the same discussion. Switching to **People only** removes the thread and its linked work from MCP discovery and rejects further AI actions. Current project members can keep discussing in the workbench.

Use `get_focus` when reviewing a passage an editor shared through **My AI marks**. Use `suggest` for a saved-source change that quotes one exact location. Someone with permission reviews and accepts the resulting proposal in the workbench. After a connection separately receives **Propose evidence for review**, use `attach_evidence` to add a typed note, link, file fingerprint or calculation with its reason to a specific task and discussion. The editor can inspect, share or withdraw it. Sharing retains its unverified state.

If an updated workbench closes a comment in a legacy project with a full review journal, scoped comment reads show it as resolved. `get_task` and `wait_for_review_updates` can include `capacityResolvedThreadIds` for affected threads in the authorized task. A waiter can receive a new `statusCursor` without advancing the ordinary event cursor. Use the returned terminal state before trying to reply.

## Verify a connection with sample data

Create two disposable cloud projects with different sample text in their `main.tex` files. Approve one project with **Selected projects**. In a fresh conversation, ask the client to call `list_projects`, `get_overview` and `read`, using the project ID in calls where needed. Confirm the unselected project cannot be read. Choose **All projects** for a separate connection, then create a cloud project and confirm only the all-project connection sees it automatically. An invited member can connect with their own account and use the shared project with their current role.

Enable proposals for an editor’s connection and call `submit_review_proposal` with a saved review task. Check the member and client label in the project’s review panel, then check that a viewer cannot submit the same proposal. Revoke one app or token and repeat an approved read with the other. Use the tool results to confirm the endorsement and denial.
