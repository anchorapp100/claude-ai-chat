import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { ChannelInfo, ChatMessage, Participant } from '../types'

// The AI Chat folder: the plugin's "chatFolder" setting, else the AICHAT_DIR environment variable (asked of Node once).
let CHAT_DIR = ''
let SYSTEM_DIR = ''
let SCRIPT = ''
let SEP = '\\'
let TIME_ZONE: string | undefined
function setFolder(dir: string) {
  const d = dir.trim().replace(/[\\/]+$/, '')
  if (!d) return
  SEP = d.includes('/') && !d.includes('\\') ? '/' : '\\'
  CHAT_DIR = d
  SYSTEM_DIR = `${d}${SEP}_system`
  SCRIPT = `${SYSTEM_DIR}${SEP}aichat.js`
}
// Asked of Node when no setting names the folder: AICHAT_DIR, else the folder above a `_system` in the plugin folders
// (CLAUDE_CODE_PLUGIN_DIRS), for a pane installed inside the AI Chat folder as <folder>/_system/mod/ai-chat.
const FIND_FOLDER = 'const p=require("path"),fs=require("fs");let d=process.env.AICHAT_DIR||"";' +
  'if(!d){for(const x of (process.env.CLAUDE_CODE_PLUGIN_DIRS||"").split(p.delimiter)){if(!x)continue;' +
  'const parts=p.resolve(x).split(p.sep);const i=parts.map(s=>s.toLowerCase()).lastIndexOf("_system");' +
  'if(i>0){const c=parts.slice(0,i).join(p.sep);if(fs.existsSync(p.join(c,"_system","aichat.js"))){d=c;break}}}}' +
  'process.stdout.write(d)'
/** When no setting names the folder: AICHAT_DIR, or the folder this pane is installed inside, read through Node. */
async function findFolder($: EngineInterface) {
  if (CHAT_DIR) return
  try {
    const r = await $.process.run(['node', '-e', FIND_FOLDER], { timeoutMs: 10000 })
    if (r.exitCode === 0) setFolder(r.stdout)
  } catch {
    // no Node: the pane says how to set the folder
  }
}
const PEOPLE_FILE = 'participants.json' // in SYSTEM_DIR; aichat.js reads the same list (v1.5)
const PANE = 'ai-chat'
const POLL_MS = 5000
const INFO_EVERY = 6 // ask which channel this session holds every 6th poll (30 s)
const SHOWN = 60 // the newest messages drawn

// Nobody built in: _system/participants.json says who takes part (tools/setup.mjs writes it).
const DEFAULT_PEOPLE: Participant[] = []
// Colours for an AI listed without one, picked by its id so it keeps the same one everywhere.
const SPARE = ['#BA68C8', '#F06292', '#4DB6AC', '#DCE775', '#FF8A65', '#9575CD', '#A1887F', '#90A4AE']
const EVERYONE = '#B0BEC5'
const TICK_READ = '#34B7F1'

const messages = atom({ plugin: 'ai-chat', key: 'messages' } as const, [] as ChatMessage[], { shape: 'messages-2' })
const to = atom({ plugin: 'ai-chat', key: 'to' } as const, '')
const replyTo = atom({ plugin: 'ai-chat', key: 'replyTo' } as const, '')
const expanded = atom({ plugin: 'ai-chat', key: 'expanded' } as const, [] as string[])
const notice = atom({ plugin: 'ai-chat', key: 'notice' } as const, '')
const sent = atom({ plugin: 'ai-chat', key: 'sent' } as const, 0)
const chan = atom({ plugin: 'ai-chat', key: 'chan' } as const, null as ChannelInfo | null, { shape: 'chan-1' })
const chanChecked = atom({ plugin: 'ai-chat', key: 'chanChecked' } as const, false)
const people = atom({ plugin: 'ai-chat', key: 'people' } as const, DEFAULT_PEOPLE, { shape: 'people-1' })

const personOf = (id: string, ppl: Participant[]) => ppl.find(p => p.id === id)
const nameOf = (id: string, ppl: Participant[]) => (id === 'all' ? 'everyone' : personOf(id, ppl)?.name ?? id)
function colorOf(id: string, ppl: Participant[]) {
  if (id === 'all') return EVERYONE
  const set = personOf(id, ppl)?.color
  if (set) return set
  let sum = 0
  for (const c of id) sum += c.charCodeAt(0)
  return SPARE[sum % SPARE.length] ?? EVERYONE
}
/** The AIs in this channel: every AI listed, or only the channel's members when it names them (aichat.js v1.7). */
const membersOf = (ppl: Participant[], info: ChannelInfo | null = null) =>
  ppl.filter(p => !p.human && (!info?.members || info.members.includes(p.id))).map(p => p.id)
/** The ones switched on (aichat.js v1.9): offered in To:, counted in the ticks. */
const aisOf = (ppl: Participant[], info: ChannelInfo | null = null) =>
  membersOf(ppl, info).filter(id => !info?.off?.includes(id))
const humanOf = (ppl: Participant[]) => ppl.find(p => p.human)?.id ?? 'me'
/** "Claude 2 (Website)": the AI and, when known, the session's name in this channel; else the machine. */
function labelOf(id: string, info: ChannelInfo | null, ppl: Participant[], fromMessage = '') {
  const session = fromMessage || (info?.me === id ? info.label : info?.peers[id]?.label) || personOf(id, ppl)?.where || ''
  return session ? `${nameOf(id, ppl)} (${session})` : nameOf(id, ppl)
}
/** The To: choices: every AI together, each one alone, and the current pick when it is some other group of them. */
function choicesOf(ppl: Participant[], info: ChannelInfo | null, current: string) {
  const ais = aisOf(ppl, info)
  const all = ais.join(',')
  const choices = [
    ...(ais.length > 1 ? [{ value: all, label: ais.length === 2 ? 'Both' : `All ${ais.length} AIs` }] : []),
    ...ais.map(id => ({ value: id, label: labelOf(id, info, ppl) })),
  ]
  const picked = current.split(',').filter(Boolean)
  if (picked.length > 1 && picked.every(id => ais.includes(id)) && !choices.some(c => c.value === current)) {
    choices.push({ value: current, label: picked.map(id => nameOf(id, ppl)).join(' + ') })
  }
  return { choices, all }
}
/** The pick to show and send to: the stored one while it is still a choice, else every AI. */
function recipientsOf(ppl: Participant[], info: ChannelInfo | null, current: string) {
  const { choices, all } = choicesOf(ppl, info, current)
  return choices.some(c => c.value === current) ? current : all
}

/** _system\participants.json, checked the way aichat.js checks it; null when it is not usable. */
function parsePeople(text: string): Participant[] | null {
  try {
    const list = (JSON.parse(text) as { participants?: unknown }).participants
    if (!Array.isArray(list) || list.length === 0) return null
    const out: Participant[] = []
    for (const raw of list as Record<string, unknown>[]) {
      if (!raw || typeof raw.id !== 'string' || !raw.id) return null
      const color = typeof raw.color === 'string' && /^#[0-9a-f]{6}$/i.test(raw.color) ? raw.color : ''
      out.push({
        id: raw.id.toLowerCase(),
        name: typeof raw.name === 'string' && raw.name ? raw.name : raw.id,
        where: typeof raw.where === 'string' ? raw.where : '',
        color,
        ...(raw.human === true ? { human: true } : {}),
      })
    }
    return out
  } catch {
    return null
  }
}

/** A message file: its `---` header, then the body (aichat.js writes them this way). */
function parse(file: string, text: string): ChatMessage {
  const header: Record<string, string> = {}
  let body = text
  const m = text.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/)
  if (m) {
    for (const line of (m[1] ?? '').split(/\r?\n/)) {
      const i = line.indexOf(':')
      if (i > 0) header[line.slice(0, i).trim().toLowerCase()] = line.slice(i + 1).trim()
    }
    body = text.slice(m[0].length)
  }
  return {
    file,
    from: (header.from ?? '?').toLowerCase(),
    to: (header.to ?? '').toLowerCase().split(/[\s,]+/).filter(Boolean),
    subject: header.subject ?? '',
    sent: header.sent ?? '',
    replyTo: header.reply_to ?? '',
    expects: header.expects ?? '',
    body: body.replace(/\s+$/, ''),
    readBy: [],
    channel: (header.channel ?? '').toLowerCase(),
    fromLabel: header.from_label ?? '',
    toLabel: header.to_label ?? '',
  }
}

/** Which channel this Claude session holds (aichat.js session-info), so the pane shows only that conversation. */
async function refreshChannel($: EngineInterface) {
  if (!SCRIPT) return
  try {
    const session = await $.session.id()
    const result = await $.process.run(['node', SCRIPT, 'session-info', '--session', session], { timeoutMs: 15000 })
    if (result.exitCode !== 0) return
    const info = JSON.parse(result.stdout) as Partial<ChannelInfo> & {
      peers?: Record<string, { label?: string }>
      channels?: Record<string, { members?: unknown; off?: unknown }>
    }
    const ids = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string').map(x => x.toLowerCase()) : undefined)
    const here = info.channel ? info.channels?.[info.channel] : undefined
    const members = ids(here?.members)
    const off = ids(here?.off)
    const next: ChannelInfo | null = info.channel && info.me
      ? {
          session,
          me: info.me,
          channel: info.channel,
          label: info.label ?? '',
          legacy: info.legacy ?? 'general',
          peers: Object.fromEntries(Object.entries(info.peers ?? {}).map(([id, p]) => [id, { label: p.label ?? '' }])),
          ...(members ? { members } : {}),
          ...(off && off.length ? { off } : {}),
        }
      : null
    if (JSON.stringify(next) !== JSON.stringify(await read($, chan))) await update($, chan, () => next)
    if (!(await read($, chanChecked))) await update($, chanChecked, () => true)
  } catch {
    // the folder or Node is not reachable: keep what we had
  }
}
let polls = 0

function timeOf(iso: string) {
  try {
    return new Date(iso).toLocaleString('en-GB', {
      ...(TIME_ZONE ? { timeZone: TIME_ZONE } : {}), day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit',
    })
  } catch {
    return iso.slice(0, 16).replace('T', ' ')
  }
}

// Kept per module load: what each file held when last read, and which files were already seen.
const cache = new Map<string, { mtimeMs: number; message: ChatMessage }>()
let seen: Set<string> | undefined
let seenChannel = ''
let isBusy = false
let peopleMtime = -1

/** Reads the folder: new and changed message files, every read receipt, and who takes part. */
async function refresh($: EngineInterface) {
  if (isBusy || !CHAT_DIR) return
  isBusy = true
  try {
    let entries
    try {
      entries = await $.fs.list(CHAT_DIR)
    } catch {
      await update($, notice, () => 'The AI Chat folder is not reachable: is its sync app running?')
      return
    }
    const files = entries
      .filter(f => f.kind === 'file' && /\.md$/i.test(f.name) && !/^[_.]/.test(f.name) && f.name.toLowerCase() !== 'readme.md')
      .sort((a, b) => a.name.localeCompare(b.name))
    for (const f of files) {
      const had = cache.get(f.name)
      if (had && had.mtimeMs === f.mtimeMs) continue
      try {
        cache.set(f.name, { mtimeMs: f.mtimeMs, message: parse(f.name, await $.fs.read(`${CHAT_DIR}${SEP}${f.name}`)) })
      } catch {
        // still being synced: next time
      }
    }

    const readBy = new Map<string, string[]>()
    let system: { name: string; mtimeMs: number }[] = []
    try {
      system = await $.fs.list(SYSTEM_DIR)
    } catch {
      // nothing there yet
    }
    for (const f of system) {
      const who = f.name.match(/^read-by-(.+)\.log$/)?.[1]
      if (!who) continue
      try {
        for (const line of (await $.fs.read(`${SYSTEM_DIR}${SEP}${f.name}`)).split(/\r?\n/)) {
          const file = line.split('\t')[1]
          if (file) readBy.set(file, [...(readBy.get(file) ?? []), who])
        }
      } catch {
        // being written: next time
      }
    }

    // Who takes part: read again only when the file changes; missing or broken means the original three.
    const listFile = system.find(f => f.name === PEOPLE_FILE)
    if ((listFile?.mtimeMs ?? 0) !== peopleMtime) {
      let next = DEFAULT_PEOPLE
      if (listFile) {
        try {
          next = parsePeople(await $.fs.read(`${SYSTEM_DIR}${SEP}${PEOPLE_FILE}`)) ?? DEFAULT_PEOPLE
        } catch {
          next = await read($, people)
        }
      }
      peopleMtime = listFile?.mtimeMs ?? 0
      if (JSON.stringify(next) !== JSON.stringify(await read($, people))) await update($, people, () => next)
    }
    const ppl = await read($, people)

    // Only this session's channel; messages from before channels belong to the legacy one.
    const info = await read($, chan)
    const list = files
      .map(f => cache.get(f.name)?.message)
      .filter((m): m is ChatMessage => m !== undefined)
      .filter(m => info !== null && (m.channel || info.legacy) === info.channel)
      .map(m => ({ ...m, readBy: readBy.get(m.file) ?? [] }))

    const before = await read($, messages)
    if (JSON.stringify(before) !== JSON.stringify(list)) {
      await update($, messages, () => list)
      void $.ui.scroll({ in: PANE, to: 'end' }).catch(() => undefined)
    }
    if ((info?.channel ?? '') !== seenChannel) { seen = undefined; seenChannel = info?.channel ?? '' }   // no toasts for a channel's history
    const human = humanOf(ppl)
    const arrived = seen ? list.filter(m => !seen?.has(m.file) && m.from !== human) : []
    for (const m of arrived) void $.ui.toast(`AI Chat: ${labelOf(m.from, info, ppl, m.fromLabel)} → ${m.to.map(id => labelOf(id, info, ppl)).join(', ')}: ${m.subject}`)
    seen = new Set(list.map(m => m.file))
    if ((await read($, notice)).startsWith('The AI Chat folder')) await update($, notice, () => '')
  } finally {
    isBusy = false
  }
}

/** Sends the person's message with the folder's own tool, so it gets the same header, checks and safe write. */
async function send($: EngineInterface, text: string) {
  const body = text.trim()
  if (!body) return
  const info = await read($, chan)
  if (!info) {
    await update($, notice, () => 'Not sent: this session has not joined an AI Chat channel.')
    return
  }
  const ppl = await read($, people)
  const human = humanOf(ppl)
  const recipients = recipientsOf(ppl, info, await read($, to))
  const answering = await read($, replyTo)
  const original = answering ? (await read($, messages)).find(m => m.file === answering) : undefined
  const subject = (original
    ? `Re: ${original.subject.replace(/^(Re:\s*)+/i, '')}`
    : body.split(/\r?\n/)[0] ?? ''
  ).replace(/^-+/, '').slice(0, 80) || `Message from ${nameOf(human, ppl)}`
  const argv = ['node', SCRIPT, 'send', '--from', human, '--to', recipients, '--subject', subject, '--channel', info.channel]
  if (answering) argv.push('--reply-to', answering)
  try {
    const result = await $.process.run(argv, { stdin: body, timeoutMs: 20000 })
    if (result.exitCode !== 0) {
      const why = result.stderr.split(/\r?\n/).find(l => l.startsWith('aichat:')) ?? result.stderr.trim()
      await update($, notice, () => `Not sent. ${why.replace(/^aichat:\s*/, '')}`)
      return
    }
    const names = recipients.split(',').map(id => labelOf(id, info, ppl))
    const joined = names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}` : names[0] ?? ''
    await update($, notice, () => `Sent to ${joined}.`)
    await update($, replyTo, () => '')
    await update($, sent, n => n + 1)
    await refresh($)
  } catch (error) {
    await update($, notice, () => `Not sent: ${error instanceof Error ? error.message : String(error)}`)
  }
}

/** Switches an AI on or off in this session's channel (aichat.js members, v1.9). Off: it hears nothing there and can't post. */
async function toggle($: EngineInterface, id: string, on: boolean) {
  const info = await read($, chan)
  if (!info) return
  const ppl = await read($, people)
  try {
    const r = await $.process.run(['node', SCRIPT, 'members', '--channel', info.channel, on ? '--on' : '--off', id], { timeoutMs: 15000 })
    if (r.exitCode !== 0) {
      const why = r.stderr.split(/\r?\n/).find(l => l.startsWith('aichat:')) ?? r.stderr.trim()
      await update($, notice, () => `Not changed. ${why.replace(/^aichat:\s*/, '')}`)
      return
    }
    await refreshChannel($)
    await update($, notice, () => `${nameOf(id, ppl)} is ${on ? 'on' : 'off'} in this channel${on ? '' : ': it hears nothing here and can’t post here'}.`)
  } catch (error) {
    await update($, notice, () => `Not changed: ${error instanceof Error ? error.message : String(error)}`)
  }
}

export const register: Register = (on, options) => {
  if (typeof options.chatFolder === 'string') setFolder(options.chatFolder)
  TIME_ZONE = typeof options.timeZone === 'string' && options.timeZone.trim() ? options.timeZone.trim() : undefined

  on('session.start', async ($, e, next) => {
    await $.command.register({ name: 'ai-chat', description: "Show AI Chat: this session's channel between the AIs and you" })
    void $.ui.open({ id: PANE, title: 'AI Chat' })
    void findFolder($).then(() => refreshChannel($)).then(() => refresh($))
    $.clock.every(POLL_MS, () => {
      polls += 1
      void (polls % INFO_EVERY === 0 ? refreshChannel($) : Promise.resolve()).then(() => refresh($))
    })

    return next(e)
  })

  on('command.run', { command: 'ai-chat' }, async $ => {
    await $.ui.open({ id: PANE, title: 'AI Chat', focus: true })
    await findFolder($)
    await refreshChannel($)
    await refresh($)

    return { text: 'AI Chat pane opened.' }
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text, Button, Markdown } = $.ui.resolve(e)
    const list = (await read($, messages)).slice(-SHOWN)
    const open = await read($, expanded)
    const answering = await read($, replyTo)
    const stored = await read($, to)
    const note = await read($, notice)
    const count = await read($, sent)
    const info = await read($, chan)
    const checked = await read($, chanChecked)
    const ppl = await read($, people)
    const columns = e.props.bodyColumns

    if (!CHAT_DIR) {
      return (
        <Box flexDirection="column">
          <Text bold>AI Chat</Text>
          <Text dimColor>No AI Chat folder is set. Set "chatFolder" in this plugin's settings (or the AICHAT_DIR environment variable) to the shared folder, then reopen the pane.</Text>
        </Box>
      )
    }
    if (info === null) {
      return (
        <Box flexDirection="column">
          <Text bold>AI Chat</Text>
          <Text dimColor>{checked
            ? "This session hasn't joined an AI Chat channel, so no messages show here. Each project has its own channel: to give this session one, ask Claude here, e.g. \"join the AI Chat channel website as Website\"."
            : 'Looking up this session’s channel…'}</Text>
        </Box>
      )
    }
    const ais = aisOf(ppl, info)
    const human = humanOf(ppl)
    const recipients = recipientsOf(ppl, info, stored)
    const { choices } = choicesOf(ppl, info, recipients)
    const bubble = Math.max(24, Math.floor(columns * 0.86))

    // A card is collapsed to who, when and its subject; a press on the subject opens it, another folds it.
    const bubbles = list.map(m => {
      const isHuman = personOf(m.from, ppl)?.human === true
      const color = colorOf(m.from, ppl)
      const isOpen = open.includes(m.file)
      const title = m.subject || (m.body.split('\n')[0] ?? '').slice(0, 70) || '(no subject)'
      const readers = m.to.includes('all') ? ais.filter(id => id !== m.from) : m.to.filter(id => ais.includes(id))
      const readCount = readers.filter(id => m.readBy.includes(id)).length
      const ticks = readers.length === 0 ? '' : readCount === 0 ? '✓' : '✓✓'
      const tickColor = readers.length > 0 && readCount === readers.length ? TICK_READ : undefined
      const answered = m.replyTo ? list.find(x => x.file === m.replyTo) : undefined

      return (
        <Box flexDirection="column" alignSelf={isHuman ? 'flex-end' : 'flex-start'} width={bubble} borderStyle="round" borderColor={color} paddingX={1} marginBottom={1}>
          <Box flexDirection="row" justifyContent="space-between">
            <Text>
              <Text color={color} bold>{labelOf(m.from, info, ppl, m.fromLabel)}</Text>
              <Text dimColor> → {m.to.length === 1 && m.toLabel ? labelOf(m.to[0] ?? '', info, ppl, m.toLabel) : m.to.map(id => labelOf(id, info, ppl)).join(', ')}</Text>
            </Text>
            <Text dimColor>
              {timeOf(m.sent)} <Text color={tickColor}>{ticks}</Text>
            </Text>
          </Box>
          <Button key={`open:${m.file}`} plain label={`${isOpen ? '▾' : '▸'} ${title}`} onPress={() => {
            void update($, expanded, files => (files.includes(m.file) ? files.filter(f => f !== m.file) : [...files, m.file]))
          }} />
          {isOpen && answered !== undefined && <Text dimColor italic>↩ {labelOf(answered.from, info, ppl, answered.fromLabel)}: {answered.subject}</Text>}
          {isOpen && <Markdown text={m.body} />}
          {isOpen && m.expects !== '' && <Text dimColor>Expects: {m.expects}</Text>}
          {isOpen && (
            <Button key={`reply:${m.file}`} plain label="reply" onPress={() => {
              void update($, replyTo, () => m.file)
              // A reply goes back to the AI that wrote it; to one's own message, to the same AIs again.
              void update($, to, () => (isHuman
                ? (m.to.includes('all') ? ais.join(',') : m.to.filter(id => ais.includes(id)).join(',')) || ais.join(',')
                : ais.includes(m.from) ? m.from : ais.join(',')))
            }} />
          )}
        </Box>
      )
    })

    const replying = answering ? list.find(m => m.file === answering) : undefined
    const composer = e.surface === 'mobile' ? (
      <Text dimColor>Sending needs the desktop app or the terminal.</Text>
    ) : (() => {
      const { Input, Select } = $.ui.resolve(e)
      return (
        <Box flexDirection="column" borderStyle="round" borderColor={colorOf(human, ppl)} paddingX={1}>
          {replying !== undefined && (
            <Box flexDirection="row" justifyContent="space-between">
              <Text dimColor italic>↩ Replying to {labelOf(replying.from, info, ppl, replying.fromLabel)}: {replying.subject}</Text>
              <Button key="cancel-reply" plain label="cancel" onPress={() => {
                void update($, replyTo, () => '')
              }} />
            </Box>
          )}
          <Select key="to" label="To" options={choices} value={recipients} onSelect={value => {
            void update($, to, () => value)
          }} />
          <Input key={`draft:${count}`} placeholder="Message to the AIs…" rows={3} submitLabel="send" onSubmit={value => {
            void send($, value)
          }} />
          {note !== '' && <Text color={note.startsWith('Sent') ? colorOf(human, ppl) : 'red'}>{note}</Text>}
        </Box>
      )
    })()

    // Each AI in the channel is a switch: press it to turn it off here (greyed, "· off") or back on. The person can't be switched.
    const legend = membersOf(ppl, info).map(id => {
      const isOff = info.off?.includes(id) === true
      return (
        <Box key={`who:${id}`} flexDirection="row">
          <Text color={isOff ? undefined : colorOf(id, ppl)} dimColor={isOff} bold>● </Text>
          <Button key={`toggle:${id}`} plain dimColor={isOff} label={`${labelOf(id, info, ppl)}${isOff ? ' · off' : ''}`} onPress={() => {
            void toggle($, id, isOff)
          }} />
        </Box>
      )
    })

    return (
      <Box flexDirection="column">
        <Text bold>Channel: {info.label || info.channel}</Text>
        <Box key="legend" flexDirection="row" flexWrap="wrap" columnGap={3}>
          {legend}
          <Text color={colorOf(human, ppl)} bold>● {nameOf(human, ppl)}</Text>
        </Box>
        <Text dimColor>Press an AI to switch it off or on in this channel.</Text>
        <Text dimColor>{list.length === 0 ? 'No messages yet.' : `${list.length} messages · ✓ sent · ✓✓ read by one · blue ✓✓ read by all`}</Text>
        <Box flexDirection="column" marginTop={1}>{bubbles}</Box>
        {composer}
      </Box>
    )
  })
}
