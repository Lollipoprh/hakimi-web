# Features to Code

Use these product terms to find files and symbols. Line numbers belong in the generated `codemap/` files.

## Model requests and streaming responses

- Request entry points: `packages/llm-client/src/chat.ts` (`streamChatCompletion`, `createChatCompletion`)
- Stream parsing: `packages/llm-client/src/sse.ts` (`consumeSseStream`)
- Token usage parsing: `packages/llm-client/src/chat.ts` (`TokenUsage`, `parseUsage`) — streaming requests send `stream_options.include_usage`; missing usage leaves `ChatResult.usage` undefined
- Endpoint normalization: `packages/llm-client/src/endpoint.ts` (`parseEndpoint`)
- Error mapping: `packages/llm-client/src/errors.ts` (`LLMError`, `httpStatusToLLMError`)

## Page translation from the context menu

- Menu creation and click routing: `apps/chrome-extension/src/background/index.ts` (`requestPageTranslation`)
- Browser-language detection and the packaged task prompt: `apps/chrome-extension/src/shared/translation.ts` (`resolveBrowserLanguage`, `buildTranslatePageTask`)
- Side Panel consumption and auto-start: `apps/chrome-extension/src/sidepanel/App.tsx` (`startQueuedTranslate`, `PENDING_TRANSLATE_REQUEST_KEY`) — creates a new session so every run is saved to task history

## Add selected page text to the Side Panel from the context menu

- Menu creation and click routing: `apps/chrome-extension/src/background/index.ts` (`addSelectionToPanel`, `resolveSelection`) — the selection menu reads the full selection by injecting `apps/chrome-extension/src/background/selection-text.ts` (`readSelection`), which also collects the `http(s)` URLs of `<img>` elements inside the selected range; it falls back to the truncated `info.selectionText` (no image URLs) when injection is not allowed
- Request shape, validation, TTL and the Markdown quote formatter: `apps/chrome-extension/src/shared/selection.ts` (`AddSelectionRequest`, `isAddSelectionRequest`, `formatSelectionQuote`) — selected image URLs are appended as quoted link lines only; they are never downloaded or attached as media
- Side Panel consumption: `apps/chrome-extension/src/sidepanel/App.tsx` (`applySelectionQuote`, `startQueuedSelection`, `PENDING_SELECTION_REQUEST_KEY`) — an already-initialised panel attaches the quote to the current composer via the broadcast message; a panel opened by the same click consumes the stored request and creates a new session first. The selection is only drafted, never auto-sent.
- Quote block UI and sending: `apps/chrome-extension/src/sidepanel/components/PageQuoteBlock.tsx` renders the reference above the composer as a read-only block with a remove action (never inside the editable textarea); `handleSend` merges it into the model request through `mergeQuoteIntoText` (`shared/selection.ts`) and persists it on `SessionMessageRecord.quote`, so `MessageBubble` can show the same read-only block in the transcript. History assembly in `sidepanel/chat-images.ts` also merges the quote.

## Connection test in settings

- Logic: `packages/llm-client/src/connection-test.ts` (`testConnection`)
- UI: `apps/chrome-extension/src/options/App.tsx`, `apps/chrome-extension/src/options/ProviderForm.tsx`

## Version log in settings

- Data: `apps/chrome-extension/src/options/changelog.ts` (`ChangelogEntry`, `ChangelogSection`, `CHANGELOG_ENTRIES`) — user-authored, user-facing release notes written by hand for every release, newest first, with optional section titles per interface language
- UI: `apps/chrome-extension/src/options/App.tsx` (`ChangelogPanel`) — a vertical timeline from newest to oldest, one bubble card per version carrying the version number + date as its title and the grouped change list as its body; an empty state is shown while no entry exists

## Model list discovery (fetch models from a provider)

- Endpoint derivation: `packages/llm-client/src/endpoint.ts` (`EndpointInfo.modelsUrl`) — `/chat/completions` is replaced by `/models` on the same prefix, so a root URL, a `/v1` URL and a full chat URL all resolve correctly
- Request: `packages/llm-client/src/models.ts` (`listProviderModels`, `parseModelList`) — `GET {modelsUrl}` with `Authorization: Bearer`, 10s timeout, accepts `{data:[{id,owned_by}]}`, `{models:[...]}` and bare arrays, dedupes ids, never echoes the API key in the message
- UI: `apps/chrome-extension/src/options/ProviderForm.tsx` — the fetch button is enabled only when Base URL and API Key are filled; it requests the origin permission first (must stay directly after the click), then opens a searchable multi-select dialog that only lists models not yet configured; the model-name input in each row's detail panel stays available as the manual fallback for providers without a `/models` endpoint
- Fetched models enter the table with `createModelConfig` defaults (streaming and tool calls on, vision / image generation off, default context window); capabilities are then edited per row, because `/models` only reports names
- Normalization helpers: `packages/llm-client/src/types.ts` (`normalizeModelNames`, `normalizeModelConfigs`, `resolveDefaultModel`)

## Provider configuration storage

- Load/save providers: `apps/chrome-extension/src/shared/storage.ts` (`loadProviders`, `saveProvider`)
- Legacy migration: `normalizeProvider` in the same file folds the old single `model` field and the intermediate provider-level capability flags into `models: ProviderModelConfig[]` + `defaultModel`, drops unknown keys, and `loadDefaultProvider` ignores providers with an empty model list (so the Side Panel never sends an empty model)
- API key encryption at rest: `apps/chrome-extension/src/shared/encryption.ts` (`encryptApiKey`, `decryptApiKey`) — AES-GCM with a PBKDF2-derived key and a per-instance salt; legacy plaintext keys are read unchanged and re-encrypted on the next save

## Agent loop, round limit, and timeout

- Main loop: `packages/agent-core/src/loop.ts` (`runAgentLoop`, `DEFAULT_AGENT_LIMITS`)
- Argument validation: `packages/agent-core/src/validation.ts` (`validateToolArguments`)
- Tool registry: `packages/agent-core/src/registry.ts` (`ToolRegistry`)
- Limit storage: `apps/chrome-extension/src/shared/storage.ts` (`loadAgentLimits`, `saveAgentLimits`)

## Browser tools: snapshots, clicks, forms, tabs, and DOM edits

- Tool definitions: `packages/browser-tools/src/tools.ts` (`createBrowserTools`)
- Result types: `packages/browser-tools/src/types.ts` (`FillResult`, `FillStrategy`, `SelectResult`, `SetTextResult`, `InsertElementResult`)
- In-page execution: `apps/chrome-extension/src/content/index.ts`
- Input injection: `apps/chrome-extension/src/content/input-injection.ts` (`commitText`, `planFillStrategies`, `evaluateFill`) — writes through `execCommand` first, falls back to value setters, then reads the field back before reporting success
- Declarative DOM edits: `set_element_text`, `set_element_attribute`, `set_element_style`, `remove_element`, `insert_element` — attribute/style allowlists and the HTML sanitiser live in `apps/chrome-extension/src/content/index.ts` (`sanitizeInsertedFragment`, `MUTABLE_ATTRIBUTE_NAMES`, `MUTABLE_STYLE_PROPERTIES`); no arbitrary script execution is exposed
- Element dragging: `drag_element` takes fresh `sourceRef` / `targetRef` refs plus `mode=auto|pointer|html5` (default auto, HTML5 for a draggable source/ancestor) and always requires confirmation. `apps/chrome-extension/src/content/index.ts` scrolls source/target into view, dispatches an 8-step pointer/mouse path or an HTML5 sequence sharing one `DataTransfer`, and never retries the other mode after failure. Pointer steps are hit-tested with `elementFromPoint` (plus over/out/enter/leave) so `event.target` and hover state follow the real cursor position instead of staying on the source element. Snapshots include `[draggable="true"]` and `[role="slider"]`. Results contain before/after bounds, parent/order/connection and target-child evidence; neither dispatched events nor direct changes prove task success, so `verify_action` must check the task-specific text/selector/URL. Synthetic events have `isTrusted=false`; trusted-input-only and OS/native dragging are outside this capability (no CDP).
- Media addresses: `list_page_media` enumerates `img` / `video` / `canvas` with `currentSrc` / `src` / `poster` and sizes (`listPageMedia` in `apps/chrome-extension/src/content/index.ts`); video is listed for discovery only (no recognition); `read_page_media` (`apps/chrome-extension/src/sidepanel/tools/read-page-media.ts`) fetches one address through the service worker's `media:fetch_bytes` handler, which sniffs magic bytes, accepts only JPEG/PNG/GIF/WebP up to 6 MB, and returns a data URL. The agent loop injects the returned image as a `user` message when the main model has vision (`extractToolImages` in `packages/agent-core/src/loop.ts`); without vision it tells the model the image could not be viewed.
- Image understanding is split by main-model capability and the two tools are mutually exclusive: `read_page_media` is registered only when the main model has `supportsVision` and image recognition is enabled; `recognize_image` (`apps/chrome-extension/src/sidepanel/tools/recognize-image.ts`) is registered instead when the main model is text-only, image recognition is enabled, and the multimodal panel's image target declares `supportsVision`. `recognize_image` calls that target's model through `parseEndpoint`-normalised Chat Completions, returns only text (truncated to 4000 chars, never persisted), and declares `timeoutMs: 120_000` (`AgentTool.timeoutMs`, capped by `MAX_TOOL_TIMEOUT_MS` in `loop.ts`).
- Media recognition switch: the composer's auto-recognize-media menu persists the checked kinds through `MEDIA_RECOGNITION_KINDS_KEY` (`loadMediaRecognitionKinds` / `saveMediaRecognitionKinds` in `apps/chrome-extension/src/shared/storage.ts`, default `[]` — all kinds off). Checking a kind allows the main model to read that media proactively when the task depends on it; unchecking does **not** remove the tool — `buildMediaInstruction` in `App.tsx` appends a second system message saying that kind may only be read when the user explicitly asks. Tools themselves are registered from capability/config alone (`read_page_media` for vision models, `recognize_image` for the bridge provider), and the system prompt states that nothing is read automatically. A checked kind with no capable model gets a "configure a multimodal provider" instruction instead of silent guessing.
- Saved media: `apps/chrome-extension/src/shared/media-store.ts` persists uploaded / generated images into IndexedDB (`media` store in `local-db.ts`). Images are grouped by session through the `by_sessionId` index and trimmed per session by `enforceSessionImageLimit` (`session-images.ts`, count plus 96MB). Eviction deletes the oldest originals and rewrites the message entry to `missing`. `AgentRunResult.media` only carries persist-mode output (`mediaMode: 'persist'`); recognition media stays temporary and is released by `releaseMedia` in `packages/agent-core/src/loop.ts`.
- Message images: `apps/chrome-extension/src/shared/message-image.ts` (`MessageImage`), `session-images.ts` (`persistMessageImages`, `enforceSessionImageLimit`), `image-pipeline.ts` (`prepareImageFile`, `prepareImageDataUrl`). Uploads / pastes / drops enter a draft strip in the composer, are normalized to ≤1568px and ≤2MB with a 240px WebP thumbnail, and `SessionMessageRecord.images` keeps only the thumbnail while the original lives in the session-scoped media store. Past the per-session image cap (or 96MB) the oldest original and thumbnail are deleted and the message entry becomes `missing`, rendered and sent as `[name.ext]`. Assistant replies render both data-URL images and `https` links (`MessageImages`, Markdown image syntax); remote images are never downloaded or persisted.
- Message transport: `apps/chrome-extension/src/shared/browser-transport.ts`

## Side panel UI and chat interaction

- Main UI: `apps/chrome-extension/src/sidepanel/App.tsx`
- Header (HUD): brand mark + session title, then rename / new / delete `IconButton`s, the run status pill (`sidepanel.statusRunning` / `statusAwaiting`, only while active) and the settings `IconButton`. The title is capped at `TITLE_MAX_WIDTH` so the action icons always fit
- Session menu content: `apps/chrome-extension/src/sidepanel/components/SessionMenu.tsx` — search box (from five sessions up) and one row per session with switch + per-row delete on the right. Creating, renaming and deleting the active session live in the header; clearing is the `/clear` command and task records stay behind the right-edge pull tab
- Session rename: `renameSession` in `apps/chrome-extension/src/shared/session-storage.ts` (deliberately leaves `updatedAt` alone so renaming does not reorder the list), driven by `renameDraft` state in `App.tsx` through the shared `Dialog` + `Input`
- Session actions live in the header menu, not in a toolbar row — `apps/chrome-extension/src/ui/Menu.tsx` (`Dropdown`, `MenuItem`)
- Composer: two-line `TextArea` that grows to `COMPOSER_MAX_HEIGHT`, then a control row with `ModelPicker`, the execution-permission `Dropdown` (需确认 / 自动执行, same risk confirmation as before), the auto-recognize-media toggle `Dropdown` (图片, stays open while toggling), the attach `Dropdown` (添加图片 / 截取页面区域 / 添加文件) and send/stop. Image drafts render as removable thumbnails above the text area. Both dropdowns open upward (`Dropdown` `placement="top"`)
- Region screenshot: `apps/chrome-extension/src/background/region-overlay.ts` is a self-contained function injected with `chrome.scripting.executeScript`; it renders a Shadow-DOM overlay and broadcasts the selected viewport rect, so it does not depend on an existing Content Script version. The Side Panel asks the worker for `chrome.tabs.captureVisibleTab`, then `prepareRegionScreenshot` in `image-pipeline.ts` crops by `devicePixelRatio` and feeds the normal image/draft pipeline. No new manifest permission; only the visible viewport is captured and restricted pages fail fast.
- Context strip under the composer: current-page chip (turns `danger` and grants permission on click when `pendingPageOrigin` matches the tab), one removable chip per bound file, and the compact `UsageMeter`
- Side-effect approval bar sits just above the composer (`pendingConfirmation`) so confirmations do not push the transcript
- Chat and task-history panes overlap and slide with `transform` inside an `overflow: clip` container, and the off-screen pane is `inert`. Do not change that back to `overflow: hidden`: a hidden-but-scrollable container lets focus scroll the pane sideways, which pushes the chat off-screen to the left
- Empty state (no provider / no messages) and loading rows use the shared `EmptyState` / `LoadingRow` primitives; when the active tab is an `http(s)` page the empty state offers three page-aware tasks (translate into the UI language / summarise / turn into a table) that send straight away. Suggestion text lives in `sidepanel.suggest*` in `apps/chrome-extension/src/shared/i18n.ts`
- Usage meter: `apps/chrome-extension/src/sidepanel/components/UsageMeter.tsx` — compact bar + percentage, details on hover
- System prompt and task policies: `apps/chrome-extension/src/sidepanel/App.tsx` (`SYSTEM_PROMPT`) — page translation defaults to in-place DOM edits unless the user asks for a chat reply; file exports are batched into one deliverable per request (reuse the filename on a later update, split only on explicit request or oversized content)
- Task history: `apps/chrome-extension/src/sidepanel/TaskHistory.tsx` — reads only the active session (`listSessionTasks(sessionId)`), shows the session title in its header, drops stale results when the session is switched mid-read, and offers a `定位` action that jumps back to that run in the conversation (messages carry `id="run-<taskId>"`, see `runAnchorId` in `App.tsx`; only runs whose message still exists get the button). The wide-panel gate strip sits under the header: one clickable row (label + live state hint + switch) instead of a label squeezed in beside the session title
- Run block (one per assistant reply): `apps/chrome-extension/src/sidepanel/components/RunBlock.tsx` — collapsed shows status · step count · duration; expanding shows the step timeline. Uses live `toolEvents` while streaming and `listTaskSteps(taskId)` afterwards. The last reply also gets a `重新生成` action: `handleSend(..., { assistantId })` removes that answer (`deleteSessionMessage`) and re-runs the same user message without appending a duplicate
- Interrupted-run recovery: the checkpoint banner offers `继续` (`handleResumeInterrupted` clears the checkpoint and sends `sidepanel.resumeTask` as a new turn in the same session, relying on the transcript plus the run ledger instead of replaying raw loop state) or `清除`
- Reply-to-task link: `SessionMessageRecord.taskId` (`apps/chrome-extension/src/shared/session-storage.ts`) is written with the assistant message so the run block survives a reload; older records simply render without one
- Task summaries for run blocks (step count / duration) are cached per session in `App.tsx` (`refreshSessionTasks` ← `listSessionTasks`)
- Message bubble and message actions (copy / edit-and-resend): `apps/chrome-extension/src/sidepanel/components/MessageBubble.tsx` — assistant text renders through Markdown, user text stays plain with preserved newlines; attached images render above user text and below assistant text through `MessageImages` (thumbnail grid + built-in lightbox that reloads the original by id); actions appear on hover or keyboard focus; replies containing a table use the full bubble width
- Undo the last turn: `apps/chrome-extension/src/sidepanel/turn-undo.ts` (`findUndoableTurn`) picks the trailing user message plus everything after it (trailing notices included) and the run ids it produced. `App.tsx` (`handleUndoLastTurn`) offers the action only for that turn while `!generating && !sending`; it waits for the turn's writes (`turnWriteRef`), deletes the messages via `deleteSessionMessages`, the run ledger via `deleteTask`, and the turn's images via `deleteImagesForMessages`, clears the checkpoint, recomputes the context meter, and restores the prompt text + page quote into an empty composer. The undo button is a persistent `IconButton` absolutely positioned to the left of the user bubble (`onUndo` on `MessageBubble`, `.msg-undo` in `theme.css`), so it does not change the bubble width when a run ends. Only the last turn is undoable: removing an earlier one would leave later messages referencing a missing prompt. It does not roll back page edits or downloaded files.
- Markdown rendering: `apps/chrome-extension/src/ui/Markdown.tsx` (blocks + inline, fenced code with language label and copy, lists, quotes, rules, tables) on top of the pure parser in `apps/chrome-extension/src/ui/markdown-parse.ts`, unit-tested in `apps/chrome-extension/src/ui/markdown-parse.test.ts`. Rendering builds React elements only — never `innerHTML` — and links are limited to `http(s)` / `mailto`. Tables size columns to their content (at least the bubble width) instead of squeezing every column into the container; when they still overflow they scroll horizontally with a sticky first column, wheel-to-horizontal scrolling, prev/next page buttons and a hint line, while cells keep a readable minimum width, cap long text at a column width and wrap unbreakable tokens
- Step row (used inside the run block): `apps/chrome-extension/src/sidepanel/components/ToolEventItem.tsx`

## Interface language (zh / en)

- Message tables and resolution: `apps/chrome-extension/src/shared/i18n.ts` (`translate`, `resolveLang`, `detectLang`, `UI_LANGUAGE_KEY`)
- React binding and language switcher state: `apps/chrome-extension/src/shared/useI18n.ts` (`useI18n`)
- Manifest-level strings (name, store description, toolbar tooltip): `apps/chrome-extension/public/_locales/`, `apps/chrome-extension/manifest.config.ts` (`default_locale`)
- Language picker (Settings → 通用): `apps/chrome-extension/src/options/App.tsx` (`GeneralPanel`)
- Task text in the UI (history cards, tool-call cards, message bubbles, banners, confirm dialogs) all go through `t()`; dynamic strings use `useI18n()`
- Deliberately not localized: tool-result messages returned to the model in `apps/chrome-extension/src/background/index.ts`, `apps/chrome-extension/src/sidepanel/file-tools.ts` and `apps/chrome-extension/src/sidepanel/office-tools.ts` — the model reads them, they are not rendered as UI

## UI components and design tokens

- Design tokens (numeric scales: radius, font size/weight, spacing, control size, shadow, motion, z-index, icon size): `apps/chrome-extension/src/ui/tokens.ts`
- Color tokens are CSS variables, not literals: `apps/chrome-extension/src/ui/theme.css` (`--wc-*`) — light/dark via `light-dark()`, plus `:focus-visible` ring, `.ui-button` hover/active states, spinner and skeleton keyframes. `tokens.ts` only references `var(--wc-*)`, so every component is theme-aware without changes
- Shared primitives: `apps/chrome-extension/src/ui/` — Button, IconButton, Icon, Input, TextArea, Select, Checkbox, Field, Alert, Card, Badge, Tooltip, Spinner/LoadingRow, Skeleton/SkeletonLines, EmptyState, Dialog, Dropdown/MenuItem, Segmented, Chip, Markdown
- Wide layout: the content area measures itself through `watchResize` (state `contentWidth`, `WIDE_BREAKPOINT = 600` in `App.tsx`); from 600px up the task records stop sliding over the chat and sit in a permanent right column (`asideWidth` = 36% clamped to 280–340px), both pull tabs disappear, and `view` is reset to `chat` so shrinking the panel again does not leave the chat hidden. Docking is gated by `historyAutoExpand` (`HISTORY_AUTO_EXPAND_KEY` / `loadHistoryAutoExpand` / `saveHistoryAutoExpand` in `shared/storage.ts`, default on, synced across Side Panel instances): `asideAlwaysVisible = wide && historyAutoExpand`, and the gate strip in `TaskHistory.tsx` (`autoExpand` / `autoExpandActive` / `onAutoExpandChange`) shows a live hint — `已生效` when docked, `拉宽后生效` while the panel is too narrow — so a switch that cannot act yet never looks broken
- Command palette (`⌘K` on macOS, `Ctrl+K` elsewhere): `apps/chrome-extension/src/sidepanel/components/CommandPalette.tsx` — App builds the action list (sessions, `/` commands, providers, panel actions) and the palette only filters, moves the selection and runs one; it steps aside while a dialog is open and always closes before running, and the empty state prints the shortcut so the feature is discoverable
- Hover hints all go through the shared `Tooltip` (`apps/chrome-extension/src/ui/Tooltip.tsx`), never the native `title`: it portals to the body, mounts only on first open, clamps itself to the viewport, flips to the other side when the preferred side has no room (so it never covers its own trigger) and keeps `aria-label` on the control as the accessible name
- Component prop conventions and override rules: `apps/chrome-extension/src/ui/index.ts`
- Element-size observation goes through `apps/chrome-extension/src/ui/resize-watch.ts` (`watchResize`, unit-tested in `resize-watch.test.ts`), never a bare `ResizeObserver`: the measurement and the resulting `setState`/style write run once per frame inside a coalesced `requestAnimationFrame` and are skipped when the measured value is unchanged. Writing layout from inside the observer callback is what made Chromium report its benign `ResizeObserver loop completed with undelivered notifications` error (and stretch a one-frame layout settle across several frames). Consumers: the wide-layout width and the composer auto-grow in `App.tsx`, plus the markdown table overflow hint in `Markdown.tsx`; `applyInitial: false` only primes the baseline for observers that must not measure at mount (the composer, whose height is already synced by the `input` effect)
- Settings-page layout styles: `apps/chrome-extension/src/options/styles.ts`

## Brand assets

- Extension icons (16/32/48/128, downscaled from the 1024px source artwork): `apps/chrome-extension/public/icons/`
- Manifest declarations (`icons` + `action.default_icon`): `apps/chrome-extension/manifest.config.ts`
- In-app brand mark (side panel header, settings sidebar) references `/icons/icon-48.png` from `apps/chrome-extension/src/sidepanel/App.tsx` and `apps/chrome-extension/src/options/App.tsx`; the settings tab favicon is set in `apps/chrome-extension/src/options/index.html`

## Appearance and theme preference

- Preference storage and DOM switch: `apps/chrome-extension/src/shared/theme.ts` (`ThemePref`, `UI_THEME_KEY`, `applyTheme`) — `auto` removes `<html data-theme>`, `light`/`dark` set it
- React binding: `apps/chrome-extension/src/shared/useTheme.ts` (`useTheme` for the settings picker, `useApplyTheme` for pages that only need it applied) — module-level store + `chrome.storage.local` change listener + `matchMedia` listener
- Theme picker (Settings → 通用 → 外观): `apps/chrome-extension/src/options/App.tsx` (`GeneralPanel`)
- Entry stylesheet import (both pages): `apps/chrome-extension/src/sidepanel/main.tsx`, `apps/chrome-extension/src/options/main.tsx`

## In-app confirmation dialog

- Promise-based `confirm()` and the single `ConfirmHost`: `apps/chrome-extension/src/shared/confirm.tsx` — replaces every `window.confirm`, mounted next to `App` in both entry points
- Dialog shell (scrim, Esc, focus trap, restore focus): `apps/chrome-extension/src/ui/Dialog.tsx`


## Sessions and task history storage

- Sessions: `apps/chrome-extension/src/shared/session-storage.ts` (`SessionRecord`, `listSessions`)
- Session usage totals: `apps/chrome-extension/src/shared/session-storage.ts` (`addSessionUsage`, `inputTokens`, `outputTokens`) — cumulative per session, reset when the session messages are cleared
- Step logs: `apps/chrome-extension/src/shared/step-log-storage.ts` (`recordStep`, `listSessionTasks`, `pruneLogs`)
- Chat records: `apps/chrome-extension/src/shared/chat-storage.ts`
- Batch message removal: `apps/chrome-extension/src/shared/session-storage.ts` (`deleteSessionMessages`, pure helper `planSessionRemoval`) recomputes `messageCount`, clears `digest` / `digestTokens` / `compactedAt` / `digestThroughMessageId` when the deleted set contains the digest cursor (otherwise the summary would describe a removed turn and duplicate covered history), and restores `DEFAULT_SESSION_TITLE` when no user message remains **and** the current title still equals the auto-derived title (`deriveSessionTitle`) of the removed prompt, so a manually renamed session keeps its name; `deleteSessionMessage` (regenerate) delegates to it
- IndexedDB setup: `apps/chrome-extension/src/shared/local-db.ts`

## Session-scoped local files

- File handle storage: `apps/chrome-extension/src/shared/file-handle-store.ts` (`bindFile`, `bindFileHandle`, `listBoundFiles`, `unbindFile`, `deleteSessionFiles`) — key is `${session_id}::${name}` with a `by_sessionId` index; the v5 DB upgrade recreates the store and drops legacy global bindings (no migration)
- File tools: `apps/chrome-extension/src/sidepanel/file-tools.ts` (`createFileTools(sessionId)`) — `list_bound_files` and every read/write are limited to files bound to the current session; `read_file` returns one bounded byte window per call (`offset`, `max_chars`, default 8k / hard cap 12k) plus `nextOffset`, so the model decides how much of a file enters the context instead of receiving it whole
- Downloaded read-only copies: `apps/chrome-extension/src/shared/session-file-store.ts` (`saveSessionFile`, `readSessionFile`, `listSessionFiles`, `planSessionFileEviction`) — `http_request` saves the binary to the Downloads folder and then keeps a copy in the `sessionFiles` / `sessionFileBytes` stores (DB v8) so `read_file` and the Office read tools can open it by name. Copies are capped at 30 MB per file, 20 files and 100 MB per session, oldest-first eviction; they have no `FileSystemFileHandle`, so write tools refuse them with an explicit message
- Read resolution: `getReadableFile` in `apps/chrome-extension/src/shared/file-handle-store.ts` returns the user-bound handle first (writable) and falls back to the downloaded copy (read-only); `list_bound_files` marks the latter with `source: "download"` and `readOnly: true`
- Side Panel UI: bound files are chips in the context strip under the composer (hidden when none), and the attach icon opens the system picker directly; dropping files onto the chat panel or composer binds them to the current session through `DataTransferItem.getAsFileSystemHandle()`
- File preview (first slice of the artifacts surface): `apps/chrome-extension/src/sidepanel/components/FilePreview.tsx` — clicking a file chip reads the bound handle, shows the first 200 lines / 12k characters in a dialog, and reports binary files or a revoked permission instead of failing silently
- Session artifacts: `download_file` calls `appendSessionArtifact` (`apps/chrome-extension/src/shared/session-storage.ts`), so `SessionRecord.artifacts` keeps **metadata only** — name, byte count, `chrome.downloads` id and time, capped at 50 and de-duplicated by name. File content is never copied into IndexedDB; the file itself stays in the Downloads folder, which is what keeps history from growing with every export. The data URL MIME is derived from the target extension (`mimeForDownload` in `apps/chrome-extension/src/sidepanel/file-tools.ts`), because Chrome rewrites the download extension from the MIME — `text/plain` turns `report.md` into `report.txt`; `resolveDownloadName` also appends `.md` when the model omits an extension and replaces generic stems such as "下载" with the session title, while the artifact name comes from `chrome.downloads.search`, i.e. the file name actually written to disk
- Artifact list: `apps/chrome-extension/src/sidepanel/components/ArtifactList.tsx` — shown above the task records (both the wide right column and the slide-over) with a `显示` action that calls `chrome.downloads.show`, falling back to the Downloads folder when that download is gone
- Display formatting shared by the panel and dialogs: `apps/chrome-extension/src/shared/format.ts` (`formatFileSize`, `formatDateTime`)

## Office document parsing (P1 main path)

- Package `packages/office-parser` (`src/index.ts`) — pure functions, no `chrome.*` / DOM / Node APIs, input `Uint8Array`; exports `detectFormat` / `parseOfficeFile` and bounded sheet/document range helpers. Design: `docs/design/office-document-parsing.md` (frozen 2026-11-29); P0 record: `docs/design/office-p0-verification.md`
- P1/P2 implement signature sniffing, bounded ZIP extraction, docx Markdown/outline parsing, SheetJS xlsx/xls parsing and `.doc` extraction through CFB Word 97 piece tables or Word 6/95 legacy code pages. DOC output preserves text and simple table cells, with deterministic pseudo outlines; FilePreview, i18n warning copy and prompt/chip refinements remain P3
- Side Panel tools: `apps/chrome-extension/src/sidepanel/office-tools.ts` (`createOfficeTools`, `read_office_outline`, `read_office_content`) — headings/sections for Word, sheet/range pagination for Excel; `office-cache.ts` provides in-memory LRU + single-flight keyed by session, name, size and mtime. Registration and read-only log classification live in `App.tsx`
- `file-tools.ts` marks Office entries in `list_bound_files` and diverts Office/PDF/RTF/ZIP signatures away from text decoding; `write_file` keeps its original text-only guard
- Dependencies live in `packages/office-parser/package.json` (pnpm isolated `node_modules`): `fflate` 0.8.3, `fast-xml-parser` 5.12.1, `cfb` 1.2.2, `xlsx` 0.20.3 via the SheetJS CDN tarball (npm 0.18.5 must not be used — CVE-2023-30533 / CVE-2024-22363). SheetJS is loaded through `await import('xlsx')`, so it stays in its own lazy chunk
- Limits after P0 measurement: xlsx/xls ≤ 10MB; docx ≤ 25MB with `word/document.xml` ≤ 20MB (40MB XML took 9.3s to parse, too close to the 20s tool timeout); .doc ≤ 25MB

## Office document writing and editing (docx / xlsx)

- Package `packages/office-writer` (`src/index.ts`) — pure functions over `Uint8Array`, reusing `office-parser`'s `detectFormat`, `DEFAULT_OFFICE_LIMITS` and size caps instead of re-declaring them. Design: `docs/design/office-document-editing.md`
- Creation: `src/markdown.ts` parses the Markdown subset (headings, paragraphs, nested bullet/ordered lists, GFM tables, fenced code, inline bold/italic/code/links) and `src/docx/create.ts` renders it with the `docx` library; `src/xlsx/create.ts` builds workbooks with SheetJS, sanitizing sheet names, rejecting non-finite numbers and empty formulas, and estimating column widths
- Editing: `src/docx/edit.ts` and `src/xlsx/edit.ts` perform OOXML surgery through `src/zip.ts` / `src/xml.ts` — only `word/document.xml` or the target sheet XML is replaced, every other ZIP entry is copied byte-for-byte. docx supports `replace_text` (`single_run` / `paragraph`), `append_paragraph`, `insert_paragraph_after`, `delete_paragraph` and `set_table_cell`; xlsx supports A1 cell writes and row appends, refuses merged non-anchor cells and shared formulas, expands the dimension, sets `fullCalcOnLoad` and removes `calcChain`
- Side Panel tools: `apps/chrome-extension/src/sidepanel/office-write-tools.ts` (`createOfficeWriteTools`) — `create_docx`, `create_xlsx`, `edit_docx`, `edit_xlsx`, `undo_document_edit`. Creation defaults to download conflict action `uniquify`; edits default to `save_as` unless the confirmation returns choice `overwrite`
- Download plumbing: `file-tools.ts` adds `downloadBytes` (Blob object URL with data-URL fallback), docx/xlsx MIME types and a configurable conflict action; `resolveDownloadName` takes a default extension
- Write permission and undo: `apps/chrome-extension/src/shared/file-handle-store.ts` (`getLiveFileHandle`, `requestWritePermission`) requests `readwrite` inside the confirmation click; `apps/chrome-extension/src/sidepanel/office-edit-history.ts` keeps one in-memory snapshot per overwritten file (25MB per file / 60MB total / 5 files); `office-cache.ts` (`clearOfficeCache`) drops stale parse results
- Confirmation contract: `packages/agent-core/src/types.ts` adds `AgentTool.alwaysConfirm` / `confirmationChoices` / `requiresFileWritePermission`, `ConfirmationRequest.forceConfirm` / `choices` / `requiresFileWritePermission`, and `ConfirmationResult`; `loop.ts` injects the chosen save mode into `AgentToolContext.confirmationChoice`. `App.tsx` renders save-as/overwrite buttons and keeps the dialog open when the write permission prompt is not yet granted
- Preview-level undo: `FilePreview` shows an "undo last edit" action when a snapshot exists; `App.tsx` asks for confirmation and write permission before running `undo_document_edit`. Still pending from the read plan: the Office structure/content branch in `FilePreview`

## Provider configuration: models, key, and URL

- Storage: `apps/chrome-extension/src/shared/storage.ts` (`ProviderConfig`, `loadProviders`, `saveProvider`)
- UI: `apps/chrome-extension/src/options/ProviderForm.tsx`, `apps/chrome-extension/src/options/App.tsx`
- Model list as a table, not a row of inputs: one line per model with columns model / default / capabilities / delete; each line expands (chevron `IconButton`) into a detail panel holding the model name input, the context window and the five capability checkboxes. Exactly one model carries the default `Badge`; validation requires at least one named model with a positive context window
- Per-model capabilities: `ProviderModelConfig` in `packages/llm-client/src/types.ts` (`id`, `supportsStreaming`, `supportsToolCalls`, `supportsVision`, `supportsImageGeneration`, `contextWindow`). Nothing about a model lives on the provider any more, so one provider entry can mix a vision model, a text model and an image generator
- Model helpers: `packages/llm-client/src/types.ts` (`createModelConfig`, `normalizeModelConfigs`, `findModelConfig`, `resolveDefaultModel`, `providerCapability`) — `providerCapability(provider, key)` reads the provider's **default** model, which is what the multimodal bridge and the connection test use
- Migration: `normalizeProvider` in `apps/chrome-extension/src/shared/storage.ts` accepts the oldest `model: string` shape and the intermediate provider-level capability flags, folding both into `models: ProviderModelConfig[]` + `defaultModel`; `loadDefaultProvider` ignores providers with an empty model list
- Consumers of the selected model's capabilities: the Side Panel reads them through `findModelConfig(provider.models, activeModel)` (`apps/chrome-extension/src/sidepanel/App.tsx`) for streaming, tool registration, media instructions and the vision/inline-image paths; the usage meter uses that model's `contextWindow`
- Side Panel model switcher (grouped by provider, model per row, opens upward): `apps/chrome-extension/src/sidepanel/components/ModelPicker.tsx` — a selection is `{providerId, model}` (`ModelSelection`); picking one writes `setDefaultProvider(providerId)` plus `lastModelByProvider[providerId]` (`LAST_MODEL_STORAGE_KEY`), so the choice survives a restart **without** mutating the provider's configured `defaultModel`
- Last-used model: `apps/chrome-extension/src/shared/storage.ts` (`LAST_MODEL_STORAGE_KEY`, `loadLastModel`, `saveLastModel`, `resolveInitialModel`) — `resolveInitialModel` prefers the remembered model only while it is still in the provider's list, otherwise it falls back to `defaultModel`; deleting a provider clears its entry
- Multimodal bridge: the panel selects a **model** per media kind (`apps/chrome-extension/src/options/App.tsx`, `MultimodalPanel`) — the `<Select>` lists only models with that capability enabled, grouped by provider via `<optgroup>` (`Select` `groups` prop), and a saved model that drops out of the list stays visible with a "再选一次" warning. Selections are stored as `MultimodalModelRef` `{ providerId, model }` (`apps/chrome-extension/src/shared/storage.ts`); the old provider-id-only refs are migrated to that provider's default model by `normalizeMultimodalRef`, and refs whose provider or model disappeared collapse to「未配置」
- Bridge tools (`recognize-image.ts`, `generate-image.ts`) take a `MultimodalTarget` `{ provider, model }` from `resolveImageRecognitionTarget` / `resolveImageGenerationTarget`, use that exact model for the request, and fail with a readable message when its capability is off or the name is empty
- `generate_image` reference images: conversation placeholders carry a `#media-…` id (`shared/message-image.ts` `imageReference`, used by `sidepanel/chat-images.ts`); `generate_image` receives the current `sessionId` from `App.tsx` and resolves each `reference_images` entry (a `gen-N` reference returned earlier in the same turn, a media id, `[name]`/filename, or a data URL) back to the stored original through `shared/media-store.ts` (`getSavedMedia`, `listSessionMedia`), so a text-only main model can ask the bridge model to edit an image from an earlier turn or from the same tool loop

## Permissions, message routing, and injection

- Message constants: `apps/chrome-extension/src/shared/index.ts` (`MESSAGE_TYPES`, `BROWSER_ACTION_MESSAGE_TYPES`)
- Service Worker: `apps/chrome-extension/src/background/index.ts`
- Site permissions: `apps/chrome-extension/src/shared/permissions.ts`
- Manifest: `apps/chrome-extension/manifest.config.ts`

## Network request capture and active HTTP requests

- Shared contract: `apps/chrome-extension/src/shared/network-types.ts` (`CapturedRequest`, `HttpToolResult`, `MAX_HTTP_RESPONSE_BYTES`, `HTTP_STREAM_DEADLINE_MS`, `NETWORK_CAPTURE_ENABLED_KEY`)
- URL/target helpers: `apps/chrome-extension/src/shared/network-url.ts` (`isPrivateHostname`, `describeTargetRisk`) and `apps/chrome-extension/src/shared/image-magic.ts` (`sniffImageMime`, shared by page-media fetch and `http_request`)
- Capture: `apps/chrome-extension/src/background/network-capture.ts` (`installNetworkCapture`, `NetworkCapture`, `redactUrl`) — `chrome.webRequest` `onBeforeRequest` / `onCompleted` / `onErrorOccurred` build one record per request (URL, method, resource type, status, Content-Length, duration, failure). Handlers return on the first line while the user's capture switch is off, so nothing new is recorded but the old history stays queryable. URLs are redacted at capture time (`token`, `api_key`, `signature`, `password`, … become `***`), each tab keeps the newest 200 records (2000 overall), writes are debounced into `chrome.storage.session` for Service Worker restarts, and `chrome.tabs.onRemoved` drops that tab's buffer.
- Active requests: `apps/chrome-extension/src/background/http-executor.ts` (`parseHttpRequestArgs`, `executeHttpRequest`, `classifyResponseBody`, `suggestedFileName`) — http/https only, origin permission check through `chrome.permissions.contains`, `credentials: 'omit'` unless the user chose cookies, manual stream read with 30 MB / 120 s caps, then three-way branching: text (500 KB, truncated with a visible marker), image (magic-byte verified, returned as a data URL so the agent loop injects it as visual evidence and the panel stores it in the session media store), and other binaries (base64 back to the Side Panel, which saves them to the download folder because MV3 Service Workers cannot create blob URLs, then registers a read-only session copy).
- Tools: `apps/chrome-extension/src/sidepanel/tools/network-tools.ts` (`createNetworkTools`) — `list_captured_requests` is read-only and returns metadata only; `http_request` is `requiresConfirmation` + `alwaysConfirm`, with `allow` / `allow_with_cookie` choices so the confirmation bar decides whether cookies are attached regardless of what the model asked for. Image results carry `imageParts` / `mediaMode: "persist"` (the loop's injection contract); file results are downloaded, recorded as a session artifact and as a readable session file.
- Routing: `apps/chrome-extension/src/background/index.ts` (`handleNetworkMessage`) accepts only extension pages; `NETWORK_HTTP_ABORT` aborts an in-flight request when the task is cancelled.
- Gate UI: the composer "运行策略" menu holds two independent groups (execution permission, network capture); toggling capture writes `networkCaptureEnabled` to `chrome.storage.local` and notifies the Service Worker immediately.
- Context budget: `packages/agent-core/src/loop.ts` (`TOOL_CONTENT_LIMITS`) gives `http_request` 24k and `list_captured_requests` 16k characters, so API payloads and request lists survive the generic 8k tool-result truncation.
- P0 limits: capture is metadata only (`chrome.webRequest` cannot read response bodies), it must be enabled before the request happens, and downloaded PDF/RTF files still cannot be read as text (Office docx/xlsx and plain-text copies can).

## Confirmation, checkpoints, and recovery

- Types: `packages/agent-core/src/types.ts` (`ConfirmationRequest`, `AgentCheckpoint`)
- Storage: `apps/chrome-extension/src/shared/checkpoint-storage.ts`
- Recovery semantics: the checkpoint keeps the raw loop messages but the UI never replays them; resuming sends a continue instruction as a normal turn and the model reconstructs state from the transcript, the session memory ledger and the current page
- Regenerate: `deleteSessionMessage` in `apps/chrome-extension/src/shared/session-storage.ts` removes a single reply (and adjusts `messageCount`) so the same prompt can run again without leaving two answers

## Context injection and built-in commands

- Session memory block (previous-run ledger + digest) assembled before every request and placed after history, before the new user message: `apps/chrome-extension/src/sidepanel/memory-assembly.ts` (`buildSessionMemory`, `loadSessionMemory`, `selectPreviousRun`)
- `/` built-in commands (`/compact`, `/memory`, `/help`, `/clear`): `apps/chrome-extension/src/sidepanel/slash-commands.ts` (`parseSlashCommand`, `runSlashCommand`, `SLASH_COMMANDS`) — intercepted before the provider check; never sent to the model or billed, and their notice cards are persisted as session messages but filtered out of model context
- Tool-result hard truncation before entering context: `packages/agent-core/src/loop.ts` (`buildToolContent`, `TOOL_CONTENT_LIMITS`, `READ_FILE_CONTENT_LIMIT`, `DEFAULT_TOOL_CONTENT_LIMIT`); `read_file` self-truncates to its 8k window first, Office content gets a 24k envelope while the tools themselves semantically truncate outline/content first
- Session digest fields and `/compact` writes: `apps/chrome-extension/src/shared/session-storage.ts` (`SessionRecord.digest`, `saveSessionDigest`, `digestThroughMessageId`, `contextTokens` / `saveSessionContextTokens` for the context meter)
- `round_limit` results return `pendingCalls` / `signatures` and synthesize their own `tool` replies: `packages/agent-core/src/loop.ts` (`runAgentLoop`)
