---
name: agy-bifrost
description: Manage AGY Bifrost custom models, thinking levels, Orchestrator/Executor roles, per-tier subagent routing, diagnostics, and patch status via the AGY Bifrost control panel and MCP tools.
---

# AGY Bifrost

Use the `antigravity-bifrost_bifrost` MCP tools when the user asks about custom models, provider keys, thinking levels, subagent routing, proxy health, or patch status:

- `open_bifrost_panel`: Opens the visual AGY Bifrost control panel in the side pane.
- `bifrost_status`: Returns a concise summary of patch status, enabled custom models, configured subagent tiers, and recent proxy health.
- `bifrost_doctor`: Runs read-only diagnostics (`doctor.mjs`) on build outputs, config YAML, local proxy, transport stack, and Antigravity installation.

Safety rules:
- Never read or print `~/.gemini/antigravity/.env`.
- Do not close or restart Antigravity without explicit user confirmation inside the panel UI.
