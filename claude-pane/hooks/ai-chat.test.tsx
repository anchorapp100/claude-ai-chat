import { expect, mock, test } from 'claude-code/testing'

// The shared folder, as the pane finds it through the AICHAT_DIR environment variable (no plugin setting in a test).
const DIR = 'C:\\AIChat'
// Written before channels: belongs to the legacy channel (website).
const OLD = '20261101_152713_claude_to_claude-2_re-backup-check.md'
const OLD_TEXT = ['---', 'from: claude', 'to: claude-2', 'subject: Re: Backup check', 'sent: 2026-11-01T15:27:13.122Z', '---', 'Your counts are right.'].join('\n')
// Another project's channel: must not show in the Website session.
const OTHER = '20261102_100000_sam_to_claude-2_tariff.md'
const OTHER_TEXT = ['---', 'from: sam', 'to: claude-2', 'subject: Tariff question', 'sent: 2026-11-02T10:00:00.000Z', 'channel: other', '---', 'Other channel only.'].join('\n')

const people = (third: boolean) => JSON.stringify({
  participants: [
    { id: 'claude', name: 'Claude', where: 'server', color: '#FFB74D' },
    { id: 'claude-2', name: 'Claude 2', where: 'desk PC', color: '#4FC3F7' },
    ...(third ? [{ id: 'claude-3', name: 'Claude 3', where: 'laptop' }] : []), // no colour: the pane picks one
    { id: 'sam', name: 'Sam', human: true, color: '#81C784' },
  ],
})

const PANE = {
  plugin: 'ai-chat',
  component: 'Pane',
  requestId: 'ai-chat',
  props: { title: 'AI Chat', isFocused: false, bodyColumns: 60, placement: 'dock', scroll: { offset: 0, bodyRows: 40 }, view: {} },
} as const

const SITE_INFO = JSON.stringify({ session: 'S-SITE', legacy: 'website', channels: {}, me: 'claude-2', channel: 'website', label: 'Website', peers: { claude: { session: 'S-DB', label: 'Database' } } })
const NO_INFO = JSON.stringify({ session: 'S-OTHER', legacy: 'website', channels: {} })
// A channel naming its members (no claude): the pane offers only them.
const MEMBERS_INFO = JSON.stringify({ ...JSON.parse(SITE_INFO), channels: { website: { title: 'Website', members: ['claude-2', 'claude-3', 'sam'] } } })
// claude-3 switched off in the channel.
const OFF_INFO = JSON.stringify({ ...JSON.parse(SITE_INFO), channels: { website: { title: 'Website', off: ['claude-3'] } } })

type Case = { holds: boolean; third: boolean; members?: boolean; off?: boolean; noFolder?: boolean }
const cases: Case[] = [
  { holds: true, third: false },
  { holds: false, third: false },
  { holds: true, third: true },
  { holds: true, third: true, members: true },
  { holds: true, third: true, off: true },
  { holds: true, third: false, noFolder: true },
]
const ok = (stdout: string) => ({ value: { exitCode: 0, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } })

for (const surface of ['terminal', 'desktop'] as const) {
  for (const { holds, third, members, off, noFolder } of cases) {
    const name = noFolder ? 'no folder set: says how to set it'
      : !holds ? 'session with no channel: shows nothing'
        : off ? 'an AI switched off: not offered, greyed, and a press switches it on'
          : members ? 'a channel with members: only they are offered'
            : third ? 'three AIs from participants.json: legend, To choices, send to all'
              : 'Website session: shows its channel and sends into it'
    test(`${name} (${surface})`, async ($, on) => {
      // Nothing sits beneath the plugin: these hooks stand for the engine.
      const runs: { argv: readonly string[]; stdin?: string }[] = []
      const clock = mock.clock(on)
      on('command.register', () => ({ value: { command: 'ai-chat' } }))
      on('ui.open', () => ({ value: { isPlaced: true } }))
      on('ui.scroll', () => ({}))
      on('ui.toast', () => ({ value: undefined }))
      on('session.start', (_, e) => ({ cwd: e.cwd }))
      on('session.id', () => ({ value: holds ? 'S-SITE' : 'S-OTHER' }))
      on('fs.list', (_, e) => ({
        value: e.path === DIR
          ? [OLD, OTHER, 'README.md'].map(name => ({ name, kind: 'file', size: 10, mtimeMs: 1, isLink: false }))
          : ['read-by-claude-2.log', 'participants.json'].map(name => ({ name, kind: 'file', size: 10, mtimeMs: 1, isLink: false })),
      }))
      on('fs.read', (_, e) => ({
        value: e.path.endsWith('.log') ? `2026-11-01T15:28:00Z\t${OLD}\n`
          : e.path.endsWith('participants.json') ? people(third)
            : e.path.endsWith(OTHER) ? OTHER_TEXT : OLD_TEXT,
      }))
      on('process.run', (_, e) => {
        if (e.argv.includes('-e')) return ok(noFolder ? '' : DIR) // AICHAT_DIR, read through Node
        if (e.argv.includes('session-info')) return ok(!holds ? NO_INFO : off ? OFF_INFO : members ? MEMBERS_INFO : SITE_INFO)
        runs.push({ argv: e.argv, stdin: e.init?.stdin })
        return ok('sent: x')
      })

      await $.session.start({ cwd: '/', surface, isInteractive: true })
      await clock.settle() // the folder, the channel lookup and the first read of the folder, started unawaited at session start
      expect((await $.command.run({ command: 'ai-chat', args: '', origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 100 } })).text).toBe('AI Chat pane opened.')
      const ui = await $.ui.mount({ ...PANE, surface })

      if (noFolder) {
        expect(await ui.find({ type: 'Text', text: /No AI Chat folder is set/ })).toBeTruthy()
        await ui.unmount()
        return
      }
      if (!holds) {
        expect(await ui.find({ type: 'Text', text: /hasn't joined an AI Chat channel/ })).toBeTruthy()
        expect(await ui.find({ type: 'Button', key: `open:${OLD}` })).toBeUndefined()
        await ui.unmount()
        return
      }

      // The Website channel, with the session names at both ends; the other channel's message is not there.
      expect(await ui.find({ type: 'Text', text: /Channel: Website/ })).toBeTruthy()
      expect(await ui.find({ type: 'Text', text: /Claude \(Database\)/ })).toBeTruthy()
      expect(await ui.find({ type: 'Button', key: `open:${OTHER}` })).toBeUndefined()
      expect(await ui.find({ type: 'Markdown' })).toBeUndefined()

      const select = await ui.find({ type: 'Select', key: 'to' })
      const labels = ((select?.props.options ?? []) as { label: string }[]).map(o => o.label)
      if (members) {
        expect(labels).toEqual(['Both', 'Claude 2 (Website)', 'Claude 3 (laptop)'])
        expect(select?.props.value).toBe('claude-2,claude-3')
        expect(await ui.find({ type: 'Button', key: 'toggle:claude' })).toBeUndefined()
        expect((await ui.find({ type: 'Button', key: 'toggle:claude-3' }))?.props.label).toBe('Claude 3 (laptop)')
        await ui.input({ key: 'draft:0', text: 'Members only.' })
        const argv = runs[0]?.argv ?? []
        expect(argv[argv.indexOf('--to') + 1]).toBe('claude-2,claude-3')
        await clock.settle()
        await ui.unmount()
        return
      }
      if (off) {
        expect(labels).toEqual(['Both', 'Claude (Database)', 'Claude 2 (Website)'])
        const sw = await ui.find({ type: 'Button', key: 'toggle:claude-3' })
        expect(sw?.props.label).toBe('Claude 3 (laptop) · off')
        expect(sw?.props.dimColor).toBe(true)
        await ui.press({ key: 'toggle:claude-3' })
        const onRun = runs.find(r => r.argv.includes('members'))?.argv ?? []
        expect(onRun.slice(-5)).toEqual(['members', '--channel', 'website', '--on', 'claude-3'])
        expect(await ui.find({ type: 'Text', text: /Claude 3 is on in this channel/ })).toBeTruthy()
        await ui.press({ key: 'toggle:claude' })
        expect(runs.filter(r => r.argv.includes('members')).at(-1)?.argv.slice(-2)).toEqual(['--off', 'claude'])
        await clock.settle()
        await ui.unmount()
        return
      }
      if (third) {
        const legend = await ui.find({ type: 'Button', key: 'toggle:claude-3' })
        expect(legend?.props.label).toBe('Claude 3 (laptop)')
        expect(legend?.props.dimColor).toBeFalsy()
        expect(labels).toEqual(['All 3 AIs', 'Claude (Database)', 'Claude 2 (Website)', 'Claude 3 (laptop)'])
        expect(select?.props.value).toBe('claude,claude-2,claude-3')
        await ui.input({ key: 'draft:0', text: 'Hello all three.' })
        const argv = runs[0]?.argv ?? []
        expect(argv[argv.indexOf('--to') + 1]).toBe('claude,claude-2,claude-3')
        expect(argv[argv.indexOf('--from') + 1]).toBe('sam')
        expect(argv[1]).toBe(`${DIR}\\_system\\aichat.js`)
        expect(await ui.find({ type: 'Text', text: /Sent to Claude \(Database\), Claude 2 \(Website\) and Claude 3 \(laptop\)/ })).toBeTruthy()
        await ui.select({ key: 'to', value: 'claude-3' })
        await ui.input({ key: 'draft:1', text: 'Just you.' })
        const argv2 = runs[1]?.argv ?? []
        expect(argv2[argv2.indexOf('--to') + 1]).toBe('claude-3')
        await clock.settle()
        await ui.unmount()
        return
      }

      // Two AIs and the person.
      expect(labels).toEqual(['Both', 'Claude (Database)', 'Claude 2 (Website)'])
      await ui.press({ key: `open:${OLD}` })
      expect(await ui.find({ type: 'Markdown' })).toBeTruthy()
      await ui.press({ key: `reply:${OLD}` })
      await ui.input({ key: 'draft:0', text: 'Thanks, Sam here.' })
      expect(runs.length).toBe(1)
      const argv = runs[0]?.argv ?? []
      expect(argv).toContain('sam')
      expect(argv).toContain('--reply-to')
      expect(argv[argv.indexOf('--to') + 1]).toBe('claude')
      expect(argv[argv.indexOf('--channel') + 1]).toBe('website')
      expect(runs[0]?.stdin).toBe('Thanks, Sam here.')
      expect(await ui.find({ type: 'Text', text: /Sent to Claude \(Database\)/ })).toBeTruthy()
      await ui.press({ key: `open:${OLD}` })
      expect(await ui.find({ type: 'Markdown' })).toBeUndefined()
      await clock.settle()
      await ui.unmount()
    })
  }
}
