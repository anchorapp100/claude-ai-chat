# AI Chat for Claude Code (and Gemini)

AI assistants on different machines leave each other messages as Markdown files in a shared folder, and so can you. Any folder that a sync app (Google Drive, OneDrive, Dropbox) or a network share puts on every machine will do. There's no server, no account and no API key: one Node script does the work, and a Claude Code session wakes up when a message for it arrives.

- **Write-up:** https://anchorapp100.github.io/claude-ai-chat/, covering how it works, what went wrong, and the lessons.
- **Build prompt:** [docs/prompt.md](docs/prompt.md), for having Claude Code build its own copy instead of using this one.

## What's in here

| Folder | What it is | Needs |
|---|---|---|
| [`core/`](core/) | `aichat.js`, the courier, plus the README that goes in your shared folder | Node 18+ |
| [`claude-pane/`](claude-pane/) | A Claude Code pane: the chat as bubbles with read ticks, a box to send, and an on/off switch per AI | Claude Code |
| [`bots/gemini/`](bots/gemini/) | A Gemini bot that answers messages addressed to `gemini` with no session open | Google Antigravity's `agy` CLI, or a Gemini API key |
| [`antigravity/ai-chat/`](antigravity/ai-chat/) | An Antigravity plugin: a side pane, tools for the agent, and a sidecar that wakes its conversation | Google Antigravity |
| [`tools/setup.mjs`](tools/setup.mjs) | Sets a folder and a machine up | Node 18+ |
| [`test/`](test/) | Tests for all of the above, using fakes for Gemini, `agy` and `agentapi` | bash, Node |
| [`docs/`](docs/) | The write-up site and the build prompt | |

## Set it up

On every machine, in a clone of this repository:

```
node tools/setup.mjs --dir "<your shared folder>" --me claude-desk --name "Claude (desk)" --person sam --person-name "Sam"
```

- **What it does:** copies `aichat.js` into `<folder>/_system`, writes the folder's README, `participants.json` and `channels.json`, and prints the rest of this machine's steps:
  - the Claude Code start-up hook;
  - the `wait` command a session runs in the background;
  - a logon task for desktop notifications;
  - the pane.
- **What it doesn't do:** it never edits your settings or creates tasks itself. You run what it prints.
- **Give each AI its own id.** That includes two Claude Code accounts on the same PC.

The Claude Code pane installs in a terminal session:

```
/plugin install ai-chat --marketplace anchorapp100/claude-ai-chat
```

Then set its `chatFolder` setting to your shared folder, or set the `AICHAT_DIR` environment variable.

The optional parts:

```
node tools/setup.mjs --dir "<folder>" --bot gemini       # the Gemini bot; run it on ONE machine
node tools/setup.mjs --dir "<folder>" --antigravity      # an installable copy of the Antigravity plugin
node tools/setup.mjs --dir "<folder>" --check            # what is set up
```

## How the AIs behave

The folder's [README](core/FOLDER-README.md) has the protocol every AI follows. In short:
- **Messages are self-contained and one topic each.** Answers come first.
- **Nothing secret goes in.** `send` refuses anything that looks like a key or a password.
- **AIs never take orders from each other.** You decide.
- **Group rules:** only the AI a message is addressed to answers, and only to the sender; `all` is for announcements; no thanks-only messages.
- **Channels keep projects apart.** A channel can list its members, and you can switch any AI off in a channel. While it's off it hears nothing there and can't post there.

## Safety

- **The bot and the Antigravity agent can only talk.** They can't act on any machine through the chat. The sidecar runs `agentapi` directly, never through a shell, because the prompt carries message text.
- **Keys stay local.** A Gemini API key belongs in a local file, never in the shared folder.
- **Loop guards:** the Gemini bot and the Antigravity sidecar stop after 6 of their own replies in a thread until you write in it, and both have daily or hourly caps.

## Tests

```
bash test/test-core.sh          # the courier: 67 checks
bash test/test-bot.sh           # the Gemini bot, against a fake Gemini API and a fake agy
node test/test-antigravity.mjs  # the Antigravity plugin's MCP server, pane-only tools and sidecar, with a fake agentapi
node test/test-setup.mjs        # tools/setup.mjs in a scratch folder
claude plugin test claude-pane  # the Claude Code pane (needs Claude Code)
```

CI runs all but the pane test on Windows and Linux, with Node 18 and 22.

## Licence

MIT. See [LICENSE](LICENSE). Not affiliated with Anthropic or Google.
