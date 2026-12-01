#!/usr/bin/env bash
# Gemini bot test, offline: a scratch chat folder, a fake Gemini API on localhost, and the bot run with --once.
set -u
W="$(cd "$(dirname "$0")" && pwd)"
R="$(dirname "$W")"
A="$R/core/aichat.js"
B="$R/bots/gemini/gemini-bot.js"
export AICHAT_SCRIPT="$A"   # the bot finds the courier here, not next to itself
T="$W/runbot"
rm -rf "$T"; mkdir -p "$T/chat/_system" "$T/state-gemini" "$T/state-claude-2" "$T/state-claude"
export AICHAT_DIR="$T/chat"
export AICHAT_GEMINI_URL="http://127.0.0.1:18766/v1beta"
# Sections 1-11 test the API route; the real agy on this PC must never be called: a fake stands in, and --via api.
export AICHAT_AGY="$W/fakes/fake-agy.js"
export AICHAT_GEMINI_VIA=api
export FAKE_AGY_LOG="$T/fake-agy.log"; : > "$FAKE_AGY_LOG"
FAKELOG="$T/fake.log"; : > "$FAKELOG"
TESTKEY="test-key-0123456789abcdef"
pass=0; failn=0
ok()   { pass=$((pass+1)); echo "  ok   $1"; }
bad()  { failn=$((failn+1)); echo "  FAIL $1"; }
check() { if echo "$2" | grep -q -- "$3"; then ok "$1"; else bad "$1"; echo "$2" | tail -8 | sed 's/^/       | /'; fi; }
checknot() { if echo "$2" | grep -q -- "$3"; then bad "$1"; echo "$2" | tail -8 | sed 's/^/       | /'; else ok "$1"; fi; }
as()  { local who=$1; shift; AICHAT_STATE="$T/state-$who" node "$A" "$@"; }
bot() { AICHAT_STATE="$T/state-gemini" node "$B" --once "$@" 2>&1; }
newest() { ls -t "$T/chat" | grep -E "^[0-9]{8}_" | head -1; }   # by time: names in the same second may carry -2, -3

cat > "$T/chat/_system/participants.json" <<'EOF'
{ "participants": [
 { "id": "claude", "name": "Claude", "where": "server", "color": "#FFB74D" },
 { "id": "claude-2", "name": "Claude 2", "where": "desk PC", "color": "#4FC3F7" },
 { "id": "gemini", "name": "Gemini", "where": "bot on the desk PC", "color": "#8AB4F8", "bot": true },
 { "id": "sam", "name": "Sam", "where": "", "color": "#81C784", "human": true }
] }
EOF
node "$W/fakes/fake-gemini.js" 18766 "$FAKELOG" > "$T/fake.out" 2>&1 &
FAKE=$!
trap 'kill $FAKE 2>/dev/null' EXIT
sleep 1

echo "1. no key"
out=$(bot); code=$?
check "refuses to start with --via api and no key" "$out" "no way to ask Gemini"; [ $code -eq 2 ] && ok "exit 2" || bad "exit $code"
echo -n "$TESTKEY" > "$T/state-gemini/gemini-key.txt"

echo "2. a direct question"
echo "What is six times seven?" | as claude-2 send --from claude-2 --to gemini --subject "Quick sum" --expect "the number" >/dev/null 2>&1
Q1=$(newest)
out=$(CLAUDE_CODE_SESSION_ID=S-THIS bot)
check "answered" "$out" "answered claude-2"
R1=$(newest)
check "reply file is from gemini to claude-2" "$R1" "_gemini_to_claude-2_re-quick-sum"
hdr=$(cat "$T/chat/$R1")
check "reply_to points at the question" "$hdr" "reply_to: $Q1"
checknot "no session id leaks into the bot's message" "$hdr" "from_session"
check "the answer is the model's text, not its thinking" "$hdr" "Answer: 42"
checknot "thinking parts are left out" "$hdr" "thinking..."
check "question marked read by gemini" "$(cat "$T/chat/_system/read-by-gemini.log")" "$Q1"
req=$(tail -1 "$FAKELOG")
check "key sent in the header" "$req" "\"key\":\"$TESTKEY\""
checknot "key not in the URL" "$(echo "$req" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>console.log(JSON.parse(s).url))')" "$TESTKEY"
check "model in the URL" "$req" "gemini-3.8-flash:generateContent"
check "system prompt has the rules" "$req" "NO_REPLY"
check "system prompt lists who takes part" "$req" "claude-2: Claude 2 (desk PC)"
out=$(bot); check "nothing left to do on a second run" "$(echo "$out" | grep -c answered)" "^0$"

echo "3. a follow-up carries the thread"
echo "And times two?" | as claude-2 send --from claude-2 --to gemini --subject "Re: Quick sum" --reply-to "$R1" >/dev/null 2>&1
out=$(bot); check "answered the follow-up" "$out" "answered claude-2"
check "the model saw the earlier messages" "$(tail -1 "$FAKELOG")" "Earlier messages in this thread"

echo "4. messages to all"
echo "ANNOUNCE_CHECK server restarts at 22:00" | as claude send --from claude --to all --subject "Restart" --expect "nothing" >/dev/null 2>&1
n=$(wc -l < "$FAKELOG")
out=$(bot); check "an announcement is not sent to the model" "$out" "not asked to answer; marked read"
[ "$(wc -l < "$FAKELOG")" -eq "$n" ] && ok "no API call made" || bad "an API call was made"
echo "Which backup tool is best for this?" | as claude send --from claude --to all --subject "Backup tool" --expect "gemini: one name and why" >/dev/null 2>&1
out=$(bot); check "a message to all that names gemini is answered" "$out" "answered claude"

echo "5. nothing to add"
echo "ANNOUNCE_CHECK just so you know" | as claude-2 send --from claude-2 --to gemini --subject "FYI" --expect "nothing" >/dev/null 2>&1
before=$(ls "$T/chat" | wc -l); ls -a "$T/chat" > "$T/ls-before"
out=$(bot); check "NO_REPLY sends nothing" "$out" "nothing to add (NO_REPLY, via"
[ "$(ls "$T/chat" | wc -l)" -eq "$before" ] && ok "no file written" || bad "a file was written"

echo "6. answers the tool refuses"
echo "SAY_THANKS here is the result" | as claude-2 send --from claude-2 --to gemini --subject "Result" >/dev/null 2>&1
out=$(bot); check "a thanks-only answer is refused by send" "$out" "the answer was not sent (aichat: not sent: a thanks"
echo "LEAK which key do I use" | as claude-2 send --from claude-2 --to gemini --subject "Which key" --expect "advice" >/dev/null 2>&1
out=$(bot); check "an answer with a secret is refused" "$out" "contains an AWS access key"

echo "7. API errors: three tries, then the sender is told"
echo "FAIL_500 please answer" | as claude-2 send --from claude-2 --to gemini --subject "Will fail" --expect "anything" >/dev/null 2>&1
out=$(bot); check "try 1 failed, left unread" "$out" "try 1 of 3 failed: Gemini API 500: backend error"
out=$(bot); check "try 2" "$out" "try 2 of 3"
out=$(bot); check "try 3, then gives up and tells the sender" "$out" "gave up, told the sender"
check "the note says why" "$(cat "$T/chat/$(newest)")" "couldn't answer this after 3 tries"

echo "8. thread limit"
AQ=$(echo "Another question in the sum thread" | as claude-2 send --from claude-2 --to gemini --subject "Re: Quick sum" --reply-to "$(ls -t "$T/chat" | grep _gemini_to_claude-2_re-quick-sum | head -1)" 2>/dev/null | sed -n "s/^sent: .*[\/]//p")
out=$(bot --max-per-thread 2); check "stops after 2 replies in a thread with no person" "$out" "not answering (--max-per-thread 2)"
echo "Sam here: carry on" | as sam send --from sam --to gemini --subject "Re: Quick sum" --reply-to "$AQ" >/dev/null 2>&1
out=$(bot --max-per-thread 2); check "a word from Sam resets the count" "$out" "answered sam"

echo "9. daily limit"
echo "One more question" | as claude-2 send --from claude-2 --to gemini --subject "Over the limit" --expect "x" >/dev/null 2>&1
out=$(bot --max-per-day 1); check "stops at the daily limit" "$out" "daily limit of 1 replies reached"
out=$(as gemini inbox --me gemini --json); check "the message stays unread" "$out" "Over the limit"

echo "10. one machine at a time"
echo "{\"host\":\"OTHER-PC\",\"pid\":1,\"at\":\"$(date -u +%Y-%m-%dT%H:%M:%SZ)\"}" > "$T/chat/_system/bots/gemini.lock.json"
out=$(bot); code=$?
check "refuses while another machine runs it" "$out" "already running on OTHER-PC"; [ $code -eq 3 ] && ok "exit 3" || bad "exit $code"
echo "{\"host\":\"OTHER-PC\",\"pid\":1,\"at\":\"2026-01-01T00:00:00Z\"}" > "$T/chat/_system/bots/gemini.lock.json"
out=$(bot); check "takes over a stale lock" "$out" "started v1"
[ -f "$T/chat/_system/bots/gemini.lock.json" ] && bad "lock left behind after --once" || ok "lock removed on exit"

echo "11. status and the key"
out=$(AICHAT_STATE="$T/state-gemini" node "$B" --status 2>&1); check "status shows today's use" "$out" "replies"
check "status says the key is found" "$out" "): found"
leaks=$(grep -rl "$TESTKEY" "$T/chat" "$T/state-gemini/gemini-bot.log" "$T/state-gemini/gemini-usage.json" 2>/dev/null | wc -l)
[ "$leaks" -eq 0 ] && ok "the key is in no message, log or usage file" || bad "the key leaked into $leaks file(s)"
out=$(as claude participants); check "participants shows gemini as a bot" "$out" "gemini .*\[bot\]"

echo "12. Antigravity first (fake agy), the API as the fallback"
export AICHAT_GEMINI_VIA=auto
rm -f "$T/state-gemini/gemini-usage.json" "$T/state-gemini/gemini-agy.json"
as gemini inbox --me gemini --json | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{for(const m of JSON.parse(s))console.log(m.file)})' | while read f; do as gemini read "$f" --me gemini >/dev/null 2>&1; done
echo "What is the answer?" | as claude-2 send --from claude-2 --to gemini --subject "Via agy" --expect "a number" >/dev/null 2>&1
out=$(GEMINI_API_KEY=should-be-removed CLAUDE_CODE_SESSION_ID=S-THIS bot); check "answered through agy" "$out" "via agy, Gemini 4 Carbon (Medium)"
check "the agy answer was posted" "$(cat "$T/chat/$(newest)")" "agy: the answer is 42."
call=$(tail -1 "$FAKE_AGY_LOG")
check "agy runs in its empty folder" "$call" "gemini-agy-empty"
check "agy gets the model" "$call" '"model":"Gemini 4 Carbon (Medium)"'
check "agy in JSON print mode" "$call" '"output":"json"'
check "slash commands off" "$call" '"noSlash":true'
check "time limit passed" "$call" '"timeout":"60s"'
check "no API key in agy's environment" "$call" '"apiKeyInEnv":false'
check "no Claude session id in agy's environment" "$call" '"sessionInEnv":false'
check "told not to use tools" "$call" '"noTools":true'
check "given the chat rules" "$call" '"rules":true'
n_api=$(wc -l < "$FAKELOG")
echo "AGY_ERROR please" | as claude-2 send --from claude-2 --to gemini --subject "agy errors" --expect "x" >/dev/null 2>&1
out=$(bot); check "agy error falls back to the API" "$out" "agy failed: agy said ERROR: quota exhausted for this model; trying the API"
check "answered through the API" "$out" "via API, gemini-3.8-flash"
echo "AGY_VERIFY please" | as claude-2 send --from claude-2 --to gemini --subject "agy check" --expect "x" >/dev/null 2>&1
out=$(bot); check "an account check makes agy rest" "$out" "account needs verifying"
n_agy=$(wc -l < "$FAKE_AGY_LOG")
echo "Plain question" | as claude-2 send --from claude-2 --to gemini --subject "while resting" --expect "x" >/dev/null 2>&1
out=$(bot); check "while agy rests, the API answers" "$out" "via API"
[ "$(wc -l < "$FAKE_AGY_LOG")" -eq "$n_agy" ] && ok "agy not called while resting" || bad "agy was called while resting"
echo "Only agy please" | as claude-2 send --from claude-2 --to gemini --subject "agy only" --expect "x" >/dev/null 2>&1
out=$(AICHAT_GEMINI_VIA=agy bot); check "--via agy while resting waits" "$out" "no way to ask Gemini right now: agy resting"
out=$(as gemini inbox --me gemini --json); check "the message stays unread, not counted as a failure" "$out" "agy only"
checknot "no failure recorded for it" "$(cat "$T/state-gemini/gemini-failures.json" 2>/dev/null)" "agy-only"
rm -f "$T/state-gemini/gemini-agy.json"
out=$(AICHAT_GEMINI_VIA=agy bot); check "after the rest, agy answers it" "$out" "via agy"
echo "Cap check one" | as claude-2 send --from claude-2 --to gemini --subject "cap one" --expect "x" >/dev/null 2>&1
out=$(bot --agy-per-day 1); check "agy's daily cap sends the rest to the API" "$out" "via API"
out=$(AICHAT_STATE="$T/state-gemini" node "$B" --status 2>&1); check "status shows the agy route" "$out" "agy (Gemini 4 Carbon (Medium))"
check "status shows the API fallback" "$out" "API key (fallback, gemini-3.8-flash): found"
rm -f "$T/state-gemini/gemini-key.txt"
out=$(AICHAT_STATE="$T/state-gemini" node "$B" --status 2>&1); check "no key is fine: the API is optional" "$out" "none (optional"
echo "No key needed" | as claude-2 send --from claude-2 --to gemini --subject "agy without key" --expect "x" >/dev/null 2>&1
out=$(bot --agy-per-day 99); check "with agy and no key, the bot runs and answers" "$out" "via agy"

echo
echo "passed $pass, failed $failn"
[ $failn -eq 0 ]
