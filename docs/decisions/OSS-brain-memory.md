# OSS record: brain memory (basic-memory, dated facts, local search by meaning)

Research dated 2026-12-06 by a Claude cloud session (agent account). Nothing was installed or run on
any of Blue's PCs; upstream repositories were cloned read-only into a throwaway folder and read as
text. Every web page and repository file was treated as data, and none of them tried to instruct the
session. Certainty labels are AGENTS.md's: **verified** (with its source), **builder's reading**, or
**not verified** (with how to check). This record adds to S48's record
([OSS-memory.md](OSS-memory.md), Blue's 2026-11-24 verdicts); it replaces nothing in it.

## Need and Blue's direction

S48 (PR #411, open) writes one Markdown note per finished task into Blue's private Obsidian vault,
syncs it through his private `mako-vault` Git repository and tidies it nightly on H1. Search is by
keyword only. Blue's direction of 2026-12-06 (not verified on `main`: the hand-off of the session
that started this one, not Blue's quoted words; PR #439, open, records it as D-110, "the brain is
the first priority, over everything", with its 1.1 rows S89 and S90):

- **basic-memory** as the main adoption: Markdown in his vault plus an MCP server. It is AGPL-3.0,
  so it runs as a separate process and Mako stays MIT.
- **Graphiti's fact model** (a fact with its source and valid-from and valid-to dates) as
  frontmatter fields, without running Graphiti.
- **Letta's core and archive split.**
- **Local search by meaning** with a US-made embedding model on his RTX 5080 laptop GPU (16 GB).
- No paid-API memory engines: our own Claude sessions do the extraction.

🔴 This changes S48's row, which says "Meaning-based search only when the nightly note shows real
misses" (builder's reading: Blue's new direction replaces that condition; the decisions PR is where
it is recorded, not this one).

## Depth check (AGENTS.md)

1. **What a top professional would add:** a fixed, US-only embedding model pinned in config so the
   default model is never downloaded; an offline recall test on Blue's own notes before choosing the
   model; dated facts that are superseded, never deleted; a small always-loaded core with a hard size
   cap; vault text treated as untrusted when agents read it back (see
   [OSS-injection-defense.md](OSS-injection-defense.md)).
2. **Raw material:** basic-memory v1.1.0, the vault and S48's notes, Graphiti's `EntityEdge` fields,
   Letta's memory definitions, IBM's and Google's model cards.
3. **Methods and tools:** basic-memory as a pinned separate process over stdio MCP; a local
   OpenAI-compatible embedding server (llama.cpp's `llama-server --embeddings`) bound to loopback;
   S48's nightly tidy as the validator for the fact fields.
4. **Outside evidence:** recall@10 on 30 to 50 real queries from Blue's vault, default model against
   the alternative candidate; a test that no `BAAI/*` model file appears in the model cache; a test that the tidy
   refuses a fact note with `invalid_at` before `valid_at`.

Same scope as Blue's direction; nothing here grows it.

## Sources (pinned commits read on 2026-12-06)

- basic-memory [`51036fb`](https://github.com/basicmachines-co/basic-memory/tree/51036fbadc850dc1686dcb9c22df76885d153201) (tag v1.1.0)
- Graphiti [`736cc2a`](https://github.com/getzep/graphiti/tree/736cc2a1bf96a375242c94d2642b5ecb1b1fe1e2)
- Letta [`8816d3a`](https://github.com/letta-ai/letta/tree/8816d3a8516893bfdc0fa14bfb1235226012e295) and letta-code [`c72556c`](https://github.com/letta-ai/letta-code/tree/c72556c39645e19839f234b0820c1a048dc6d1be)
- fastembed [`14ebe4f`](https://github.com/qdrant/fastembed/tree/14ebe4fa1b6c95528e5717b5a39a2672c79ead78)
- Alternatives: modelcontextprotocol/servers [`e849e7c`](https://github.com/modelcontextprotocol/servers/tree/e849e7cd19678b358ec1cd0465a74e122b6443c1), txtai [`8247336`](https://github.com/neuml/txtai/tree/82473363e0f82a6e9d390a1195fcf9eb3b712b5b), Khoj [`ae229ca`](https://github.com/khoj-ai/khoj/tree/ae229ca894c0b80ad84664afcfdde523b5e87057), Cognee [`351fc32`](https://github.com/topoteretes/cognee/tree/351fc3274bd7697307e5caec3cd487fdcac62329), mem0 [`cae3d8c`](https://github.com/mem0ai/mem0/tree/cae3d8cda89437863e047a311688d7f44cceef60), Smart Connections [`ff6989f`](https://github.com/brianpetro/obsidian-smart-connections/tree/ff6989f6cff90ee562b275886f42e8dd80ca965c)
- Embedding models: MTEB's model metadata files
  ([mteb/models/model_implementations](https://github.com/embeddings-benchmark/mteb/tree/main/mteb/models/model_implementations)),
  IBM's [Granite embedding README](https://github.com/ibm-granite/granite-embedding-models/blob/main/README.md)
  and [GGUF list](https://github.com/IBM/gguf/blob/main/README.md).

This session's network refused huggingface.co, arxiv.org, ollama.com, docs.letta.com and
ai.google.dev, so claims that rest on those pages are marked **not verified** with the page to open.
The scan row (Sxx-new-M1 below) re-checks each before anything is installed.

## The options

### 1. basic-memory (Basic Machines)

| Field | Finding |
|---|---|
| Licence | AGPL-3.0-or-later (verified: PyPI licence field; README). Contributions need the maker's CLA (verified: `CLA.md`). |
| Maker and country | Basic Machines LLC (verified: `CLA.md`); founder Paul Hernandez ([basicmemory.com/about](https://basicmemory.com/about)). US: **not verified** (an LLC is a US entity form and the release commit's timezone is US Central; check a state business registry or ask the maker). |
| Maintenance | v1.1.0 released 2026-12-06, v1.0.0 2026-10-29, v0.24.0 2026-10-22 (verified: `CHANGELOG.md` lines 3, 341, 559). Very active. |
| Windows | Supported (verified: README lists Claude Desktop on Windows; Windows-specific code paths such as `document_ingestion/worker_limits.py` line 15; changelog Windows fixes). End-to-end use on H1 or the laptop: not verified. |
| Needs installed | Python 3.12 or later (verified: `pyproject.toml` `requires-python = ">=3.12"`), SQLite with sqlite-vec, fastembed (ONNX). Postgres, pgvector and Milvus are optional. |
| Cost | Free. A paid Basic Memory Cloud exists and is not used. |
| Telemetry | Logfire telemetry off by default (verified: `config_models.py` lines 214 to 222; builder's reading that nothing else phones home, not verified: watch the process's network with Windows Resource Monitor for a day). |
| China-origin check | **Fails as shipped, passes once configured.** The default embedding model is `BAAI/bge-small-en-v1.5` from the Beijing Academy of AI (verified: `config_models.py` lines 294 to 297 default `bge-small-en-v1.5`; `repository/fastembed_provider.py` lines 40 to 42 map it to `BAAI/bge-small-en-v1.5`). Semantic search is always on since v0.24.0, with no off switch (verified: `CHANGELOG.md` line 620, #1696), so a default install downloads that model. |

**Questions Blue asked:**

- **Does it search by meaning today, and with which model?** Yes, always on, hybrid with full-text
  search, through fastembed and sqlite-vec, with the BAAI model above by default (verified, as
  above). The model is set by `semantic_embedding_provider` (`fastembed`, `openai` or `litellm`),
  `semantic_embedding_model`, `semantic_embedding_dimensions` and `semantic_embedding_api_base`
  (verified: `config_models.py` lines 290 to 320; environment variables use the `BASIC_MEMORY_`
  prefix, line 931). `semantic_embedding_api_base` is documented for OpenAI-compatible local servers
  such as llama.cpp, TEI, LM Studio and Ollama (verified: its field description). Its built-in
  fastembed path never asks fastembed for CUDA, so it runs on the CPU; to use the RTX 5080, point it
  at a local server (builder's reading of `fastembed_provider.py`, `_create_model`).
- **Can its notes carry dated facts?** Partly. Any extra frontmatter key is indexed as metadata and
  can be filtered with `$gt`, `$lte`, `$between`, `$in` and null checks (verified:
  `docs/metadata-search.md` lines 3 to 53). Notes also have canonical `created` and `modified`
  fields (verified: `docs/NOTE-FORMAT.md` lines 42 and 43). There is no built-in "valid from / valid
  to" concept (verified: no such field in `NOTE-FORMAT.md`). ISO dates compare as strings, so
  `{"valid_at": {"$lte": "2026-12-06"}}` should work as a range filter (not verified: one query on a
  test vault shows it). Inline observations (`- [category] text #tag (context)`) have no date
  field, so a date there is searchable as text only (verified: `NOTE-FORMAT.md` line 98).
- **Two behaviours that touch Blue's vault:**
  - 🔴 On sync it **adds a `permalink` field to every note's frontmatter**, and by default a title
    and type where missing (verified: `config_models.py` line 670, `ensure_frontmatter_on_sync`,
    "Canonical permalinks are always added"). Pointed at the vault, it rewrites every existing note
    once and every new one after, and S48's Git sync commits those changes. Builder's reading: run it
    first on a copy of the vault, set `ensure_frontmatter_on_sync: false` (permalinks are still
    added), and let the first commit be one reviewed "add permalinks" commit.
  - Its MCP server offers write, edit, move and delete tools (verified: `mcp/tools/` holds
    `write.py`, `edit.py`, `move.py`, `delete.py`). Agents that only read get a read-only tool list
    (Claude Code's `--tools` / `allowedTools`). A note with `locked: true` refuses every write, edit
    and delete through its API until someone edits the file by hand (verified:
    `docs/LOCKED_NOTES.md` lines 1 to 26), which suits core-memory notes.

### 2. Graphiti (Zep): its fact model only, not the software

| Field | Finding |
|---|---|
| Licence | Apache-2.0 (verified: `LICENSE`). |
| Maker and country | Zep AI, San Francisco, US (verified: [YC profile](https://www.ycombinator.com/companies/zep-ai)). |
| Maintenance | graphiti-core 0.32.1, 2026-11-24 (verified: PyPI); commits through 2026-12-01. Active. |
| Windows / needs installed | Python 3.10 or later plus a graph database: Neo4j, FalkorDB, Kuzu or Neptune (verified: README). Not run, so Windows is irrelevant here. FalkorDB is headquartered in Tel Aviv (verified: [CB Insights](https://www.cbinsights.com/company/falkordb)). |
| Cost | Free; Zep Cloud is paid and not used. |
| China-origin check | Its optional reranker defaults to `BAAI/bge-reranker-v2-m3` (verified: `graphiti_core/cross_encoder/bge_reranker_client.py` line 36). Irrelevant while Graphiti isn't run; the reason not to run it. Its extraction also calls a paid LLM API by default (builder's reading of its README). |

**The fact model** (verified: `graphiti_core/edges.py` lines 78 to 83 and 258 to 289): an
`EntityEdge` has `name` (the relation), `fact` (one sentence), `episodes` (the source episode IDs),
`valid_at` (when the fact became true), `invalid_at` (when it stopped being true), `created_at` and
`expired_at` (when the system learned it and when the system marked it replaced), plus
`attributes`. Two time lines: when it was true in the world, and when Mako knew it.

**Validity without Graphiti or a graph database** (builder's reading; proposed for Sxx-new-M3):

```yaml
---
type: fact
subject: "[[Mako]]"
relation: uses
object: "[[basic-memory]]"
fact: Mako uses basic-memory as its memory server
valid_at: 2026-12-06      # Graphiti valid_at
invalid_at:               # empty = still true; Graphiti invalid_at
created: 2026-12-06       # basic-memory's canonical field = Graphiti created_at
expired_at:               # set when a later fact replaces this one
source: ["[[2026-12-06 PR 411 note]]", "https://github.com/ABlueAI/AgentCommandCenter/pull/411"]
---
- supersedes [[old fact note]]
```

- One note per durable fact, so every date is a frontmatter field basic-memory can filter (verified
  that frontmatter is filterable, above). Short facts inside a topic note use the inline form
  `- [fact] text (valid_at: 2026-12-06; source: ...)` and are text-searchable only.
- Facts are never deleted: a contradiction sets `invalid_at` and `expired_at` on the old note and
  links the new one with `supersedes`, which basic-memory's relation graph follows (verified:
  relation syntax `- relation_type [[Target]]`, `NOTE-FORMAT.md` line 146).
- Extraction is our own Claude session (the S48 task note's writer, or the nightly tidy), never a
  paid API. Graphiti's LLM contradiction check becomes a tidy step that lists facts on the same
  subject and relation with overlapping dates, for a Claude session to settle.
- S48's nightly tidy validates the fields: `valid_at` present and ISO, `invalid_at` not before
  `valid_at`, a `source` present, and every `supersedes` target carrying `expired_at`.

### 3. Letta: its core and archive split only

| Field | Finding |
|---|---|
| Licence | Apache-2.0 (verified: `LICENSE` in letta and letta-code). |
| Maker and country | Letta, San Francisco, US; spun out of UC Berkeley's MemGPT work (verified: [TechCrunch, 2024-09-23](https://techcrunch.com/2024/09/23/letta-one-of-uc-berkeleys-most-anticipated-ai-startups-has-just-come-out-of-stealth)). |
| Maintenance | Python `letta` 0.34.12, 2026-10-12; its README calls the V1 server "retired" and points to `letta-code` (npm 0.34.93, commits 2026-12-06) (verified: README and npm). |
| Windows / needs installed / cost | Not run, so not assessed. Letta Cloud is paid and not used. |
| China-origin check | Not applicable: no Letta code or model is taken, only the idea. |

**The split** (verified: [`letta/prompts/system_prompts/memgpt_chat.py` lines 39 to 56](https://github.com/letta-ai/letta/blob/archive/letta/prompts/system_prompts/memgpt_chat.py) on its
`archive` branch): *core memory* is limited in size and "always available in-context"; *archival
memory* is unlimited and "held outside your immediate context", reached by an explicit search;
*recall memory* is searchable conversation history.

**In Mako** (builder's reading; proposed for Sxx-new-M3):
- **Core:** a `core/` folder of a few notes (who Blue is, the current goals, the rules that matter
  most), marked `locked: true`, loaded into every Composer and builder session through the vault's
  CLAUDE.md, with a hard cap (proposed: 8 KB in total). The nightly tidy refuses and reports to
  Blue a core over the cap or a core note that is missing or unreadable; it never trims, drops or
  skips one, so what every session loads never changes silently. Changing core is a hand edit by
  Blue or a PR-reviewed change, never an agent's write.
- **Archive:** everything else in the vault, reached through basic-memory's search.
- **Recall:** S48's per-task notes and S78's receipts, already in the vault.

### 4. Alternatives to basic-memory

| Option | Licence | Maker, country | Latest | Why not instead |
|---|---|---|---|---|
| MCP reference `server-memory` | MIT, moving to Apache-2.0 (verified: repo `LICENSE`) | MCP project, started at Anthropic, US | 2.2.3, 2026-12-05 (verified: npm) | Stores one JSONL knowledge graph, not Markdown notes; no search by meaning (verified: `src/memory/index.ts` line 40 writes `memory.jsonl`, and the file has no embedding code). |
| txtai | Apache-2.0 (verified: `LICENSE`) | NeuML, US (not verified: founder's public profile only) | 9.15.0, 2026-11-23 (verified: PyPI) | A search library with an API, not a vault server; default model `sentence-transformers/all-MiniLM-L6-v2` (verified: `embeddings/base.py` line 897). Best fallback if basic-memory fails its trial, but it needs building. |
| Khoj | AGPL-3.0-or-later | Khoj, San Francisco, US (verified: [YC](https://www.ycombinator.com/companies/khoj)) | last commit 2026-08-01 | Default embedder `thenlper/gte-small` (verified: `database/models/__init__.py` line 558), a GTE model (builder's reading: Alibaba lineage, so it fails); four months without a commit. |
| Smart Connections | "Smart Plugins License", not OSI (verified: repo licence file) | Jobsi, Inc.; country not verified | plugin 4.7.2 | Restrictive licence; an Obsidian plug-in, not an MCP server. |
| Cognee | Apache-2.0 | Topoteretes UG, Berlin, Germany (verified: [invest-in.berlin](https://www.invest-in.berlin/n/cognee-gives-ai-agents-the-memory-theyve-been-missing/)) | 1.6.12, 2026-12-04 | Not US; defaults to OpenAI's paid embeddings. |
| mem0 | Apache-2.0 | Mem0, San Francisco, US (verified: [TechCrunch, 2025-10-28](https://techcrunch.com/2025/10/28/mem0-raises-24m-from-yc-peak-xv-and-basis-set-to-build-the-memory-layer-for-ai-apps)) | 2.2.1, 2026-09-25 (verified: PyPI) | Defaults to OpenAI's paid API; a vector store, not Markdown. |

No better US alternative was found (builder's reading): basic-memory is the only one that is at once
Markdown-first, MCP-native, actively released, free, on Windows, filterable by frontmatter, and able
to use a local embedding server.

## US-made embedding models for the RTX 5080 (16 GB)

"Ret" is the average nDCG@10 over the 10 retrieval tasks of MTEB (English, v2), all from one table
in IBM's README (verified: [lines 180 to 207](https://github.com/ibm-granite/granite-embedding-models/blob/main/README.md));
IBM made the table, so the scores are vendor-reported. Every passing model needs under 1.5 GB in
16-bit, so the GPU's 16 GB is never the limit (verified: parameter counts in MTEB's metadata).

| Model | Maker, country | Size, context, dims | Licence | Built from | Ret | China-origin check |
|---|---|---|---|---|---|---|
| **granite-embedding-english-r2** | IBM, US | 149M, 8,192 tokens, 768 (verified: MTEB metadata) | Apache-2.0 (verified) | IBM's own ModernBERT-style pretraining (verified: IBM README); teacher and synthetic data from Mistral-7B, France (not verified: [arXiv 2508.21085](https://arxiv.org/abs/2508.21085)) | 56.4 (verified) | **Pass**: no China-origin model in its documented pipeline (not verified on the HF card). |
| granite-embedding-small-english-r2 | IBM, US | 47M, 8,192, 384 (verified) | Apache-2.0 (verified) | as above | 53.9 (verified) | Pass, as above. |
| **embeddinggemma-300m** | Google, US | 308M, 2,048, 768 with Matryoshka (verified: MTEB metadata; Matryoshka not verified) | **Gemma Terms of Use** (verified: MTEB metadata), with a prohibited-use policy and terms that follow redistributed weights (not verified: [ai.google.dev/gemma/terms](https://ai.google.dev/gemma/terms)) | Gemma 3; distilled from Gemini Embedding (not verified: [arXiv 2509.20354](https://arxiv.org/abs/2509.20354)) | 54.6 (verified); MTEB English v2 mean 69.67 (not verified: [model card](https://ai.google.dev/gemma/docs/embeddinggemma/model_card)) | Pass. |
| embeddinggemma-2 | Google, US | 271M text, 8,192, 768 (verified: MTEB metadata) | Apache-2.0 (verified) | Gemma 4 (not verified) | not verified | Pass; two months old. |
| e5-base-v2 | Microsoft, US | 109M, 512, 768 (verified) | MIT (verified) | BERT (Google) (verified) | 49.7 (verified) | Pass (builder's reading: authors at Microsoft Research Asia, Beijing; a US company's model on a US base). Outclassed and short context. |
| harrier-oss-v1-270m | Microsoft, US | 268M, 32,768, 640 (verified) | MIT (verified) | Gemma 3 270M (verified); distilled from unnamed "larger embedding models" (not verified) | 52.1 (verified) | **Unclear**: the teacher is unnamed, and its 0.6B sibling is built on Qwen3 (verified: MTEB metadata). |
| nomic-embed-text-v1.5 / v2-moe | Nomic, US | 137M / 475M (verified) | Apache-2.0 (verified) | Nomic's own BERT, but its training data was filtered and hard negatives mined with Alibaba's gte-base; v2 used Stella (Qwen2) and BGE-M3 (not verified: [arXiv 2402.01613](https://arxiv.org/abs/2402.01613), [2502.07972](https://arxiv.org/abs/2502.07972)) | not in the table | **Fail** (builder's reading: Chinese models in the training pipeline; Blue can overrule). |
| nomic-embed-code | Nomic, US | 7.07B (verified) | Apache-2.0 | Qwen2.5-Coder-7B (not verified: card's `base_model`) | – | **Fail**: Qwen base. |
| snowflake-arctic-embed-m-v2.0 / l-v2.0 | Snowflake, US | 305M / 568M (verified) | Apache-2.0 | Alibaba's gte-multilingual-base / BAAI's bge-m3-retromae (verified: MTEB metadata) | 58.4 (m; verified) | **Fail**: China-origin starting weights. |
| NV-Embed-v2, llama-embed-nemotron-8b | NVIDIA, US | about 7.5 to 7.9B (verified) | non-commercial (verified for NV-Embed-v2: CC-BY-NC-4.0) | Mistral-7B / Llama 3.1 | – | Fail on licence, and near the 16 GB limit. |

Not candidates: Alibaba GTE, BAAI BGE, Stella and IEIT Yuan (China); mixedbread and Jina (not US);
Gemini Embedding (paid API).

**Runtimes on Windows.** IBM publishes and tests GGUF files of Granite R2 with llama.cpp (verified:
[IBM GGUF README](https://github.com/IBM/gguf/blob/main/README.md)), so `llama-server --embeddings`
on the GPU, bound to `127.0.0.1`, can serve basic-memory's `openai` provider (builder's reading). No
official Ollama tag exists for Granite R2 (not verified: ollama.com was blocked).
EmbeddingGemma-300m has an official Ollama tag `embeddinggemma` (not verified:
[ollama.com/library/embeddinggemma](https://ollama.com/library/embeddinggemma)). fastembed also lists
Granite small R2 and EmbeddingGemma for CPU use (verified: fastembed's model lists).

## What each adds, where it sits in Mako, and the size

| Piece | What it adds that the others don't | Where in Mako | Size |
|---|---|---|---|
| basic-memory | The MCP read and search tools over the vault itself, frontmatter filters, `locked` notes, hybrid search | A separate Python process started by the Composer's and builders' MCP config (stdio), reading the local `mako-vault` clone S48 keeps; S82's "What Mako knows" search | 1.5 days |
| Granite R2 on llama.cpp | Search by meaning on the GPU with a clean US lineage and 8K context (whole notes, no chunking for most) | `llama-server` as a local service on the laptop and H1, loopback only; basic-memory's embedding endpoint | 1 day, with the recall test |
| Graphiti-style fact fields | Facts that know when they were true and where they came from; superseded, never deleted | Frontmatter schema in docs/VAULT-MEMORY.md; checks in S48's nightly tidy (`scripts/vault-memory.js`) | 1 day |
| Letta-style core and archive | A small, locked, always-loaded core; everything else searched | `core/` in the vault, loaded through the vault's CLAUDE.md; size check in the tidy | 0.5 day |

## Proposed 1.1 rows (for the decisions PR; this PR adds no plan rows)

Placement: 1.1, as D-110 in PR #439 puts the brain first (not verified on `main` until #439
merges). These three rows are a split of #439's S90 ("the memory engine"); S89, the brain-structure
pass, is #439's own.

- **Sxx-new-M1, basic-memory as the vault's MCP server.** Sensitive (a new process; it writes to
  Blue's vault). Pin-and-scan basic-memory v1.1.0 (SkillSpector `--no-llm`, China-origin search,
  the lock file's packages); run it unmodified as a separate process; config pins the embedding
  provider, model and dimensions before the first start. basic-memory ignores unknown config keys
  silently (verified: `config_models.py` line 932, `extra="ignore"`), so a misspelt key would leave
  the BAAI default in place: a pre-start check reads basic-memory's effective config and refuses to
  start unless provider, model and dimensions equal the pinned values: provider `openai`,
  `semantic_embedding_api_base` at the local `llama-server`, Granite R2, 768 dimensions (until
  Sxx-new-M2 adds the GPU, M1 starts that same server on the CPU). The pinned model is checked where
  it is served: the GGUF's SHA-256 before `llama-server` loads it. A test fails if fastembed's cache
  folder (set explicitly; `cache_dir`, `fastembed_provider.py` line 62) is missing or holds any
  `BAAI/*` model; it is never required to hold the pinned model, which fastembed doesn't serve; first run on a copy of the vault, then one reviewed "add permalinks" commit; read-only tool
  list for every agent except the S48 note writer; `core/` notes locked. Done when the Composer and
  a builder pane find a planted note by keyword and by meaning, and no BAAI file exists. 1.5 days.
  Needs S48 merged.
- **Sxx-new-M2, local embeddings on the RTX 5080.** Sensitive (a network listener, loopback only).
  llama.cpp `llama-server --embeddings` with IBM's Granite R2 GGUF (pinned by SHA-256), started at
  sign-in, bound to `127.0.0.1`. When the GPU is unavailable, the same Granite R2 GGUF runs on
  the CPU through `llama-server` (same model, same vectors, no re-index; a different model would
  not match the index). When no embedding server answers, search falls to keyword only, shown in
  "What Mako knows", never silent: basic-memory has a keyword-only fallback
  (`services/search_service.py` line 752) and a transient-error type for an unreachable embedding
  provider (`repository/semantic_errors.py`), but whether a search result tells the caller is not
  verified, so the row's done-when includes stopping the server and showing the notice. A recall test of 30 to 50 queries from
  Blue's vault (kept in the private vault, never this repo) compares Granite R2 with
  EmbeddingGemma-300m; the better recall@10 wins. 1 day. Needs Sxx-new-M1.
- **Sxx-new-M3, dated facts and the core.** The fact-note schema above in docs/VAULT-MEMORY.md; S48's
  tidy validates it and lists overlapping facts for a Claude session to settle; the `core/` folder,
  its 8 KB cap and its loading. 1.5 days. Needs S48 merged.

Total: about 4 build days (builder's reading).

## Verdicts

- **basic-memory: ADOPT** as a separate, unmodified, pinned process, with the embedding model
  changed before the first start. 🤖 builder's default (D-090). It matches Blue's direction; the
  BAAI default and the permalink rewrite are handled by configuration and a first-run-on-a-copy
  step.
- **Graphiti: PATTERN-MINE** the `EntityEdge` fields into frontmatter; never run Graphiti or its
  databases. 🤖 builder's default (D-090).
- **Letta: PATTERN-MINE** the core, archive and recall split. 🤖 builder's default (D-090).
- **D-120, D-121 (2026-12-07):** basic-memory's Markdown format is the one main source for the brain
  (S48, S89, S90). Its borrowed parts: Graphiti's `EntityEdge` fields (fact, episodes as the source,
  `valid_at`, `invalid_at`, `expired_at`) at `736cc2a`; Letta's core, archive and recall split at
  `8816d3a`; and GBrain's trust tier per fact (where a fact came from: "confirmed by you", "your
  notes", "tool data" or untrusted outside text), from `docs/guides/memory-trust.md` in
  garrytan/gbrain (MIT) at `af096d47f4e93cebd622a8d2aca139ccc058caca`. The same page's flag on text
  that reads like instructions to an agent is reference only: an injection check is a security path
  (D-121), which S92 to S94 own (🤖 builder's default, D-090; D-121 (1) gives GBrain one listed
  part). Measured test before S89 ships, GBrain's own baseline
  idea (`docs/guides/what-youd-build.md` at `29663f43`: "try those on your own questions first"):
  the same 20 questions from Blue's past chats answered by a plain search of the vault (grep and
  read) and from the vault after the pass; it ships only if answers that are right and cite a
  source are at least as many. (These commits are as relayed from the 2026-12-07 audit, not
  verified in this session; S89's PR checks them at its depth check.)
- **IBM granite-embedding-english-r2: ADOPT** as the default model, **EmbeddingGemma-300m:
  PROTOTYPE** as the alternative candidate in Sxx-new-M2's recall test. 🤖 builder's default (D-090).
- **Nomic, Snowflake Arctic v2, Harrier: not used** (China-origin lineage or unclear). 🤖 builder's
  default (D-090); Blue can overrule on Nomic, whose only China link is in data filtering.
- **txtai: fallback** if basic-memory fails Sxx-new-M1. **server-memory, Khoj, Smart Connections,
  Cognee, mem0: not used.** 🤖 builder's default (D-090).

## Still to verify (before Sxx-new-M1 installs anything)

- Basic Machines' country (a US state business registry, or ask the maker).
- What a search returns when the embedding server is down (Sxx-new-M2 stops it and looks).
- Each "not verified" model claim on its Hugging Face card, once huggingface.co is reachable: the
  base model and teachers of Granite R2 and EmbeddingGemma, and the current Gemma Terms of Use text.
- That the AGPL's network clause does not apply to an unmodified copy used only by Blue (builder's
  reading: section 13 applies to a *modified* program offered to users over a network; Mako neither
  modifies it nor serves it to others).
