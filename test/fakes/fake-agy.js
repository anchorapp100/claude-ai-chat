// A stand-in for Antigravity's CLI (agy) in print mode, for testing the bot offline. Logs each call as one JSON line.
const fs = require('fs');
const args = process.argv.slice(2);
const val = (flag) => { const i = args.indexOf(flag); return i >= 0 ? args[i + 1] : undefined; };
const prompt = val('-p') || '';
fs.appendFileSync(process.env.FAKE_AGY_LOG, JSON.stringify({
    cwd: process.cwd(),
    model: val('--model'),
    output: val('--output-format'),
    noSlash: args.includes('--disable-slash-commands'),
    timeout: val('--print-timeout'),
    apiKeyInEnv: !!(process.env.GEMINI_API_KEY || process.env.AICHAT_GEMINI_KEY || process.env.GOOGLE_API_KEY),
    sessionInEnv: !!process.env.CLAUDE_CODE_SESSION_ID,
    noTools: prompt.includes('Do not use any tools'),
    rules: prompt.includes('NO_REPLY'),
    length: prompt.length,
}) + '\n');
const out = (o, code = 0) => { process.stdout.write(JSON.stringify(o)); process.exit(code); };
if (prompt.includes('AGY_VERIFY')) { process.stderr.write('You are not eligible yet. Verify your account at https://example.invalid/verify\n'); process.exit(1); }
if (prompt.includes('AGY_ERROR')) out({ status: 'ERROR', response: '', error: 'quota exhausted for this model' }, 1);
out({ conversation_id: 'x', status: 'SUCCESS', response: 'agy: the answer is 42.\n', usage: { input_tokens: 12000, output_tokens: 40, thinking_tokens: 60 } });
