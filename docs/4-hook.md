# Hooks in Kiro

A hook runs a shell command or an agent prompt automatically when an event happens in a Kiro session, such as the agent saving a file, calling a tool, or finishing a turn. You define the trigger and the action, and Kiro runs it. Hooks work in the IDE, CLI (v3) and Web.

Official docs: 
- [Hooks](https://kiro.dev/docs/hooks.md)
- [Hook types](https://kiro.dev/docs/hooks/types.md)
- [Hook actions](https://kiro.dev/docs/hooks/actions.md)
- [Examples](https://kiro.dev/docs/hooks/examples.md).

## Where hooks live

| Scope | Path | Notes |
|---|---|---|
| Workspace | `.kiro/hooks/<name>.json` | Any `.json` name works. Use kebab-case. One file can hold several hooks. |
| Global (CLI v3) | `~/.kiro/hooks/` | Runs in every workspace, alongside workspace hooks. |
| Agent profile (CLI v3) | `hooks` array in the agent config | Scoped to that profile. |

Hooks activate when a session starts. There is no registration step.

## Schema

```json
{
  "version": "v1",
  "hooks": [
    {
      "name": "example",
      "trigger": "PostFileSave",
      "matcher": "\\.(ts|tsx)$",
      "action": { "type": "command", "command": "npx eslint --fix" }
    }
  ]
}
```

| Field | Required | Meaning |
|---|---|---|
| `version` | Yes | Always `"v1"`. |
| `hooks[].name` | Yes | Identifier. |
| `hooks[].trigger` | Yes | Event name, PascalCase. |
| `hooks[].matcher` | No | Regex on the file path for file triggers. Tool selector or regex on the tool ID for tool triggers. Default: always match. |
| `hooks[].action.type` | Yes | `command` or `agent`. |
| `hooks[].action.command` / `.prompt` | Conditional | Required for the matching action type. |
| `hooks[].timeout` | No | Seconds, default 60, `0` = none. Command actions only. |
| `hooks[].enabled` | No | `false` disables the hook without deleting it. |

## Triggers

| Trigger | Fires when | Can block? |
|---|---|:-:|
| `SessionStart` | A session begins. | No |
| `UserPromptSubmit` | You send a prompt. | Yes |
| `PreToolUse` | Before a tool runs. | Yes |
| `PostToolUse` | After a tool runs. | No (can report a finding) |
| `Stop` | The agent finishes its turn. | No (can ask for another turn) |
| `PostFileCreate` / `PostFileSave` / `PostFileDelete` | The agent creates, saves or deletes a matching file. | No |
| `PreTaskExec` / `PostTaskExec` | Before or after a spec task. | Pre: Yes |

File triggers fire only for changes the agent makes. Your manual editor saves do not fire them. CLI v3 also has `SessionEnd`, `PreCompact`, `PostCompact`, `PermissionRequest` and `SubagentStop`. File and task triggers are not available in Web.

## Actions

| | `command` | `agent` |
|---|---|---|
| What it does | Runs a shell command in the project root. Event JSON arrives on STDIN. | Injects a prompt into the conversation. |
| Cost | No credits. Local and fast. | Starts an agent loop and uses credits. |
| Best for | Deterministic checks: lint, format, block, log. | Judgment work written in natural language. |
| Can block | Yes, by exit code 2 or JSON output on blocking triggers. | No |

## Example: propose a split when a saved file exceeds 500 lines

Goal: after the agent saves a source file with more than 500 lines, the agent proposes how to split it. It does not edit anything until you approve. This enforces the 500-line rule in this repo.

Save as `.kiro/hooks/split-large-files.json`:

```json
{
  "version": "v1",
  "hooks": [
    {
      "name": "Propose split for files over 500 lines",
      "description": "After a save, run wc -l on the file. If it has more than 500 lines, propose a split.",
      "trigger": "PostFileSave",
      "matcher": "(^|/)(js|tests|infra)/.*\\.(js|mjs|ts|py|yaml)$",
      "action": {
        "type": "agent",
        "prompt": "A file was just saved. Run `wc -l` on that file. If it has more than 500 lines, do NOT edit it. Propose a split instead: list the new file names, what each one owns, and which functions or sections move where. Then wait for my approval. If it has 500 lines or fewer, do nothing and say nothing."
      }
    }
  ]
}
```

How it behaves:
- `matcher` limits the hook to source folders (`js/`, `tests/`, `infra/`). It skips `node_modules/`, `package-lock.json` and docs.
- The hook proposes only. The prompt tells the agent to wait for approval, so no file is changed on its own.
- The agent action runs on every matching save and uses credits. Narrow the `matcher` if saves are frequent.
- `wc -l` counts all lines, including blanks and comments. The rule says "500 code lines", so the check is slightly stricter than the rule.

### Cheaper alternative: command action, no credits

This version counts lines with a shell command and sends a finding to the agent only when the file is too long. It uses `PostToolUse`, which needs IDE 1.7.25+ or CLI 3.10.3+, and requires `jq`.

```json
{
  "version": "v1",
  "hooks": [
    {
      "name": "Flag files over 500 lines",
      "trigger": "PostToolUse",
      "matcher": "write",
      "action": {
        "type": "command",
        "command": "f=$(jq -r '.tool_input.path // empty'); [ -f \"$f\" ] || exit 0; n=$(wc -l < \"$f\" | tr -d ' '); if [ \"$n\" -gt 500 ]; then jq -n --arg r \"$f has $n lines (limit 500). Propose a split into smaller modules and wait for approval before editing.\" '{decision:\"block\",reason:$r}'; fi; exit 0"
      }
    }
  ]
}
```

| | Agent on `PostFileSave` | Command on `PostToolUse` |
|---|---|---|
| Cost per save | Credits on every matching save | None |
| Line count | Agent runs `wc -l`, so it can vary | Exact, from the shell |
| Quality of the proposal | Written by the agent in the same step | Agent writes it after receiving the finding |
| Needs | Any v1 hook version | Recent version, `jq` |
| Use when | Saves are rare and you want the simplest setup | Saves are frequent or you want a deterministic check |

The `block` decision in `PostToolUse` does not undo the write. The tool has already run. It only passes the `reason` text to the agent.

## Other common hooks

| Goal | Trigger | Action |
|---|---|---|
| Run tests after edits | `PostToolUse`, matcher `write` | command: `npm test` |
| Lint on save | `PostFileSave` | command: `npx eslint --fix` |
| Block secret writes | `PreToolUse`, matcher `write` | command that greps `tool_input` and exits 2 on a match |
| Block deletes | `PreToolUse`, matcher `^delete_file$` | command that exits 2 |
| Log all prompts | `UserPromptSubmit` | command that appends `.prompt` from STDIN to a log |
| Show repo state at start | `SessionStart` | command: `git status` |
| Review before finishing | `Stop` | agent prompt: security or style review of changed files |

## Caveats

- The official docs conflict on the default command timeout (30 s on one page, 60 s on another). Set `timeout` explicitly if it matters.
- I could not confirm from the docs how the saved file path reaches an `agent` action on `PostFileSave`. If the agent asks which file, switch to the command alternative, which reads the path from `tool_input.path`.
- Tool IDs differ between CLI v2 and v3. The `write` category tag works in v3 and avoids hard-coding IDs.
