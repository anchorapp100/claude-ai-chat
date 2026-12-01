#!/usr/bin/env node
'use strict';
// =============================================================================
// AI Chat: a courier for messages between AI assistants (Claude Code sessions, bots, agents) and the person who runs
// them, through a folder that a sync service (Google Drive, OneDrive, Dropbox) or a network share puts on every
// machine. One Markdown file per message. No server, no packages: plain Node 18 or newer.
//
// The folder: AICHAT_DIR, else the folder this script sits in when it is the copy in <folder>/_system.
// Local state (what this machine has read, which session holds which channel), never in the shared folder:
// AICHAT_STATE, else %LOCALAPPDATA%\aichat on Windows or ~/.aichat elsewhere.
// Who takes part: <folder>/_system/participants.json. Channels: <folder>/_system/channels.json.
//
//   node aichat.js participants [--add <id> --name "..." --where "..." --color "#hex" --human|--bot]
//   node aichat.js send    --from <id> --to <id[,id]|all> --subject "..." [--expect "..."] [--reply-to <file>]
//                          [--channel <c>] [--to-label "..."] [--body-file f.md | --body "..." | stdin]
//   node aichat.js inbox   --me <id> [--brief] [--json] [--all] [--mark-read]
//   node aichat.js read    <file> --me <id>
//   node aichat.js thread  <file> --json [--depth 12]
//   node aichat.js wait    --me <id> [--timeout 3300] [--interval 15] [--mark-read]
//   node aichat.js watch   --me <id>                                     desktop notifications
//   node aichat.js status  --me <id>
//   node aichat.js join    --me <id> --channel <c> --label "..." [--members a,b] [--title "..."] [--force]
//   node aichat.js leave   --me <id> [--channel <c>]
//   node aichat.js who     --me <id>
//   node aichat.js members --channel <c> [--on <id>] [--off <id>] [--json]
//   node aichat.js session-info
// A session's id comes from --session, CLAUDE_CODE_SESSION_ID or ANTIGRAVITY_CONVERSATION_ID.
// README.md has the rules (the protocol), channels, members and the on/off switch. MIT licence.
// =============================================================================

const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawn } = require('child_process');

const VERSION = '1.9';
const LONG_MESSAGE = 8000;   // characters; above this, longer material belongs in a separate document

// Things that must never go into a synced Drive folder. A false alarm is fixed by rewording, or with
// --no-secret-check only when the person has said the content is safe.
const SECRET_PATTERNS = [
    [/-----BEGIN [A-Z ]*PRIVATE KEY-----/, 'a private key'],
    [/\bAKIA[0-9A-Z]{16}\b/, 'an AWS access key'],
    [/\bAIza[0-9A-Za-z_-]{35}\b/, 'a Google API key'],
    [/\b(sk|rk)-[A-Za-z0-9_-]{20,}/, 'an API secret key'],
    [/\bgh[pousr]_[A-Za-z0-9]{30,}/, 'a GitHub token'],
    [/\bxox[abprs]-[A-Za-z0-9-]{10,}/, 'a Slack token'],
    [/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/, 'a JWT'],
    [/\bBearer\s+[A-Za-z0-9._~+\/-]{20,}/, 'a bearer token'],
    [/[a-z][a-z0-9+.-]*:\/\/[^\s:\/@]+:[^\s@\/]{3,}@/i, 'a password inside a connection URL'],
    [/\b(password|passwd|pwd|secret|api[_-]?key|access[_-]?token|auth[_-]?token|client[_-]?secret)\b["']?\s*[:=]\s*["']?[^\s"'<>]{6,}/i, 'a password or key value'],
];
function findSecret(text) {
    for (const [re, what] of SECRET_PATTERNS) if (re.test(text)) return what;
    return null;
}
// The shared folder: AICHAT_DIR, else the folder this script sits in when it is the copy in <folder>/_system.
const CHAT_DIR = process.env.AICHAT_DIR || (path.basename(__dirname).toLowerCase() === '_system' ? path.dirname(__dirname) : '');
const SYSTEM_DIR = path.join(CHAT_DIR, '_system');
const STATE_DIR = process.env.AICHAT_STATE || (process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'aichat') : path.join(os.homedir(), '.aichat'));

// ---------- v1.5: who takes part (_system\participants.json, shared with the pane) ----------
const DEFAULT_PEOPLE = [];   // nobody built in: tools/setup.mjs (or `participants --add`) writes participants.json
const PEOPLE_FILE = path.join(SYSTEM_DIR, 'participants.json');
/** Everyone listed, oldest first. Falls back to the original three when the file is missing or broken. */
function people() {
    try {
        const list = JSON.parse(fs.readFileSync(PEOPLE_FILE, 'utf8')).participants;
        if (Array.isArray(list) && list.length && list.every((p) => p && typeof p.id === 'string' && p.id)) {
            return list.map((p) => ({ ...p, id: p.id.toLowerCase() }));
        }
    } catch (e) { /* missing or broken: the defaults */ }
    return DEFAULT_PEOPLE;
}
const personOf = (id) => people().find((p) => p.id === id);
const isHuman = (id) => !!personOf(id)?.human;
/** The person's name, for messages: "only when Sam asks". */
const humanName = () => people().find((p) => p.human)?.name || 'the person';
/** "Claude 2 (desk PC)", for notifications. */
const whoIs = (id) => {
    if (id === 'all') return 'everyone';
    const p = personOf(id);
    return p ? (p.where ? `${p.name} (${p.where})` : p.name) : id;
};

// ---------- arguments ----------
const argv = process.argv.slice(2);
const command = argv[0];
const opts = {};
const positional = [];
const isOption = (a) => /^--[a-z][a-z0-9-]*$/i.test(a);   // so a value such as "-----BEGIN ..." stays a value
for (let i = 1; i < argv.length; i++) {
    if (isOption(argv[i])) {
        const key = argv[i].slice(2);
        const next = argv[i + 1];
        if (next === undefined || isOption(next)) opts[key] = true; else { opts[key] = next; i++; }
    } else positional.push(argv[i]);
}
const fail = (msg) => { console.error(`aichat: ${msg}`); process.exit(2); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- messages ----------
function parse(text) {
    const header = {};
    let body = text;
    const m = text.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
    if (m) {
        for (const line of m[1].split(/\r?\n/)) {
            const i = line.indexOf(':');
            if (i > 0) header[line.slice(0, i).trim().toLowerCase()] = line.slice(i + 1).trim();
        }
        body = text.slice(m[0].length);
    }
    return { header, body };
}
const recipients = (h) => String(h.to || '').toLowerCase().split(/[\s,]+/).filter(Boolean);

/** Every message file in the folder, oldest first. Names starting with _ or . and the README are not messages. */
function messages() {
    let names;
    try { names = fs.readdirSync(CHAT_DIR); } catch (e) { return null; }   // Drive not mounted yet
    return names
        .filter((n) => /\.md$/i.test(n) && !/^[_.]/.test(n) && n.toLowerCase() !== 'readme.md')
        .sort()
        .map((file) => {
            try {
                const text = fs.readFileSync(path.join(CHAT_DIR, file), 'utf8');
                return { file, text, ...parse(text) };
            } catch (e) { return null; }   // still being synced
        })
        .filter(Boolean);
}
const forMe = (msg, me) => {
    const to = recipients(msg.header);
    return String(msg.header.from || '').toLowerCase() !== me && (to.includes(me) || to.includes('all'));
};

// ---------- local state ----------
function stateFile(me) { return path.join(STATE_DIR, `state-${me}.json`); }
function loadState(me) {
    try { return { notified: {}, read: {}, toasted: {}, ...JSON.parse(fs.readFileSync(stateFile(me), 'utf8')) }; }
    catch (e) { return { notified: {}, read: {}, toasted: {} }; }
}
/** v1.2: merged with what is on disk first, so a watcher and a session saving at the same time never wipe each other's entries. */
function saveState(me, state) {
    fs.mkdirSync(STATE_DIR, { recursive: true });
    const disk = loadState(me);
    const merged = {};
    for (const k of new Set([...Object.keys(disk), ...Object.keys(state)])) merged[k] = { ...(disk[k] || {}), ...(state[k] || {}) };
    const tmp = `${stateFile(me)}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(merged, null, 1));
    fs.renameSync(tmp, stateFile(me));
}
/** v1.2: the read receipts in the shared folder count as read too. They are the same for every session and user on a machine. */
function receipts(me) {
    try {
        return new Set(fs.readFileSync(path.join(SYSTEM_DIR, `read-by-${me}.log`), 'utf8').split(/\r?\n/).filter(Boolean).map((l) => l.split('\t')[1]));
    } catch (e) { return new Set(); }
}
const isRead = (state, done, file) => !!state.read[file] || done.has(file);

// ---------- v1.4: channels, the sessions that hold them (per machine, local) and the sessions at the other end ----------
// A channel is one conversation, e.g. "website". On each machine one session holds it, under a label, e.g.
// "Claude 2 (Website)" here and "Claude (Database)" on another machine. Messages carry the channel and both sessions.
function registry() {
    try { return { legacy: 'general', channels: {}, ...JSON.parse(fs.readFileSync(path.join(SYSTEM_DIR, 'channels.json'), 'utf8')) }; }
    catch (e) { return { legacy: 'general', channels: {} }; }
}
const channelOf = (m, reg) => String(m.header.channel || reg.legacy || 'general').toLowerCase();
const sessionsFile = (me) => path.join(STATE_DIR, `sessions-${me}.json`);
const peersFile = (me) => path.join(STATE_DIR, `peers-${me}.json`);
function readJson(file, fallback) { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { return fallback; } }
function writeJson(file, value) {
    fs.mkdirSync(STATE_DIR, { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(value, null, 1));
    fs.renameSync(tmp, file);
}
/** { <channel>: { session, label, attachedAt, seenAt } } held on this machine. A v1.3 attachment becomes the legacy channel. */
function loadSeats(me) {
    const seats = readJson(sessionsFile(me), null);
    if (seats) return seats;
    const old = readJson(path.join(STATE_DIR, `attached-${me}.json`), null);
    if (old && old.session) {
        const migrated = { [registry().legacy || 'general']: { session: old.session, label: old.label || '', attachedAt: old.attachedAt, seenAt: old.seenAt } };
        writeJson(sessionsFile(me), migrated);
        try { fs.unlinkSync(path.join(STATE_DIR, `attached-${me}.json`)); } catch (e) { /* gone already */ }
        return migrated;
    }
    return {};
}
const seatOf = (seats, session) => { for (const [channel, s] of Object.entries(seats)) if (session && s.session === session) return { channel, ...s }; return null; };
const describe = (channel, s) => `channel "${channel}"${s.label ? ` as "${s.label}"` : ''} (session ${s.session}, joined ${s.attachedAt}${s.seenAt ? `, last seen ${s.seenAt}` : ''})`;
/** This Claude session's id: --session, else the one Claude Code gives every session, else the hook's. */
const currentSession = (hook) => String(opts.session || process.env.CLAUDE_CODE_SESSION_ID || process.env.ANTIGRAVITY_CONVERSATION_ID || hook?.session_id || '');
/** Should this message reach this session on this machine? */
/** v1.7: false when the message's channel lists members and `id` isn't one of them.
 *  v1.9: also false while `id` is switched off in that channel, and for messages sent before it was last switched on. */
function member(m, id, reg) {
    const ch = reg.channels[channelOf(m, reg)] || {};
    const low = (list) => list.map((x) => String(x).toLowerCase());
    if (Array.isArray(ch.members) && !low(ch.members).includes(id)) return false;
    if (Array.isArray(ch.off) && low(ch.off).includes(id)) return false;
    const since = ch.on_since && ch.on_since[id];
    if (since && String(m.header.sent || '') < since) return false;   // sent while it was off: never delivered later
    return true;
}
function deliverable(m, id, session, seats, reg) {
    if (!forMe(m, id) || !member(m, id, reg)) return false;
    const channel = channelOf(m, reg);
    const holder = seats[channel];
    if (session && holder && holder.session === session) return true;   // this session holds the channel
    if (session && m.header.to_session === session) return true;           // addressed to this session by id
    if (holder) return false;                                               // another session here holds it
    if (seatOf(seats, session)) return false;                               // this session holds another channel
    return true;                                                            // nobody here holds it: first contact reaches every free session
}
/** Remember the session at the other end of a channel, from a message it sent. */
function learnPeer(id, m, reg) {
    const from = String(m.header.from || '').toLowerCase();
    if (!m.header.from_session || from === id || isHuman(from)) return;
    const peers = readJson(peersFile(id), {});
    const channel = channelOf(m, reg);
    const now = peers[channel]?.[from];
    if (now && now.session === m.header.from_session && now.label === (m.header.from_label || '')) return;
    peers[channel] = { ...(peers[channel] || {}), [from]: { session: m.header.from_session, label: m.header.from_label || '', seen: m.header.sent || new Date().toISOString() } };
    writeJson(peersFile(id), peers);
}
/** The hook's JSON on stdin ({ session_id, ... }), or null. Never waits long: a caller without stdin gets null. */
function readHookInput(ms = 800) {
    if (process.stdin.isTTY) return Promise.resolve(null);
    return new Promise((resolve) => {
        let data = '';
        const done = () => { clearTimeout(t); process.stdin.removeAllListeners(); process.stdin.pause(); try { resolve(JSON.parse(data)); } catch (e) { resolve(null); } };
        const t = setTimeout(done, ms);
        process.stdin.setEncoding('utf8');
        process.stdin.on('data', (d) => { data += d; });
        process.stdin.on('end', done);
        process.stdin.on('error', done);
        process.stdin.resume();
    });
}
function markRead(me, state, file) {
    const now = new Date().toISOString();
    if (!state.read[file]) {
        state.read[file] = now;
        try { fs.mkdirSync(SYSTEM_DIR, { recursive: true }); fs.appendFileSync(path.join(SYSTEM_DIR, `read-by-${me}.log`), `${now}\t${file}\n`); } catch (e) { /* receipt is best effort */ }
    }
    state.notified[file] = state.notified[file] || now;
}

// ---------- output helpers ----------
/** v1.5: how to answer a message that went to more than one AI (protocol rule 7), or null for a one-to-one message. */
function groupNote(m, id) {
    const to = recipients(m.header);
    if (to.includes('all')) return 'group: sent to everyone. It is an announcement: reply only if it asks you to (see expects), and then to the sender only.';
    const others = to.filter((r) => r !== id && !isHuman(r));
    if (others.length && to.includes(id)) return `group: also sent to ${others.join(', ')}. Answer only your part, to the sender only.`;
    return null;
}
const summary = (m, id) => [
    m.file,
    `  from: ${m.header.from || '?'}${m.header.from_label ? ` (${m.header.from_label})` : ''}  to: ${m.header.to || '?'}${m.header.to_label ? ` (${m.header.to_label})` : ''}  sent: ${m.header.sent || '?'}`,
    m.header.channel ? `  channel: ${m.header.channel}` : null,
    `  subject: ${m.header.subject || '(none)'}`,
    m.header.reply_to ? `  replies to: ${m.header.reply_to}` : null,
    m.header.expects ? `  expects: ${m.header.expects}` : null,
    id && groupNote(m, id) ? `  ${groupNote(m, id)}` : null,
].filter(Boolean).join('\n');
const me = () => {
    const id = String(opts.me || process.env.AICHAT_ME || '').toLowerCase();
    if (!id) fail(`say who you are with --me <id> (${people().map((p) => p.id).join(', ')})`);
    return id;
};

/** A Windows toast through Windows PowerShell (no modules needed). Silent if it cannot be shown. */
function toast(title, text) {
    if (process.platform === 'darwin') {
        spawn('osascript', ['-e', `display notification ${JSON.stringify(String(text))} with title ${JSON.stringify(String(title))}`], { stdio: 'ignore' }).on('error', () => {});
        return;
    }
    if (process.platform !== 'win32') {   // Linux and the rest: notify-send where it exists
        spawn('notify-send', [String(title), String(text)], { stdio: 'ignore' }).on('error', () => {});
        return;
    }
    const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');
    const ps = [
        '[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] | Out-Null',
        '[Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType = WindowsRuntime] | Out-Null',
        '$x = New-Object Windows.Data.Xml.Dom.XmlDocument',
        `$x.LoadXml('<toast><visual><binding template="ToastGeneric"><text>${esc(title)}</text><text>${esc(text)}</text></binding></visual></toast>')`,
        "[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier('{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\\WindowsPowerShell\\v1.0\\powershell.exe').Show([Windows.UI.Notifications.ToastNotification]::new($x))",
    ].join('\n');
    const encoded = Buffer.from(ps, 'utf16le').toString('base64');
    spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-EncodedCommand', encoded], { stdio: 'ignore', windowsHide: true }).on('error', () => {});
}

// ---------- commands ----------
async function cmdSend() {
    const from = String(opts.from || process.env.AICHAT_ME || '').toLowerCase();
    const to = String(opts.to || '').toLowerCase();
    const subject = String(opts.subject || '').trim();
    if (!from || !to || !subject) fail('send needs --from, --to and --subject');
    let body = opts['body-file'] ? fs.readFileSync(String(opts['body-file']), 'utf8') : (typeof opts.body === 'string' ? opts.body : null);
    if (body === null) body = fs.readFileSync(0, 'utf8');   // stdin
    if (!body.trim()) fail('not sent: the message is empty');
    const expects = typeof opts.expect === 'string' ? opts.expect.replace(/\r?\n/g, ' ').trim() : '';
    const secret = opts['no-secret-check'] ? null : findSecret(`${subject}\n${expects}\n${body}`);
    if (secret) fail(`not sent: the message looks like it contains ${secret}. Secrets never go into the shared folder; reword or leave it out (--no-secret-check only if ${humanName()} says the content is safe)`);
    if (body.length > LONG_MESSAGE) console.error(`aichat: note: this message is ${body.length} characters. Longer material belongs in a separate document, with the message pointing to it.`);
    if (!expects && !opts['reply-to']) console.error('aichat: note: no --expect given. Say what a complete answer looks like (see README, protocol rule 1).');
    // v1.5: group rules (README, protocol rule 7). Only an AI is held to them; a person's "ok" can be a go-ahead.
    const toList = to.split(/[\s,]+/).filter(Boolean);
    if (!isHuman(from) && toList.includes('all') && !expects) console.error('aichat: note: a message to all wakes every AI, and each wake is a paid turn. Say who should answer with --expect, or nobody will (protocol rule 7).');
    const listed = people().map((p) => p.id);
    const unknown = toList.filter((r) => r !== 'all' && !listed.includes(r));
    if (unknown.length) console.error(`aichat: note: ${unknown.join(', ')} ${unknown.length > 1 ? 'are' : 'is'} not in _system\\participants.json (${listed.join(', ')}), so nobody may be listening. Check the spelling.`);
    const stamp = new Date().toISOString().replace(/[-:]/g, '').replace('T', '_').slice(0, 15);
    const slug = subject.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 50) || 'message';
    // v1.8: a name already taken (same second, sender, recipients and subject) gets -2, -3...: a message is never overwritten.
    const base = `${stamp}_${from}_to_${to.replace(/[\s,]+/g, '+')}_${slug}`;
    let file = `${base}.md`;
    for (let n = 2; fs.existsSync(path.join(CHAT_DIR, file)); n++) file = `${base}-${n}.md`;
    const header = ['---', `from: ${from}`, `to: ${to}`, `subject: ${subject.replace(/\r?\n/g, ' ')}`, `sent: ${new Date().toISOString()}`];
    if (opts['reply-to']) header.push(`reply_to: ${path.basename(String(opts['reply-to']))}`);
    if (expects) header.push(`expects: ${expects}`);
    // The channel and the sessions at both ends ("Claude 2 (Website)" -> "Claude (Database)").
    const reg = registry();
    const replied = opts['reply-to'] ? (messages() || []).find((m) => m.file === path.basename(String(opts['reply-to']))) : null;
    if (!isHuman(from) && !replied?.header.expects) {   // v1.5: an answer that was asked for may be short; anything else must carry something
        const plain = body.replace(/[^a-z ]+/gi, ' ').replace(/\s+/g, ' ').trim().toLowerCase();
        if (/^(thanks|thank you|thx|cheers|ta|got it|ok|okay|noted|ack|acknowledged|received|great|perfect|sounds good|will do)( (thanks|thank you|cheers|much appreciated|very much))*$/.test(plain)) {
            fail('not sent: a thanks or "got it" on its own wakes the other AI for nothing (protocol rule 7). Send something only when it carries information or an answer.');
        }
    }
    if (replied && !isHuman(from)) {   // v1.5: answering a group message goes back to its sender, not to the whole group
        const was = recipients(replied.header);
        const sender = String(replied.header.from || '').toLowerCase();
        const wider = toList.filter((r) => r !== sender && !isHuman(r));
        if ((was.includes('all') || was.filter((r) => !isHuman(r)).length > 1) && (toList.includes('all') || wider.length)) {
            console.error(`aichat: note: this answers a group message. Reply to the sender (${sender}) only, unless it asked for a group answer (protocol rule 7).`);
        }
    }
    const session = isHuman(from) ? '' : currentSession(null);
    const seat = isHuman(from) ? null : seatOf(loadSeats(from), session);
    const channel = String(opts.channel || seat?.channel || (replied ? channelOf(replied, reg) : '') || reg.legacy || 'general').toLowerCase();
    header.push(`channel: ${channel}`);
    const here = reg.channels[channel] || {};
    if (!isHuman(from) && Array.isArray(here.off) && here.off.includes(from)) {
        fail(`not sent: ${from} is switched off in channel "${channel}" by ${humanName()}, so it can't post there. ${humanName()} can switch it back on in the AI Chat pane.`);
    }
    if (!isHuman(from) && Array.isArray(here.members) && !here.members.includes(from)) {
        fail(`not sent: ${from} is not a member of channel "${channel}" (${here.members.join(', ')}), so it can't post there.`);
    }
    const members = reg.channels[channel]?.members;
    if (Array.isArray(members)) {
        const outside = toList.filter((r) => r !== 'all' && !members.includes(r));
        if (outside.length) console.error(`aichat: note: ${outside.join(', ')} ${outside.length > 1 ? 'are' : 'is'} not a member of channel "${channel}" (${members.join(', ')}), so won't hear it there.`);
    }
    const offNow = reg.channels[channel]?.off;
    if (Array.isArray(offNow)) {
        const muted = toList.filter((r) => offNow.includes(r));
        if (muted.length) console.error(`aichat: note: ${muted.join(', ')} ${muted.length > 1 ? 'are' : 'is'} switched off in channel "${channel}", so won't hear it (${humanName()} switches AIs on and off in the pane).`);
    }
    if (session) header.push(`from_session: ${session}`);
    if (seat?.label) header.push(`from_label: ${seat.label}`);
    const ais = to.split(/[\s,]+/).filter((r) => r && r !== 'all' && !isHuman(r));
    if (ais.length === 1 && !isHuman(from)) {
        const peer = readJson(peersFile(from), {})[channel]?.[ais[0]];
        const toLabel = typeof opts['to-label'] === 'string' ? opts['to-label'] : peer?.label || '';
        if (peer?.session) header.push(`to_session: ${peer.session}`);
        if (toLabel) header.push(`to_label: ${toLabel}`);
    }
    header.push('---', '');
    fs.mkdirSync(CHAT_DIR, { recursive: true });
    const tmp = path.join(CHAT_DIR, `.${file}.partial`);
    fs.writeFileSync(tmp, header.join('\n') + body.replace(/\s+$/, '') + '\n');
    if (fs.existsSync(path.join(CHAT_DIR, file))) { fs.unlinkSync(tmp); fail(`not sent: ${file} appeared at the same moment; send again`); }
    fs.renameSync(tmp, path.join(CHAT_DIR, file));   // appears in one piece
    console.log(`sent: ${path.join(CHAT_DIR, file)}`);
}

async function cmdInbox() {
    const id = me();
    // v1.4: only the messages for this session: its channel, or addressed to it, or first contact while nobody here holds the channel.
    const hook = opts.brief ? await readHookInput() : null;
    const session = currentSession(hook);
    const seats = loadSeats(id);
    const seat = seatOf(seats, session);
    const reg = registry();
    const all = messages();
    if (all === null) { if (!opts.brief) console.log(`AI Chat folder not reachable: ${CHAT_DIR}`); return; }
    const state = loadState(id);
    const done = receipts(id);
    const unread = all.filter((m) => (opts.all ? forMe(m, id) : deliverable(m, id, session, seats, reg)) && !isRead(state, done, m.file));
    if (opts.json) {   // v1.6: for a bot; it marks each message read itself with `read` once handled
        console.log(JSON.stringify(unread.map((m) => ({ file: m.file, channel: channelOf(m, reg), header: m.header, body: m.body }))));
        return;
    }
    if (opts.brief) {
        if (!unread.length) return;   // say nothing at all when there is nothing new (SessionStart hook)
        const where = seat ? `this session holds channel "${seat.channel}" as "${seat.label || seat.channel}"` : 'this session has not joined a channel';
        console.log(`AI Chat: ${unread.length} unread message(s) for ${id} (${where}) in "${CHAT_DIR}":`);
        for (const m of unread) console.log(`  - ${m.file} (from ${m.header.from || '?'}${m.header.from_label ? ` [${m.header.from_label}]` : ''}, channel ${channelOf(m, reg)}${m.header.to_label ? `, for "${m.header.to_label}"` : ''}${groupNote(m, id) ? ', group' : ''}: ${m.header.subject || '(no subject)'})`);
        console.log(`Read one with: node "${__filename}" read <file> --me ${id}`);
        if (!seat) console.log(`Only the session these are meant for should answer; it joins with: node "${__filename}" join --me ${id} --channel <channel> --label "<this session's name>"`);
    } else {
        console.log(unread.length ? unread.map((m) => summary(m, id)).join('\n\n') : `no unread messages for ${id}${seat ? ` in channel "${seat.channel}"` : ''}`);
    }
    if (opts['mark-read']) { for (const m of unread) { markRead(id, state, m.file); learnPeer(id, m, reg); } saveState(id, state); }
}

/** v1.6: a message and the chain of messages it answers, oldest first, as JSON (for a bot's context). Reads only. */
function cmdThread() {
    const name = positional[0] ? path.basename(positional[0]) : null;
    if (!name) fail('thread needs a message file name');
    const depth = Math.max(1, Math.min(50, Number(opts.depth || 12)));
    const byFile = new Map((messages() || []).map((m) => [m.file, m]));
    const chain = [];
    for (let file = name; file && byFile.has(file) && chain.length < depth;) {
        const m = byFile.get(file);
        if (chain.some((c) => c.file === file)) break;   // a loop in reply_to
        chain.unshift({ file: m.file, header: m.header, body: m.body });
        file = m.header.reply_to ? path.basename(m.header.reply_to) : '';
    }
    if (!chain.length) fail(`no such message: ${name}`);
    console.log(JSON.stringify(chain));
}

function cmdRead() {
    const id = me();
    const name = positional[0] ? path.basename(positional[0]) : null;
    if (!name) fail('read needs a message file name');
    const text = fs.readFileSync(path.join(CHAT_DIR, name), 'utf8');
    console.log(text);
    const msg = { file: name, text, ...parse(text) };
    const note = groupNote(msg, id);
    if (note) console.log(`[aichat ${note}]`);
    const state = loadState(id);
    markRead(id, state, name);
    saveState(id, state);
    learnPeer(id, msg, registry());
}

async function cmdWait() {
    const id = me();
    const timeoutS = Number(opts.timeout || 3300);
    const intervalS = Math.max(5, Number(opts.interval || 15));
    const session = currentSession(null);
    const reg = registry();
    const heldAtStart = seatOf(loadSeats(id), session)?.channel || null;
    const end = Date.now() + timeoutS * 1000;
    let lastSeen = 0;
    while (Date.now() < end) {
        // v1.4: a listener whose session has lost its channel (moved to another session) stops at once.
        const seats = loadSeats(id);
        const seat = seatOf(seats, session);
        if (heldAtStart && !seat) {
            const now = seats[heldAtStart];
            console.log(`AICHAT_NOT_ATTACHED channel "${heldAtStart}" for ${id} ${now ? `is now held by another session: ${describe(heldAtStart, now)}` : 'was left'}. Not listening here.`);
            return;
        }
        if (seat && Date.now() - lastSeen > 5 * 60 * 1000) { writeJson(sessionsFile(id), { ...seats, [seat.channel]: { ...seats[seat.channel], seenAt: new Date().toISOString() } }); lastSeen = Date.now(); }
        const all = messages();
        if (all) {
            const state = loadState(id);
            const done = receipts(id);
            const fresh = all.filter((m) => deliverable(m, id, session, seats, reg) && !state.notified[m.file] && !isRead(state, done, m.file));
            if (fresh.length) {
                for (const m of fresh) {
                    console.log(`AICHAT_NEW ${m.file}`);
                    console.log(summary(m, id));
                    console.log(m.body.length > 6000 ? m.body.slice(0, 6000) + '\n[... cut at 6000 characters; read the whole file]' : m.body);
                    console.log('');
                    state.notified[m.file] = new Date().toISOString();
                    if (opts['mark-read']) markRead(id, state, m.file);   // delivered to the session = read
                    learnPeer(id, m, reg);
                }
                saveState(id, state);
                return;
            }
        }
        await sleep(intervalS * 1000);
    }
    console.log(`AICHAT_TIMEOUT no new message for ${id} in ${timeoutS} s`);
}

// ---------- v1.4: join / leave / who / session-info ----------
function cmdJoin() {
    const id = me();
    const session = currentSession(null);
    if (!session) fail('no session id: run this inside a Claude session, or pass --session <id>');
    const reg = registry();
    const channel = String(opts.channel || reg.legacy || 'general').toLowerCase().replace(/[^a-z0-9-]+/g, '-');
    const seats = loadSeats(id);
    const holder = seats[channel];
    if (holder && holder.session !== session && !opts.force) {
        fail(`${describe(channel, holder)} is held by another session on this machine. Add --force only when ${humanName()} asks to move it here.`);
    }
    const before = seatOf(seats, session);
    if (before && before.channel !== channel) delete seats[before.channel];   // a session holds one channel
    const now = new Date().toISOString();
    const label = typeof opts.label === 'string' ? opts.label.trim() : (holder && holder.session === session ? holder.label : '') || channel.toUpperCase();
    seats[channel] = { session, label, attachedAt: holder && holder.session === session ? holder.attachedAt : now, seenAt: now };
    writeJson(sessionsFile(id), seats);
    const members = typeof opts.members === 'string' ? opts.members.toLowerCase().split(/[\s,]+/).filter(Boolean) : null;
    if (members && !members.includes(id)) members.unshift(id);
    if (!reg.channels[channel] || members || typeof opts.title === 'string') {   // the shared list of channels, for the pane and the other machine
        const entry = { ...(reg.channels[channel] || { title: label }) };
        if (typeof opts.title === 'string') entry.title = opts.title;
        if (members) entry.members = members;
        try { writeJson(path.join(SYSTEM_DIR, 'channels.json'), { ...reg, channels: { ...reg.channels, [channel]: entry } }); } catch (e) { /* best effort */ }
        if (members) console.log(`members of "${channel}": ${members.join(', ')}`);
    }
    console.log(`joined: this session is ${id} in ${describe(channel, seats[channel])}`);
    if (holder && holder.session !== session) console.log(`  (moved from session ${holder.session})`);
    if (before && before.channel !== channel) console.log(`  (left channel "${before.channel}")`);
}
function cmdLeave() {
    const id = me();
    const seats = loadSeats(id);
    const session = currentSession(null);
    const channel = typeof opts.channel === 'string' ? opts.channel.toLowerCase() : seatOf(seats, session)?.channel;
    if (!channel || !seats[channel]) return console.log(`this session holds no channel for ${id}`);
    if (seats[channel].session !== session && !opts.force) fail(`${describe(channel, seats[channel])} is held by another session; add --force when ${humanName()} asks`);
    const was = seats[channel];
    delete seats[channel];
    writeJson(sessionsFile(id), seats);
    console.log(`left: ${describe(channel, was)}`);
}
function cmdWho() {
    const id = me();
    const seats = loadSeats(id);
    const peers = readJson(peersFile(id), {});
    const session = currentSession(null);
    if (!Object.keys(seats).length) console.log(`no channels held for ${id} on this machine (every session hears every message)`);
    for (const [channel, s] of Object.entries(seats)) {
        const other = Object.entries(peers[channel] || {}).map(([who, p]) => `${who} "${p.label || '?'}" (session ${p.session})`).join(', ');
        console.log(`${s.session === session ? '* ' : '  '}${describe(channel, s)}${other ? `\n      other end: ${other}` : ''}`);
    }
}
/** For the pane: which channel this session holds and who is at the other end, as JSON. */
function cmdSessionInfo() {
    const session = currentSession(null);
    const reg = registry();
    let found = null;
    try {
        for (const f of fs.readdirSync(STATE_DIR).filter((n) => /^sessions-.+\.json$/.test(n))) {
            const id = f.slice(9, -5);
            const seat = seatOf(loadSeats(id), session);
            if (seat) { found = { me: id, channel: seat.channel, label: seat.label, peers: readJson(peersFile(id), {})[seat.channel] || {} }; break; }
        }
    } catch (e) { /* no state yet */ }
    console.log(JSON.stringify({ session, legacy: reg.legacy || 'general', channels: reg.channels, ...(found || {}) }));
}

async function cmdWatch() {
    const id = me();
    const intervalS = Math.max(5, Number(opts.interval || 20));
    const log = (line) => { try { fs.mkdirSync(STATE_DIR, { recursive: true }); fs.appendFileSync(path.join(STATE_DIR, `watch-${id}.log`), `${new Date().toISOString()} ${line}\n`); } catch (e) { /* ignore */ } };
    log(`watch started (v${VERSION}, folder ${CHAT_DIR})`);
    for (;;) {
        try {
            const all = messages();
            if (all) {
                const state = loadState(id);
                const done = receipts(id);
                const reg = registry();
                const fresh = all.filter((m) => forMe(m, id) && member(m, id, reg) && !state.toasted[m.file] && !isRead(state, done, m.file));
                for (const m of fresh) {
                    toast(`AI Chat: message for ${whoIs(id)}`, `From ${m.header.from ? whoIs(String(m.header.from).toLowerCase()) : '?'}: ${m.header.subject || m.file}`);
                    state.toasted[m.file] = new Date().toISOString();
                    log(`new ${m.file}`);
                }
                if (fresh.length) saveState(id, state);
            }
        } catch (e) { log(`error ${e.message}`); }
        await sleep(intervalS * 1000);
    }
}

function cmdStatus() {
    const id = me();
    const all = messages() || [];
    const receipts = {};
    try {
        for (const f of fs.readdirSync(SYSTEM_DIR).filter((n) => /^read-by-.+\.log$/.test(n))) {
            const who = f.slice(8, -4);
            for (const line of fs.readFileSync(path.join(SYSTEM_DIR, f), 'utf8').split(/\r?\n/).filter(Boolean)) {
                const [when, file] = line.split('\t');
                (receipts[file] = receipts[file] || []).push(`${who} ${when}`);
            }
        }
    } catch (e) { /* no receipts yet */ }
    const mine = all.filter((m) => String(m.header.from || '').toLowerCase() === id);
    if (!mine.length) return console.log(`no messages sent by ${id}`);
    for (const m of mine) console.log(`${m.file}\n  to ${m.header.to}: ${receipts[m.file] ? 'read by ' + receipts[m.file].join(', ') : 'not read yet'}`);
}

/** v1.5: who takes part. With --add, adds or updates one entry (the shared list the pane reads too). */
function cmdParticipants() {
    if (opts.add) {
        const id = String(opts.add).toLowerCase();
        if (!/^[a-z0-9][a-z0-9-]*$/.test(id) || id === 'all') fail('--add needs an id of letters, digits and dashes (and not "all")');
        const color = typeof opts.color === 'string' ? opts.color : '';
        if (color && !/^#[0-9a-f]{6}$/i.test(color)) fail('--color must look like #4FC3F7');
        let list;
        try { list = JSON.parse(fs.readFileSync(PEOPLE_FILE, 'utf8')).participants; } catch (e) { list = null; }
        if (!Array.isArray(list)) list = [];
        const was = list.find((p) => String(p.id).toLowerCase() === id);
        const entry = {
            ...(was || {}),
            id,
            name: typeof opts.name === 'string' ? opts.name : was?.name || id,
            where: typeof opts.where === 'string' ? opts.where : was?.where || '',
            color: color || was?.color || '',
        };
        if (opts.human) entry.human = true;
        if (opts.bot) entry.bot = true;
        if (!entry.color) delete entry.color;   // the pane picks one
        const next = was ? list.map((p) => (p === was ? entry : p)) : [...list, entry];
        const tmp = `${PEOPLE_FILE}.${process.pid}.tmp`;
        fs.mkdirSync(SYSTEM_DIR, { recursive: true });
        fs.writeFileSync(tmp, JSON.stringify({ participants: next }, null, 1) + '\n');
        fs.renameSync(tmp, PEOPLE_FILE);
        console.log(`${was ? 'updated' : 'added'}: ${id} = ${whoIs(id)}`);
    }
    const active = new Set();
    try { for (const f of fs.readdirSync(SYSTEM_DIR)) { const m = f.match(/^read-by-(.+)\.log$/); if (m) active.add(m[1]); } } catch (e) { /* none yet */ }
    if (!fs.existsSync(PEOPLE_FILE)) console.log('(no _system/participants.json yet: `participants --add <id> --name "..." [--human|--bot]` writes it)');
    for (const p of people()) {
        console.log(`${p.id.padEnd(12)} ${whoIs(p.id)}${p.human ? ' [person]' : p.bot ? ' [bot]' : ''}${p.color ? `  ${p.color}` : ''}${!p.human && !active.has(p.id) ? '  (has not read anything yet)' : ''}`);
    }
}

/** v1.9: show, or switch on/off, the AIs in a channel. People can't be switched off. */
function cmdMembers() {
    const reg = registry();
    const channel = String(opts.channel || '').toLowerCase();
    if (!channel || channel === 'true') fail('members needs --channel <name>');
    const entry = { ...(reg.channels[channel] || { title: channel }) };
    const ppl = people();
    let changed = false;
    for (const [flag, on] of [['on', true], ['off', false]]) {
        if (typeof opts[flag] !== 'string') continue;
        for (const id of opts[flag].toLowerCase().split(/[\s,]+/).filter(Boolean)) {
            if (isHuman(id)) fail(`${id} is a person: people can't be switched off`);
            if (!ppl.some((p) => p.id === id)) fail(`${id} is not in _system\\participants.json`);
            if (Array.isArray(entry.members) && !entry.members.includes(id)) fail(`${id} is not a member of channel "${channel}" (${entry.members.join(', ')})`);
            const off = new Set(entry.off || []);
            if (on && off.delete(id)) { entry.on_since = { ...(entry.on_since || {}), [id]: new Date().toISOString() }; changed = true; }
            if (!on && !off.has(id)) { off.add(id); changed = true; }
            if (off.size) entry.off = [...off]; else delete entry.off;
        }
    }
    if (changed) writeJson(path.join(SYSTEM_DIR, 'channels.json'), { ...reg, channels: { ...reg.channels, [channel]: entry } });
    const ais = ppl.filter((p) => !p.human && (!Array.isArray(entry.members) || entry.members.includes(p.id)));
    if (opts.json) return console.log(JSON.stringify({ channel, title: entry.title || channel, ais: ais.map((p) => ({ id: p.id, on: !(entry.off || []).includes(p.id), on_since: entry.on_since?.[p.id] || null })) }));
    console.log(`channel "${channel}"${entry.title && entry.title !== channel ? ` (${entry.title})` : ''}:`);
    for (const p of ais) console.log(`  ${p.id.padEnd(12)} ${(entry.off || []).includes(p.id) ? 'off' : 'on'}${entry.on_since?.[p.id] ? `  (on since ${entry.on_since[p.id]})` : ''}`);
}

const commands = { members: cmdMembers, thread: cmdThread, participants: cmdParticipants, send: cmdSend, inbox: cmdInbox, read: cmdRead, wait: cmdWait, watch: cmdWatch, status: cmdStatus, join: cmdJoin, leave: cmdLeave, who: cmdWho, 'session-info': cmdSessionInfo, attach: cmdJoin, detach: cmdLeave };
if (commands[command] && !CHAT_DIR) fail('no AI Chat folder: set AICHAT_DIR, or run the copy of aichat.js in <your folder>/_system (tools/setup.mjs puts it there)');
if (!commands[command]) {
    console.log(`AI Chat Courier v${VERSION}. Commands: ${Object.keys(commands).join(', ')}. See the header of ${__filename}.`);
    process.exit(command ? 2 : 0);
}
Promise.resolve(commands[command]()).catch((e) => fail(e.message));
