# Agent runtime for staff bots and agent jobs

Date: 2026-12-15

Question: which agent runtime should school-os use for its staff bots and agent jobs?

Feeds [#398](https://github.com/Today20092/school-os/issues/398) (staff channels, bots and workflows) and [#482](https://github.com/Today20092/school-os/issues/482) (agent worker on a school-owned mini PC). Workflow durability (pg-boss, Effect 4 or DBOS) is [#416](https://github.com/Today20092/school-os/issues/416); this note does not redo it.

The setting, from #482: school-os puts agent jobs on its pg-boss queue ([ADR 0010](../adr/0010-typescript-backend.md)). A Linux mini PC claims a job over outbound HTTPS with a lease, runs it in a throwaway container, posts progress to the job's thread and uploads the result. It has no database access and one revocable scoped token. Models stay hosted: Claude, Gemini and OpenAI. Example jobs: a print-ready weekly memo PDF ([#481](https://github.com/Today20092/school-os/issues/481)), a newsletter, docx and spreadsheet files, scripts, ArtCraft-type tools, `@Assistant` replies that stream into a staff thread, and a pause for the principal's approval.

Versions and dates are from npm and GitHub releases on 2026-12-15.

## Could not verify

- None of the runtimes was run. Streaming, approval and container behaviour come from docs, not from a test job on a Linux box.
- Whether Codex CLI can drive Claude or Gemini models. Its docs show only providers that speak OpenAI's Responses API.
- Whether a Docker image that school-os ships may include the Claude Agent SDK's bundled binary. Its licence is "All rights reserved", under Anthropic's Commercial Terms. This note does not give legal advice.
- The Anthropic Commercial Terms and the Google One Additional Terms were not read in full; only the Claude Code legal page, the Consumer Terms and the Gemini CLI terms page were.
- Whether Claude for Education or ChatGPT Edu plans change any of the subscription rules below. No source found covers them.
- Whether Codex access tokens work on ChatGPT Edu workspaces. The docs name only Business and Enterprise.
- The Antigravity CLI (Google's successor for personal Gemini plans): its terms and headless mode were not checked.
- TanStack AI's `@tanstack/ai-skills` package: only its npm description was read.
- ArtCraft on headless Linux is still untested (#482).

## The two kinds of candidate

- **Frameworks** give a model-calling loop with tools. We write the tools with "hands" (shell, files) or take a sandbox package: Vercel AI SDK, TanStack AI, Mastra, OpenAI Agents SDK.
- **Harnesses** are finished coding agents that already read, write, run shell commands and load skills. We start them headless inside the container: Claude Agent SDK and Claude Code, Codex CLI and SDK, Gemini CLI, Hermes Agent.

## Frameworks

### Vercel AI SDK

- `ai@7.1.7`, released 2026-12-15, by Vercel. Apache-2.0 ([LICENSE](https://raw.githubusercontent.com/vercel/ai/main/LICENSE), [releases](https://github.com/vercel/ai/releases)).
- Providers: `@ai-sdk/anthropic`, `@ai-sdk/google` and `@ai-sdk/openai`, all Apache-2.0. One job can switch model per call.
- The loop is `ToolLoopAgent`. `HarnessAgent` runs a ready-made harness (Claude Code, Codex, others) behind the same interface ([agents overview](https://ai-sdk.dev/docs/agents/overview)).
- Hands: no built-in shell. `bash-tool` (MIT, vercel-labs) gives `bash`, `readFile` and `writeFile` over just-bash or Vercel Sandbox ([npm](https://registry.npmjs.org/bash-tool)). Anthropic's bash and text-editor tools run through our own `execute` function ([Anthropic provider](https://ai-sdk.dev/providers/ai-sdk-providers/anthropic)).
- The harness and sandbox packages (`@ai-sdk/harness` 1.0.211, `@ai-sdk/sandbox-vercel`, `@ai-sdk/sandbox-just-bash`) are marked "experimental… may have breaking changes" ([harnesses](https://ai-sdk.dev/docs/ai-sdk-harnesses)). Docker exists only as a community package.
- Approval: the `toolApproval` option on `streamText` and `ToolLoopAgent`; the client answers with an `approvalId` and `approved` ([tool calling](https://ai-sdk.dev/docs/ai-sdk-core/tools-and-tool-calling)).
- Durability: `WorkflowAgent` (`@ai-sdk/workflow`, on `workflow@5`) makes each tool call a durable step, and an approval "survives process restarts" ([WorkflowAgent](https://ai-sdk.dev/docs/agents/workflow-agent)). It has a Postgres backend ([deploying](https://workflow-sdk.dev/docs/deploying)). It overlaps with pg-boss and #416.
- Skills: `HarnessAgent` takes skills (agentskills.io shape) ([skills](https://ai-sdk.dev/docs/ai-sdk-harnesses/skills)); `ToolLoopAgent` has none. MCP: `@ai-sdk/mcp`.

### TanStack AI

- `@tanstack/ai@1.13.1`, released 2026-12-09, by TanStack. MIT ([LICENSE](https://raw.githubusercontent.com/TanStack/ai/main/LICENSE)).
- Providers: `@tanstack/ai-anthropic`, `@tanstack/ai-gemini`, `@tanstack/ai-openai` ([npm](https://registry.npmjs.org/-/v1/search?text=@tanstack/ai)).
- Hands: `@tanstack/ai-sandbox` gives a filesystem and shell, and `@tanstack/ai-sandbox-docker` provides `dockerSandbox()`. Harness adapters for Claude Code, Codex and others need a sandbox ([sandbox](https://tanstack.com/ai/latest/docs/sandbox/overview)). `@tanstack/ai-harness` is still 0.8.0.
- Streaming over server-sent events. Approval: `needsApproval: true` on a tool; the run ends with an interrupt and the client continues with `resolveInterrupt` ([tool approval](https://tanstack.com/ai/latest/docs/tools/tool-approval)).
- Persistence (`@tanstack/ai-persistence`) documents only an in-memory adapter, so PostgreSQL needs our own adapter ([persistence](https://tanstack.com/ai/latest/docs/persistence/overview)).
- Skills: `@tanstack/ai-skills` ("Portable Agent Skills (SKILL.md)" on npm). MCP: `@tanstack/ai-mcp`. Memory: `@tanstack/ai-memory`.

### Mastra

- `@mastra/core@1.89.0`, released 2026-12-09 ([releases](https://github.com/mastra-ai/mastra/releases)). Apache-2.0, except every `ee/` folder, which is under the "Mastra Enterprise Edition License 2.0": production use needs a written agreement and a licence key ([LICENSE.md](https://raw.githubusercontent.com/mastra-ai/mastra/main/LICENSE.md), [ee/LICENSE](https://raw.githubusercontent.com/mastra-ai/mastra/main/ee/LICENSE)). Not open source in those folders.
- Providers: model strings such as `anthropic/…`, `google/…`, `openai/…`, or AI SDK providers ([models](https://mastra.ai/models)).
- Hands: a Workspace gives file tools and `execute_command`, with sandboxes `LocalSandbox`, `@mastra/docker`, E2B and Daytona. Each workspace tool can require approval ([workspace](https://mastra.ai/docs/workspace/overview)).
- Streaming chunks include `tool-call-approval`, `tool-call-suspended` and `tool-call-resumed`. Approval survives a restart only with storage, and resumed tools "may run side effects twice" ([agent approval](https://mastra.ai/docs/agents/agent-approval)). Workflows suspend and resume with snapshots in PostgreSQL (`@mastra/pg`) ([suspend and resume](https://mastra.ai/docs/workflows/suspend-and-resume)).
- Skills: SKILL.md files under the Agent Skills spec ([skills](https://mastra.ai/docs/workspace/skills)). MCP and memory packages exist.
- It is a whole framework (agents, workflows, memory, storage). Much of it overlaps with pg-boss, Drizzle and #416.

### OpenAI Agents SDK (TypeScript)

- `@openai/agents@0.23.2`, released 2026-12-09, by OpenAI. MIT ([LICENSE](https://raw.githubusercontent.com/openai/openai-agents-js/main/LICENSE)). Still 0.x.
- Claude and Gemini only through the AI SDK adapter, which the docs call "still in beta" ([AI SDK extension](https://openai.github.io/openai-agents-js/extensions/ai-sdk/)).
- Hands: `shellTool()`, `applyPatchTool()`, `computerTool()` ([tools](https://openai.github.io/openai-agents-js/guides/tools/)), and a `DockerSandboxClient` ([sandbox clients](https://openai.github.io/openai-agents-js/guides/sandbox-agents/clients/)).
- Approval: paused tool calls arrive in `result.interruptions`; the state saves with `toString()` and restores with `RunState.fromString()`. The docs warn that restoring "does not verify who submitted the data" ([human in the loop](https://openai.github.io/openai-agents-js/guides/human-in-the-loop/)).
- MCP over stdio and Streamable HTTP, with any model ([MCP](https://openai.github.io/openai-agents-js/guides/mcp/)).

## Harnesses

### Claude Agent SDK and Claude Code headless

- `@anthropic-ai/claude-agent-sdk@0.3.348`, published 2026-12-15, by Anthropic ([npm](https://registry.npmjs.org/@anthropic-ai/claude-agent-sdk/latest)). It bundles a native Claude Code binary for Linux x64 and arm64 ([hosting](https://code.claude.com/docs/en/agent-sdk/hosting)).
- Licence: "© Anthropic PBC. All rights reserved. Use is subject to Anthropic's Commercial Terms of Service" ([LICENSE.md](https://github.com/anthropics/claude-agent-sdk-typescript/blob/main/LICENSE.md)). Not open source. Running it inside a product "requires agreeing to our Commercial Terms", and "The Claude Code binary must not be modified" ([legal and compliance](https://code.claude.com/docs/en/legal-and-compliance)). School-os could call it, but each school would accept those terms, and school-os should not vendor it.
- Hands: built-in tools read, write and edit files, run commands and search the web. Hooks, subagents, sessions that resume or fork, Skills, CLAUDE.md memory, plugins and MCP ([overview](https://code.claude.com/docs/en/agent-sdk/overview)).
- Approval: permission modes plus a `canUseTool` callback; `dontAsk` is "a hard deny for each call that would otherwise prompt" ([permissions](https://code.claude.com/docs/en/agent-sdk/permissions)).
- Containers: the hosting guide recommends "Create a container for each user task and destroy it", about "1 GiB RAM, 5 GiB disk, and 1 CPU per agent", outbound HTTPS through an egress proxy, and `maxTurns` because sessions have no timeout ([hosting](https://code.claude.com/docs/en/agent-sdk/hosting)). This matches #482.
- Headless CLI: `claude -p --output-format stream-json`; "`--bare` is the recommended mode for scripted and SDK calls" ([headless](https://code.claude.com/docs/en/headless)).
- Claude only. Anthropic "doesn't support routing Claude Code to non-Claude models through any gateway" ([LLM gateway](https://code.claude.com/docs/en/llm-gateway)).

### Codex CLI and Codex SDK

- `rust-v0.178.0` and `@openai/codex-sdk@0.178.0`, released 2026-12-15, by OpenAI. Apache-2.0, mostly Rust ([repo](https://github.com/openai/codex), [releases](https://github.com/openai/codex/releases)).
- The TypeScript SDK "spawns the CLI and exchanges JSONL events over stdin/stdout", with `runStreamed()` and `resumeThread()` ([SDK](https://github.com/openai/codex/tree/main/sdk/typescript)). `codex exec --json` emits `thread.started`, `turn.*`, `item.*` and `error`, and runs "in a read-only sandbox" by default ([non-interactive mode](https://learn.chatgpt.com/docs/non-interactive-mode.md)).
- Settings: `sandbox_mode`, `approval_policy`, `mcp_servers`, AGENTS.md ([config reference](https://learn.chatgpt.com/docs/config-file/config-reference.md)). Skills are SKILL.md folders under `.agents/skills` ([skills](https://developers.openai.com/codex/skills.md)).
- Other models only through `model_providers` that speak the Responses API ("`responses` is the only supported value") ([config reference](https://learn.chatgpt.com/docs/config-file/config-reference.md)). In practice it is an OpenAI harness.

### Gemini CLI

- v0.74.0, released 2026-12-15, by Google. Apache-2.0, TypeScript, Node 20+ ([releases](https://github.com/google-gemini/gemini-cli/releases)).
- Headless `-p` with `--output-format stream-json`, a Docker or Podman sandbox ([sandbox](https://github.com/google-gemini/gemini-cli/blob/main/docs/cli/sandbox.md)), approval modes, MCP, GEMINI.md, and Agent Skills in `.gemini/skills/` or `.agents/skills/` ([skills](https://github.com/google-gemini/gemini-cli/blob/main/docs/cli/skills.md)).
- Its README now says it is "Designed for Gemini Code Assist Standard / Enterprise licenses", that "Free individual access and Google AI Pro / Ultra (Google One) moved to Antigravity CLI on June 18, 2026", and that it is "Not tuned for the Gemini 4 series" ([README](https://github.com/google-gemini/gemini-cli/blob/main/README.md)). Gemini models only.

### Hermes Agent

- `NousResearch/hermes-agent`: "The self-improving AI agent built by Nous Research". MIT, Python with a Node TUI. v1.0.0 on 2026-12-08; latest stable v1.0.4 on 2026-12-14 ([repo](https://github.com/NousResearch/hermes-agent)).
- Providers: OpenRouter, OpenAI, Anthropic, Gemini, Vertex, Azure and custom endpoints ([providers](https://github.com/NousResearch/hermes-agent/blob/main/apps/docs/content/en/integrations/providers.md)). Provider-neutral.
- Hands: "Six built-in terminal backends — local, Docker, SSH, Modal, Daytona, and Vercel Sandbox" (README). Skills follow agentskills.io and it writes its own skills after hard tasks. Memory is MEMORY.md (2,200 characters) and USER.md ([memory](https://github.com/NousResearch/hermes-agent/blob/main/apps/docs/content/en/user-guide/features/memory.md)). MCP, cron and chat gateways (Telegram, Slack, WhatsApp, email).
- Approvals: `approvals.mode: smart | manual | off`; headless runs deny dangerous commands by default ([security](https://github.com/NousResearch/hermes-agent/blob/main/apps/docs/content/en/user-guide/security.md)).
- Embedding: ACP over stdio, a JSON-RPC gateway, or an OpenAI-compatible HTTP API that "gives full access to hermes-agent's toolset, including terminal commands" ([programmatic integration](https://github.com/NousResearch/hermes-agent/blob/main/apps/docs/content/en/developer-guide/programmatic-integration.md)). Multi-user means separate "profiles" on one machine ([profiles](https://github.com/NousResearch/hermes-agent/blob/main/apps/docs/content/en/user-guide/profiles.md)); no school roles.
- It owns the things school-os already owns: memory, skills, scheduling, chat delivery. It adds a Python service.

## Paying for models: API keys or subscriptions

Short answer: a shared worker that runs jobs for many staff needs API keys (or cloud credentials) owned by the school. No vendor allows one person's consumer plan to serve a multi-user job queue.

**Anthropic.**

- Legal page: "Anthropic does not permit third-party developers to offer Claude.ai login into their own applications, or to route requests through Free, Pro, Max, or Ultra plan credentials on behalf of their users" ([legal and compliance](https://code.claude.com/docs/en/legal-and-compliance)).
- Same page: "Advertised usage limits for Pro, Max, and Ultra plans assume ordinary, individual usage of Claude Code and the Agent SDK."
- Same page, what is allowed: configuring an API key "in a development environment, secrets manager, or machine image for use by the customer's own authorized users — provided the resulting usage is billed to the key owner". A school's own key used by its own staff fits this.
- Consumer Terms forbid access "through automated or non-human means, whether through a bot, script, or otherwise", except "via an Anthropic API Key or where we otherwise explicitly permit it" ([Consumer Terms](https://www.anthropic.com/legal/consumer-terms)).
- A cost lever: Max, Ultra and Team plans include monthly API credits that work "with an API key from your linked Claude Console organization", including the Agent SDK. Max gets $100 a month; Pro gets none; unused credits expire each cycle ([support article](https://support.claude.com/en/articles/17154008-monthly-api-credits-for-max-ultra-and-team-plans)).

**OpenAI.**

- Terms of Use: "You may not share your account credentials or make your account available to anyone else", and no "Automatically or programmatically extract data or Output" ([Terms of Use](https://openai.com/policies/terms-of-use/)).
- Services Agreement 3.2: "End User Accounts may only be provisioned to, registered for, and used by, a single End User" ([Services Agreement](https://openai.com/policies/services-agreement/)).
- Codex auth: "API keys are still the recommended default for automation" ([auth](https://learn.chatgpt.com/docs/auth)). The ChatGPT sign-in guide for CI says "The right way to authenticate automation is with an API key" and "Do not share the same file across concurrent jobs or multiple machines" ([CI auth](https://learn.chatgpt.com/docs/auth/ci-cd-auth.md)).
- Codex access tokens exist for "ChatGPT Business and Enterprise workspaces", for "trusted non-interactive local workflows", one per workflow owner ([access tokens](https://learn.chatgpt.com/docs/enterprise/access-tokens.md)). That is per person, not a shared school queue.
- Pricing: "API-key sessions use separate API pricing, not your ChatGPT allowance" ([pricing](https://learn.chatgpt.com/docs/pricing)).

**Google.**

- Gemini CLI no longer serves Google AI Pro or Ultra, and "Gemini CLI will remain accessible via paid Gemini and Gemini Enterprise Agent Platform API keys" ([Google blog, 2026-05-19](https://developers.googleblog.com/an-important-update-transitioning-gemini-cli-to-antigravity-cli/)).
- Terms page: "Directly accessing the services powering Gemini CLI … using third-party software, tools, or services … is a violation of applicable terms and policies" ([terms and privacy](https://github.com/google-gemini/gemini-cli/blob/main/docs/resources/tos-privacy.md)).
- Hermes's "Sign in with Google (AI Ultra)" path runs under the Gemini API Unpaid Services Terms, where prompts may be logged for model improvement ([Hermes Gemini guide](https://github.com/NousResearch/hermes-agent/blob/main/apps/docs/content/en/guides/google-gemini.md)). That breaks the no-training rule in [privacy rules](../privacy.md).

So the cheapest allowed route is one school-owned API key per vendor with a spend cap, plus the monthly Console credits if the school already pays for a Max or Team plan. Free Gemini API keys are out for school data, because the unpaid terms let Google log prompts for model improvement.

## Comparison

| | Kind | Licence | Latest (2026-12-15) | Claude, Gemini, OpenAI in one job | Hands in a container | Approval | Skills as SKILL.md | MCP |
|---|---|---|---|---|---|---|---|---|
| Vercel AI SDK | Framework (TS) | Apache-2.0 | 7.1.7 | Yes | `bash-tool`; sandbox and harness packages experimental | `toolApproval` | Harness only | Yes |
| TanStack AI | Framework (TS) | MIT | 1.13.1 | Yes | `ai-sandbox-docker` | Interrupts, `needsApproval` | Yes (package) | Yes |
| Mastra | Framework (TS) | Apache-2.0, `ee/` not open | 1.89.0 | Yes | Workspace + `@mastra/docker` | Suspend and resume | Yes | Yes |
| OpenAI Agents SDK | Framework (TS) | MIT | 0.23.2 | Others via beta adapter | Shell tool, Docker client | `interruptions`, `RunState` | Partial | Yes |
| Claude Agent SDK | Harness (TS + binary) | Proprietary, Commercial Terms | 0.3.348 | Claude only | Built in, best documented | `canUseTool`, hooks | Yes | Yes |
| Codex CLI / SDK | Harness (Rust, TS SDK) | Apache-2.0 | 0.178.0 | OpenAI (Responses API) only | Built in, own sandbox | `approval_policy` | Yes | Yes |
| Gemini CLI | Harness (TS) | Apache-2.0 | 0.74.0 | Gemini only; enterprise or paid key | Built in, Docker sandbox | Approval modes | Yes | Yes |
| Hermes Agent | Harness (Python) | MIT | 1.0.4 | Yes | Docker and others | `approvals.mode` | Yes | Yes |

Every candidate streams events. None knows school roles; school-os enforces them before a job starts.

## How thin the school-os seam can be

The worker can hide every candidate behind one function:

```ts
runJob(job: AgentJob, ctx: { files; skills; token }): AsyncIterable<JobEvent>
```

`JobEvent` is a small union (`text`, `step`, `file`, `needsApproval`, `done`, `failed`). The worker turns each event into a thread post or an upload through the scoped token. Each engine adapter is one file that maps its stream to `JobEvent`.

Three things stay in school-os, not in the runtime:

- **Durability.** The pg-boss lease from #482 already returns a crashed job to the queue. A framework's own durable store (AI SDK `WorkflowAgent`, Mastra storage, TanStack persistence) would be a second source of truth, and the container is thrown away anyway. Multi-day waits belong to #416.
- **Approval.** When a job reaches a step that needs approval, it uploads its draft and ends with `needsApproval`. School-os shows the draft to the principal. Approving queues a new job (for example "publish"). Nothing waits inside a container.
- **Skills and memory.** The school edits SKILL.md files and memory in school-os, which mounts them into the container per job. The Agent Skills format is read by Claude, Codex, Gemini CLI, Hermes, Mastra and TanStack AI, so the files outlive any one runtime.

## Recommendation

Recommendation only; the decision is made on #398 and #482.

1. **Use the hybrid.** School-os owns threads, roles, approval, the queue and the lease. The worker is a small TypeScript process that runs `runJob` inside a throwaway container. Keep the seam above so the engine can change per job.
2. **Default engine: Vercel AI SDK's stable core** (`ToolLoopAgent` with the Anthropic, Google and OpenAI providers). It is Apache-2.0, the most mature, and lets one job mix vendors. Give it hands with our own small tools (shell and files inside the container, which is already the sandbox), not its experimental sandbox and harness packages. Do not use `WorkflowAgent`; pg-boss and #416 cover durability.
3. **Runner-up: TanStack AI.** MIT, 1.x, with a Docker sandbox, SKILL.md and MCP packages, and it fits our TanStack front end. Re-check it when the first job is built; the seam makes a switch cheap.
4. **Allow the Claude Agent SDK as an optional engine** for jobs that need a strong file-and-shell agent (building a PDF from many files, editing docx). Install it in the worker image at setup, do not vendor it, and run it on the school's own API key. Each school accepts Anthropic's Commercial Terms. Codex SDK can be a second optional engine on the same terms (OpenAI key).
5. **Do not adopt** Mastra (it duplicates pg-boss and Drizzle, and its `ee/` folders are not open source), the OpenAI Agents SDK (0.x, other vendors through a beta adapter), Gemini CLI (now for enterprise licences, not tuned for Gemini 4), or Hermes Agent (Python, and it duplicates our memory, skills, scheduling and chat). Keep borrowing Hermes's ideas, as the [Staff Hub note](2026-12-13-staff-assistant-board-and-document-versioning.md) already says.
6. **Billing.** One school-owned API key per vendor, with a spend limit, held on the worker. If the school already pays for Claude Max or Team, link its monthly API credits to that key. Do not run jobs on anyone's consumer login.
7. **First test.** Run the weekly reading-progress report (#482) and then a memo PDF (#481) through the AI SDK engine and through the Claude Agent SDK engine on the mini PC. Measure memory, time, cost per job and lines of adapter code before choosing.
