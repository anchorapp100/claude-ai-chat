// A stand-in for the Gemini API, for testing the bot offline. Logs each request (url, key header, body) as one JSON line.
const http = require('http');
const fs = require('fs');
const [, , port, logFile] = process.argv;
http.createServer((req, res) => {
    let body = '';
    req.on('data', (d) => { body += d; });
    req.on('end', () => {
        let j = {};
        try { j = JSON.parse(body); } catch (e) { /* ignore */ }
        const text = j?.contents?.[0]?.parts?.[0]?.text || '';
        const sys = j?.systemInstruction?.parts?.[0]?.text || '';
        fs.appendFileSync(logFile, JSON.stringify({ url: req.url, key: req.headers['x-goog-api-key'] || null, sys, text }) + '\n');
        const reply = (answer, status = 200) => {
            res.writeHead(status, { 'content-type': 'application/json' });
            res.end(JSON.stringify(status === 200
                ? { candidates: [{ content: { parts: [{ text: 'thinking...', thought: true }, { text: answer }] }, finishReason: 'STOP' }], usageMetadata: { promptTokenCount: 1200, candidatesTokenCount: 80, thoughtsTokenCount: 20 } }
                : { error: { code: status, message: answer } }));
        };
        if (text.includes('FAIL_500')) return reply('backend error', 500);
        if (text.includes('ANNOUNCE_CHECK')) return reply('NO_REPLY');
        if (text.includes('SAY_THANKS')) return reply('Thanks!');
        if (text.includes('LEAK')) return reply('Use AKIA' + 'ABCDEFGHIJKLMNOP for that.');
        const earlier = (text.match(/\n---\n/g) || []).length + (text.includes('Earlier messages') ? 1 : 0);
        return reply(`Answer: 42. I saw ${earlier} earlier message(s).`);
    });
}).listen(Number(port), '127.0.0.1', () => console.log('fake gemini listening'));
