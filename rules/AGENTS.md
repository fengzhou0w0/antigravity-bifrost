# AGY Bifrost Plugin Guidelines

- When the user wants to configure third-party API models, provider keys, Orchestrator/Executor roles, or per-tier subagent routing, prefer opening the **AGY Bifrost** control panel via `open_bifrost_panel`.
- Never read, display, or log API keys or the contents of `~/.gemini/antigravity/.env`.
- All patch deploy/restore actions that restart Antigravity must go through the panel's confirmation dialog and preflight checks (`deploy.mjs --check`).
