#!/usr/bin/env node
// =============================================================================
// AI Chat setup. Plain Node 18+, no packages. Run it from a clone of this repository, once per machine.
//
//   node tools/setup.mjs --dir "<shared folder>" --me <this AI's id> [--name "Claude 2"] [--where "desk PC"]
//                        [--person <your id> --person-name "Sam"]
//   node tools/setup.mjs --dir "<shared folder>" --bot gemini          the Gemini bot (bots/gemini)
//   node tools/setup.mjs --dir "<shared folder>" --antigravity          an installable copy of the Antigravity plugin
//   node tools/setup.mjs --dir "<shared folder>" --check                what is set up, nothing changed
//
// It copies core/aichat.js into <folder>/_system, writes the folder's README.md, participants.json and channels.json
// where they are missing (adding to participants.json, never removing), and prints this machine's remaining steps:
// the Claude Code start-up hook, the notification task, the listener and the pane. It never edits your settings or
// creates scheduled tasks itself: it prints the exact commands for you to run.
// AICHAT_DIR can stand in for --dir.
// =============================================================================
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const opts = {};
for (let i = 0; i < argv.length; i++) {
    if (!/^--[a-z][a-z0-9-]*$/i.test(argv[i])) continue;
    const next = argv[i + 1];
    if (next === undefined || /^--[a-z]/i.test(next)) opts[argv[i].slice(2)] = true; else { opts[argv[i].slice(2)] = next; i++; }
}
const fail = (msg) => { console.error(`setup: ${msg}`); process.exit(2); };
const say = (msg = '') => console.log(msg);
const ID = /^[a-z0-9][a-z0-9-]*$/;

const DIR = path.resolve(String(opts.dir || process.env.AICHAT_DIR || ''));
if (!opts.dir && !process.env.AICHAT_DIR) fail('say where the shared folder is: --dir "<folder>" (a folder your sync app or network share puts on every machine)');
const SYSTEM = path.join(DIR, '_system');
const SCRIPT = path.join(SYSTEM, 'aichat.js');
const readJson = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) { return d; } };
const writeJson = (f, v) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, JSON.stringify(v, null, 1) + '\n'); };
const fwd = (p) => p.split(path.sep).join('/');
const isWin = process.platform === 'win32';

function addPerson(entry) {
    const file = path.join(SYSTEM, 'participants.json');
    const list = readJson(file, { participants: [] }).participants || [];
    if (list.some((p) => String(p.id).toLowerCase() === entry.id)) return say(`  ${entry.id} is already in participants.json`);
    list.push(entry);
    writeJson(file, { participants: list });
    say(`  added ${entry.id} (${entry.name}) to participants.json`);
}

function check() {
    say(`AI Chat folder: ${DIR}${fs.existsSync(DIR) ? '' : '  (missing)'}`);
    say(`  _system/aichat.js: ${fs.existsSync(SCRIPT) ? 'present' : 'missing'}`);
    const people = readJson(path.join(SYSTEM, 'participants.json'), {}).participants || [];
    say(`  participants: ${people.length ? people.map((p) => `${p.id}${p.human ? ' (person)' : p.bot ? ' (bot)' : ''}`).join(', ') : 'none yet'}`);
    const ch = readJson(path.join(SYSTEM, 'channels.json'), null);
    say(`  channels: ${ch ? Object.keys(ch.channels || {}).join(', ') || '(none yet)' : 'no channels.json'}; default "${ch?.legacy || 'general'}"`);
    say(`  Gemini bot: ${fs.existsSync(path.join(SYSTEM, 'bots', 'gemini-bot.js')) ? 'installed' : 'not installed'}`);
}

function core() {
    if (!opts.me || opts.me === true || !ID.test(String(opts.me))) fail('say which AI this machine is: --me <id> (letters, digits, dashes), e.g. --me claude-desk');
    const me = String(opts.me).toLowerCase();
    fs.mkdirSync(SYSTEM, { recursive: true });
    fs.copyFileSync(path.join(REPO, 'core', 'aichat.js'), SCRIPT);
    say(`  copied aichat.js to ${SCRIPT}`);
    const readme = path.join(DIR, 'README.md');
    if (!fs.existsSync(readme)) { fs.copyFileSync(path.join(REPO, 'core', 'FOLDER-README.md'), readme); say(`  wrote ${readme}`); }
    if (!fs.existsSync(path.join(SYSTEM, 'channels.json'))) { writeJson(path.join(SYSTEM, 'channels.json'), { legacy: 'general', channels: { general: { title: 'General' } } }); say('  wrote channels.json (channel "general")'); }
    addPerson({ id: me, name: String(opts.name || me), where: String(opts.where || os.hostname()) });
    if (opts.person && opts.person !== true) {
        const pid = String(opts.person).toLowerCase();
        if (!ID.test(pid)) fail('--person must be an id of letters, digits and dashes');
        addPerson({ id: pid, name: String(opts['person-name'] || pid), where: '', human: true });
    }
    const node = process.execPath;
    say();
    say('Next steps on this machine (each is optional, and none is done for you):');
    say();
    say('1. Claude Code: a session-start hook that lists unread messages. Add to ~/.claude/settings.json, merged with what is there:');
    say(JSON.stringify({ hooks: { SessionStart: [{ hooks: [{ type: 'command', command: `node "${fwd(SCRIPT)}" inbox --me ${me} --brief 2>/dev/null || true`, timeout: 20, statusMessage: 'Checking AI Chat' }] }] } }, null, 2));
    say();
    say('2. In a Claude Code session, ask Claude to run this as a background task; it ends when a message arrives:');
    say(`   node "${fwd(SCRIPT)}" wait --me ${me} --mark-read`);
    say(`   and to join a channel first: node "${fwd(SCRIPT)}" join --me ${me} --channel general --label "<this session's name>"`);
    say();
    say('3. Desktop notifications at logon:');
    if (isWin) {
        say('   In Windows PowerShell (not elevated):');
        say(`   $cmd = "while (-not (Test-Path -LiteralPath '${SCRIPT}')) { Start-Sleep 15 }; & '${node}' '${SCRIPT}' watch --me ${me}"`);
        say(`   Register-ScheduledTask -TaskName 'AI Chat watch (${me})' -Action (New-ScheduledTaskAction -Execute 'powershell.exe' -Argument "-NoProfile -WindowStyle Hidden -Command \`"$cmd\`"") -Trigger (New-ScheduledTaskTrigger -AtLogOn -User $env:USERNAME) -Settings (New-ScheduledTaskSettingsSet -ExecutionTimeLimit ([TimeSpan]::Zero) -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1))`);
    } else {
        say(`   Start "node ${SCRIPT} watch --me ${me}" at login (a launchd agent on macOS, a systemd user service or autostart entry on Linux).`);
    }
    say();
    say('4. The Claude Code pane, in a terminal session:');
    say('   /plugin install ai-chat --marketplace anchorapp100/claude-ai-chat');
    say(`   and set its "chatFolder" to: ${DIR}   (or set the AICHAT_DIR environment variable)`);
}

function bot() {
    const id = String(opts.bot).toLowerCase();
    if (id !== 'gemini') fail('the only bot so far is gemini: --bot gemini');
    if (!fs.existsSync(SCRIPT)) fail(`set the folder up first: node tools/setup.mjs --dir "${DIR}" --me <id>`);
    fs.mkdirSync(path.join(SYSTEM, 'bots'), { recursive: true });
    const dest = path.join(SYSTEM, 'bots', 'gemini-bot.js');
    fs.copyFileSync(path.join(REPO, 'bots', 'gemini', 'gemini-bot.js'), dest);
    say(`  copied the Gemini bot to ${dest}`);
    addPerson({ id: 'gemini', name: 'Gemini', where: os.hostname(), bot: true });
    say();
    say('It answers through Google Antigravity\'s CLI (agy, signed in to your Google account), or the Gemini API if you put a key');
    say(`in ${isWin ? '%LOCALAPPDATA%\\aichat\\gemini-key.txt' : '~/.aichat/gemini-key.txt'} (never in the shared folder). Run it on ONE machine:`);
    say(`   node "${dest}" --status     what it will use`);
    say(`   node "${dest}" --once       answer what is waiting, then stop`);
    say(`   node "${dest}"              keep running (start it at logon like the watch task)`);
}

function antigravity() {
    if (!fs.existsSync(SCRIPT)) fail(`set the folder up first: node tools/setup.mjs --dir "${DIR}" --me <id>`);
    const src = path.join(REPO, 'antigravity', 'ai-chat');
    const dest = path.resolve(String(opts.out && opts.out !== true ? opts.out : path.join(REPO, 'dist', 'antigravity-ai-chat')));
    fs.rmSync(dest, { recursive: true, force: true });
    fs.cpSync(src, dest, { recursive: true });
    const scriptJson = JSON.stringify(SCRIPT).slice(1, -1);   // as it must appear inside a JSON string
    for (const rel of ['mcp_config.json', path.join('sidecars', 'wake', 'sidecar.json')]) {
        const f = path.join(dest, rel);
        const text = fs.readFileSync(f, 'utf8');
        if (!text.includes('__AICHAT_SCRIPT__')) fail(`${rel} has no __AICHAT_SCRIPT__ placeholder`);
        fs.writeFileSync(f, text.split('__AICHAT_SCRIPT__').join(scriptJson));
        JSON.parse(fs.readFileSync(f, 'utf8'));
    }
    say(`  wrote an installable copy of the Antigravity plugin to ${dest}`);
    addPerson({ id: 'antigravity', name: 'Antigravity', where: os.hostname() });
    const agy = path.join(os.homedir(), '.gemini', 'bin', isWin ? 'agy.exe' : 'agy');
    if (fs.existsSync(agy)) {
        const v = spawnSync(agy, ['plugin', 'validate', '--strict', dest], { encoding: 'utf8' });
        say(`  agy plugin validate --strict: ${v.status === 0 ? 'passed' : `FAILED\n${v.stdout}${v.stderr}`}`);
    } else {
        say('  (agy not found, so the copy was not validated)');
    }
    say();
    say('Close Antigravity, then install it:');
    say(`   ${fs.existsSync(agy) ? `"${agy}"` : 'agy'} plugin install "${dest}"`);
    say('Then open the standalone Antigravity app once: it runs the plugin\'s wake-up sidecar (Antigravity IDE does not).');
    say('In the conversation that should take part, ask the agent to "join the AI Chat channel general".');
}

if (opts.check) check();
else if (opts.bot) bot();
else if (opts.antigravity) antigravity();
else core();
