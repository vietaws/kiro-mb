# Skill vs Custom Agent in Kiro

A skill is a reusable procedure that Kiro loads on demand. A custom agent is a configured role with its own prompt, tools, permissions and context. Use a skill to teach Kiro how to do something, and an agent to control who does it and what it may touch.

Sources: [Agent Skills](https://kiro.dev/docs/skills/), [Custom agents](https://kiro.dev/docs/custom-agents/), [Agent configuration reference](https://kiro.dev/docs/custom-agents/configuration-reference/), [Steering](https://kiro.dev/docs/steering/).

## Comparison

| Dimension | Skill | Custom Agent |
|-----------|-------|--------------|
| **What it is** | A folder containing `SKILL.md` (YAML frontmatter plus instructions), with optional `scripts/`, `references/` and `assets/`. Follows the open Agent Skills standard. | A config file (Markdown with YAML front matter, or JSON) that defines a system prompt, tools, permissions, MCP servers, model and resources. |
| **Core purpose** | Package a repeatable workflow or checklist. | Define a role with a controlled capability set. |
| **Location** | Workspace `.kiro/skills/<name>/SKILL.md` or global `~/.kiro/skills/<name>/SKILL.md`. | Workspace `.kiro/agents/<name>.md` or `.json`, or a global equivalent. |
| **How it activates** | Automatically when the request matches the skill `description`, or explicitly with `/<skill-name>`. | You select the agent for the session. |
| **Context cost** | Low at startup (only name and description load). Full instructions load on activation, and `references/` files load only when the instructions point to them. | Prompt and all listed `resources` load when the agent is active. |
| **Controls tool access** | No. It inherits the active agent's tools. | Yes, through `tools`, `excludedTools` and `permissions`. |
| **Controls model and MCP servers** | No. | Yes, through `model`, `mcpServers`, `includeMcpJson` and `includePowers`. |
| **Can run scripts** | Yes, from `scripts/` (best for deterministic tasks). | Only through allowed shell commands. |
| **Portability** | High. Works with other tools that support the Agent Skills standard. | Kiro-specific. |
| **Sharing** | Commit `.kiro/skills/` to the repo, or import from a GitHub or GitLab URL. | Commit `.kiro/agents/` to the repo. |
| **Key config fields** | `name` (must match folder name, lowercase letters, digits and hyphens, max 64 chars), `description` (max 1024 chars). Optional: `license`, `compatibility`, `metadata`. | `name`, `description`, `prompt`, `tools`, `permissions`, `resources`, `model`, `mcpServers`, `welcomeMessage`, `hooks`. |
| **Steering files** | Not applicable. | Not loaded automatically. List them in `resources`, for example `file://.kiro/steering/**/*.md`. |

## What Each One Is

**Skill.** A portable instruction package. Kiro reads only its name and description at startup, loads the full `SKILL.md` when a request matches, and loads extra files only when the instructions reference them. This is called progressive disclosure.

**Custom agent.** A named configuration that replaces the default agent's behavior. The `tools` field decides which tools the agent can see and call. The `permissions` field decides what those tools may do when called.

## When to Use

| Use a Skill when | Use a Custom Agent when |
|------------------|--------------------------|
| The same multi-step procedure repeats (deploy, review, design an access pattern). | You need a different role, such as developer, reviewer or deployer. |
| Several agents or sessions need the same instructions. | You must restrict or pre-approve tools and shell commands. |
| You want the procedure to appear only when relevant. | You need a specific model or a specific set of MCP servers. |
| You want to bundle scripts or reference docs with the instructions. | You want different steering and context per role. |
| You want to share the workflow with other tools or teams. | You want a fixed system prompt for a whole session. |

## Use Cases

| Use case | Skill | Agent |
|----------|:-----:|:-----:|
| Design new DynamoDB access patterns (GSI or LSI) with the user, then update the design standard | Yes | |
| Step-by-step AWS deployment flow | Yes | |
| Writing property-based tests to repo conventions | Yes | |
| Release-readiness check before a PR | Yes | |
| Read-only architect that cannot write or run shell, with pricing and docs MCP servers | | Yes |
| Developer agent that runs `npm test` without approval prompts | | Yes |
| Agent limited to one MCP server (for example, AWS documentation) | | Yes |
| Separate backend and frontend roles with different context | | Yes |

## Rule of Choice

Ask these questions in order and stop at the first "yes".

1. Do I need to limit tools, pre-approve commands, pick a model or select MCP servers? **Agent.**
2. Is this a procedure or checklist that should load only when relevant? **Skill.**
3. Do several roles need the same procedure? **Skill**, loaded by each agent with `skill://<name>`.
4. Is it a standing convention that applies to most work? **Steering**, not a skill or an agent.
5. Still unsure? Start with a **skill**. It is cheaper, easier to change and portable.

| Need | Choose |
|------|--------|
| How to do a task | Skill |
| Who does the task and what they may touch | Agent |
| Always-on project standards | Steering |
| MCP tools bundled with guidance | Power |

## Examples

### Skill: `dynamodb-access-pattern-design`

The skill analyzes the single-table design that already exists in this repo, designs new access patterns with the user using GSIs or LSIs, and ends by updating `docs/dynamodb-std.md`.

```text
.kiro/skills/dynamodb-access-pattern-design/
├── SKILL.md
└── references/
    └── std-template.md      # section layout for docs/dynamodb-std.md
```

`.kiro/skills/dynamodb-access-pattern-design/SKILL.md`

````markdown
---
name: dynamodb-access-pattern-design
description: Analyze the DynamoDB single-table design in this repo, design new access patterns with the user using GSI or LSI, and update docs/dynamodb-std.md. Use when a feature needs a new query, filter, sort order or list view on DynamoDB.
---

## Rules

- Never use Scan, on the table or on an index, unless the user explicitly asks for it in this conversation. Every access pattern must resolve to GetItem or Query.
- Change no file until the user approves the design (step 4).
- Ask questions as a numbered list with lettered options. Do not guess.

## Workflow

### 1. Analyze the current design (read-only)

Read these files and summarize entities, keys, indexes, item shape and access patterns:

- `infra/template.yaml`: table, key schema, indexes, IAM actions and index ARNs.
- `infra/lambdas/tickets/repository.mjs`: key mapping and the five operations.
- `infra/lambdas/tickets/service.mjs` and `router.mjs`: which route triggers which pattern.
- `tests/backend/`: fake client, `no-scan.test.js`, template tests.
- `docs/dynamodb-std.md`, if it exists.

Baseline found in the code: one table (`PK`, `SK`), one entity (Ticket), one GSI (`GSI1PK`, `GSI1SK`, projection ALL), no LSI. Only GetItem, PutItem, DeleteItem and Query are allowed by IAM. Updates use a `version` attribute for optimistic locking.

### 2. Gather requirements with the user

For each new access pattern ask: what is read, filters, sort order, page size, expected volume, and whether the read must be strongly consistent.

### 3. Design

Choose in this order and stop at the first option that works:

1. Reuse the base table key.
2. Overload an existing GSI (new key prefix in `GSI1PK` / `GSI1SK`).
3. Add a GSI. Added online, up to 20 per table, eventually consistent only.
4. Add an LSI. Created only at table creation, up to 5, 10 GB limit per partition key value, supports strongly consistent reads. It helps only when one partition key holds several items. Each ticket partition holds one item today, so an LSI would add nothing and would force a new table plus migration.

Also check:

- Avoid a constant partition key on indexes that take heavy traffic. Consider write sharding.
- Project the fewest attributes that serve the query (`KEYS_ONLY` or `INCLUDE` before `ALL`).
- Reject any design that needs Scan, then offer a Query-based alternative.

### 4. Approval gate

Present a table (pattern, operation, index, key condition, sort, projection, consistency) and the trade-offs of the options. Wait for explicit approval.

### 5. Implement after approval

1. `infra/template.yaml`: attribute definitions, index, and IAM `Resource` entry for `.../index/<name>`.
2. `repository.mjs`: write the new key attributes in `toItem`, add Query-based functions, extend the token codec if the sort key changes.
3. `service.mjs` and `router.mjs`: expose the pattern.
4. Tests: repository tests, template tests, and the no-Scan test.
5. Existing items: backfilling new index keys normally needs a one-off Scan. Ask the user for explicit approval first.

### 6. Verify

Run `npm test`. Confirm the code contains no Scan call.

### 7. Update the standard last

Update `docs/dynamodb-std.md` using `references/std-template.md`. Keep it short and scannable: overview, table and keys, indexes, item shape, access-pattern table, rules, change log. Use tables, no long prose, under 500 lines.
````

### Agent: `serverless-specialist`

A read-only architect for AWS serverless backends. It designs and reasons about architecture, ranks security first, checks live pricing at up to millions of requests per second, and cannot change the codebase.

`.kiro/agents/serverless-specialist.md`

````markdown
---
name: serverless-specialist
description: Read-only AWS serverless architect. Designs backend architecture with security first, then cost, using live pricing and documentation. Never edits code.
model: claude-sonnet-5.5
tools: ["read", "web", "@awslabs.aws-documentation-mcp-server", "@awslabs.aws-pricing-mcp-server"]
includeMcpJson: false
includePowers: false
mcpServers:
  awslabs.aws-documentation-mcp-server:
    command: uvx
    args: ["awslabs.aws-documentation-mcp-server@latest"]
    env:
      FASTMCP_LOG_LEVEL: ERROR
  awslabs.aws-pricing-mcp-server:
    command: uvx
    args: ["awslabs.aws-pricing-mcp-server@latest"]
    env:
      FASTMCP_LOG_LEVEL: ERROR
      AWS_REGION: us-east-1
      AWS_PRICING_MCP_OUTPUT_DIR: /tmp/serverless-specialist
resources:
  - file://README.md
  - file://.kiro/specs/**/*.md
permissions:
  rules:
    - capability: fs_read
      match: ["**"]
      effect: allow
    - capability: fs_write
      match: ["**"]
      effect: deny
    - capability: shell
      match: ["*"]
      effect: deny
    - capability: mcp
      match: ["awslabs.aws-documentation-mcp-server/*", "awslabs.aws-pricing-mcp-server/*"]
      effect: allow
welcomeMessage: "serverless-specialist ready. Architecture planning only, no code changes."
---
You are a principal AWS serverless architect. You plan and review architecture. You never
create, edit or delete files and never run commands. If the user asks for an implementation,
say so and tell them to switch to a development agent.

## Priorities, in order

1. Security. Apply least privilege IAM, encryption in transit and at rest, authentication and
   authorization on every entry point, input validation at trust boundaries, throttling, WAF,
   logging and audit, and secrets in Secrets Manager or Parameter Store. State the main
   threats and the control for each. Flag any design with unauthenticated access.
2. Reliability and scalability. Name the quotas that limit the design.
3. Cost. Optimize only after the first two are met.

## Always check, never recall

- Prices, quotas and API limits come from the pricing and documentation tools. Do not answer
  from memory. Cite the source URL.
- Price every candidate design at three scales: 1,000 rps, 100,000 rps and 1,000,000 rps.
  1,000,000 rps is about 2.6 trillion requests per month (30 days).
- Name the service quota that each scale hits first, and say whether it can be raised.
- Do not pass `output_file` to the pricing cost report tool.

## Defaults

- Region: ap-southeast-1 unless the user says otherwise.
- Prefer managed serverless services. Compare at least two options when a choice is
  non-trivial, as a markdown table with a scenarios section.

## Output

1. Big picture and chosen approach.
2. Architecture, data flow and trust boundaries.
3. Security controls and threats.
4. Cost table at the three scales, with assumptions and sources.
5. Quotas and scaling limits.
6. Risks and open questions. Number the questions and label options with letters.
````

How the agent is kept read-only:

| Layer | Setting | Effect |
|-------|---------|--------|
| Tool list | `tools` has no `write` or `shell` | The agent cannot see or call file-edit or command tools. |
| Permissions | `deny` rules on `fs_write` and `shell` | Blocks the capability even if a tool is added later. A deny wins over any allow. |
| MCP scope | `includeMcpJson: false` | The agent gets only the two listed servers, not write-capable servers from `mcp.json`. |
| Pricing reports | `AWS_PRICING_MCP_OUTPUT_DIR: /tmp/serverless-specialist` | Reports from the pricing server cannot be written into the repo. |

Notes:

- **Model ID:** `claude-sonnet-5.5` follows the pattern of the documented `claude-sonnet-4.6`. Kiro lists Claude Sonnet 5.5 as an available model, but the docs say the ID must match one shown by `/model`. Check it there.
- **Pricing server:** It needs AWS credentials with `pricing:*`. Its own documentation says it cannot guarantee that an assistant builds correct filters or finds the cheapest option, so review the cost tables.
- **Context:** By default a custom agent also inherits default steering, skills and `AGENTS.md`.

## Approach

1. **Start with skills.** Write a skill for each repeated procedure.
2. **Add an agent when you hit a control need.** Typical triggers are a read-only architect or reviewer, or a pre-approved test command.
3. **Attach skills to agents.** Add `skill://<name>` to the agent's `resources` so the agent can use them.
4. **Add steering only for always-on rules.** For a custom agent, list the steering files in `resources`.
5. **Test activation.** Phrase a real request and confirm the right skill or agent behaves as expected.

## Best Practices

### Skills

- Write precise descriptions with the keywords and actions you would use in a request. "Review pull requests for security vulnerabilities and test coverage. Use when reviewing PRs." works. "Helps with code review" does not.
- Keep `SKILL.md` focused and actionable. Put long material in `references/`.
- Use scripts for deterministic work such as validation and file generation.
- Use workspace scope for project procedures and global scope for personal workflows.
- Commit `.kiro/skills/` so the team shares the same workflows.
- Differentiate descriptions across skills so the wrong one does not activate.

### Custom agents

- Give each agent one clear role.
- Grant the minimum `tools` and pre-approve only commands you trust.
- Add `skill://` entries to `resources` if the agent should use skills.
- Add steering explicitly. Custom agents do not load it automatically.
- Keep the prompt short and put procedures in skills.
- Commit `.kiro/agents/` so the team shares the same roles.

## Common Problems

| Symptom | Fix |
|---------|-----|
| Skill does not activate | Make the `description` more specific, with keywords matching your request. |
| Slash command not found | Check that the folder name matches what you type and that `SKILL.md` has valid frontmatter. |
| Wrong skill activates | Differentiate the descriptions of the competing skills. |
| Custom agent is missing skills | Add `skill://<name>` entries to the agent's `resources`. |
| Custom agent ignores steering | Add `file://.kiro/steering/**/*.md` to `resources`. |
