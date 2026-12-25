# Powers in Kiro

A power is an installable package that bundles MCP tools, skills and steering for one technology, and loads them only when your conversation mentions that technology. Install one from the registry, from a GitHub or GitLab URL, or from a local folder. Powers work in the IDE and Web. In CLI they need v3.

Sources:
- [Powers overview](https://kiro.dev/docs/powers/)
- [Install powers](https://kiro.dev/docs/powers/installation/)
- [Create powers](https://kiro.dev/docs/powers/create/)
- [Powers registry](https://kiro.dev/powers/)
- [Agent Plugins specification](https://agent-plugins.org)

## 1. What it is

A power is a directory that follows the open Agent Plugins format.

```
my-power/
├── plugin.json          # Required. Name, version, description, activation keywords
├── mcp.json             # Optional. MCP servers
├── hooks.json           # Optional. Hook handlers (CLI 3.9.0+, plugin.json schema 1.1.0)
├── dev.kiro/            # Optional. Kiro-only files
│   ├── INSTRUCTIONS.md  #   Overview shown when the power activates
│   └── steering/        #   Steering the power ships
└── skills/              # Optional. Agent Skills
    └── setup/
        ├── SKILL.md
        ├── scripts/
        └── references/
```

How activation works:

1. You send a task.
2. Kiro compares it with the `keywords` of every installed power.
3. Kiro loads only the matching power's tools, skills and steering. When you move to another topic, the first power unloads.

A legacy format (`POWER.md` with front matter) is still accepted. New powers should use `plugin.json`.

### Power vs skill vs steering vs MCP

| | Power | Skill | Steering | MCP server |
|---|---|---|---|---|
| What it is | Package of tools, skills and steering | One portable procedure (`SKILL.md`) | Kiro-specific standing context | Process or endpoint that exposes tools |
| Brings tools | Yes (via `mcp.json`) | No | No | Yes |
| Loads | On keyword match | When the request matches its description | `always`, `auto`, `fileMatch` or `manual` | At startup, all tool definitions |
| Portable to other agents | Yes | Yes | No | Yes |
| Where it lives | Installed by Kiro (outside the repo) | `.kiro/skills/` | `.kiro/steering/` | `.kiro/settings/mcp.json` |

## 2. When to use

| Situation | Use |
|---|---|
| You need a vendor's tools and the know-how to use them correctly (Stripe, Supabase, AWS) | Power |
| Several MCP servers load too many tool definitions up front | Power, so tools load on demand |
| You want to share one workflow across repos or teams | Skill, or a power if tools come with it |
| A rule applies to this repo only (naming, 500-line limit, region) | Steering |
| You only need a tool and no guidance | Plain MCP server in `.kiro/settings/mcp.json` |
| The tool needs per-project config that must travel with the repo | Project MCP server, not a power |

Do not use a power for secrets or project settings. Installed powers are per-user and do not travel with the repository.

### Scenarios

| Scenario | Why a power fits |
|---|---|
| A new teammate must deploy to AWS and has never used CloudFormation | The power ships the CloudFormation skill and the AWS tools together. |
| You work on payments for a week, then on the database | Stripe loads for the first task and unloads for the second. |
| The company publishes an internal toolkit | Put it in a private repo, clone it, and install it from the local folder. |
| You want a one-line convention such as "use ap-southeast-1" | Use steering. A power is too heavy. |

## 3. How to install

| Method | Steps |
|---|---|
| Registry | Powers panel (Ghosty with a lightning bolt) > Available Powers > choose the power > **Install**. Or open [kiro.dev/powers](https://kiro.dev/powers/) and select **Add to Kiro**. |
| GitHub or GitLab | Powers panel > **Add Custom Power** > **Import power from a repository URL** > paste the URL > **Install**. The URL can point to a folder inside a repo. |
| Local folder | Powers panel > **Add Custom Power** > **Import power from a folder** > select the folder that holds `plugin.json`. |
| Update | Powers panel > the power > **Check for updates** > **Install updates**. |

Notes:

- A URL with no branch installs from `main`. If the default branch has another name, open the folder on that branch in the browser and copy that URL.
- Self-hosted GitLab needs its host in the `kiroAgent.powers.trustedGitLabHosts` setting first.
- MCP servers from a `plugin.json` power are managed by Kiro and are not written to `~/.kiro/settings/mcp.json`. Server names get a `power-<power>-<server>` prefix.
- Installed powers are recorded in `~/.kiro/powers/installed.json`.

## 4. Best practices

Using powers:

- Install only the powers you use. Fewer installed powers means fewer unintended activations.
- Read `mcp.json` and any `hooks.json` before installing from a URL. Hook handlers run commands with your user access.
- Check what a power's MCP server can do before you approve its tools. Keep `autoApprove` empty for tools that write or delete.
- Avoid installing a power whose MCP server duplicates one you already configured. You pay for both tool lists when both load.

Building powers:

- Choose keywords the way developers say them in a prompt (`dynamodb`, `lambda`, `checkout`), not product marketing names.
- Keep `dev.kiro/INSTRUCTIONS.md` short. Put procedures in skills and standing rules in `dev.kiro/steering/`.
- Write each skill `description` so it states when to use the skill. Kiro matches on it.
- Put deterministic work in `skills/<name>/scripts/` and long reference text in `references/`, so it loads only when needed.
- Read secrets from environment variables in `mcp.json` (`${API_KEY}`). Never write them into the file.
- Use semantic versions and bump `version` on every change.
- Use one schema version everywhere. If `plugin.json` declares `1.1.0` for hooks, `mcp.json` and `hooks.json` must declare `1.1.0` too. A mismatched or invalid `hooks.json` stops the whole power from loading in CLI.
- Keep each file under 500 lines.

## 5. Common examples

### Example A: install a power from GitHub

Install the AWS Core power for this repo's backend work:

1. Powers panel > **Add Custom Power** > **Import power from a repository URL**.
2. Paste `https://github.com/aws/agent-toolkit-for-aws/tree/main/plugins/aws-core`.
3. Click **Install**, then **Try power**.
4. Prompt: `Review infra/template.yaml for CloudFormation best practices.` The power activates on the keyword match.

### Example B: minimal power (manifest and MCP only)

```
power-docs-search/
├── plugin.json
└── mcp.json
```

`plugin.json`:

```json
{
  "$schema": "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json",
  "name": "docs-search",
  "version": "1.0.0",
  "description": "Search AWS documentation from Kiro",
  "author": { "name": "Your Team" },
  "keywords": ["aws docs", "documentation", "api reference"]
}
```

`mcp.json`:

```json
{
  "$schema": "https://agent-plugins.org/schemas/1.0.0/mcp.schema.json",
  "mcpServers": {
    "aws-documentation": {
      "type": "stdio",
      "command": "uvx",
      "args": ["awslabs.aws-documentation-mcp-server@latest"]
    }
  }
}
```

### Example C: skills-only power for this repo's conventions

```
power-helpdesk-conventions/
├── plugin.json
├── dev.kiro/
│   ├── INSTRUCTIONS.md
│   └── steering/
│       └── api-rules.md
└── skills/
    └── add-endpoint/
        ├── SKILL.md
        └── references/dynamodb-keys.md
```

`skills/add-endpoint/SKILL.md`:

```markdown
---
name: add-endpoint
description: Add a REST route to the helpdesk ticket API. Use when the user asks for a new ticket endpoint.
---

# Add an endpoint

## Step 1: Route
Add the route and Lambda integration in `infra/template.yaml`.

## Step 2: Handler
Add the handler under `infra/lambdas/tickets/`. Query by key or GSI1. Never scan.

## Step 3: Tests
Add an offline test in `tests/backend/`, then run `npm test`.
```

Install it from the local folder (Section 3). For a single repo, a project skill in `.kiro/skills/` is simpler. Use a power only if you want to reuse the package across repos.

### Example D: install, test and publish your own power

```bash
# 1. Create the folder and files shown above, then in Kiro:
#    Powers panel > Add Custom Power > Import power from a folder
# 2. Test: mention one of the keywords in a prompt and confirm the power activates.
# 3. Publish
git init && git add . && git commit -m "Initial release" && git push origin main
# Others: Add Custom Power > Import power from a repository URL
```

## 6. Suggested powers for this repo

This repo is a vanilla HTML/CSS/JS SPA plus a serverless API (API Gateway, Lambda, DynamoDB) defined in one CloudFormation template. Two registry powers match it. Both are listed at [kiro.dev/powers](https://kiro.dev/powers/).

| Power | Why it fits | Use it for |
|---|---|---|
| **AWS Core** (source: [aws/agent-toolkit-for-aws](https://github.com/aws/agent-toolkit-for-aws/tree/main/plugins/aws-core)) | Bundles the AWS MCP Server, AWS rules as steering, and skills for `aws-serverless`, `cloudformation`, `aws-database`, `observability`, `aws-sdk-js-v3-usage` and `aws-well-architected-review`. These cover every backend piece in `infra/template.yaml`. | Reviewing the template, debugging a failed stack, tuning Lambda and API Gateway, checking the stack against the Well-Architected Framework (the README flags missing authentication). |
| **Siteimprove Accessibility** | Checks HTML, CSS and framework components for accessibility issues as the agent saves them. It runs locally, needs no account, and sends no code out. The registry lists 26 of the 55 WCAG 2.2 A and AA criteria as covered. | The SPA in `index.html`, `css/` and `js/`. Useful because this is a banking helpdesk used by many people. |

Notes before installing:

- `~/.kiro/settings/mcp.json` already defines an `aws-mcp` server and an `aws-documentation` server. AWS Core brings its own AWS MCP Server. If you install the power, disable the duplicate to avoid two tool lists (see [3-mcp.md](3-mcp.md)).
- Siteimprove automated checks cover only part of WCAG. Keep manual keyboard and screen reader checks.
- The registry page gave me the descriptions above. I could not open the individual power pages (404), so confirm the exact install steps in the Powers panel.

## 7. Caveats

- Hook handlers in a power use different rules from native hooks ([4-hook.md](4-hook.md)). A non-zero exit counts as a failure, and Kiro continues as if the handler returned nothing.
- When an ACP client opens a workspace as untrusted, Kiro does not load powers that contain hooks.
- Cloud-synced powers appear in the IDE (1.0.437 or later) but project MCP servers stay in `.kiro/settings/mcp.json`.
