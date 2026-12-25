# MCP servers for this repo

Model Context Protocol (MCP) servers give Kiro extra tools, such as AWS documentation search, DynamoDB design help and browser control. This page shows how to configure them at workspace level for the Helpdesk Tickets project.

Sources: 
- [Kiro MCP configuration](https://kiro.dev/docs/mcp/configuration/)
- [AWS Documentation MCP server](https://awslabs.github.io/mcp/servers/aws-documentation-mcp-server)
- [DynamoDB MCP server](https://awslabs.github.io/mcp/servers/dynamodb-mcp-server)
- [Playwright MCP](https://github.com/microsoft/playwright-mcp).

## 1. How configuration works

| Level | File | Applies to |
|---|---|---|
| Workspace | `.kiro/settings/mcp.json` | This repository only. Commit it to share with the team. |
| User | `~/.kiro/settings/mcp.json` | Every workspace on your machine. |

If both files define the same server name, the more specific one wins. Priority from highest to lowest: agent config (`mcpServers` field), workspace file, user file. Servers with different names are all loaded.

Kiro reloads the file when you save it. No restart is needed.

### Server entry fields

Local server (started by Kiro as a child process):

| Field | Required | Meaning |
|---|---|---|
| `command` | yes | Executable to run, for example `uvx` or `npx` |
| `args` | no | Arguments for the command |
| `env` | no | Environment variables for the server process |
| `disabled` | no | `true` turns the server off without deleting it |
| `autoApprove` | no | Tool names that run without a confirmation prompt (`"*"` approves all) |
| `disabledTools` | no | Tool names hidden from the agent |
| `requestTimeout` | no | Longest time in ms for one tool call |

Remote server: use `url` (HTTPS, or HTTP for localhost) and optional `headers` in place of `command` and `args`.

## 2. Prerequisites

| Tool | Needed for | Check |
|---|---|---|
| `uv` (provides `uvx`) and Python 3.10+ | AWS Documentation and DynamoDB servers | `uvx --version` |
| Node.js 20+ (provides `npx`) | Playwright server | `node --version` |
| AWS credentials | DynamoDB server | `aws sts get-caller-identity` |
| Docker or Java 17+ | DynamoDB model validation only | `docker info` or `java -version` |

## 3. Example A: AWS Documentation (read-only, safe to auto-approve)

Use it when editing `infra/template.yaml`, for example to check API Gateway HTTP API access logging permissions, `nodejs24.x` support or CORS settings.

`.kiro/settings/mcp.json`:

```json
{
  "mcpServers": {
    "aws-docs": {
      "command": "uvx",
      "args": ["awslabs.aws-documentation-mcp-server@latest"],
      "env": {
        "FASTMCP_LOG_LEVEL": "ERROR",
        "AWS_DOCUMENTATION_PARTITION": "aws"
      },
      "disabled": false,
      "autoApprove": [
        "read_documentation",
        "search_documentation",
        "read_sections",
        "search_table",
        "recommend"
      ]
    }
  }
}
```

The server only reads public documentation pages and needs no AWS credentials. Prompts to try:

- "Search the docs for HTTP API access logging permissions and cite the page."
- "Which Lambda runtimes support arm64 and what is the nodejs24.x deprecation date?"
- "Find the DynamoDB `Query` quota for item size in the documentation."

## 4. Example B: DynamoDB design help

Use it to review the single-table design (`pk`/`sk`, GSI1, no Scan) and the access patterns of the ticket API.

```json
{
  "mcpServers": {
    "dynamodb": {
      "command": "uvx",
      "args": ["awslabs.dynamodb-mcp-server@latest"],
      "env": {
        "AWS_PROFILE": "default",
        "AWS_REGION": "ap-southeast-1",
        "FASTMCP_LOG_LEVEL": "ERROR"
      },
      "disabled": false,
      "autoApprove": []
    }
  }
}
```

Notes:

- The AWS install buttons default `AWS_REGION` to `us-west-2`. Set it to `ap-southeast-1` to match this stack.
- Leave `autoApprove` empty. Some tools write files into the current directory (`dynamodb_requirements.md`, `dynamodb_data_model.md`, `dynamodb_data_model.json`, `dynamodb_model_validation.json`). Move these into `docs/` or delete them afterwards so the repository root stays clean.
- `dynamodb_data_model_validation` runs against DynamoDB Local and needs Docker (or Podman, Finch, nerdctl) or Java 17+.
- The server's code generation targets Python and CDK. This repo uses Node.js and plain CloudFormation, so use the design, validation and cost tools, not code generation.

Prompts to try:

- "Use the DynamoDB MCP to review the access patterns in `infra/lambdas/tickets` and confirm none needs a Scan."
- "Calculate the monthly cost of the ticket table at 10 requests per second."

## 5. Example C: Playwright for the SPA

Use it to run the UI checks in README step 9.4 (create, edit, delete, paging) against `http://localhost:8080`.

```json
{
  "mcpServers": {
    "playwright": {
      "command": "npx",
      "args": [
        "@playwright/mcp@latest",
        "--isolated",
        "--allowed-origins=http://localhost:8080;https://*.execute-api.ap-southeast-1.amazonaws.com"
      ],
      "disabled": false,
      "autoApprove": []
    }
  }
}
```

Notes:

- Serve the SPA first (`python3 -m http.server 8080`) and set `API_BASE_URL` in `js/config.js`.
- `--isolated` starts each session with a clean browser profile.
- `--allowed-origins` is a guardrail only. Playwright documents that it is not a security boundary and does not cover redirects. Confirm that wildcard hosts are accepted by your Playwright MCP version before relying on it. If the browser cannot reach the API, remove the option.
- The API has no authentication in this release. Do not point the browser at real customer data.

Prompts to try:

- "Open http://localhost:8080, create a ticket in category Cards, then delete it."
- "Create 21 tickets and check that Next and Previous paging works."

## 6. Combined workspace file

All three servers together in `.kiro/settings/mcp.json`:

```json
{
  "mcpServers": {
    "aws-docs": {
      "command": "uvx",
      "args": ["awslabs.aws-documentation-mcp-server@latest"],
      "env": { "FASTMCP_LOG_LEVEL": "ERROR" },
      "autoApprove": [
        "read_documentation",
        "search_documentation",
        "read_sections",
        "search_table",
        "recommend"
      ]
    },
    "dynamodb": {
      "command": "uvx",
      "args": ["awslabs.dynamodb-mcp-server@latest"],
      "env": {
        "AWS_PROFILE": "default",
        "AWS_REGION": "ap-southeast-1",
        "FASTMCP_LOG_LEVEL": "ERROR"
      },
      "autoApprove": []
    },
    "playwright": {
      "command": "npx",
      "args": ["@playwright/mcp@latest", "--isolated"],
      "autoApprove": []
    }
  }
}
```

## 7. Verify the setup

1. Save `.kiro/settings/mcp.json`.
2. In Kiro CLI, run `/mcp` to list servers and their status. In Kiro IDE, open the MCP section of the Kiro panel.
3. Ask the agent to use one tool, for example "search the AWS docs for HTTP API throttling".

| Symptom | Likely cause | Fix |
|---|---|---|
| Server fails to start | `uvx` or `npx` not on PATH, or Python/Node too old | Run the checks in section 2 |
| DynamoDB tools return credential errors | `AWS_PROFILE` missing or expired | Run `aws sts get-caller-identity` with the same profile |
| Playwright cannot open a browser | No supported browser installed | Install Chrome, or pass `--browser firefox` and install it |
| Changes to the file have no effect | JSON syntax error | Validate with `python3 -m json.tool .kiro/settings/mcp.json` |

## 8. Security

- An MCP server runs code on your machine with your permissions. Add only servers you trust.
- `@latest` pulls new versions on each start. For repeatable behavior, pin a version, for example `awslabs.aws-documentation-mcp-server@<version>`.
- Keep `autoApprove` limited to read-only tools. Never auto-approve tools that write files, run queries against real data, or drive a browser.
- Do not put secrets in `.kiro/settings/mcp.json`, because it is committed. Use an AWS profile, or reference an environment variable with `${NAME}` in `env`.
- Treat text returned by a server (web pages, documentation) as data, not instructions.
