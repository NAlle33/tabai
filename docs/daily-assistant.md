# Daily assistant

The daily assistant brings mail, meetings, web lookups, watches and routines
together in the control panel. Use **Idag** for the overview and **Chatt** for
the conversation.

## Guides

- [Panel and chat](assistant-panel-and-chat.md): the header, composer and quick choices, the
  settings pages and appearance, page sharing, the context menu and shortcut, attachments,
  conversations, private memory and action cards.
- [Mail](assistant-mail.md): Mejl, mail accounts and how they are read, the mail check
  including opened mail without a reply, learned preparation methods, the account self-test, cases, continuation and
  preferences, the morning overview and notifications, and replies.
- [Web access](assistant-web-access.md): optional full Tabai browser access, the guided web levels, approval
  cards and their image, isolated checks, receipts, Mina uppgifter, Kolla upp avsändaren,
  Hitta billigast, login, tabs and web access in mail tasks.
- [Watches and routines](assistant-watches-and-routines.md): watches, their history and trend,
  automatic pause and capacity, and routines on the shared schedule.
- [Models](assistant-models.md): the chat and task models, Codex, Claude, Berget.ai, local
  inference with Ollama, and connection status.
- [Model trial](model-trial.md): `npm run trial` gives every backend on this computer the same
  assistant tasks and reports pass or fail per backend and task.

The executable task/result contract is [shared/assistant.ts](../shared/assistant.ts),
with the main UI in [assistant-panel.ts](../extension/src/assistant-panel.ts).

## Sedan sist

**Idag** compares saved results with the last time the panel opened in this
browser profile. Only the opening time is stored in the browser for that purpose.
New work, priority items, proposals and approaching case deadlines can bring the
overview forward on opening. **Visa alla** includes older work. Select a row to
open its source. Open the history in the corresponding MCP session for failed
workflow steps. The overview reads saved data and reports gaps. Run a fresh mail
check or set a morning routine to update the underlying evidence.

- Review promises and requests detected in Swedish source quotes. Verify the
  original mail, owner and deadline before accepting. A date without a time
  suggests 09:00. Relative dates use the first observation of that message,
  and working days count Monday through Friday without a holiday calendar.
  Unknown times need your input. Mark commitments complete separately from
  marking the mail done. Reminders use the first connected, awake scheduler
  pulse after the deadline and Chrome's optional notification permission.
- Messages with the same normalized subject in one account can be linked after
  review. The invoice rule can propose a new case for a single mail. Linking
  preserves each message's own send approval.
- **Automatiseringsregler** saves one rule per event. Pause, replace or remove
  a rule there. A waiting rule prepares reviewable follow-up text after the
  selected number of days since the message was first observed. A price rule
  uses numeric SEK or kr results from one watch or all watches. It shares the
  watch notification settings. A meeting rule combines saved material during
  the chosen lead time when the start time is known. A failed workflow rule
  offers a recovery suggestion. Rules never retry a step, send, buy or pay.
- In the chat, try “När en faktura kommer via mejl, föreslå ett ärende” or
  “När priset understiger 5 000 kr, avisera mig”. Under **Schemalägg med egna
  ord** or in chat, try “Kontrollera mejlen varje vardag kl 08” or
  “Veckorapport varje fredag kl 15”. Review the parsed proposal under **Idag**.
  Only confirmation activates it. Mail, day, meeting and follow-up schedules
  become regular task routines. The weekly report summarizes the last seven
  days of saved results and open work locally. The latest scheduled copy is
  kept on the panel. Schedules use the assistant's time zone.
- **Personliga arbetslägen** saves account, priority and watch filters. Modes
  affect the overview only. **Uppdragens resultat och kostnad** filters recent
  task history by time period, with outcome, duration and reported model cost.
  The available history is the current task and up to 20 previous tasks.
- **Automatisk datarensning** is opt-in. The connected scheduler checks daily.
  The chosen age applies to completed checks, review records and inactive
  conversations with their attachments. Ongoing work, uncertain actions,
  selected or pinned conversations, background logs, library documents,
  mail and cases remain protected. Separate backups retain their own contents.

## Encrypted backups

Use the built CLI while the profile is idle. Set the same data directory as the
running assistant if you use a custom location. The CLI honors
`CCMCP_MODULE_CONFIG_DIR`, then `CCMCP_CONFIG_DIR`, then the default
`~/.claude-chrome-mcp`. Use a private location outside the repository.

```sh
npm run backup -- create /private/path/assistant.tabai
npm run backup -- restore /private/path/assistant.tabai /private/path/restored-profile
```

Enter a passphrase of at least 12 characters at the hidden prompt. For automation
supply one line on standard input. Losing the passphrase makes the archive
unrecoverable. The archive uses scrypt and AES-256-GCM, with fresh salt and IV.
Creation refuses a changing snapshot, unreadable records or an existing file.
Restore verifies the archive before creating a new directory. It never replaces
an existing profile. To use the restored profile, set `CCMCP_CONFIG_DIR` to the
new directory for the broker and MCP server and point any module directory
override there too. Restart the components when idle. Review accounts and
settings before enabling automatic replies, watches, routines, retention and
morning or weekly schedules again.

The size limit is 256 MiB. The archive includes private settings, cases, chat,
mail history, the document library, attachments, saved methods, watches,
routines and workflow run metadata. Session-bound workflow images are excluded.
Credentials such as API keys and provider token files, browser profiles, logs,
machine verification, billing ledgers, installed modules and their records
are outside this backup. Treat the restored directory as sensitive plaintext.

## Private local records

The broker's local configuration directory owns the `assistant/` subdirectory.
Account settings, concise source quotes, edited drafts, decisions and task history
are stored there, outside the checkout and extension. The store maintains a prior
snapshot before replacement. It is separate from personal invoice-module records
and the shared recipe/run-history store.

Conversations, reusable memory and their rollback copies are private local
records too. Connection-probe history and the Berget budget ledger are also
private files; the ledger retains uncertain reservations instead of rolling them
back, for the months its [budget](assistant-models.md#bergetai) keeps. An unreadable
probe history is moved aside intact, with an `.unreadable` suffix, at the next
connection test, which starts a new history. The Berget key
is stored separately at `~/.claude-chrome-mcp/assistant/berget-api-key` by default
(under the configured assistant data directory when overridden). POSIX directories
and files use owner-only permissions; on Windows the user profile's ACL applies.
Symlinks are refused. The key is excluded from workspace JSON, chat, exports, command
arguments and logs, and is not forwarded to the MCP worker. These are private files,
not encrypted storage. Keep any custom data directory outside the checkout.

Opt-in [mail preparation methods](assistant-mail.md#learned-preparation-methods)
use the same private backed-up store mechanism in `assistant/mail-methods.json`.
Only typed steps, account fingerprints, versions and aggregate measurements are
recorded there; mail text, credentials, page URLs and browser references are excluded.

Unfinished scan journals are stored in the same private directory. A journal is
removed once no saved run can continue it; worker directories that a stopped process
left behind are removed at the next start once they are an hour old. Mail-provider passwords,
browser cookies and provider login tokens are not panel settings; authentication
continues through the existing browser and Codex installation. Local inference
stores only which model you chose (in the settings) and which self-tests passed
(model, digest, Ollama version, time) in `local-models.json` beside the workspace;
runtime and download status are kept in memory and re-read from Ollama after a
restart. A Tabai build without a selected backend refuses a workspace whose saved
backend it does not know rather than run it on Codex; choose Codex in the panel before
building or loading such a version, for example another branch. The mail items'
schema is strict, and builds that predate its optional `sendLocked`, `pendingFinding`
and `autoAttempt` fields refuse a stored item that has them. Before running such a
build, stop the broker and remove these fields from every item in
`assistant/workspace.json` and in each `assistant/archive/<id>.json`, including
their `.bak` copies. These private files
are not an encrypted vault. Publishing the source requires a separate review of
Git history, documentation, screenshots and locally installed private modules;
a clean source scan alone is not a public-release clearance.

Large result sets are paged in the panel. Completed points can move into the
private archive; unresolved and uncertain work is retained. When active capacity
is reached, a check reports partial coverage instead of silently discarding work.

No personal accounts are shipped in the source. A fresh panel contains onboarding,
not a configured mailbox. Keep this directory private when sharing diagnostics;
ephemeral CLI sessions do not make the saved local evidence public. Refresh the
extension and idle broker after a build using the existing
[build/reload procedure](../CLAUDE.md#after-every-build). A running installation
keeps its old bundles until then. When a build changes the broker, the MCP server
and the extension, refresh them in this order: stop the broker with
`npm run kill-broker`, which stops the assistant with it, and the broker the MCP
servers spawn again starts the assistant from the new build; then have the MCP host
restart its server; then reload the extension. The broker and the assistant must be
refreshed together: the broker checks every assistant view against the strict item
schema of its own build, so a broker from an older build refuses the views of a newer
assistant.
