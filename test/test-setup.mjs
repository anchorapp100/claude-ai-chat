// Tests tools/setup.mjs in a scratch folder: the folder set-up, a second machine, the bot, and the Antigravity copy.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const W = path.dirname(fileURLToPath(import.meta.url));
const R = path.dirname(W);
const T = path.join(W, 'runsetup');
fs.rmSync(T, { recursive: true, force: true });
const DIR = path.join(T, 'My Chat');   // a space in the path, as in most sync folders
let pass = 0, failn = 0;
const check = (name, cond, extra) => { if (cond) { pass++; console.log(`  ok   ${name}`); } else { failn++; console.log(`  FAIL ${name}${extra ? `\n       | ${String(extra).slice(0, 500).replace(/\n/g, '\n       | ')}` : ''}`); } };
const env = { ...process.env, AICHAT_STATE: path.join(T, 'state') };
delete env.AICHAT_DIR;
const setup = (...args) => spawnSync(process.execPath, [path.join(R, 'tools', 'setup.mjs'), ...args], { encoding: 'utf8', env });
const people = () => JSON.parse(fs.readFileSync(path.join(DIR, '_system', 'participants.json'), 'utf8')).participants.map((p) => p.id);

console.log('1. a first machine');
let r = setup('--me', 'claude-desk');
check('no folder: says how to give one', r.status === 2 && /--dir/.test(r.stderr), r.stderr);
r = setup('--dir', DIR, '--me', 'Bad Id');
check('a bad id is refused', r.status === 2 && /--me <id>/.test(r.stderr), r.stderr);
r = setup('--dir', DIR, '--me', 'claude-desk', '--name', 'Claude (desk)', '--person', 'sam', '--person-name', 'Sam');
check('set up', r.status === 0, r.stderr);
check('the courier is copied in', fs.existsSync(path.join(DIR, '_system', 'aichat.js')));
check('the folder README is written', fs.readFileSync(path.join(DIR, 'README.md'), 'utf8').includes('The protocol'));
check('channels.json has "general"', JSON.parse(fs.readFileSync(path.join(DIR, '_system', 'channels.json'), 'utf8')).legacy === 'general');
check('participants: this AI and the person', JSON.stringify(people()) === '["claude-desk","sam"]');
check('the hook is printed with this AI', r.stdout.includes('inbox --me claude-desk --brief'), r.stdout);
check('the pane install line is printed', r.stdout.includes('/plugin install ai-chat --marketplace anchorapp100/claude-ai-chat'));
const ai = spawnSync(process.execPath, [path.join(DIR, '_system', 'aichat.js'), 'participants'], { encoding: 'utf8', env });
check('the copied courier finds its folder by itself', ai.status === 0 && /sam .*\[person\]/.test(ai.stdout), ai.stdout + ai.stderr);

console.log('2. a second machine adds, never removes');
r = setup('--dir', DIR, '--me', 'claude-server', '--name', 'Claude (server)');
check('second AI added', JSON.stringify(people()) === '["claude-desk","sam","claude-server"]', JSON.stringify(people()));
fs.writeFileSync(path.join(DIR, 'README.md'), 'my own notes');
setup('--dir', DIR, '--me', 'claude-desk');
check('an existing folder README is kept', fs.readFileSync(path.join(DIR, 'README.md'), 'utf8') === 'my own notes');
check('an existing AI is not added twice', people().filter((p) => p === 'claude-desk').length === 1);

console.log('3. the Gemini bot');
r = setup('--dir', DIR, '--bot', 'gemini');
check('the bot is copied in', r.status === 0 && fs.existsSync(path.join(DIR, '_system', 'bots', 'gemini-bot.js')), r.stderr);
check('gemini is listed as a bot', JSON.parse(fs.readFileSync(path.join(DIR, '_system', 'participants.json'), 'utf8')).participants.some((p) => p.id === 'gemini' && p.bot));
const st = spawnSync(process.execPath, [path.join(DIR, '_system', 'bots', 'gemini-bot.js'), '--status'], { encoding: 'utf8', env: { ...env, AICHAT_AGY: path.join(T, 'no-agy') } });
check('the installed bot finds the courier and the folder', st.status === 0 && /route: --via auto/.test(st.stdout), st.stdout + st.stderr);

console.log('4. the Antigravity plugin copy');
const out = path.join(T, 'ag-plugin');
r = setup('--dir', DIR, '--antigravity', '--out', out);
check('written', r.status === 0 && fs.existsSync(path.join(out, 'plugin.json')), r.stdout + r.stderr);
const mcp = JSON.parse(fs.readFileSync(path.join(out, 'mcp_config.json'), 'utf8'));
check('the server gets the real courier path', mcp.mcpServers['ai-chat'].env.AICHAT_SCRIPT === path.join(DIR, '_system', 'aichat.js'), JSON.stringify(mcp));
const side = JSON.parse(fs.readFileSync(path.join(out, 'sidecars', 'wake', 'sidecar.json'), 'utf8'));
check('so does the sidecar', side.env.AICHAT_SCRIPT === path.join(DIR, '_system', 'aichat.js'));
check('no placeholder left', !fs.readFileSync(path.join(out, 'mcp_config.json'), 'utf8').includes('__AICHAT_'));
check('the repository copy keeps its placeholder', fs.readFileSync(path.join(R, 'antigravity', 'ai-chat', 'mcp_config.json'), 'utf8').includes('__AICHAT_SCRIPT__'));
check('antigravity is listed', people().includes('antigravity'));
check('validation ran or was skipped, never failed', /validate --strict: passed|agy not found/.test(r.stdout), r.stdout);

console.log('5. --check');
r = setup('--dir', DIR, '--check');
check('lists the participants and the bot', /claude-desk, sam \(person\), claude-server, gemini \(bot\), antigravity/.test(r.stdout) && /Gemini bot: installed/.test(r.stdout), r.stdout);

console.log(`\npassed ${pass}, failed ${failn}`);
process.exit(failn ? 1 : 0);
