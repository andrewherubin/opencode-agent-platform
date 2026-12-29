# quarterdeck

Self-hosted agent platform built on top of OpenCode V2.

- **Local-first routing**: local -> free -> subscription -> paid, based on the real request size
- **Usage & cost tracking**: tokens, cached tokens, estimated/reported cost, per task/agent/model
- **Limits & alerts**: OpenCode Go allowance, budgets, provider windows, desktop notifications
- **Standalone-first**: prompting and orchestration go through the platform; OpenCode is used as an execution backend when needed
- **Orchestration**: hand off work to agents that can spin up sub-agents (task DAG, sign-off)
- **Dashboard**: `http://127.0.0.1:4097`
- **Projects optional**: run the `general` agent without registering a project; project folders add repo context and onboarding

## Status

Active development. Core daemon, router, plugin integration, task orchestration, and a basic
dashboard are implemented. See [DESIGN.md](DESIGN.md).

## Quick start (dev)

```sh
npm ci
npm run build
npm run daemon          # starts on 127.0.0.1:4097
npm run cli -- daemon status
```

Install the OpenCode plugin:

```sh
npm run install:plugin   # copies dist/plugin.js to ~/.config/opencode/plugins/agent-platform.js
```

Then restart OpenCode. The plugin auto-starts the daemon if it is not running.

## Configuration

Environment variables (prefix `SMART_ROUTER_` for router settings, `AGENT_PLATFORM_` for platform):

| Variable | Default | Description |
|----------|---------|-------------|
| `AGENT_PLATFORM_HOME` | OS app data dir | Platform data directory (db, auth token) |
| `AGENT_PLATFORM_PORT` | `4097` | Daemon listen port |
| `AGENT_PLATFORM_DB` | `<home>/platform.db` | SQLite database path |
| `AGENT_PLATFORM_URL` | `http://127.0.0.1:4097` | Daemon URL used by plugin/CLI |
| `SMART_ROUTER_LOCAL_MODEL` | `nvidia/nemotron-3-nano-4b` | Default local model (LM Studio) |
| `SMART_ROUTER_LMS_CONTEXT` | `8192` | Local model context length |
| `SMART_ROUTER_ALLOW_PAID` | `true` | Allow paid models |
| `SMART_ROUTER_MANUAL_MODEL` | (none) | Pin a model for all requests |

## Development

```sh
npm run typecheck
npm run test:unit
npm run test:integration   # requires opencode CLI
npm test                   # build + all tests
```

## License

MIT
