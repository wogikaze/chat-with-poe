# Poe tools

Ordinary conversation, investigation and memory review use `DSH_REPLY_MODEL`, falling back to `DSH_MODEL`, `GOOGLE_GEMINI_MODEL`, then `gemini-4-carbon`. Reasoning defaults to medium (`DSH_REASONING_EFFORT`) and output to 16,384 tokens (`DSH_MAX_TOKENS`). Flash Lite remains the separate automatic-reply classifier and `/im` fallback; neither generates ordinary answers. Search uses `DSH_SEARCH_MODEL` (default `gemini-3.1-pro-preview`) through existing Vertex ADC. Pro grounding was verified live; Argon grounding exceeded the retrieval deadline, so it is not the search default.

| Tool | Capability | Limits |
| --- | --- | --- |
| `web_search` | Grounded Google Search with real source metadata, through Vertex ADC | 55-second provider deadline; no ungrounded prose accepted as search evidence |
| `web_fetch` | Public web pages, documentation, public text/JSON APIs, readable HTML | DSH public-network checks, DNS pinning, size limits; cross-origin redirects require reading the reported target separately |
| `read_document` | Public URL and Discord attachment text, Markdown, source, JSON, CSV/TSV, XML, PDF | 8 MiB response; text windows of up to 30,000 chars; PDF up to 20 requested pages per call; no OCR |
| `read_github` | Repository metadata, filtered/paginated tree, source windows and literal search, issues/comments, PRs/files/patches, commits/history, release notes, ref comparisons, issue search | Public anonymous GET only; GitHub rate limits apply; no private repos or remote writes |
| `inspect_data` | JSON validation and JSON Pointer; CSV/TSV profiling, missing cells, numeric statistics; literal text search, SHA-256 and counts | 200,000 UTF-8 input bytes; bounded output; no expression evaluation |
| `date_time` | Actual clock, timestamp/timezone conversion, elapsed-time arithmetic | ISO 8601 with explicit timezone; IANA timezone names; calendar arithmetic differs from elapsed time at DST transitions |
| `execute_code` | General calculations, simulations, data transformation, Python/SQL and 18 more languages | Disposable container, no network or host files; see [CODE_EXECUTION.md](CODE_EXECUTION.md) |
| Native task list | Track multi-step work during one DSH request | Fresh session per request; no future reminders or background scheduling |

Attachment records include download URLs, including forwarded attachments. A non-image attachment alone now triggers document reading. An attachment marked `metadata_only` has not been read yet: Poe must use a tool before describing its contents. PDF files must contain extractable text. HTML should use `web_fetch`, not the plain document reader.

For code investigations, Poe should resolve repository names from nearby GitHub/issue links, inspect the tree, follow the actual entry point and related source files, and cite evidence. Use the tree commit SHA as `ref` to hold source reads to a consistent version. File reads default to 300 lines, with at most 500 per call. Continue with `next_line`; filter tree paths with `path`/`query` and continue `next_page`. File `query` searches only the requested line window. Truncated patches are not complete diffs.

For long documents, follow `next_offset` and distinguish text-window truncation from `source_truncated`. For larger analyses, read only the relevant data and use isolated Python or SQL rather than mentally calculating. Retrieval errors must be reported as retrieval errors, not evidence about the subject.

The tools do not expose the bot host shell/filesystem, credentials, logged-in browser sessions, private accounts or cross-channel Discord history. They cannot publish changes, send messages independently, create future scheduled actions, or create downloadable artifacts just by writing a filename. Browser automation, OCR, authenticated connectors and artifact delivery need their own explicit integrations.

Answers and investigations have no overall time limit. Independent custom tools are declared concurrency-safe and run through the native parallel scheduler; the isolated code runner retains its own resource limits. Source text is sent once per file window. Runtime startup is prewarmed after Discord login, and operational timings distinguish model latency, tool wall time, startup and queueing without logging content.

Tool modules are mounted in `dsh/poe.patch.yml`. New tools can be added as Cordis modules using `defineTool`, following `tools/dsh-general-tools.js`; keep network access behind a public-only transport, bound input/output and execution time, propagate cancellation, and treat retrieved content as untrusted data. After updates, run the full suite with the service Node runtime, verify real DSH tool calls, restart the service and inspect startup logs (see [AGENTS.md](AGENTS.md)).

Google Search grounding redirects are converted to the actual publisher URLs before reaching the answer model; duplicate destinations are merged. Citations use angle-bracket URLs in Discord. The delivery path also resolves leftover grounding citations from older context, preserving inline/fenced code. Resolution permits only anonymous public HTTP(S) destinations, validates each redirect hop, cancels response bodies, uses an eight-second per-link timeout and a bounded one-hour success cache, and never forwards Vertex credentials to source sites. Unresolved citations are marked; source domains are never guessed from titles.
