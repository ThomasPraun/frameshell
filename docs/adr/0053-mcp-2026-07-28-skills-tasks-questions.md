---
status: accepted
---

# MCP 2026-07-28: skills, tasks and questions to the person

Extends SPEC decision 20 and §7b; reverses nothing. The owner asked for it on 2026-12-24: use the new MCP features so an AI understands how to operate Frameshell.

## Context (verified)

- Protocol revision 2026-07-28 has no `initialize`: every request carries the client's name and capabilities. Skills and tasks are extensions a client declares. A question to the person is a result (`input_required`) that the client answers by calling again.
- The TypeScript SDK 2 (`@modelcontextprotocol/server`, `@modelcontextprotocol/client`) serves both that revision and the `initialize` ones from one stdio process.
- Claude Code speaks 2026-07-28 on stdio since 2.1.323, tasks since 2.1.304 and skills since 2.1.331 (terminal, VS Code, desktop app sessions). It does not load skills with `claude -p`, nor for servers of `claude_desktop_config.json`, which get no tasks either.
- Claude Code takes channel events (ADR 0025) only from connections of the earlier protocol.
- Claude Code before 2.1.296 cuts server instructions at 2,048 characters, later ones at 4,096. The old text named the skill at its very end, past the first limit.

## Decision

1. **Both protocols from one server.** The client's first message picks. With `--channel` the server speaks only the earlier one.
2. **Skills derived, never copied.** The core skill is `skill://frameshell/SKILL.md`; ten kinds of work (`make-reel`, `multicam`, `motion-film`...) are skills of their own, built at startup from the core skill's reference files (`WORK_SKILLS` in `packages/mcp/src/work-skills.ts` holds only name, description and source). `frameshell://skill` stays for clients without the extension.
3. **Tasks for work that takes minutes** (`LONG_RUNNING` in `packages/mcp/src/tool-facts.ts`), only for clients that declare tasks. A call done within 1.5 s answers as always. `render` and `batch_render` in a task end when their files do, and canceling the task cancels their jobs. Other canceled work ends in the daemon and its result is dropped.
4. **The person is asked by the server** when the client can show a form: before `project_trust` (trust), `plugin_install` and `binaries_remove`, and when the daemon answers `ConfirmationRequired` or `ConfirmationStale`. Their yes repeats the call with `yes` and the exact `confirmation`. Nothing is asked about what `revert` or a new render brings back.
5. **Annotations on every tool** (`readOnlyHint`, `destructiveHint`, `openWorldHint`, `title`). A test fails when a new method is not classified.
6. **`job.cancel` also cancels exports** (kind `render`), so a canceled task can stop its render.

## Consequences

- A client that declares forms but closes them unseen (an unattended run) can no longer trust plugins, install them or remove downloads through MCP: the tool says to do it in the app. A closed cost question gives the model the daemon's refusal, as before.
- Clients without forms, skills or tasks see the behaviour they had.
- Not used: `outputSchema` (it would repeat every result), file uploads (a local server reads the disk), the events extension, and plugin skills over MCP.
