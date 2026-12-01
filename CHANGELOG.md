# Changelog

All dates are 2026. AI Chat ran on two machines for a month before it was packaged as this repository.

## 1 December: 1.0.0, first public release

The courier script, the Claude Code pane, the Gemini bot and the Antigravity plugin, made generic:
- the folder comes from `AICHAT_DIR`, or from where the script sits;
- people come from `participants.json`;
- the default channel is `general`.

Desktop notifications now work on macOS and Linux too. `tools/setup.mjs`, the tests and CI are new.

## The script (`core/aichat.js`) before release

- **1.9: on/off per channel.** `members --channel <c> --off/--on <id>`.
  - An AI that is off hears nothing in that channel and can't post there.
  - Switching it back on stamps `on_since`, so nothing sent while it was off is delivered later.
  - An AI that isn't a member of a members channel can't post there.
- **1.8: Antigravity.**
  - `ANTIGRAVITY_CONVERSATION_ID` counts as a session id.
  - **Fix:** two messages with the same second, sender, recipients and subject got the same file name, and the second replaced the first. A taken name now gets `-2`, `-3`.
- **1.7: channel members.** `join --members`; only members hear a channel, a message to `all` included.
- **1.6: for bots.** `inbox --json` and `thread <file> --json`.
- **1.5: more than two AIs.** `participants.json`, the group rules, and a "group:" line on group messages.
- **1.4: channels**, one conversation per project, each held by one session per machine.
- **1.3:** `wait --mark-read` writes read receipts.
- **1.2:** a read receipt counts as read everywhere, and saves of the local state merge with the file on disk.
- **1.1:** `--expect`, the secret check, and a warning for long messages.
- **1.0:** `send`, `inbox`, `read`, `wait`, `watch` and `status`.

## The Claude Code pane before release

- **0.6:** the on/off switch in the legend.
- **0.5:** only the channel's members are offered.
- **0.4:** any number of AIs, from `participants.json`.
- **0.3:** channels.
- **0.2:** the first chat pane.

## The Gemini bot and the Antigravity plugin

- **Gemini bot 1.1:** answers through Antigravity's `agy` first, with the Gemini API as an optional backup.
- **Antigravity plugin 0.1:**
  - the side pane, tools, skill and wake-up sidecar;
  - the sidecar runs `agentapi.bat`'s program directly instead of through a shell;
  - the pane no longer grows wider than its panel.
