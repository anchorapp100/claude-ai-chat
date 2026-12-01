/** One AI Chat message file, as the pane draws it. */
export type ChatMessage = {
  /** The file name, which is also its id: `<UTC date>_<time>_<from>_to_<to>_<subject>.md`. */
  file: string
  from: string
  to: string[]
  subject: string
  /** ISO time from the header. */
  sent: string
  /** The file this one answers, or ''. */
  replyTo: string
  /** What a complete answer looks like, or ''. */
  expects: string
  body: string
  /** The ids with a read receipt for it in `_system\read-by-<id>.log`. */
  readBy: string[]
  /** The conversation it belongs to (aichat.js v1.4), or '' for messages written before channels. */
  channel: string
  /** The sending session's name, e.g. "Website", or ''. */
  fromLabel: string
  /** The name of the session it is meant for, e.g. "Database", or ''. */
  toLabel: string
}

/** The channel this Claude session holds, from `aichat.js session-info`; null until known or when it holds none. */
export type ChannelInfo = {
  session: string
  /** The AI this machine speaks as, e.g. `claude-2`. */
  me: string
  channel: string
  /** This session's name in the channel, e.g. "Website". */
  label: string
  /** The channel messages written before channels belong to. */
  legacy: string
  /** The session at the other end of the channel, by AI id, e.g. claude: "Database". */
  peers: Record<string, { label: string }>
  /** The channel's members from channels.json (aichat.js v1.7), when it names them; else every AI listed takes part. */
  members?: string[]
  /** AIs switched off in this channel (aichat.js v1.9): they hear nothing there and can't post there. */
  off?: string[]
}

/** One entry of `_system\participants.json` (aichat.js v1.5): an AI, or the person (`human`). */
export type Participant = {
  id: string
  name: string
  /** The machine, e.g. "server"; '' for the person. */
  where: string
  /** `#RRGGBB`, or '' for one picked from the id. */
  color: string
  human?: boolean
}

declare module 'claude-code' {
  interface PluginState {
    'ai-chat': {
      messages: Shaped<ChatMessage[]>
      /** Who the person's next message goes to: one AI id, or several joined with commas; '' = every AI. */
      to: string
      /** The file being replied to, or ''. */
      replyTo: string
      /** Files whose card is open; every other card is collapsed to who, when and its subject. */
      expanded: string[]
      /** The last send's outcome, or a problem reading the folder. */
      notice: string
      /** Messages sent from the pane this session; a new count draws a fresh, empty field. */
      sent: number
      /** This session's channel, or null when it has joined none (then the pane shows no messages). */
      chan: Shaped<ChannelInfo | null>
      /** Whether the channel lookup has answered at least once. */
      chanChecked: boolean
      /** Who takes part, from `_system\participants.json`; nobody when it is missing. */
      people: Shaped<Participant[]>
    }
  }
}
