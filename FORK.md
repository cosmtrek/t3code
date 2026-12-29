# Maintaining This Fork

`cosmtrek/t3code` is a personal fork of [pingdotgg/t3code](https://github.com/pingdotgg/t3code).
The goal is to ship a personal build while staying able to sync upstream and send PRs upstream.

## Branches

| Branch      | Purpose                                                               | Cut from        |
| ----------- | --------------------------------------------------------------------- | --------------- |
| `main`      | Mirror of upstream. **Never commit here.**                            | —               |
| `r/main`    | Personal mainline: upstream plus my patches. Releases ship from here. | `main`          |
| `r/<name>`  | Personal work                                                         | `r/main`        |
| `pr/<name>` | Upstream PR, one problem per branch                                   | `upstream/main` |

Rule of thumb: if upstream would want the change, use `pr/` and cherry-pick it into `r/main` while
the PR is open. Only fork-only changes go on `r/`.

```bash
git remote -v                   # origin = cosmtrek/t3code, upstream = pingdotgg/t3code
git config rerere.enabled true  # resolve a repeated conflict once
```

## Working on a change

The fork's dev host is small (4 CPU, 7.7 GiB RAM) and shared by several agents. These defaults
override the upstream [Verifying](AGENTS.md#verifying) steps where they differ:

- **Branch first.** Implement each request on its own `r/<name>` branch bound to a new worktree
  next to this checkout (`git worktree add -b r/<name> ../t3code-<name> r/main`), never directly
  on `r/main`. It lands on `r/main` only when the developer says so. Once it has landed, remove
  the worktree and delete the branch (`git worktree remove ../t3code-<name>`,
  `git branch -d r/<name>`), and settle the thread that did the work (`t3_thread_organize` with
  `action: "settle"`).
- **Check remotely.** Run typecheck, `vp test`, knip, lint and builds through `heavy`, which sends
  read-only checks to the remote check host via `t3check` and falls back to a capped local queue.
  Do not run repo-wide checks or `vp run check:changed` unless asked.
- **No local browsers or emulators.** Do not run browser tests, `test-t3-app`, or iOS/Android
  emulators on this host. Use the remote device host listed in `deviceHosts`, or say the UI was not
  checked in a real client.

## Syncing upstream

```bash
git fetch upstream --tags
git push origin upstream/main:main      # update the mirror
git switch r/main
git rebase v0.1.9                       # the new upstream stable tag, not upstream/main
git range-diff ORIG_HEAD...HEAD         # check that no patch changed unexpectedly
git push --force-with-lease origin r/main
```

Then run `git rebase r/main` on any personal branch that has not landed yet.

Before pushing, hold the fork's code to upstream's current rules. Run `vp run check` and `vp run knip:check`
on the result, then list every rule opt-out the fork adds:

```bash
git diff v0.1.17 r/main -U0 | grep -E '^\+\+\+|^\+.*(oxlint-disable|@ts-expect-error|as any)'
```

Rewrite code to follow the rule wherever it can. Keep an opt-out only when the code cannot follow
the rule (a script serialized to run without Effect, say), and say why in the comment, as upstream
does.

Every sync ends with a release on all three surfaces: the server CLI and macOS desktop
(`X.Y.Z-r.1`, see Releases) and the Android app (next mobile version, see Android builds).

Sync to an upstream stable tag so `X.Y.Z-r.N` means exactly that release plus the patches (see
Versions). upstream/main runs ahead of its latest stable tag.

## Sending a PR upstream

```bash
git switch -c pr/xxx upstream/main
# edit and commit
git push -u origin pr/xxx
gh pr create --repo pingdotgg/t3code --base main --head cosmtrek:pr/xxx
```

Read upstream's `CONTRIBUTING.md` first. PRs that do not follow it are closed automatically.

## Cherry-picking upstream PRs

A merged PR (upstream squash-merges, so one PR is one commit):

```bash
sha=$(git log upstream/main --format=%H --grep='(#12345)$' -1)
git cherry-pick -x "$sha"
```

This is rarely needed, because the next sync brings it in.

An open PR:

```bash
git fetch upstream pull/12345/head:up/pr-12345
base=$(git merge-base up/pr-12345 upstream/main)
git cherry-pick -x -e "$base..up/pr-12345"   # add an "Upstream-PR: #12345" line to the message
```

Do not use `git merge --squash`. It brings in the upstream commits between the PR's base and `r/main`.

Once upstream merges the PR, a rebase conflict on it resolves in upstream's favor: `git rebase --skip`
the local copy. Before syncing, list which ones have merged:

```bash
git log upstream/main..r/main --format=%B | grep -o 'Upstream-PR: #[0-9]*' | grep -o '[0-9]*' | sort -u |
  while read n; do echo "#$n $(gh pr view "$n" --repo pingdotgg/t3code --json state -q .state)"; done
```

## Versions

Desktop/server and mobile have separate version lines, as upstream does. Upstream releases them
separately with no version coupling. Compatibility comes from keeping `packages/contracts` changes
additive.

### Desktop / server / CLI: `X.Y.Z-r.N`

- `X.Y.Z`: the upstream stable release `r/main` is based on, such as upstream `v0.1.8`.
- `N`: increases by one per release and restarts at 1 when the base changes.
- Example: `0.1.8-r.1` → `0.1.8-r.2` → sync to upstream 0.1.9 → `0.1.9-r.1`. The tag is `v0.1.8-r.1`.
- Test builds get no version scheme of their own. To test a packaged build, use the release
  workflow's `preview` channel: its version is generated, and it has no update feed, so releases are
  never offered it. Day-to-day checks use `vp run dev`.

### Mobile: `MAJOR.MINOR.PATCH`, numbers only

- Starts at `1.0.0`. PATCH for JS-only changes, MINOR for native changes or larger features.
- Numbers only, because iOS `CFBundleShortVersionString` rejects suffixes.
- `versionCode` is the GitHub Actions run number, so it always increases.
- Test and daily builds differ by `APP_VARIANT`, not by version: `preview` is the test build and
  `production` the daily one. They have different package names and install side by side.

## Fork identity (repository variables)

The fork installs beside the official apps under its own name, id, and data. Workflows read these
repository variables and pass them to the builds; nothing is hard-coded, and an unset variable falls
back to the official value.

| Variable                 | Value                | Used by                                                                           |
| ------------------------ | -------------------- | --------------------------------------------------------------------------------- |
| `T3CODE_ANDROID_PACKAGE` | `com.rickoyu.t3code` | App id on Android (preview adds `.preview`) and macOS                             |
| `T3CODE_APP_NAME`        | `T3 Code R`          | App name on Android (`T3 Code R Preview`) and macOS. Safe to change any time      |
| `T3CODE_DATA_SLUG`       | `r`                  | macOS data: `~/.t3-r` and `~/Library/Application Support/t3code-r`                |
| `T3CODE_APP_ICON`        | `nightly`            | Icon set on Android (production and preview) and macOS, `production` or `nightly` |

**Never change `T3CODE_DATA_SLUG`** once the app is in use: the next build would start from empty
data. Renaming is what `T3CODE_APP_NAME` is for. The desktop build needs the id, name, and slug
together and refuses the official id.

```bash
gh variable set T3CODE_APP_NAME -R cosmtrek/t3code --body "T3 Code R"
gh variable set T3CODE_DATA_SLUG -R cosmtrek/t3code --body r
gh variable set T3CODE_APP_ICON -R cosmtrek/t3code --body nightly
```

## Android builds (GitHub Actions)

Workflow: `.github/workflows/fork-android-apk.yml`, manual trigger only. It runs on the
self-hosted `t3-gcp` runner (see [Self-hosted runner](#self-hosted-runner)).

```bash
gh workflow run fork-android-apk.yml --ref r/main -f version=1.0.0
gh run watch                        # wait for the build
gh run download --name t3code-production-1.0.0-arm64-v8a
```

Each `arm64-v8a` build is also published as release `android-v<version>` (`android-preview-v<version>`
for preview), not marked latest. Open its APK link on the phone to install; Actions artifacts need a
GitHub sign-in and arrive zipped. `t3fork release --android` prints that link (add `--no-cli` to
build only Android). `scripts/fork-android-release-notes.sh` writes its notes the way the CLI
release does: patches new since the previous Android tag of the same variant, matched by patch-id,
with upstream history and `(fork)`-scoped commits left out.

Install `production` for daily use. Android cannot downgrade without uninstalling, which drops the
app's data, so try a risky build (native changes, a MINOR bump) as `-f variant=preview` first: it
installs beside production and leaves it untouched.

Repository settings it reads (Settings → Secrets and variables → Actions):

| Kind     | Name                                                 | Notes                                                                                    |
| -------- | ---------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| Variable | `T3CODE_ANDROID_PACKAGE`                             | **Required.** See Fork identity                                                          |
| Secret   | `ANDROID_KEYSTORE_BASE64`                            | Base64 of the signing keystore                                                           |
| Secret   | `ANDROID_KEYSTORE_PASSWORD` / `ANDROID_KEY_PASSWORD` | Keystore password and key password                                                       |
| Variable | `ANDROID_KEY_ALIAS`                                  | Key alias. A variable, because a secret would mask every occurrence of its value in logs |

Without a keystore the build still runs, signed with the public React Native debug key. That is fine
for a quick try only: once an app is installed with one key, a build signed with another cannot
update it. Create your own keystore early and **back it up**:

```bash
keytool -genkeypair -v -keystore t3code-release.keystore -alias t3code \
  -keyalg RSA -keysize 4096 -validity 36500
base64 -w0 t3code-release.keystore | gh secret set ANDROID_KEYSTORE_BASE64 -R cosmtrek/t3code
gh secret set ANDROID_KEYSTORE_PASSWORD -R cosmtrek/t3code
gh variable set ANDROID_KEY_ALIAS -R cosmtrek/t3code --body t3code
gh secret set ANDROID_KEY_PASSWORD -R cosmtrek/t3code
gh variable set T3CODE_ANDROID_PACKAGE -R cosmtrek/t3code --body com.rickoyu.t3code
```

Current limits:

- OTA updates are off (`T3CODE_MOBILE_UPDATES_ENABLED=0`). Otherwise the app would pull JS from
  upstream's EAS project and replace this fork's changes. Using OTA needs an own EAS project, with
  `updates.url` and `extra.eas.projectId` in `app.config.ts` replaced.
- No `google-services.json`, so push notifications do not arrive.
- `app.t3.codes` thread links verify only the official packages, so they open in the browser.
- T3 Connect uses upstream's public Clerk instance and relay (`.env.example`). The relay accepts
  any valid Clerk session, but Clerk ties some sign-in methods to the official app identities:
  passkeys and native Google sign-in fail under this package, and OAuth (GitHub, Apple, Microsoft)
  may be rejected as an unlisted redirect. Sign in with an email code, using the email of your
  existing account. LAN or Tailscale direct connections always work.

## Releases: server CLI and macOS desktop (GitHub Actions)

Workflow: `.github/workflows/fork-cli-release.yml`, manual trigger only. It builds the Linux x64
`t3` archive and the macOS arm64 desktop app (DMG and zip) from the same JS bundle and publishes
both as release `vX.Y.Z-r.N` with a `SHA256SUMS` file, the layout `t3 update` expects. Pass
`-f desktop=false` to release only the CLI. `scripts/fork-release-notes.sh` writes the release notes: patches new since the
previous `-r.N` release, matched by patch-id so a rebase onto a new upstream tag does not relist
them. `(fork)`-scoped commits are left out, so keep that scope for fork-only docs and CI.

`scripts/t3fork` wraps the release and the local switch below. `t3fork release` checks that local
`r/main` matches origin, picks the next `X.Y.Z-r.N` (and, with `--android`, the next mobile patch
version), and starts the workflows; `--dry-run` prints the plan, `--watch` waits for the runs.
`t3fork upgrade [version]` switches this machine's service to a fork release (latest by default) in
a detached unit, because the restart ends the session that started it; `t3fork status` checks it.

```bash
scripts/t3fork release --android --dry-run
gh workflow run fork-cli-release.yml -R cosmtrek/t3code --ref r/main -f version=0.1.9-r.1  # by hand
gh run watch -R cosmtrek/t3code
```

Switch a machine's `t3` service to a fork release, or roll back to upstream:

```bash
T3CODE_RELEASE_BASE_URL=https://github.com/cosmtrek/t3code/releases/download t3 update 0.1.9-r.1
t3 update 0.1.9                         # back to upstream's build
```

Always pass a version. A bare `t3 update` installs upstream's latest release over the fork build.

The desktop app is not signed, so it is signed ad hoc. The first launch needs **System Settings →
Privacy & Security → Open Anyway**, and updates are a manual DMG download: in-app updates expect a
signed app. It installs beside the official T3 Code with its own data (see Fork identity), and its
`t3` launcher lives in `~/.t3-<slug>/bin`. Only the macOS build reads the identity at runtime; Linux
startup and desktop-entry names still use the official values.

An SSH environment runs the remote `t3` at the desktop's exact version, so the desktop build bakes in
this repository's release URL (`T3CODE_DESKTOP_RELEASE_BASE_URL`) for SSH hosts to download it from.
Release the CLI archive along with the desktop app, or SSH connections fail on hosts that lack it.

## GitHub Actions in the fork

### Self-hosted runner

The Linux jobs of the fork's release workflows (`cli` and `publish` in `fork-cli-release.yml`, and
`fork-android-apk.yml`) run on two self-hosted runners labelled `t3-gcp`, on the owner's GCP Spot
VM. The VM keeps Gradle, Cargo and pnpm caches between runs, so a warm Android build takes about 7
minutes instead of 18; the first build after its Gradle cache is lost is as slow as a hosted one.
The VM powers off when idle, so `t3fork release` starts it before dispatching; a job dispatched by
hand while it is off waits in the queue until it is up. The macOS desktop job stays on Namespace.

The repository is public and the VM is persistent, so the runner must only run the owner's jobs.
Hosted runners (upstream's Blacksmith, Namespace) can run anyone's pull request because each job gets
a throwaway VM; this one cannot. Two gates, either of which is enough on its own:

- Only collaborators can open pull requests (`pull_request_creation_policy: collaborators_only`), and
  fork pull request workflows need approval for every external contributor. A pull request is the
  only way someone else's workflow file runs in this repository: a fork's own runs stay in the fork,
  where this repository-level runner does not exist.
- The runner's job-started hook refuses any job that is not a `workflow_dispatch` of
  `cosmtrek/t3code` on `refs/heads/r/main` by `cosmtrek`, before its first step. It lives on the VM
  and is owned by root, so neither a workflow edit nor a settings change bypasses it.

The runners run as an unprivileged user with no sudo and no access to the VM's other users. An `if:`
on a job is not a gate: a pull request can edit it.

Most upstream workflows run on Blacksmith runners, which a fork does not have, so their jobs stay
queued (for example `CI` on a push to `main`). Disable the ones you do not need and re-enable them
when you do:

```bash
gh workflow list -R cosmtrek/t3code
gh workflow disable CI -R cosmtrek/t3code
```

The desktop release workflow (`release.yml`) depends on Blacksmith runners, Apple signing, npm,
Vercel, and more, so it **does not run as-is** in the fork. The fork release workflow builds the Mac
app instead, on the Namespace runner profile `namespace-profile-macos`, and publishes `-r.N` versions as full releases: upstream
publishes suffixed versions as prereleases, which the desktop stable channel ignores.

## Patches on `r/main`

Review this list after every sync, and upstream whatever upstream would take.

| Patch                                                  | Files                                                      | Upstreamable                   |
| ------------------------------------------------------ | ---------------------------------------------------------- | ------------------------------ |
| Fork maintenance guide                                 | `FORK.md`                                                  | No                             |
| Agents follow the fork's dev workflow                  | `AGENTS.md` (last section)                                 | No                             |
| Android APK build workflow                             | `.github/workflows/fork-android-apk.yml`                   | No                             |
| `T3CODE_ANDROID_PACKAGE` overrides the Android package | `apps/mobile/app.config.ts` and its test                   | Yes, as a fork-friendly option |
| `T3CODE_APP_NAME` and `T3CODE_APP_ICON` for mobile     | `apps/mobile/app.config.ts`, brand mark                    | Yes, as a fork-friendly option |
| Desktop variant: id, name, data, icon from variables   | `build-desktop-artifact.ts`, desktop app                   | Yes, as a fork-friendly option |
| Release workflow (server CLI and macOS desktop)        | `.github/workflows/fork-cli-release.yml`                   | No                             |
| SSH hosts download the fork's own `t3` archive         | desktop environment, SSH runner                            | Yes, as a fork-friendly option |
| A lost agy checkpoint starts a fresh session           | `AntigravityTurnOutcome.ts`                                | Yes (rest of closed #30083)    |
| agy full access and accept-edits modes                 | Antigravity support, ACP adapter                           | Yes                            |
| Built-in Absolutely theme                              | `themePalettes.ts`, web boot, mobile                       | No                             |
| Inbox and message channels                             | `apps/*/src/fork/`, seams below                            | No                             |
| Slack remote MCP OAuth                                 | MCP discovery, fixed callback port and Settings            | Yes (#50108 and #51479)        |
| Disable Android Fabric view preallocation (RN #60018)  | `withAndroidDisableViewPreallocation.cjs`, `app.config.ts` | Yes (until RN includes #60019) |

### Local Android crash reports

Fork APKs use **Settings → Diagnostics → Local crash logs** to inspect, copy, share, or
clear reports saved on the device. The recording switch is independent of upstream
crash reporting. Diagnostics collects Android exit history after launch and when opened.
**Previous session** shows the latest main-process exit, including normal exits, with
any saved Activity, Fragment, React host, and navigation diagnostics. A crash before
process metadata is persisted can appear with an unknown version and build.

| File                                                                      | Fork seam                                                                                                           |
| ------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `.github/workflows/fork-android-apk.yml`                                  | Excludes Expo Observe and App Metrics from the Android build and retains release symbols for offline symbolication. |
| `apps/mobile/app.config.ts`                                               | Enables the fork native listener and uses a disabled Observe endpoint while retaining the relay URL.                |
| `apps/mobile/index.ts`                                                    | Installs the fork JavaScript error handler before app loading.                                                      |
| `apps/mobile/src/features/observability/observe.ts`                       | Avoids loading upstream Observe and routes fork promise rejections locally.                                         |
| `apps/mobile/src/components/RenderErrorBoundary.tsx`                      | Routes caught render failures through the active crash reporter.                                                    |
| `apps/mobile/src/App.tsx`                                                 | Schedules exit history collection and forwards route names and foreground heartbeats.                               |
| `apps/mobile/src/features/connection/WelcomeRouteScreen.tsx`              | Records when the sign-out cover appears and disappears.                                                             |
| `apps/mobile/src/features/diagnostics/SettingsDiagnosticsRouteScreen.tsx` | Mounts the fork crash log viewer.                                                                                   |

### Bot seams

| File                                                                      | Change                                                                                                                                                                                                                                                     |
| ------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `apps/server/src/server.ts`                                               | Provide the fork Bot runtime and share one HTML render service across Bot and MCP routes.                                                                                                                                                                  |
| `apps/server/src/mcp/McpHttpServer.ts`                                    | Use the application-provided HTML render service for the production MCP toolkit.                                                                                                                                                                           |
| `apps/server/src/htmlRender/HtmlRender{,.test}.ts`                        | Let Bot CLI publishing opt out of MCP session recovery records and opt into Sandbox 2.0 offline measurement isolation.                                                                                                                                     |
| `apps/server/src/htmlRender/headlessChrome.ts`                            | Support offline Fetch interception, strict CSP headers, and read-only guest stub injection during `sandboxV2` measurement.                                                                                                                                 |
| `apps/server/src/http{,.test}.ts`                                         | Apply strict Sandbox 2.0 CSP fallback headers on signed v2 widget attachment responses and suppress URL tracing on the scoped document-token route.                                                                                                        |
| `packages/shared/src/htmlRender.ts`                                       | Export the markup-insertion helper before the first executable script and skip quoted attributes while tracking `<template>` depth.                                                                                                                        |
| `apps/mobile/src/features/threads/HtmlRenderWebView.tsx`                  | Opt-in content height reporting/resizing, scoped `customUri`, `sandboxV2` bridge/link/image restrictions, and fullscreen opener callback for Bot chat pages.                                                                                               |
| `apps/mobile/src/features/files/AttachmentFileScreen.tsx`                 | Verify optional fork Bot/widget params in fullscreen, route citations to Bot drafts, and mount the fullscreen Sandbox 2.0 bridge outside Source mode.                                                                                                      |
| `apps/mobile/src/features/files/AttachmentDocumentBody.tsx`               | Forward optional fork widget bridge props through the HTML render branch.                                                                                                                                                                                  |
| `apps/mobile/src/features/threads/htmlRenderContentHeight.ts`             | Measure the intrinsic WebView document height for Bot chat pages.                                                                                                                                                                                          |
| `apps/server/src/mcp/McpToolAccess{,.test}.ts`                            | Apply and test the Bot thread launch guard on local and forwarded calls.                                                                                                                                                                                   |
| `apps/server/src/orchestration-v2/ThreadManagementService.ts`             | Carry the internal Bot yield option to dispatch and expose restart continuation checks and waiting.                                                                                                                                                        |
| `apps/server/src/orchestration-v2/ThreadMessageIntake.ts`                 | Share definitive send rejection classification with Bot bookkeeping.                                                                                                                                                                                       |
| `apps/server/src/orchestration-v2/Orchestrator.ts`                        | Check for direct user work under the existing dispatch lock before touching the queue and expose the restart settlement guard.                                                                                                                             |
| `apps/server/src/orchestration-v2/Orchestrator.control-reads.test.ts`     | Exercise a user dispatch racing the guarded Bot send.                                                                                                                                                                                                      |
| `apps/server/src/mcp/spawnGroup.ts`                                       | Keep Bot-owned threads out of automatic spawn grouping.                                                                                                                                                                                                    |
| `apps/web/src/components/Sidebar.tsx`                                     | Use shared Bot thread visibility rules in the main list and search.                                                                                                                                                                                        |
| `apps/web/src/components/ChatView.tsx`                                    | Fall back to fork Bot/Inbox provenance in `ChatHeader`'s native `originLink` breadcrumb when a non-embedded fork thread has no upstream origin.                                                                                                            |
| `apps/web/src/components/ChatMarkdown.tsx`                                | Accept a file-panel opener for bot chats, preserving workspace lookup and invalidating stale requests.                                                                                                                                                     |
| `apps/web/src/components/chat/MarkdownFileLink.tsx`                       | Allow a supplied panel opener without a work thread, including the context menu.                                                                                                                                                                           |
| `apps/web/src/components/files/FilePreviewPanel.tsx`                      | Use draft workspace assets without a thread, disable thread-only browser opening, and omit draft Markdown thread refs; non-document drafts use `draft-workspace-file` with attachment disposition, also fixing binary downloads in ordinary draft threads. |
| `apps/web/src/components/chat/ComposerAttachmentStrip.tsx`                | `onSaveImageEdit` is optional, so the bot composer shows images without an editor.                                                                                                                                                                         |
| `apps/web/src/components/files/ChunkedMarkdown.tsx`                       | Accept an absent thread ref for draft Markdown assets.                                                                                                                                                                                                     |
| `apps/web/src/components/files/FileMarkdownPreview.tsx`                   | Accept an absent thread ref for draft Markdown assets.                                                                                                                                                                                                     |
| `apps/web/src/components/files/LargeFilePreview.tsx`                      | Pass an optional thread ref through large draft Markdown previews.                                                                                                                                                                                         |
| `apps/web/src/components/files/BrowserDocumentFrame.tsx`                  | Accept optional frame message interception and load lifecycle callbacks for Sandbox 2.0 widgets.                                                                                                                                                           |
| `apps/web/src/components/chat/HtmlRenderFrame.tsx`                        | Place inline HTML frame actions in a compact hover-revealed row above the iframe, accept optional `extraActions`, and support portaling actions into a host header (`actionsContainer`) for Bot panel previews.                                            |
| `apps/web/src/components/chat/HtmlRenderDialog.tsx`                       | Accept an optional document renderer prop so fullscreen Bot widgets share the fork bridge.                                                                                                                                                                 |
| `apps/mobile/src/Stack.tsx`                                               | Register the Bot route and its environment/bot deep link.                                                                                                                                                                                                  |
| `apps/mobile/src/features/home/HomeRouteScreen.tsx`                       | Filter internal Bot threads and keep managed workers searchable.                                                                                                                                                                                           |
| `apps/mobile/src/features/home/HomeScreen.tsx`                            | Show project-scoped Bot shortcuts in the scrollable list, including when it has no thread rows.                                                                                                                                                            |
| `apps/mobile/src/features/threads/ThreadNavigationSidebar.tsx`            | Apply the same Bot filtering, shortcut header, and empty-list handling in the workspace sidebar.                                                                                                                                                           |
| `apps/mobile/src/features/threads/ThreadRouteScreen.tsx`                  | Mount `ThreadOriginBar` below `ThreadRouteHeader` and `ThreadInspectorHeader` for fork Bot/Inbox thread provenance.                                                                                                                                        |
| `apps/mobile/src/features/threads/ThreadFeed.tsx`                         | Export message image tiles and file cards usable without a thread.                                                                                                                                                                                         |
| `apps/mobile/src/state/use-composer-attachment-actions.ts`                | Allow attachment intake without inserting inline references into the draft.                                                                                                                                                                                |
| `apps/mobile/vite.config.ts`                                              | Run the bot attachment rendering test in the mobile React test project.                                                                                                                                                                                    |
| `apps/mobile/src/features/layout/workspace/workspace-detail-selection.ts` | Add Bot identity and workspace detail selection/deep-link handling.                                                                                                                                                                                        |
| `apps/mobile/src/features/threads/thread-list-items.tsx`                  | Export the status appearance map for bot rows.                                                                                                                                                                                                             |
| `apps/mobile/src/lib/android-workspace-navigation.ts`                     | Treat Bot as a detail pane replacement for Android split-view animations.                                                                                                                                                                                  |
| `apps/mobile/package.json`                                                | Add the fork-client workspace dependency.                                                                                                                                                                                                                  |
| `apps/server/package.json`                                                | Add the fork-client workspace dependency.                                                                                                                                                                                                                  |
| `apps/web/package.json`                                                   | Add the fork-client workspace dependency.                                                                                                                                                                                                                  |
| `.vite-hooks/pre-commit`                                                  | Run vp staged through heavy when the host provides it, queuing expensive checks.                                                                                                                                                                           |
| `apps/server/src/orchestration-v2/ProviderTurnStartService.ts`            | Ask the fork to match the resolved cwd against bot work and memory directories, then opt those turns out of provider memory.                                                                                                                               |
| `packages/provider-core/src/server/ProviderAdapter.ts`                    | Add the optional provider memory opt-out to the server-side adapter policy.                                                                                                                                                                                |
| `apps/server/src/orchestration-v2/Adapters/ClaudeAdapter{,.test}.ts`      | Disable auto memory in the query environment for opted-out threads.                                                                                                                                                                                        |
| `apps/server/src/orchestration-v2/Adapters/CodexAdapter{,.test}.ts`       | Disable memory use and generation on new native threads that opt out.                                                                                                                                                                                      |
| `evals/{README.md,package.json}`                                          | Document the fork's bot workspace and inbox thread evals and register them.                                                                                                                                                                                |

### Local ACP icon seams

Local ACP icon choices ride in the existing per-environment settings blob. Client projections resolve
the icon against that environment's provider instances. Registry hydration drops the setting before
runtime reconciliation so presentation changes keep live ACP sessions.

| Upstream file                                                        | Fork seam                                                                                       |
| -------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| `apps/server/src/provider/ProviderInstanceRegistryHydration.ts`      | Strip the Local ACP icon field from runtime configs.                                            |
| `apps/server/src/provider/ProviderInstanceRegistryHydration.test.ts` | Verify live instance reuse for icon changes and replacement for command changes.                |
| `apps/web/src/state/server.ts`                                       | Project settings-derived icons into the live config and provider atoms.                         |
| `apps/web/src/providerInstances.ts`                                  | Resolve Local ACP branding and preserve the Registry CDN allowlist.                             |
| `apps/web/src/providerInstances.test.ts`                             | Verify Local ACP branding across environments and Registry fallback.                            |
| `apps/web/src/components/chat/ProviderInstanceIcon.tsx`              | Render themed presets and full-color PNGs with the fork renderer.                               |
| `apps/web/src/components/settings/AddProviderInstanceDialog.tsx`     | Mount the Local ACP icon picker and gate submission while processing.                           |
| `apps/web/src/components/settings/ProviderInstanceDetail.tsx`        | Mount the picker in Appearance with the latest instance configuration and existing permissions. |
| `apps/web/src/components/settings/ProviderInstanceParts.tsx`         | Resolve Local ACP and official Registry icons in the shared provider title icon.                |
| `apps/web/src/components/settings/AcpRegistrySearchStep.tsx`         | Validate raw search result icons before forwarding them to the shared renderer.                 |
| `apps/web/src/components/chat/SubagentTooltipContent.tsx`            | Use the derived instance icon in subagent hover cards.                                          |
| `apps/web/src/components/chat/V2LifecycleRow.tsx`                    | Use instance branding in lifecycle avatars.                                                     |
| `apps/web/src/components/workflows/WorkflowRunFeed.tsx`              | Forward the projected icon into agent activity and run cards.                                   |
| `apps/web/src/components/onboarding/WelcomeAgentSetup.tsx`           | Forward the projected icon into agent rows.                                                     |
| `apps/web/src/components/onboarding/WelcomePage.tsx`                 | Forward the projected icon into the collapsed agent list.                                       |
| `apps/mobile/src/state/server.ts`                                    | Project settings-derived icons into the live config and provider atoms.                         |
| `apps/mobile/src/components/ProviderIcon.tsx`                        | Render themed presets and full-color PNGs with native image fallback.                           |
| `apps/mobile/src/lib/modelOptions.ts`                                | Use the environment icon projection for model options.                                          |
| `apps/mobile/src/lib/modelOptions.test.ts`                           | Verify settings-only changes reach thread rows and model options.                               |
| `apps/mobile/src/lib/contextChipIconSource.ts`                       | Keep fork tokens and data URIs out of the native mention-chip loader.                           |
| `apps/mobile-nitro/package.json`                                     | Link the shared fork-client package.                                                            |
| `apps/mobile-nitro/src/state/server.ts`                              | Project settings-derived icons into the live config and provider atoms.                         |
| `apps/mobile-nitro/src/features/modelPicker/ProviderIcon.tsx`        | Use the fork image loader for presets and PNGs.                                                 |
| `apps/mobile-nitro/src/features/modelPicker/modelOptions.ts`         | Project Local ACP icons before upstream maps them into `providerIconUrl`.                       |
| `apps/mobile-nitro/src/features/modelPicker/modelOptions.test.ts`    | Verify that settings-only changes update picker icons.                                          |
| `apps/mobile-nitro/src/features/home/ThreadListRow.tsx`              | Keep instance icons in historical provider marks.                                               |
| `apps/mobile-nitro/src/features/home/ThreadRowLines.tsx`             | Render the instance marks in configurable agent lines.                                          |
| `packages/client-runtime/src/state/threadListLayout.ts`              | Export the existing provider stack with instance metadata alongside the driver-only projection. |
| `pnpm-lock.yaml`                                                     | Record the Nitro workspace link.                                                                |

## Inbox and channels

The inbox (`/inbox`) mirrors the conversations an external chat adapter collects, delegates
messages to a thread, and lets the thread send an approved reply. Settings → Channels configures adapters per
environment. Everything lives in fork-only directories:

- Server: `apps/server/src/fork/` (`layer.ts` merges it all; `channels/` holds the protocol client,
  `channels.json`, and the in-process example channel; `inbox/` holds conversations, delegations, and
  `inbox.sqlite`). Routes are plain `HttpRouter` routes under `/api/fork/channels` and
  `/api/fork/inbox`, authenticated with `authenticateMediaRequest` like the device hub proxy.
- Web: `apps/web/src/fork/`, plus the thin routes `_chat.inbox.tsx` and
  `_chat.settings.channels.tsx`. `forkApiAccess.ts` mints the per-environment media ticket, so
  remote environments work.
- Shared client code: `packages/fork-client` holds the bot types and row status rules used by web
  and mobile.
- State: `<stateDir>/channels/` only (`channels.json`, `inbox.sqlite`, `items/<delegationId>/`). No
  contracts, `settings.json`, or main-database changes.

The adapter protocol (v2) is defined by `apps/server/src/fork/channels/protocol.ts` alone;
[docs/fork/channel-protocol.md](docs/fork/channel-protocol.md) explains it, and
`channels/fixtures/` holds a valid answer per endpoint for adapters' contract tests. The example
channel (`channels/example/exampleChannel.ts`) implements all of it with made-up data.
[docs/fork/inbox-architecture.md](docs/fork/inbox-architecture.md) shows where the inbox sits in
T3 Code and how a request moves through it.
[docs/fork/inbox-design.md](docs/fork/inbox-design.md) is the design rule for inbox UI: chat-app
behavior, T3 Code primitives and theme colors. Read it before changing a screen.

### Inbox seams

Upstream files the inbox touches. Keep these in one `fork(inbox): wire seams` commit.

| File                                                      | Change                                                               |
| --------------------------------------------------------- | -------------------------------------------------------------------- |
| `apps/server/src/server.ts`                               | Import `ForkExtensions`; `ForkExtensions.layer` in `layerMakeRoutes` |
| `apps/server/src/bin.ts`                                  | `__inbox-tool` branch runs `t3inbox` from single executables         |
| `apps/web/src/components/settings/settingsSearch.ts`      | `ForkSettingsPath` in `SettingsPath`; spread the four fork tables    |
| `apps/web/src/components/settings/SettingsSidebarNav.tsx` | Spread `FORK_SETTINGS_ICONS`                                         |
| `apps/web/src/components/Sidebar.tsx`                     | `<ForkSidebarGroups>` above projects; bot work threads left out      |
| `apps/web/src/routeTree.gen.ts`                           | Generated; never merge by hand                                       |
| `package.json`                                            | `fork:inbox-seam-check` script                                       |
| `vite.config.ts`                                          | `apps/web/src/fork/**` skips `no-untranslated-copy` (not translated) |

`settingsSearch.ts` has a fifth table the plan did not list: `SETTINGS_CATEGORY_SCOPES` is a
`Record<SettingsPath, …>` too, so it spreads `FORK_SETTINGS_CATEGORY_SCOPES`. The sidebar groups
are imported from `fork/sidebar/ForkSidebarGroups.tsx` rather than `fork/registry.ts`, so the
settings tables do not pull React views into `settingsSearch.ts`.

### External Forge Protocol

[Forge Protocol v1](docs/fork/forge-protocol.md) connects a trusted stdio adapter to the server's
source control, change request, and issue services. Instances live under `<stateDir>/forges/`.
Web and desktop manage them in **Settings → Forges**. Web, desktop, and React Native mobile
refresh each connected environment's routing descriptors from the shared fork event stream.

| Seam                                                                                                                                                                                                                                                                                                                                                              | Responsibility                                                                                                                           |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `apps/server/src/sourceControl/builtInDrivers.ts`, `sourceControlDefinitions.ts`, `SourceControlProviderRegistry.ts`, `apps/server/src/project/RepositoryIdentityResolver.ts`, `ProjectEnrichmentService.ts`                                                                                                                                                      | Scoped driver registration, definition overlay, and driver/project identity cache invalidation.                                          |
| `apps/server/src/orchestration-v2/PullRequestSyncReactor.ts`                                                                                                                                                                                                                                                                                                      | Recognize create commands from the current adapter definitions.                                                                          |
| `packages/client-runtime/src/sourceControlClients.ts`, `changeRequestLinks.ts`, `pullRequestLinkInput.ts`, `issueLinks.ts`, `operations/projects.ts`                                                                                                                                                                                                              | Apply definitions per environment, publish descriptor revisions, scope PR and issue link routing, and read current clone source choices. |
| `packages/source-control-core/src/shared/threadPullRequests.ts`, `apps/web/src/state/pullRequests.ts`, `apps/mobile/src/state/use-thread-pr.ts`                                                                                                                                                                                                                   | Rotate the four thread change-request caches and recompute mounted PR badges when definitions change.                                    |
| `apps/web/src/fork/sidebar/ForkSidebarGroups.tsx`, `apps/mobile/src/fork/bots/botListings.ts`                                                                                                                                                                                                                                                                     | Keep descriptor subscriptions alive during thread searches and on empty home screens.                                                    |
| `apps/web/src/components/DiffPanel.tsx`, `pullRequest/PullRequestDetailPanel.tsx`, `pullRequest/pullRequestDetail.logic.ts`, `pullRequest/LinkPullRequestDialog.tsx`, `apps/web/src/hooks/useOpenPanelPullRequestUrl.ts`, `apps/mobile/src/features/threads/useLinkedPullRequestActions.ts`, `apps/mobile-nitro/src/features/thread/ThreadPullRequestsScreen.tsx` | Pass the project environment when generating checkout commands, change-request URLs, and commit URLs, or linking change requests.        |
| `apps/web/src/fork/registry.ts`, `apps/web/src/routes/_chat.settings.forges.tsx`, generated route tree                                                                                                                                                                                                                                                            | Register the Forges settings page.                                                                                                       |

### Syncing with the inbox

The inbox is two commits on `r/main` (`feat(inbox)` and `fork(inbox): wire seams`) and syncs
with it. After the usual sync:

```bash
# routeTree.gen.ts conflict: take either side, then regenerate it from the route files
git checkout --theirs apps/web/src/routeTree.gen.ts
node scripts/inbox-seam-check.ts regen-route-tree && git add apps/web/src/routeTree.gen.ts

node scripts/inbox-seam-check.ts --since v0.1.8 --to v0.1.9   # both old and new upstream tags
vp run check       # plus knip:check, and: vp test run apps/server/src/fork
```

The check lists each seam, the upstream symbols and behavior the fork relies on, and paths
upstream might have claimed, with where to fix a failure, then the upstream commits that touched
seam files. Then try the example channel end to end in a browser before releasing.

### Delegation details

- Threads start in process through `ThreadMessageIntake.launchThread` with
  `creationSource: "server"` and `createdBy: "user"`. The default model is the project's, through
  the shared `resolveNewThreadModelSelection`, else the first ready provider's default model. The
  title is `<sender>: <summary>`, cut at a word or sentence near 48 characters.
- The first message is T3's: the context file, the user's request from the dialog, the link,
  and the thread reply workflow. There are no adapter templates; a fixed prompt fought the request the user
  writes anyway. "Do not change anything" in the default request is an instruction to the agent;
  the thread runs in the project's default runtime mode.
- Each thread gets its own context folder, `items/<delegationId>/<thread>/`, so a newer thread
  never shows an older thread's files and an older thread that finishes late cannot overwrite
  them. Only the delegation's current thread drives its state. One launch per delegation runs at a time, and
  "Start a new thread" replaces only the thread the dialog showed. A reply thread longer than the
  page cap, or a range whose first message is further back than the inbox reads, is refused
  rather than delegated with part of it.
- The dialog chooses the thread's checkout: the project's, a new worktree, or an existing one.
  Delegating the same messages again defaults to the worktree its last thread worked in, read
  from that thread rather than stored.
- See [Inbox design](docs/fork/inbox-design.md#follow-ups) for the delegation pane and thread
  reply workflow. Confirmed replies are archived under the delegation with their message IDs.
- What a reply can carry depends on the adapter's `capabilities`. With `mentions`, it mentions
  whoever its `@Name` matches among the people who wrote in the conversation; the reply box shows
  who will be notified before sending, and a mention the chat app refused is reported after. With
  `markdown`, an approved Agent reply goes out as Markdown, and typed text stays text unless
  switched. With `attachments`, picked or pasted files are uploaded to the adapter at once and
  named in the send; they are not kept with the saved reply.
- Replies the chat app keeps inside a thread (`inThread`) are folded under their root in the chat
  view, and a range delegation takes them only together with their thread.
- Linked threads' run, archive, and delete events refresh the inbox; nothing else in orchestration
  is followed.
- The example channel's settings offer **Simulate**, to see each adapter state in the browser.
