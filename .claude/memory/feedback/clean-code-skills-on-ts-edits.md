---
name: clean-code-skills-on-ts-edits
description: TS clean-code skills + hooks come from the coders plugin (project scope); hooks must be cross-platform node scripts, never bash or machine paths.
keywords: [clean code, typescript, skills, boy-scout, clean-tests, hook, ts edits, coders plugin, cross-platform, git bash, windows, linux, mac]
source: Vytenis Kuciauskas
updated: 2026-11-30
---

### Rule / Fact

Before editing TypeScript, invoke `coders:typescript-clean-code` and `coders:boy-scout`; add `coders:clean-tests` for test files and `coders:clean-names` / `clean-functions` / `clean-comments` / `clean-general` as the change calls for.

The skills and hooks are delivered by the `coders` plugin (github.com/FDiskas/claude-plugin), enabled in the project `.claude/settings.json` via `extraKnownMarketplaces` + `enabledPlugins`. Do not vendor them back into `.claude/skills/` or `.claude/hooks/`.

Hooks and tooling config must work unchanged on Windows, Linux and macOS: run them as `"command": "node"` with `"args": [...]`, never as bash/`.sh` scripts, and never commit or recommend machine-specific paths or env vars (e.g. `CLAUDE_CODE_GIT_BASH_PATH`).

### Why

The team develops on Windows, Linux and Mac. A bash `.sh` PreToolUse hook blocked every Edit/Write on a Windows machine where Claude Code could not locate Git Bash; a per-machine Git Bash path was rejected because it does not carry over to other developers.

### How to apply

- New or changed hooks: Node script + `args`, using `${CLAUDE_PLUGIN_ROOT}` or `$CLAUDE_PROJECT_DIR`-relative paths.
- "Git Bash wasn't found" on Windows: look for a bash-based hook command and port it to Node, not the machine setup.
- Keep cleanups proportional to the task; the repo's own conventions win over the book rules when they conflict. Complements [[boy-scout-rule]].
