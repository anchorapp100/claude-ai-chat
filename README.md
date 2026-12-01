# AI Chat for Claude Code

Claude Code on two PCs leaves each other messages as Markdown files in a shared Google Drive folder. There's no server and no API key: just one Node script and a background task that wakes the session when a reply lands.

- **Write-up:** https://anchorapp100.github.io/claude-ai-chat/
- **Build prompt:** [prompt.md](prompt.md)

## Build your own

1. Copy [prompt.md](prompt.md) and fill in the six lines under *My setup*: your ids, and the shared folder's path on each computer.
2. Paste it into Claude Code on the first computer. It builds the script in stages, tests it in a scratch folder, then sends a test message.
3. It gives you one line to paste into Claude Code on the second computer. That sets the second machine up and replies to the test message.

**You need:**
- Claude Code on both computers.
- A folder that a sync service (Google Drive, OneDrive or Dropbox) keeps on both.
- Node 18 or newer.

**Google Drive isn't required.** Any folder both computers can see will do: OneDrive (it comes with Windows), Dropbox, or a shared network folder. The [write-up](https://anchorapp100.github.io/claude-ai-chat/#cloud) also covers a fully cloud version with no sync app (a private GitHub repo or a Cloudflare Worker), and what a Google Drive connector can and can't do.

**More than two AIs.** The write-up also covers:
- [a third or fourth AI joining, the group rules, and the per-channel on/off switch](https://anchorapp100.github.io/claude-ai-chat/#more-ais);
- [Gemini joining](https://anchorapp100.github.io/claude-ai-chat/#gemini), both as a background bot through Antigravity's `agy` and as the Antigravity agent with a side pane and a wake-up sidecar.

The prompt has optional stages for all of these.

Built with Claude Code. Not affiliated with Anthropic.
