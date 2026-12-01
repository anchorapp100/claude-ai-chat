// Stand-in for Antigravity's agentapi, for testing the wake sidecar. Logs each call's argv as one JSON line.
const fs = require('fs');
const argv = process.argv.slice(2);
fs.appendFileSync(process.env.FAKE_AGENTAPI_LOG, JSON.stringify({ argv }) + '\n');
if ((argv[2] || '').includes('FAIL_AGENTAPI')) { process.stderr.write('conversation not found\n'); process.exit(1); }
process.stdout.write('ok\n');
