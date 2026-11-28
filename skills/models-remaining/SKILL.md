---
name: models-remaining
description: Check Antigravity 5-hour and weekly quota remaining for Gemini and Claude & GPT models, current conversation token/cost/speed & context compaction, background subtasks, and 30-day personal usage stats. Use when the user asks about model limits, remaining quota, token usage, context usage, or reset times.
---

# Models Limit Remaining

Check the user's Antigravity 5-hour and weekly remaining quota for **Gemini** and **Claude & GPT**, along with current conversation consumption, context occupancy/compaction, background subtasks, and 30-day personal usage stats.

## Step 1: Sync Live Quota & Telemetry Snapshot

Run the bundled sync helper so the MCP App dashboard gets the latest live quota and local telemetry snapshot (cross-platform command for macOS, Windows, and Linux):

```bash
node -e "require('node:child_process').execFileSync(process.execPath,[require('node:path').join(require('node:os').homedir(),'.gemini','config','plugins','models-remaining','dist','fetch-quota.mjs'),'--quiet'],{stdio:'inherit'})"
```

## Step 2: Open / Update the Dashboard

Call the `get_models_remaining` MCP tool from `models-remaining_quota` with `{}`.

## Step 3: Summarize Concisely

Report **Gemini** and **Claude & GPT** with their **5 Hours** and **Weekly** remaining percentages and reset countdowns (plus plan credits if present), and briefly highlight current session consumption, context occupancy/compaction, background subtasks, and today/30-day usage stats when relevant.
