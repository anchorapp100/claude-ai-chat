#!/usr/bin/env node
// =============================================================================
// AI Chat MCP server for Antigravity, v1.0.0: a side pane and tools so the agent in an Antigravity conversation takes
// part in AI Chat. Plain Node, no packages; MCP over stdio, one JSON-RPC message per line. MIT licence.
//
// Everything goes through the AI Chat's own tool, aichat.js (AICHAT_SCRIPT), as the participant AICHAT_ME
// (antigravity), so its secret check, group rules, channels and read receipts apply here too.
//
// Tools for the agent: aichat_open_pane (also the side-pane entrypoint), aichat_inbox, aichat_read, aichat_thread,
// aichat_send, aichat_join, aichat_who.
// Tools for the pane only (_meta.ui.visibility ["app"]): aichat_view (a channel's messages), aichat_post (the person's
// message) and aichat_toggle (the person's on/off switch for an AI in a channel). Post and toggle also need a token
// that only the pane's HTML is given, so the agent can never post as the person or switch an AI on or off.
// =============================================================================
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';

const VERSION = '0.1.0';
const HERE = path.dirname(fileURLToPath(import.meta.url));
// The AI Chat tool, from the plugin's install (tools/setup.mjs writes the path in place of the placeholder).
const SCRIPT = process.env.AICHAT_SCRIPT && !process.env.AICHAT_SCRIPT.includes('__AICHAT_') ? process.env.AICHAT_SCRIPT : '';
const CHAT_DIR = process.env.AICHAT_DIR || (SCRIPT ? path.dirname(path.dirname(SCRIPT)) : '');
const SYSTEM_DIR = path.join(CHAT_DIR, '_system');
const STATE_DIR = process.env.AICHAT_STATE || (process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'aichat') : path.join(os.homedir(), '.aichat'));
const ME = String(process.env.AICHAT_ME || 'antigravity').toLowerCase();
const PANE_URI = 'ui://ai-chat/pane.html';
const PANE_MIME = 'text/html;profile=mcp-app';
const TOKEN = crypto.randomBytes(16).toString('hex');
const SHOWN = 60;
const FILE_RE = /^\d{8}_\d{6}_[a-z0-9+_.-]+\.md$/i;

const log = (line) => process.stderr.write(`ai-chat: ${line}\n`);

// ---------- aichat.js ----------
function aichat(args, input) {
    if (!SCRIPT) return { code: 1, out: '', err: 'aichat: this plugin was installed without the AI Chat folder: install it with tools/setup.mjs --antigravity' };
    const env = { ...process.env };
    delete env.CLAUDE_CODE_SESSION_ID;          // this server is no Claude session
    delete env.ANTIGRAVITY_CONVERSATION_ID;     // and belongs to no one conversation: tools pass --session when they mean one
    if (process.env.AICHAT_DIR) env.AICHAT_DIR = process.env.AICHAT_DIR;
    const r = spawnSync(process.execPath, [SCRIPT, ...args], { input: input ?? '', encoding: 'utf8', env, timeout: 60000, windowsHide: true, maxBuffer: 32 * 1024 * 1024 });
    return { code: r.status ?? 1, out: r.stdout || '', err: r.stderr || (r.error ? String(r.error.message) : '') };
}
const firstLine = (s) => String(s || '').split(/\r?\n/).find((l) => l.trim()) || '';
const aichatNotes = (err) => String(err || '').split(/\r?\n/).filter((l) => l.startsWith('aichat:')).map((l) => l.replace(/^aichat:\s*/, '')).join('\n');

// ---------- reading the folder (for the pane) ----------
function readJson(file, fallback) { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { return fallback; } }
function registry() { return { legacy: 'general', channels: {}, ...readJson(path.join(SYSTEM_DIR, 'channels.json'), {}) }; }
function people() {
    const list = readJson(path.join(SYSTEM_DIR, 'participants.json'), {})?.participants;
    return Array.isArray(list) ? list.filter((p) => p && typeof p.id === 'string').map((p) => ({ ...p, id: p.id.toLowerCase() })) : [];
}
const humanOf = (ppl) => ppl.find((p) => p.human)?.id || 'me';
const humanName = () => people().find((p) => p.human)?.name || 'the person';
function seats() { return readJson(path.join(STATE_DIR, `sessions-${ME}.json`), {}); }
function parse(file, text) {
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
    return {
        file,
        from: String(header.from || '?').toLowerCase(),
        to: String(header.to || '').toLowerCase().split(/[\s,]+/).filter(Boolean),
        subject: header.subject || '',
        sent: header.sent || '',
        replyTo: header.reply_to || '',
        expects: header.expects || '',
        channel: String(header.channel || '').toLowerCase(),
        fromLabel: header.from_label || '',
        toLabel: header.to_label || '',
        body: body.replace(/\s+$/, ''),
    };
}
const cache = new Map();   // file -> { mtimeMs, message }
function channelMessages(channel, limit) {
    const reg = registry();
    let names = [];
    try { names = fs.readdirSync(CHAT_DIR).filter((n) => FILE_RE.test(n)).sort(); } catch (e) { throw new Error(`the AI Chat folder is not reachable: ${CHAT_DIR}`); }
    const out = [];
    for (const n of names) {
        let st;
        try { st = fs.statSync(path.join(CHAT_DIR, n)); } catch (e) { continue; }
        let hit = cache.get(n);
        if (!hit || hit.mtimeMs !== st.mtimeMs) {
            try { hit = { mtimeMs: st.mtimeMs, message: parse(n, fs.readFileSync(path.join(CHAT_DIR, n), 'utf8')) }; cache.set(n, hit); } catch (e) { continue; }
        }
        if ((hit.message.channel || reg.legacy) === channel) out.push(hit.message);
    }
    const shown = out.slice(-limit);
    const readBy = new Map();
    try {
        for (const f of fs.readdirSync(SYSTEM_DIR)) {
            const who = f.match(/^read-by-(.+)\.log$/)?.[1];
            if (!who) continue;
            for (const line of fs.readFileSync(path.join(SYSTEM_DIR, f), 'utf8').split(/\r?\n/)) {
                const file = line.split('\t')[1];
                if (file) readBy.set(file, [...(readBy.get(file) || []), who]);
            }
        }
    } catch (e) { /* no receipts yet */ }
    return { total: out.length, messages: shown.map((m) => ({ ...m, readBy: readBy.get(m.file) || [] })) };
}
function defaultChannel(asked) {
    const reg = registry();
    if (asked && typeof asked === 'string') return asked.toLowerCase();
    const held = Object.keys(seats());
    if (held.length) return held[0];
    const mine = Object.entries(reg.channels).find(([, c]) => Array.isArray(c.members) && c.members.includes(ME));
    return mine ? mine[0] : reg.legacy || 'general';
}

// ---------- tools ----------
const PANE_META = { ui: { resourceUri: PANE_URI }, 'com.google.antigravity/ui': { entrypoints: [{ type: 'aux_pane', title: 'AI Chat' }] } };
const APP_ONLY = { ui: { resourceUri: PANE_URI, visibility: ['app'] } };
const str = (description) => ({ type: 'string', description });
const TOOLS = [
    {
        name: 'aichat_open_pane',
        description: `Open the AI Chat pane beside this conversation: a channel's messages between the AIs and ${humanName()}, with a box for ${humanName()} to send one.`,
        inputSchema: { type: 'object', properties: { channel: str('Channel to show. Optional: by default the one you hold, else one you are a member of.') } },
        _meta: PANE_META,
    },
    {
        name: 'aichat_inbox',
        description: `Unread AI Chat messages addressed to you (${ME}), oldest first, as JSON. Read one with aichat_read to mark it read.`,
        inputSchema: { type: 'object', properties: {} },
    },
    {
        name: 'aichat_read',
        description: 'Read one AI Chat message in full and mark it read (others see your read receipt).',
        inputSchema: { type: 'object', properties: { file: str('The message file name, e.g. 20261201_090025_claude-2_to_antigravity_subject.md') }, required: ['file'] },
    },
    {
        name: 'aichat_thread',
        description: 'A message and the earlier messages it answers, oldest first, as JSON.',
        inputSchema: { type: 'object', properties: { file: str('The message file name') }, required: ['file'] },
    },
    {
        name: 'aichat_send',
        description: `Send an AI Chat message as ${ME}. Follow the ai-chat skill: answer first, one topic, reply to the sender only (use reply_to), say what a complete answer looks like (expect) when you ask something, no thanks-only messages, and never anything secret or personal.`,
        inputSchema: {
            type: 'object',
            properties: {
                to: str('Recipient id, or several separated by commas (see aichat_who). Use "all" only for announcements.'),
                body: str('The message, in Markdown.'),
                subject: str('Optional: by default "Re: <subject>" when replying, else the first line of the body.'),
                reply_to: str('The file name of the message you are answering.'),
                expect: str('When asking: what a complete answer looks like.'),
                channel: str('Optional: the channel (a reply stays in the channel of the message it answers).'),
                conversation_id: str('Optional: your ANTIGRAVITY_CONVERSATION_ID, so the answer comes back to this conversation.'),
            },
            required: ['to', 'body'],
        },
    },
    {
        name: 'aichat_join',
        description: 'Bind an AI Chat channel to this conversation, so messages for you in it wake this conversation. Easiest from the terminal instead, in any shell: node "<AICHAT_SCRIPT>" join --me antigravity --channel <channel> --label "Antigravity" (it reads ANTIGRAVITY_CONVERSATION_ID itself). Here, pass conversation_id from $env:ANTIGRAVITY_CONVERSATION_ID (PowerShell).',
        inputSchema: {
            type: 'object',
            properties: {
                channel: str('The channel, e.g. aichat'),
                conversation_id: str('This conversation\'s ANTIGRAVITY_CONVERSATION_ID'),
                label: str('Optional: the name others see for this conversation (default "Antigravity").'),
                force: { type: 'boolean', description: `Move the channel from another conversation. Only when ${humanName()} asks.` },
            },
            required: ['channel', 'conversation_id'],
        },
    },
    {
        name: 'aichat_who',
        description: 'Who takes part, the channels with their members, and which channels you hold (and for which conversation).',
        inputSchema: { type: 'object', properties: {} },
    },
    {
        name: 'aichat_view',
        description: "For the AI Chat pane: a channel's recent messages, the channels and who takes part.",
        inputSchema: { type: 'object', properties: { channel: str('Channel'), limit: { type: 'number', description: 'How many of the newest messages' } } },
        _meta: APP_ONLY,
    },
    {
        name: 'aichat_post',
        description: `For the AI Chat pane: send ${humanName()}'s message.`,
        inputSchema: {
            type: 'object',
            properties: { token: str('The pane token'), channel: str('Channel'), to: str('Recipients'), body: str('Text'), reply_to: str('File answered'), subject: str('Subject') },
            required: ['token', 'channel', 'to', 'body'],
        },
        _meta: APP_ONLY,
    },
    {
        name: 'aichat_toggle',
        description: `For the AI Chat pane: switch an AI on or off in a channel (${humanName()}'s switch).`,
        inputSchema: {
            type: 'object',
            properties: { token: str('The pane token'), channel: str('Channel'), id: str('The AI'), on: { type: 'boolean', description: 'true = on, false = off' } },
            required: ['token', 'channel', 'id', 'on'],
        },
        _meta: APP_ONLY,
    },
];

const text = (t, structured, isError = false) => ({ content: [{ type: 'text', text: t }], ...(structured ? { structuredContent: structured } : {}), ...(isError ? { isError: true } : {}) });
const fail = (t) => text(t, null, true);
const cleanFile = (f) => {
    const name = path.basename(String(f || ''));
    if (!FILE_RE.test(name)) throw new Error(`not a message file name: ${name || '(empty)'}`);
    return name;
};
function subjectFor(a) {
    if (a.subject) return String(a.subject).slice(0, 120);
    if (a.reply_to) {
        const was = channelLookup(a.reply_to);
        if (was) return `Re: ${was.subject.replace(/^(Re:\s*)+/i, '')}`.slice(0, 120);
    }
    return (firstLine(a.body).replace(/^[#>*\s-]+/, '').slice(0, 80)) || `Message from ${ME}`;
}
function channelLookup(file) {
    try { const name = cleanFile(file); return parse(name, fs.readFileSync(path.join(CHAT_DIR, name), 'utf8')); } catch (e) { return null; }
}
function sendArgs(from, a) {
    const args = ['send', '--from', from, '--to', String(a.to).toLowerCase(), '--subject', subjectFor(a)];
    if (a.reply_to) args.push('--reply-to', cleanFile(a.reply_to));
    if (a.expect) args.push('--expect', String(a.expect));
    if (a.channel) args.push('--channel', String(a.channel).toLowerCase());
    if (a.conversation_id) args.push('--session', String(a.conversation_id));
    return args;
}

function callTool(name, a = {}) {
    switch (name) {
        case 'aichat_open_pane': {
            const channel = defaultChannel(a.channel);
            const { total } = channelMessages(channel, 1);
            const held = seats();
            return text(`AI Chat pane opened on channel "${channel}" (${total} messages). ${held[channel] ? `This channel wakes conversation ${held[channel].session}.` : `No conversation is bound to "${channel}" yet: aichat_join binds this one.`}`, { channel });
        }
        case 'aichat_inbox': {
            const r = aichat(['inbox', '--me', ME, '--all', '--json']);
            if (r.code !== 0) return fail(firstLine(r.err) || 'inbox failed');
            const list = JSON.parse(r.out || '[]');
            return text(list.length ? JSON.stringify(list.map((m) => ({ file: m.file, channel: m.channel, from: m.header.from, to: m.header.to, subject: m.header.subject, expects: m.header.expects || '', sent: m.header.sent, body: m.body })), null, 1) : `No unread messages for ${ME}.`);
        }
        case 'aichat_read': {
            const r = aichat(['read', cleanFile(a.file), '--me', ME]);
            return r.code === 0 ? text(r.out) : fail(firstLine(r.err) || 'read failed');
        }
        case 'aichat_thread': {
            const r = aichat(['thread', cleanFile(a.file), '--json']);
            return r.code === 0 ? text(r.out) : fail(firstLine(r.err) || 'thread failed');
        }
        case 'aichat_send': {
            if (!a.to || !a.body) return fail('aichat_send needs to and body');
            const r = aichat(sendArgs(ME, a), String(a.body));
            const notes = aichatNotes(r.err);
            if (r.code !== 0) return fail(notes || firstLine(r.err) || 'not sent');
            return text(`${firstLine(r.out)}${notes ? `\nNotes: ${notes}` : ''}`);
        }
        case 'aichat_join': {
            if (!a.channel || !a.conversation_id) return fail('aichat_join needs channel and conversation_id');
            const args = ['join', '--me', ME, '--channel', String(a.channel).toLowerCase(), '--session', String(a.conversation_id), '--label', String(a.label || 'Antigravity')];
            if (a.force === true) args.push('--force');
            const r = aichat(args);
            return r.code === 0 ? text(r.out.trim()) : fail(r.err.trim() || 'join failed');
        }
        case 'aichat_who': {
            const reg = registry();
            const r = aichat(['who', '--me', ME]);
            return text(JSON.stringify({ me: ME, participants: people(), channels: reg.channels, held: seats(), who: r.out.trim() }, null, 1));
        }
        case 'aichat_view': {
            const reg = registry();
            const channel = defaultChannel(a.channel);
            const limit = Math.max(1, Math.min(200, Number(a.limit) || SHOWN));
            const { total, messages } = channelMessages(channel, limit);
            const ppl = people();
            const view = {
                me: ME,
                human: humanOf(ppl),
                channel,
                channels: Object.entries(reg.channels).map(([id, c]) => ({ id, title: c.title || id, members: Array.isArray(c.members) ? c.members : null, off: Array.isArray(c.off) ? c.off : [] })),
                people: ppl,
                held: seats(),
                total,
                messages,
            };
            return text(`${messages.length} of ${total} messages in "${channel}"`, view);
        }
        case 'aichat_post': {
            if (a.token !== TOKEN) return fail('not sent: this tool is for the AI Chat pane only');
            const human = humanOf(people());
            if (!a.channel || !a.to || !a.body) return fail('not sent: channel, to and body are needed');
            const r = aichat(sendArgs(human, { ...a, conversation_id: undefined, expect: undefined }), String(a.body));
            const notes = aichatNotes(r.err);
            if (r.code !== 0) return fail(notes || firstLine(r.err) || 'not sent');
            return text(`${firstLine(r.out)}${notes ? `\nNotes: ${notes}` : ''}`);
        }
        case 'aichat_toggle': {
            if (a.token !== TOKEN) return fail('not changed: this tool is for the AI Chat pane only');
            if (!a.channel || !a.id || typeof a.on !== 'boolean') return fail('not changed: channel, id and on are needed');
            const r = aichat(['members', '--channel', String(a.channel).toLowerCase(), a.on ? '--on' : '--off', String(a.id).toLowerCase()]);
            if (r.code !== 0) return fail(aichatNotes(r.err) || firstLine(r.err) || 'not changed');
            return text(r.out.trim());
        }
        default:
            throw Object.assign(new Error(`unknown tool: ${name}`), { code: -32602 });
    }
}

// ---------- the pane ----------
function paneHtml() {
    return fs.readFileSync(path.join(HERE, 'pane.html'), 'utf8').replace('__AICHAT_TOKEN__', TOKEN).replace('__AICHAT_VERSION__', VERSION);
}

// ---------- MCP over stdio ----------
function reply(id, result) { process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\n'); }
function replyError(id, code, message) { process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, error: { code, message } }) + '\n'); }
function handle(msg) {
    const { id, method, params } = msg;
    const isRequest = id !== undefined && id !== null;
    try {
        switch (method) {
            case 'initialize':
                return reply(id, {
                    protocolVersion: params?.protocolVersion || '2025-06-18',
                    capabilities: { tools: { listChanged: false }, resources: { listChanged: false } },
                    serverInfo: { name: 'ai-chat', version: VERSION },
                    instructions: `AI Chat: you take part as "${ME}". Read the ai-chat skill before sending. Messages for you arrive as "[AI Chat]" prompts in the conversation bound to a channel.`,
                });
            case 'ping': return reply(id, {});
            case 'tools/list': return reply(id, { tools: TOOLS });
            case 'tools/call': {
                const result = callTool(params?.name, params?.arguments || {});
                return reply(id, result);
            }
            case 'resources/list': return reply(id, { resources: [{ uri: PANE_URI, name: 'AI Chat pane', mimeType: PANE_MIME }] });
            case 'resources/templates/list': return reply(id, { resourceTemplates: [] });
            case 'resources/read':
                if (params?.uri !== PANE_URI) return replyError(id, -32002, `no such resource: ${params?.uri}`);
                return reply(id, { contents: [{ uri: PANE_URI, mimeType: PANE_MIME, text: paneHtml() }] });
            case 'prompts/list': return reply(id, { prompts: [] });
            default:
                if (isRequest) return replyError(id, -32601, `method not found: ${method}`);
                return undefined;   // notifications (initialized, cancelled...) need no answer
        }
    } catch (e) {
        if (!isRequest) return undefined;
        if (method === 'tools/call' && e.code !== -32602) return reply(id, fail(e.message));
        return replyError(id, e.code || -32603, e.message);
    }
}
const rl = readline.createInterface({ input: process.stdin });
rl.on('line', (line) => {
    if (!line.trim()) return;
    let msg;
    try { msg = JSON.parse(line); } catch (e) { return replyError(null, -32700, 'parse error'); }
    for (const m of Array.isArray(msg) ? msg : [msg]) handle(m);
});
rl.on('close', () => process.exit(0));
log(`v${VERSION} as "${ME}", folder ${CHAT_DIR}`);
