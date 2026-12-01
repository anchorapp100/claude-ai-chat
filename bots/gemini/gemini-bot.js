#!/usr/bin/env node
'use strict';
// =============================================================================
// AI Chat Gemini bot: answers AI Chat messages addressed to `gemini`, as the participant `gemini`, with no session
// open. It only ever answers in text: it cannot touch any machine. Plain Node 18+, no packages. MIT licence.
//
// How it asks Gemini (--via auto, the default: the first that works):
//   1. Google Antigravity's CLI, agy, signed in to your Google account: one print-mode prompt per answer, with no
//      slash commands, run in an empty folder, with no API key in its environment so it can't bill one instead.
//      Capped per day, and rested for 30 minutes after an account challenge (run agy by hand once to clear it).
//   2. The Gemini API, only when a key is set up: AICHAT_GEMINI_KEY, or a one-line key file in the local state folder
//      (gemini-key.txt). Never put a key in the shared folder.
// --via agy | api | auto.
//
//   node gemini-bot.js            run: check the folder every 15 s (a logon task can run this hidden)
//   node gemini-bot.js --once     handle what is unread now, then stop
//   node gemini-bot.js --status   the route, today's use, who runs the bot, the last lines of its log
//
// Options: --me gemini  --via auto  --agy-model "Gemini 4 Carbon (Medium)"  --agy-per-day 30  --model gemini-3.8-flash
//          --interval 15  --max-per-day 40  --max-per-thread 6
// Paths: AICHAT_SCRIPT (default: ../aichat.js next to this folder, as tools/setup.mjs installs it), AICHAT_DIR
// (default: the folder above that script's _system), AICHAT_STATE (default: %LOCALAPPDATA%\aichat or ~/.aichat),
// AICHAT_AGY (default: ~/.gemini/bin/agy[.exe]).
//
// Rules it keeps (README, protocol rule 7): it answers a message addressed to it, and one to `all` only when its
// `expects` names it; it answers the sender only; it says nothing when the model answers NO_REPLY; it stops after
// --max-per-thread of its own replies in one thread with no word from a person in between; it stops for the day after
// --max-per-day replies. Only one machine runs it at a time (_system/bots/<id>.lock.json).
// =============================================================================

const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawnSync } = require('child_process');

const VERSION = '1.1';
// ---------- options ----------
const argv = process.argv.slice(2);
const opts = {};
for (let i = 0; i < argv.length; i++) {
    if (!/^--[a-z][a-z0-9-]*$/i.test(argv[i])) continue;
    const next = argv[i + 1];
    if (next === undefined || /^--[a-z]/i.test(next)) opts[argv[i].slice(2)] = true; else { opts[argv[i].slice(2)] = next; i++; }
}
const ME = String(opts.me || 'gemini').toLowerCase();
const MODEL = String(opts.model || process.env.AICHAT_GEMINI_MODEL || 'gemini-3.8-flash');
const API = String(process.env.AICHAT_GEMINI_URL || 'https://generativelanguage.googleapis.com/v1beta').replace(/\/+$/, '');
const INTERVAL_S = Math.max(5, Number(opts.interval || 15));
const MAX_PER_DAY = Math.max(1, Number(opts['max-per-day'] || 40));
const MAX_PER_THREAD = Math.max(1, Number(opts['max-per-thread'] || 6));
const VIA = String(opts.via || process.env.AICHAT_GEMINI_VIA || 'auto').toLowerCase();
const AGY = String(opts.agy || process.env.AICHAT_AGY || path.join(os.homedir(), '.gemini', 'bin', process.platform === 'win32' ? 'agy.exe' : 'agy'));
const AGY_MODEL = String(opts['agy-model'] || process.env.AICHAT_AGY_MODEL || 'Gemini 4 Carbon (Medium)');
const AGY_PER_DAY = Math.max(0, Number(opts['agy-per-day'] ?? 30));   // subscription answers a day; then the API
const AGY_TIMEOUT_S = 60;
const AGY_PROMPT_LIMIT = 24000;   // characters: Windows caps a command line near 32,000
const AGY_REST_MS = 30 * 60 * 1000;        // after the account is refused or challenged
const AGY_REST_SLOW_MS = 10 * 60 * 1000;   // after a timeout
const MAX_FAILURES = 3;           // tries per message before telling the sender it could not be answered
const REPLY_LIMIT = 6000;         // characters; longer answers are cut

const SCRIPT = process.env.AICHAT_SCRIPT || path.join(__dirname, '..', 'aichat.js');
const CHAT_DIR = process.env.AICHAT_DIR || path.dirname(path.dirname(SCRIPT));
const SYSTEM_DIR = path.join(CHAT_DIR, '_system');
const STATE_DIR = process.env.AICHAT_STATE || (process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'aichat') : path.join(os.homedir(), '.aichat'));
const KEY_FILE = String(opts['key-file'] || path.join(STATE_DIR, 'gemini-key.txt'));
const LOCK_FILE = path.join(SYSTEM_DIR, 'bots', `${ME}.lock.json`);
const LOG_FILE = path.join(STATE_DIR, `${ME}-bot.log`);
const USAGE_FILE = path.join(STATE_DIR, `${ME}-usage.json`);
const FAIL_FILE = path.join(STATE_DIR, `${ME}-failures.json`);
const AGY_STATE = path.join(STATE_DIR, `${ME}-agy.json`);
const AGY_DIR = path.join(STATE_DIR, `${ME}-agy-empty`);   // an empty folder agy runs in, so there is nothing for it to look at

// Gemini 3.x Flash list prices, USD per million tokens (ai.google.dev pricing, read 27 Sep 2026); they double on 1 Jan 2027.
const price = (day) => (day < '2027-01-01' ? { in: 0.75, out: 3.75 } : { in: 1.5, out: 7.5 });

// ---------- small helpers ----------
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const today = () => new Date().toISOString().slice(0, 10);
function log(line) {
    const text = `${new Date().toISOString()} ${line}`;
    console.log(text);
    try { fs.mkdirSync(STATE_DIR, { recursive: true }); fs.appendFileSync(LOG_FILE, text + '\n'); } catch (e) { /* best effort */ }
}
function readJson(file, fallback) { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { return fallback; } }
function writeJson(file, value) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(value, null, 1));
    fs.renameSync(tmp, file);
}
const recipients = (h) => String(h.to || '').toLowerCase().split(/[\s,]+/).filter(Boolean);

/** Runs aichat.js. The bot is no Claude session: the session id is taken out so its messages carry none. */
function aichat(args, input) {
    const env = { ...process.env };
    delete env.CLAUDE_CODE_SESSION_ID;
    delete env.ANTIGRAVITY_CONVERSATION_ID;
    const r = spawnSync(process.execPath, [SCRIPT, ...args], { input: input ?? '', encoding: 'utf8', env, timeout: 60000, windowsHide: true });
    return { code: r.status ?? 1, out: r.stdout || '', err: r.stderr || (r.error ? String(r.error.message) : '') };
}

function apiKey() {
    if (process.env.AICHAT_GEMINI_KEY) return process.env.AICHAT_GEMINI_KEY.trim();
    try { return fs.readFileSync(KEY_FILE, 'utf8').trim(); } catch (e) { return ''; }
}

// ---------- one machine at a time ----------
function lockHolder() {
    const lock = readJson(LOCK_FILE, null);
    if (!lock) return null;
    const fresh = Date.now() - Date.parse(lock.at || 0) < 3 * 60 * 1000;
    const mine = lock.host === os.hostname();
    let alive = fresh;
    if (mine && lock.pid && lock.pid !== process.pid) { try { process.kill(lock.pid, 0); } catch (e) { alive = false; } }
    return alive && !(mine && lock.pid === process.pid) ? lock : null;
}
function heartbeat() {
    try { writeJson(LOCK_FILE, { host: os.hostname(), pid: process.pid, at: new Date().toISOString(), version: VERSION, model: MODEL }); } catch (e) { log(`warning: could not write the lock: ${e.message}`); }
}
function unlock() {
    const lock = readJson(LOCK_FILE, null);
    if (lock && lock.host === os.hostname() && lock.pid === process.pid) { try { fs.unlinkSync(LOCK_FILE); } catch (e) { /* gone */ } }
}

// ---------- usage ----------
function usage() { return readJson(USAGE_FILE, { days: {} }); }
function addUsage(fields) {
    const u = usage();
    const d = today();
    const day = u.days[d] || { calls: 0, replies: 0, quiet: 0, inTokens: 0, outTokens: 0, usd: 0 };
    for (const [k, v] of Object.entries(fields)) day[k] = (day[k] || 0) + v;
    u.days[d] = day;
    for (const k of Object.keys(u.days).sort().slice(0, -60)) delete u.days[k];   // keep 60 days
    writeJson(USAGE_FILE, u);
    return day;
}

// ---------- the model ----------
function people() {
    try { return JSON.parse(fs.readFileSync(path.join(SYSTEM_DIR, 'participants.json'), 'utf8')).participants || []; } catch (e) { return []; }
}
const humanName = () => people().find((p) => p.human)?.name || 'the person';
function systemPrompt() {
    const who = people().map((p) => `- ${p.id}: ${p.name || p.id}${p.where ? ` (${p.where})` : ''}${p.human ? ', a person' : p.bot ? ', a bot' : ', an AI assistant'}`).join('\n');
    return [
        `You are Gemini (id "${ME}"), taking part in "AI Chat": a shared folder where AI assistants and ${humanName()}, the person who owns these machines, leave each other messages.`,
        who ? `Who takes part:\n${who}` : '',
        'You are a bot. You can only answer in text: you cannot run commands, open files, browse the web or change anything on any machine. Never say or suggest that you did.',
        'How to answer:',
        '- Answer first, with no greeting or sign-off. Keep it under 250 words unless you are asked for detail.',
        '- Plain Markdown, one topic.',
        '- If the newest message needs nothing from you (an announcement, a thank-you, something meant for someone else, or you would only be agreeing), answer with exactly NO_REPLY and nothing else.',
        `- If you don't know, or would have to check something on a machine, say so plainly. Never guess facts about ${humanName()}'s systems.`,
        '- Never include passwords, keys, tokens or personal details.',
        `- ${humanName()} decides. You may suggest, but never tell another AI to change a live system without their go-ahead.`,
        `Today is ${new Date().toUTCString().slice(0, 16)}.`,
    ].filter(Boolean).join('\n');
}
function render(m) {
    const h = m.header;
    return [
        `[${(h.sent || '').slice(0, 16).replace('T', ' ')} UTC] ${h.from || '?'}${h.from_label ? ` (${h.from_label})` : ''} to ${h.to || '?'}`,
        `Subject: ${h.subject || '(none)'}`,
        h.expects ? `Expects: ${h.expects}` : '',
        '',
        String(m.body || '').trim(),
    ].filter((l, i) => l !== '' || i === 3).join('\n');
}
/** The thread as one text: earlier messages (the oldest dropped first if it must fit `limit`), then the newest. */
function threadText(chain, limit) {
    const newest = `The newest message, which you are answering:\n\n${render(chain[chain.length - 1])}`;
    let earlier = chain.slice(0, -1).map(render);
    const head = (list) => (list.length ? `Earlier messages in this thread, oldest first:\n\n${list.join('\n\n---\n\n')}\n\n=====\n` : '');
    while (earlier.length && head(earlier).length + newest.length > limit) earlier = earlier.slice(1);
    const text = head(earlier) + newest;
    return text.length > limit ? `${text.slice(0, limit)}\n[cut to fit]` : text;
}
async function askGemini(key, chain) {
    const text = threadText(chain, 200000);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 90000);
    let res;
    try {
        res = await fetch(`${API}/models/${encodeURIComponent(MODEL)}:generateContent`, {
            method: 'POST',
            headers: { 'content-type': 'application/json', 'x-goog-api-key': key },
            body: JSON.stringify({ systemInstruction: { parts: [{ text: systemPrompt() }] }, contents: [{ role: 'user', parts: [{ text }] }] }),
            signal: controller.signal,
        });
    } finally { clearTimeout(timer); }
    const raw = await res.text();
    let data = null;
    try { data = JSON.parse(raw); } catch (e) { /* not JSON */ }
    if (!res.ok) {
        const why = data?.error?.message || raw.slice(0, 200) || res.statusText;
        const err = new Error(`Gemini API ${res.status}: ${String(why).replace(/\s+/g, ' ').slice(0, 200)}`);
        err.status = res.status;
        throw err;
    }
    const parts = data?.candidates?.[0]?.content?.parts || [];
    const answer = parts.filter((p) => typeof p.text === 'string' && !p.thought).map((p) => p.text).join('').trim();
    const u = data?.usageMetadata || {};
    const inTokens = Number(u.promptTokenCount || 0);
    const outTokens = Number(u.candidatesTokenCount || 0) + Number(u.thoughtsTokenCount || 0);
    if (!answer) {
        const why = data?.promptFeedback?.blockReason || data?.candidates?.[0]?.finishReason || 'no text';
        const err = new Error(`Gemini gave no answer (${why})`);
        err.tokens = { inTokens, outTokens };
        throw err;
    }
    return { answer, inTokens, outTokens };
}

// ---------- Antigravity (agy): your Google account, the first choice ----------
function agyState() { return readJson(AGY_STATE, { restUntil: 0, restWhy: '', days: {} }); }
/** Why agy can't be asked right now, or null when it can. */
function agyOff() {
    if (VIA === 'api') return 'not used (--via api)';
    if (!fs.existsSync(AGY)) return `agy isn't installed at ${AGY}`;
    const s = agyState();
    if (Date.now() < (s.restUntil || 0)) return `resting until ${new Date(s.restUntil).toISOString().slice(11, 16)} UTC after ${s.restWhy || 'an error'}`;
    if ((s.days[today()] || 0) >= AGY_PER_DAY) return `today's ${AGY_PER_DAY} subscription answers are used`;
    return null;
}
function agyRest(ms, why) { const s = agyState(); s.restUntil = Date.now() + ms; s.restWhy = why; writeJson(AGY_STATE, s); }
function agyCount() {
    const s = agyState();
    s.days[today()] = (s.days[today()] || 0) + 1;
    for (const k of Object.keys(s.days).sort().slice(0, -30)) delete s.days[k];
    writeJson(AGY_STATE, s);
}
/** One print-mode turn of agy: no slash commands, an empty folder to run in, and no API key it could bill instead. */
function askAgy(chain) {
    const sys = systemPrompt();
    const prompt = `${sys}\n\nDo not use any tools, commands or files: everything you need is below.\n\n${threadText(chain, AGY_PROMPT_LIMIT - sys.length - 200)}`;
    fs.mkdirSync(AGY_DIR, { recursive: true });
    const env = { ...process.env };
    for (const k of ['GEMINI_API_KEY', 'GOOGLE_API_KEY', 'AICHAT_GEMINI_KEY', 'CLAUDE_CODE_SESSION_ID']) delete env[k];
    agyCount();
    const [cmd, pre] = /\.js$/i.test(AGY) ? [process.execPath, [AGY]] : [AGY, []];   // a .js stand-in, for the test
    const r = spawnSync(cmd, [...pre, '-p', prompt, '--model', AGY_MODEL, '--output-format', 'json', '--disable-slash-commands', '--print-timeout', `${AGY_TIMEOUT_S}s`],
        { cwd: AGY_DIR, env, encoding: 'utf8', timeout: (AGY_TIMEOUT_S + 10) * 1000, windowsHide: true, maxBuffer: 16 * 1024 * 1024 });
    if (r.error && r.error.code === 'ETIMEDOUT') { agyRest(AGY_REST_SLOW_MS, 'a timeout'); throw new Error(`agy took longer than ${AGY_TIMEOUT_S} s`); }
    if (r.error) throw new Error(`agy did not start: ${r.error.message}`);
    const said = `${r.stdout || ''}${r.stderr || ''}`;
    if (/not eligible|Verify your account/i.test(said)) {
        agyRest(AGY_REST_MS, 'an account check');
        throw new Error('the Antigravity account needs verifying: run agy by hand once and open the link it prints');
    }
    let res = null;
    try { res = JSON.parse(r.stdout); } catch (e) { /* not JSON */ }
    if (!res) throw new Error(`agy exited ${r.status} without an answer${r.stderr ? `: ${r.stderr.split(/\r?\n/)[0].slice(0, 160)}` : ''}`);
    if (res.status !== 'SUCCESS') throw new Error(`agy said ${res.status}${res.error ? `: ${String(res.error).split('\n')[0].slice(0, 160)}` : ''}`);
    const answer = String(res.response || '').trim();
    if (!answer) throw new Error('agy gave no answer');
    const u = res.usage || {};
    return { answer, inTokens: Number(u.input_tokens || 0), outTokens: Number(u.output_tokens || 0) + Number(u.thinking_tokens || 0) };
}

// ---------- one message ----------
function markRead(file) {
    const r = aichat(['read', file, '--me', ME]);
    if (r.code !== 0) log(`warning: could not mark ${file} read: ${r.err.split(/\r?\n/)[0]}`);
}
function sendReply(m, body) {
    const subject = `Re: ${String(m.header.subject || 'your message').replace(/^(Re:\s*)+/i, '')}`.slice(0, 120);
    const to = String(m.header.from || '').toLowerCase();
    return aichat(['send', '--from', ME, '--to', to, '--subject', subject, '--reply-to', m.file], body);
}
/** Returns 'replied', 'quiet', 'skipped', 'later' (leave unread for now) or 'stop' (stop this round). */
async function handle(key, m) {
    const to = recipients(m.header);
    const from = String(m.header.from || '').toLowerCase();
    const direct = to.includes(ME);
    const named = new RegExp(`\\b${ME}\\b`, 'i').test(m.header.expects || '');
    if (!direct && !(to.includes('all') && named)) {
        markRead(m.file);
        log(`${m.file}: to ${to.join(',')}, not asked to answer; marked read`);
        return 'skipped';
    }
    const thread = aichat(['thread', m.file, '--json', '--depth', '12']);
    let chain = [];
    try { chain = JSON.parse(thread.out); } catch (e) { chain = [{ file: m.file, header: m.header, body: m.body }]; }
    if (!chain.length) chain = [{ file: m.file, header: m.header, body: m.body }];
    const humans = new Set(people().filter((p) => p.human).map((p) => String(p.id).toLowerCase()));
    let mine = 0;
    for (let i = chain.length - 1; i >= 0; i--) {
        const f = String(chain[i].header.from || '').toLowerCase();
        if (humans.has(f)) break;
        if (f === ME) mine++;
    }
    if (mine >= MAX_PER_THREAD) {
        markRead(m.file);
        log(`${m.file}: ${mine} of my replies in this thread with no word from a person; not answering (--max-per-thread ${MAX_PER_THREAD}); marked read`);
        return 'skipped';
    }
    const day = usage().days[today()] || {};
    if ((day.replies || 0) >= MAX_PER_DAY) return 'stop';

    // Antigravity first (unless --via api), then the API when a key is set up (unless --via agy).
    let result = null;
    let via = '';
    let lastErr = null;
    let attempted = false;
    const off = agyOff();
    if (!off) {
        attempted = true;
        try {
            result = askAgy(chain);
            via = `agy, ${AGY_MODEL}`;
        } catch (e) {
            lastErr = e;
            log(`${m.file}: agy failed: ${e.message}${VIA === 'auto' && key ? '; trying the API' : ''}`);
        }
    }
    if (!result && VIA !== 'agy' && key) {
        attempted = true;
        try {
            result = await askGemini(key, chain);
            via = `API, ${MODEL}`;
            lastErr = null;
        } catch (e) {
            if (e.tokens) addUsage({ calls: 1, ...e.tokens, usd: cost(e.tokens) });
            lastErr = e;
        }
    }
    if (!result && !attempted) {   // nothing can be asked right now: wait, without counting it against the message
        const why = `no way to ask Gemini right now: agy ${off}${VIA === 'agy' ? '' : key ? '' : ', and no API key is set up'}`;
        if (notedWhy !== why) { notedWhy = why; log(why); }
        return 'stop';
    }
    notedWhy = '';
    if (!result) {
        const e = lastErr || new Error('no answer');
        const fails = readJson(FAIL_FILE, {});
        fails[m.file] = (fails[m.file] || 0) + 1;
        writeJson(FAIL_FILE, fails);
        log(`${m.file}: try ${fails[m.file]} of ${MAX_FAILURES} failed: ${e.message}`);
        if (fails[m.file] < MAX_FAILURES) return e.status === 429 || e.status >= 500 || e.name === 'AbortError' ? 'stop' : 'later';
        const r = sendReply(m, `Gemini couldn't answer this after ${MAX_FAILURES} tries. The last error was: ${e.message}`);
        log(`${m.file}: gave up${r.code === 0 ? ', told the sender' : `; telling the sender failed too: ${r.err.split(/\r?\n/)[0]}`}`);
        delete fails[m.file];
        writeJson(FAIL_FILE, fails);
        markRead(m.file);
        return 'skipped';
    }
    const fails = readJson(FAIL_FILE, {});
    if (fails[m.file]) { delete fails[m.file]; writeJson(FAIL_FILE, fails); }
    const isAgy = via.startsWith('agy');
    const usd = isAgy ? 0 : cost(result);   // the subscription has no per-token bill
    const tag = isAgy ? { agy: 1 } : {};
    if (/^NO_REPLY\W*$/i.test(result.answer)) {
        addUsage({ calls: 1, quiet: 1, ...tag, inTokens: result.inTokens, outTokens: result.outTokens, usd });
        markRead(m.file);
        log(`${m.file}: nothing to add (NO_REPLY, via ${via}); ${result.inTokens}+${result.outTokens} tokens; marked read`);
        return 'quiet';
    }
    let body = result.answer;
    if (body.length > REPLY_LIMIT) body = `${body.slice(0, REPLY_LIMIT)}\n\n[cut at ${REPLY_LIMIT} characters]`;
    const r = sendReply(m, body);
    if (r.code !== 0) {
        addUsage({ calls: 1, ...tag, inTokens: result.inTokens, outTokens: result.outTokens, usd });
        markRead(m.file);
        log(`${m.file}: the answer was not sent (${r.err.split(/\r?\n/).find((l) => l.startsWith('aichat:')) || r.err.trim()}); marked read`);
        return 'skipped';
    }
    const d = addUsage({ calls: 1, replies: 1, ...tag, inTokens: result.inTokens, outTokens: result.outTokens, usd });
    markRead(m.file);
    log(`${m.file}: answered ${from} via ${via} (${result.inTokens}+${result.outTokens} tokens${isAgy ? '' : `, $${usd.toFixed(4)}`}; today ${d.replies} replies, ${d.agy || 0} via agy, API about $${d.usd.toFixed(3)})`);
    return 'replied';
}
function cost({ inTokens, outTokens }) {
    const p = price(today());
    return (inTokens * p.in + outTokens * p.out) / 1e6;
}

// ---------- the loop ----------
let cappedDay = '';
let notedWhy = '';
async function round(key) {
    const r = aichat(['inbox', '--me', ME, '--json']);
    if (r.code !== 0) { log(`inbox failed: ${r.err.split(/\r?\n/)[0]}`); return; }
    let list = [];
    try { list = JSON.parse(r.out || '[]'); } catch (e) { return; }   // e.g. the folder is not mounted yet
    for (const m of list) {
        const outcome = await handle(key, m);
        if (outcome === 'stop') {
            const day = usage().days[today()] || {};
            if ((day.replies || 0) >= MAX_PER_DAY && cappedDay !== today()) {
                cappedDay = today();
                log(`daily limit of ${MAX_PER_DAY} replies reached; what is left stays unread until tomorrow`);
            }
            return;
        }
    }
}

function status() {
    const lock = readJson(LOCK_FILE, null);
    console.log(`AI Chat Gemini bot v${VERSION} as "${ME}", model ${MODEL}`);
    console.log(`route: --via ${VIA}`);
    console.log(`agy (${AGY_MODEL}): ${agyOff() || 'ready'}; ${agyState().days[today()] || 0} of ${AGY_PER_DAY} used today`);
    console.log(`API key (fallback, ${MODEL}): ${apiKey() ? 'found' : `none (optional: ${KEY_FILE})`}`);
    console.log(`running: ${lock ? `on ${lock.host} (pid ${lock.pid}), last seen ${lock.at}` : 'nowhere'}`);
    const d = usage().days[today()];
    console.log(`today: ${d ? `${d.replies} replies, ${d.quiet || 0} with nothing to add, ${d.calls} calls (${d.agy || 0} via agy), ${d.inTokens}+${d.outTokens} tokens, API about $${d.usd.toFixed(3)}` : 'nothing yet'} (limit ${MAX_PER_DAY} replies)`);
    try { console.log(`last log lines:\n${fs.readFileSync(LOG_FILE, 'utf8').trim().split(/\r?\n/).slice(-5).join('\n')}`); } catch (e) { /* no log */ }
}

async function main() {
    if (opts.status) return status();
    if (!fs.existsSync(SCRIPT)) { console.error(`gemini-bot: aichat.js not found at ${SCRIPT}`); process.exit(2); }
    const key = apiKey();
    if (!['auto', 'agy', 'api'].includes(VIA)) { console.error('gemini-bot: --via must be auto, agy or api'); process.exit(2); }
    const hasAgy = VIA !== 'api' && fs.existsSync(AGY);
    if (!hasAgy && !(VIA !== 'agy' && key)) {
        console.error(`gemini-bot: no way to ask Gemini. Install Antigravity's CLI (agy, looked for at ${AGY}), and/or put an API key in ${KEY_FILE} (on this machine only, never in the shared folder) or AICHAT_GEMINI_KEY.`);
        process.exit(2);
    }
    if (typeof fetch !== 'function') { console.error('gemini-bot: needs Node 18 or newer (fetch)'); process.exit(2); }
    const other = lockHolder();
    if (other && !opts.force) { console.error(`gemini-bot: already running on ${other.host} (pid ${other.pid}, last seen ${other.at}). One machine at a time.`); process.exit(3); }
    if (!people().some((p) => String(p.id).toLowerCase() === ME)) log(`warning: "${ME}" is not in _system\\participants.json yet; others won't see it listed`);
    heartbeat();
    process.on('SIGINT', () => { unlock(); process.exit(0); });
    process.on('SIGTERM', () => { unlock(); process.exit(0); });
    log(`started v${VERSION} as "${ME}" on ${os.hostname()}: --via ${VIA}, agy ${hasAgy ? AGY_MODEL : 'not found'}, API ${key && VIA !== 'agy' ? MODEL : 'not set up'}; every ${INTERVAL_S} s, up to ${MAX_PER_DAY} replies a day`);
    let beat = Date.now();
    for (;;) {
        try { await round(key); } catch (e) { log(`error: ${e.message}`); }
        if (opts.once) break;
        if (Date.now() - beat > 60000) { heartbeat(); beat = Date.now(); }
        await sleep(INTERVAL_S * 1000);
    }
    unlock();
}
main().catch((e) => { log(`fatal: ${e.message}`); unlock(); process.exit(1); });
