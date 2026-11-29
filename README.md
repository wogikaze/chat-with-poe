# Chat with Poe

Discord bot powered by DeepSeek Harness and Google Vertex AI.

## Persistent memory and privacy

The reviewed memory store is shared across every Discord user, server, channel, and session that uses this bot. Information from one conversation may therefore affect answers in another conversation. Do not use this bot for confidential or sensitive conversations unless that sharing is acceptable to everyone involved.

The bot also sends conversation context to the configured Google Vertex AI model when generating or classifying replies. Configure access to the bot and its channel permissions with that data flow in mind.

## Fast IM conversion

`/im text:<romanized Japanese>` and plain messages starting with `/im ` use a dedicated lightweight API path. A leading mention of this bot is also supported. The primary model is `google/gemma-4-26b-a4b-it-maas` (thinking disabled). When it returns an availability/access error such as HTTP 429, conversion switches to `gemini-3.1-flash-lite` with minimal thinking. The primary is skipped for 60 seconds after such a failure. Neither path uses the large conversation model.

Conversions call Google Vertex directly using the existing ADC configuration. They send the IME instructions, input text, and up to eight preceding messages from the same channel as reference context (plus a cached reply target, when available). History retrieval waits at most one second and falls back to the channel cache. Each reference is limited to 2,000 UTF-16 code units, with truncation marked; unavailable or omitted text must not be invented. Context is separate from the text being converted. Images and shared memories are not loaded. IM does not join the ordinary message batch, revise a pending answer, or wait for a DSH subprocess. Up to four conversions run in parallel with each other and ordinary chat; excess requests receive a busy response immediately. The default 15-second deadline covers authentication, the API call and any fallback together. Input is limited to 4,000 UTF-16 code units.

Math expressions use Unicode/plain text rather than LaTeX: for example, `∫[0, π/2] x⁵ cos x dx` and `(x²+1)/2`. The converter preserves existing Japanese and English names such as `Euler's formula`, and does not solve or reinterpret the expression. If a response still contains TeX commands or math delimiters, it gets at most one formatting repair on the same lightweight model path, within the original request deadline. A second malformed result is not sent to Discord. Normal conversions still use one model call.

Configure `IM_MODEL`, `IM_FALLBACK_MODEL`, `IM_VERTEX_LOCATION`, `IM_MAX_CONCURRENT` (1–16) and `IM_TIMEOUT_MS` (1,000–60,000) in `.env` if needed. Defaults are shown in `.env.example`; an empty `IM_FALLBACK_MODEL` disables fallback. Model availability, quota and end-to-end response time still depend on Google Cloud.

## Setup

Use Node.js 22.19.0 or later (including its built-in SQLite module). Check `node --version` when working in a shell.

Copy `.env.example` to `.env`, fill in the Discord bot token and Google Cloud settings, then run `npm install` and `npm run setup:dsh`. Start the bot with `node index.js`.

The lockfile includes patched transitive dependencies; overrides pin the MCP client and fflate security fixes. Custom DSH runtimes outside this project must be maintained separately.

`npm test` runs offline regression tests for batching, delivery boundaries, error sanitization and reviewed memory persistence.

Memory now uses a SQLite writer/read-only WAL reader pair, independent AI review, and a 30-day injection expiry. Legacy Markdown memories are preserved but not automatically imported; see [MEMORY.md](MEMORY.md).

See [AUTO_REPLY.md](AUTO_REPLY.md), [CODE_EXECUTION.md](CODE_EXECUTION.md), and [MEMORY.md](MEMORY.md) for feature details.

DSH keeps a subprocess per active model and starts a fresh session for every reply, status probe, and memory review. It uses Claude Opus 5.5 through the Anthropic API. Set `ANTHROPIC_API_KEY` in `.env`. The default reasoning effort is medium. Flash Lite is reserved for the automatic-reply classifier and IM fallback. Ordinary answers and research have no overall time limit. Closed transports are replaced when needed.

The DSH subprocess launches from `data/dsh-launch`, while its session working directory remains the project root. Bot settings are loaded by the parent and inherited as environment variables, preventing DSH's CLI from re-reading the bot's `.env` as its own bootstrap settings.

Forwarded Discord messages are read from their delivered `messageSnapshots`, including image attachments and quoted text. The original channel does not need to be accessible. Forwarded text is marked as quoted content rather than attributed to the forwarding user. Existing image size, count, format, and CDN restrictions also apply to forwarded images; non-image files remain metadata-only.

Public GitHub investigations use the `read_github` DSH tool for repository metadata, file trees and source files. It uses fixed unauthenticated GitHub API endpoints, enforces response limits and timeouts, and records successful source reads. The bot must retrieve relevant source before answering codebase investigation requests; unavailable/private repositories and API rate limits must be reported explicitly.

The full research and analysis toolkit includes Vertex-grounded Google Search, public web retrieval, PDF/text/data attachment reading, GitHub issues/PRs/diffs/history, JSON/CSV inspection, timezone conversion, isolated code execution and per-request task lists. See [TOOL_CAPABILITIES.md](TOOL_CAPABILITIES.md) for operations, limits and configuration. PDF text extraction requires `/usr/bin/pdftotext` (Poppler); scanned PDFs need a separate OCR integration.

Independent custom tools run in parallel through DSH's native scheduler (code execution still has its own two-container limit). Unavailable plan/subagent controls are not advertised. Concise instructions and single-copy source windows reduce repeated model input. Operational logs include `dsh_model_step` (duration, first token and token counts), `dsh_tool_completed`, and `dsh_run_completed` (startup, queue, model and tool wall time). They exclude message bodies, prompts and tool payloads. To reproduce a read-only live latency probe with the service Node runtime, run `scripts/benchmark-dsh.js`; `BENCHMARK_RUNS=2` checks cold and warm process runs without changing models or posting to Discord.

Unmentioned channel conversation waits about ten seconds before reply classification, accumulating posts from all participants. Direct mentions use the short collection path. Mentioning Poe alone asks it to recover and answer the invoking user’s pending request from recent channel history, with an explicit reply target taking priority. See [AUTO_REPLY.md](AUTO_REPLY.md) for batching and context behavior.

Long replies preserve whole URLs, Markdown links and code spans. Fenced code stays together when it fits, otherwise continues at code-line boundaries with balanced fences. An indivisible URL or code line that exceeds the message limit is delivered with the full original response in `reply.md`; interaction attachment fallback retains the original response visibility.


Service diagnostics are retained in the systemd journal. Use
`journalctl --user -u chat-with-poe.service --since '24 hours ago' -o cat`
to inspect them. Structured model and tool events include the provider, model,
phase, run ID, and Discord message or interaction ID when available. Failure
records include recognized HTTP status, error code, category, and reason.
Retention follows the host journal settings.
