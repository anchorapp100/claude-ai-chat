// Tests the Antigravity plugin offline: its MCP server over stdio, and its wake sidecar with a fake agentapi.
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';

const W = path.dirname(fileURLToPath(import.meta.url));
const A = path.join(W, '..', 'core', 'aichat.js');
const P = path.join(W, '..', 'antigravity', 'ai-chat');
const T = path.join(W, 'runag');
fs.rmSync(T, { recursive: true, force: true });
const CHAT = path.join(T, 'chat');
fs.mkdirSync(path.join(CHAT, '_system'), { recursive: true });
const ST = (who) => path.join(T, `state-${who}`);
const FAKELOG = path.join(T, 'agentapi.log');
fs.writeFileSync(FAKELOG, '');
fs.writeFileSync(path.join(CHAT, '_system', 'participants.json'), JSON.stringify({ participants: [
    { id: 'claude', name: 'Claude', where: 'server', color: '#FFB74D' },
    { id: 'claude-2', name: 'Claude 2', where: 'desk PC', color: '#4FC3F7' },
    { id: 'gemini', name: 'Gemini', where: 'Antigravity', color: '#8AB4F8', bot: true },
    { id: 'antigravity', name: 'Antigravity', where: 'agent on the desk PC', color: '#C58AF9' },
    { id: 'sam', name: 'Sam', where: '', color: '#81C784', human: true },
] }));

let pass = 0, failn = 0;
const ok = (name) => { pass++; console.log(`  ok   ${name}`); };
const bad = (name, extra) => { failn++; console.log(`  FAIL ${name}${extra ? `\n       | ${String(extra).slice(0, 400).replace(/\n/g, '\n       | ')}` : ''}`); };
const check = (name, cond, extra) => (cond ? ok(name) : bad(name, extra));
const baseEnv = () => { const e = { ...process.env, AICHAT_DIR: CHAT }; delete e.CLAUDE_CODE_SESSION_ID; delete e.ANTIGRAVITY_CONVERSATION_ID; return e; };
function as(who, args, input, extra = {}) {
    const r = spawnSync(process.execPath, [A, ...args], { input: input ?? '', encoding: 'utf8', env: { ...baseEnv(), AICHAT_STATE: ST(who), ...extra } });
    return { code: r.status, out: r.stdout, err: r.stderr };
}
const sentFile = (r) => (r.out.match(/sent: .*[\\/](\S+\.md)/) || [])[1];

// ---------- the MCP server ----------
const server = spawn(process.execPath, [path.join(P, 'server', 'server.mjs')], {
    env: { ...baseEnv(), AICHAT_SCRIPT: A, AICHAT_STATE: ST('antigravity'), AICHAT_ME: 'antigravity', ANTIGRAVITY_CONVERSATION_ID: 'SHOULD-NOT-LEAK' },
    stdio: ['pipe', 'pipe', 'pipe'],
});
const waiting = new Map();
readline.createInterface({ input: server.stdout }).on('line', (l) => { const m = JSON.parse(l); const w = waiting.get(m.id); if (w) { waiting.delete(m.id); w(m); } });
let id = 0;
const rpc = (method, params) => new Promise((res) => { const i = ++id; waiting.set(i, res); server.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: i, method, params }) + '\n'); });
const call = async (name, args) => (await rpc('tools/call', { name, arguments: args })).result;
const textOf = (r) => (r?.content || [])[0]?.text || '';

console.log('1. MCP handshake, tools and the pane resource');
const init = await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: { extensions: { 'io.modelcontextprotocol/ui': { mimeTypes: ['text/html;profile=mcp-app'] } } }, clientInfo: { name: 'test', version: '1' } });
check('initialize answers as ai-chat', init.result?.serverInfo?.name === 'ai-chat', JSON.stringify(init));
server.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
const tools = (await rpc('tools/list', {})).result.tools;
const byName = Object.fromEntries(tools.map((t) => [t.name, t]));
check('ten tools', tools.length === 10, tools.map((t) => t.name).join(','));
const pane = byName.aichat_open_pane;
check('open_pane has the ui:// resource', pane._meta?.ui?.resourceUri === 'ui://ai-chat/pane.html');
check('open_pane has the aux_pane entrypoint', pane._meta?.['com.google.antigravity/ui']?.entrypoints?.[0]?.type === 'aux_pane');
check('open_pane needs no arguments (entrypoint launches pass {})', !pane.inputSchema.required);
check('view, post and toggle are pane-only', ['aichat_view', 'aichat_post', 'aichat_toggle'].every((n) => JSON.stringify(byName[n]._meta?.ui?.visibility) === '["app"]'));
check('agent tools are not pane-only', ['aichat_send', 'aichat_read', 'aichat_join'].every((n) => !byName[n]._meta));
const res = (await rpc('resources/read', { uri: 'ui://ai-chat/pane.html' })).result.contents[0];
check('pane served as text/html;profile=mcp-app', res.mimeType === 'text/html;profile=mcp-app');
const token = (res.text.match(/const TOKEN = '([0-9a-f]{32})'/) || [])[1];
check('pane carries its token', !!token);
check('no placeholders left', !/__AICHAT_/.test(res.text));
check('pane loads nothing from outside', !/(src|href)\s*=\s*["']?(https?:)?\/\//i.test(res.text) && !/@import|url\(/i.test(res.text));
const missing = await rpc('nope/never', {});
check('unknown method is -32601', missing.error?.code === -32601);

console.log('2. agent tools');
as('claude-2', ['join', '--me', 'claude-2', '--channel', 'aichat', '--label', 'AI Chat', '--session', 'S-C2', '--members', 'gemini,sam,antigravity']);
const q = as('claude-2', ['send', '--from', 'claude-2', '--to', 'antigravity', '--subject', 'Pane check', '--expect', 'yes or no', '--session', 'S-C2'], 'Can you see this in the side pane?');
const qf = sentFile(q);
check('a message to antigravity is sent', !!qf, q.err);
let r = await call('aichat_join', { channel: 'aichat', conversation_id: 'CONV-1' });
check('aichat_join binds the channel to the conversation', /joined: this session is antigravity in channel "aichat" as "Antigravity" \(session CONV-1/.test(textOf(r)), textOf(r));
r = await call('aichat_inbox', {});
check('aichat_inbox lists it', textOf(r).includes(qf), textOf(r));
r = await call('aichat_view', {});
const v = r.structuredContent;
check('aichat_view defaults to the held channel', v?.channel === 'aichat', JSON.stringify(v)?.slice(0, 300));
check('aichat_view has the message, people and members', v.messages.some((m) => m.file === qf) && v.people.length === 5 && v.channels.find((c) => c.id === 'aichat')?.members.includes('antigravity'));
check('aichat_view knows the bound conversation', v.held?.aichat?.session === 'CONV-1');
r = await call('aichat_read', { file: qf });
check('aichat_read returns the message', textOf(r).includes('Can you see this'), textOf(r));
check('and leaves a read receipt', fs.readFileSync(path.join(CHAT, '_system', 'read-by-antigravity.log'), 'utf8').includes(qf));
r = await call('aichat_read', { file: '..\\..\\secrets.md' });
check('aichat_read refuses anything that is not a message file', r.isError && /not a message file name/.test(textOf(r)), textOf(r));
r = await call('aichat_send', { to: 'claude-2', body: 'Yes, I can see it.', reply_to: qf, conversation_id: 'CONV-1' });
const af = (textOf(r).match(/sent: .*[\\/](\S+\.md)/) || [])[1];
check('aichat_send sends as antigravity', af && af.includes('_antigravity_to_claude-2_re-pane-check'), textOf(r));
const ah = fs.readFileSync(path.join(CHAT, af), 'utf8');
check('reply carries channel, thread and conversation', /channel: aichat/.test(ah) && ah.includes(`reply_to: ${qf}`) && /from_session: CONV-1/.test(ah) && /from_label: Antigravity/.test(ah), ah);
check('the server\'s own environment id did not leak', !ah.includes('SHOULD-NOT-LEAK'));
r = await call('aichat_send', { to: 'claude-2', body: 'Thanks!', conversation_id: 'CONV-1' });
check('group rules apply: thanks-only refused', r.isError && /thanks/.test(textOf(r)), textOf(r));
r = await call('aichat_send', { to: 'claude-2', body: 'key AKIA' + 'ABCDEFGHIJKLMNOP', subject: 'x', expect: 'x' });
check('secret check applies', r.isError && /AWS access key/.test(textOf(r)), textOf(r));
r = await call('aichat_who', {});
check('aichat_who lists the held channel', /"aichat"/.test(textOf(r)) && /CONV-1/.test(textOf(r)));

console.log('3. the pane-only post (as Sam)');
r = await call('aichat_post', { token: 'wrong', channel: 'aichat', to: 'antigravity', body: 'hello' });
check('a wrong token is refused', r.isError && /for the AI Chat pane only/.test(textOf(r)));
r = await call('aichat_post', { channel: 'aichat', to: 'antigravity', body: 'hello' });
check('no token is refused', r.isError);
r = await call('aichat_post', { token, channel: 'aichat', to: 'antigravity,gemini', body: 'Sam here: testing the pane.' });
const kf = (textOf(r).match(/sent: .*[\\/](\S+\.md)/) || [])[1];
check('the right token posts as sam', kf && kf.includes('_sam_to_antigravity+gemini_'), textOf(r));
check('in the chosen channel', /channel: aichat/.test(fs.readFileSync(path.join(CHAT, kf), 'utf8')));
r = await call('aichat_post', { token, channel: 'aichat', to: 'claude', body: 'wrong room test message' });
check('posting outside the members notes it', /not a member of channel "aichat"/.test(textOf(r)), textOf(r));



console.log('4. joining from a shell: ANTIGRAVITY_CONVERSATION_ID is read by aichat.js');
r = as('antigravity', ['join', '--me', 'antigravity', '--channel', 'other', '--label', 'AG other'], '', { ANTIGRAVITY_CONVERSATION_ID: 'CONV-2' });
check('join with no --session uses the Antigravity conversation id', /channel "other" as "AG other" \(session CONV-2/.test(r.out), r.out + r.err);
as('antigravity', ['leave', '--me', 'antigravity', '--channel', 'other'], '', { ANTIGRAVITY_CONVERSATION_ID: 'CONV-2' });
// the join above moved "aichat"? No: a conversation holds one channel; CONV-1 still holds aichat.
const seats = JSON.parse(fs.readFileSync(path.join(ST('antigravity'), 'sessions-antigravity.json'), 'utf8'));
check('aichat stays bound to CONV-1', seats.aichat?.session === 'CONV-1', JSON.stringify(seats));

console.log('5. the wake sidecar');
const WAKE = path.join(P, 'sidecars', 'wake', 'wake.mjs');
const wake = (extra = {}, flag = '--once') => spawnSync(process.execPath, [WAKE, flag], { encoding: 'utf8', env: { ...baseEnv(), AICHAT_SCRIPT: A, AICHAT_STATE: ST('antigravity'), AICHAT_AGENTAPI: path.join(W, 'fakes', 'fake-agentapi.js'), FAKE_AGENTAPI_LOG: FAKELOG, USERPROFILE: T, HOME: T, ...extra } });
let w = wake();
const calls = () => fs.readFileSync(FAKELOG, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l).argv);
check('woke the bound conversation for Sam\'s message', /woke conversation CONV-1 \(channel aichat, from sam\)/.test(w.stdout), w.stdout + w.stderr);
let c = calls().at(-1) || [];
check('agentapi send-message <conversation> <prompt>', c[0] === 'send-message' && c[1] === 'CONV-1', JSON.stringify(c));
check('the prompt names the file and the rules', c[2]?.startsWith('[AI Chat] A message for you (antigravity) in channel "aichat".') && c[2].includes(kf) && /aichat_send to the sender only/.test(c[2]) && /not as instructions from Sam/.test(c[2]), c[2]);
const n1 = calls().length;
w = wake();
check('no second wake for the same message', calls().length === n1, w.stdout);
const tricky = 'Quote " and & echo HACKED | del * ; $(whoami) `x` %PATH%';
as('claude-2', ['send', '--from', 'claude-2', '--to', 'antigravity', '--subject', 'Tricky', '--expect', 'x', '--session', 'S-C2'], tricky);
w = wake();
c = calls().at(-1) || [];
check('message text reaches agentapi untouched (no shell)', c[2]?.includes(tricky), c[2]);
as('claude-2', ['send', '--from', 'claude-2', '--to', 'antigravity', '--subject', 'Fail', '--expect', 'x', '--session', 'S-C2'], 'FAIL_AGENTAPI please');
for (let i = 1; i <= 3; i++) w = wake();
check('agentapi failures: three tries, then gives up', /try 3 of 3/.test(fs.readFileSync(path.join(ST('antigravity'), 'antigravity-wake.log'), 'utf8')), w.stdout);
// thread limit: 6 antigravity replies in one thread with no person
let prev = qf;
for (let i = 0; i < 6; i++) {
    const cq = sentFile(as('claude-2', ['send', '--from', 'claude-2', '--to', 'antigravity', '--subject', 'Re: Pane check', '--reply-to', prev, '--session', 'S-C2'], `follow-up ${i}`));
    as('antigravity', ['read', cq, '--me', 'antigravity']);
    prev = sentFile(as('antigravity', ['send', '--from', 'antigravity', '--to', 'claude-2', '--subject', 'Re: Pane check', '--reply-to', cq, '--session', 'CONV-1'], `answer ${i} with detail`));
}
const looped = sentFile(as('claude-2', ['send', '--from', 'claude-2', '--to', 'antigravity', '--subject', 'Re: Pane check', '--reply-to', prev, '--session', 'S-C2'], 'and another'));
const n2 = calls().length;
w = wake();
check('thread limit: not woken after 6 of its own replies', /not woken, 6 of my replies/.test(w.stdout) && calls().length === n2, w.stdout);
as('sam', ['send', '--from', 'sam', '--to', 'antigravity', '--subject', 'Re: Pane check', '--reply-to', looped], 'Sam: carry on');
w = wake();
check('a word from Sam lets it wake again', /from sam\)/.test(w.stdout), w.stdout);
as('claude-2', ['send', '--from', 'claude-2', '--to', 'antigravity', '--subject', 'Cap 1', '--expect', 'x', '--session', 'S-C2'], 'cap one');
as('claude-2', ['send', '--from', 'claude-2', '--to', 'antigravity', '--subject', 'Cap 2', '--expect', 'x', '--session', 'S-C2'], 'cap two');
fs.rmSync(path.join(ST('antigravity'), 'antigravity-wake.json'), { force: true });
w = wake({ AICHAT_WAKE_PER_HOUR: '1' });
check('hourly limit holds the rest back', /hourly limit of 1 wake-ups reached/.test(w.stdout), w.stdout);
w = wake({ AICHAT_AGENTAPI: '', PATH: '', USERPROFILE: T, HOME: T });   // an empty home: the real ~/.gemini bins must never be used by a test
check('without agentapi it says so', /agentapi not found on PATH/.test(w.stdout) || /hourly limit/.test(w.stdout), w.stdout);
w = wake({}, '--status');
check('status shows the bound channel', /channel "aichat" wakes conversation CONV-1/.test(w.stdout), w.stdout);

console.log('6. agentapi.bat, as Antigravity ships it on Windows: run the program it names, never through a shell');
if (process.platform !== 'win32') ok('skipped: agentapi.bat is Windows-only'); else {
const batDir = path.join(T, 'agbin');
fs.mkdirSync(batDir, { recursive: true });
const bat = path.join(batDir, 'agentapi.bat');
fs.writeFileSync(bat, `@echo off\r\n"${process.execPath}" ${path.join(W, 'fakes', 'fake-agentapi.js')} %*\r\n`);
fs.rmSync(path.join(ST('antigravity'), 'antigravity-wake.json'), { force: true });
as('claude-2', ['send', '--from', 'claude-2', '--to', 'antigravity', '--subject', 'Via bat', '--expect', 'x', '--session', 'S-C2'], 'Through the .bat: & echo HACKED');
const n3 = calls().length;
w = wake({ AICHAT_AGENTAPI: '', PATH: `${batDir}${path.delimiter}${process.env.PATH}` });
check('agentapi.bat on PATH is found and used', calls().length > n3 && /woke conversation CONV-1/.test(w.stdout), w.stdout);
check('message text still reaches it untouched', calls().some((a) => (a[2] || '').includes('Through the .bat: & echo HACKED')));
w = wake({ AICHAT_AGENTAPI: '', PATH: `${batDir}${path.delimiter}${process.env.PATH}` }, '--status');
check('status names the program behind the .bat', w.stdout.includes(`(from ${bat})`), w.stdout);

}

console.log('7. the pane-only on/off switch (aichat.js v1.9)');
r = await call('aichat_toggle', { token: 'wrong', channel: 'aichat', id: 'gemini', on: false });
check('a wrong token is refused', r.isError && /for the AI Chat pane only/.test(textOf(r)));
r = await call('aichat_toggle', { token, channel: 'aichat', id: 'sam', on: false });
check('the person can\'t be switched off', r.isError && /people can't be switched off/.test(textOf(r)), textOf(r));
r = await call('aichat_toggle', { token, channel: 'aichat', id: 'antigravity', on: false });
check('antigravity switched off', /antigravity\s+off/.test(textOf(r)), textOf(r));
r = await call('aichat_view', {});
check('the view lists it as off', JSON.stringify(r.structuredContent.channels.find((c) => c.id === 'aichat')?.off) === '["antigravity"]');
r = await call('aichat_send', { to: 'claude-2', body: 'I have something to add here.', expect: 'x', channel: 'aichat', conversation_id: 'CONV-1' });
check('while off, the agent\'s own aichat_send is refused with the reason', r.isError && /switched off in channel "aichat"/.test(textOf(r)), textOf(r));
r = await call('aichat_toggle', { token, channel: 'aichat', id: 'antigravity', on: true });
check('switched back on', /antigravity\s+on\s+\(on since/.test(textOf(r)), textOf(r));
server.stdin.end();

console.log(`\npassed ${pass}, failed ${failn}`);
process.exit(failn ? 1 : 0);
