---
name: models-remaining
description: Check Antigravity 5-hour and weekly quota remaining for Gemini and Claude & GPT models, plus plan credits. Use when the user asks about model limits, remaining quota, or reset times.
---

# Models Limit Remaining

Check the user's Antigravity 5-hour and weekly remaining quota for **Gemini** and **Claude & GPT**.

## Step 1: Sync Live Quota Snapshot

Run the bundled sync helper so both the MCP App dashboard and the macOS Menu Bar app get the latest live snapshot:

```bash
node ~/.gemini/config/plugins/models-remaining/dist/fetch-quota.mjs --quiet
```

## Step 2: Open / Update the Dashboard

Call the `get_models_remaining` MCP tool from `models-remaining_quota` with `{}`.

## Step 3: Summarize Concisely

Report only **Gemini** and **Claude & GPT** with their **5 Hours** and **Weekly** remaining percentages and reset countdowns (plus plan credits if present).
