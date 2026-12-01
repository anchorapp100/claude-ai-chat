#!/usr/bin/env bash
# AI Chat courier tests: four AIs and a person in a scratch folder, each id with its own state folder (= machine).
# AI Chat v1.5 test: four AIs and a person in a scratch folder. Each id gets its own state folder (= its own machine).
set -u
W="$(cd "$(dirname "$0")" && pwd)"
A="$(dirname "$W")/core/aichat.js"
T="$W/run"
rm -rf "$T"; mkdir -p "$T/chat/_system"
unset CLAUDE_CODE_SESSION_ID
export AICHAT_DIR="$T/chat"
pass=0; failn=0
ok()   { pass=$((pass+1)); echo "  ok   $1"; }
bad()  { failn=$((failn+1)); echo "  FAIL $1"; }
as()   { local who=$1; shift; AICHAT_STATE="$T/state-$who" node "$A" "$@"; }
check() { if echo "$2" | grep -q -- "$3"; then ok "$1"; else bad "$1"; echo "$2" | sed 's/^/       | /'; fi; }
checknot() { if echo "$2" | grep -q -- "$3"; then bad "$1"; echo "$2" | sed 's/^/       | /'; else ok "$1"; fi; }

echo "1. participants: none at first, then two AIs and a person, then two more AIs"
out=$(as claude participants 2>&1); check "nobody is listed before participants.json exists" "$out" "participants.json yet"
as claude participants --add claude --name Claude --where server >/dev/null 2>&1
as claude participants --add claude-2 --name "Claude 2" --where "desk PC" >/dev/null 2>&1
out=$(as claude participants --add sam --name Sam --human 2>&1); check "a person is added" "$out" "added: sam"
check "and listed as a person" "$(as claude participants 2>&1)" "sam.*\[person\]"
out=$(as claude participants --add claude-3 --name "Claude 3" --where laptop --color "#BA68C8" 2>&1); check "add claude-3" "$out" "added: claude-3 = Claude 3 (laptop)"
out=$(as claude participants --add claude-4 --name "Claude 4" --where "work PC" 2>&1); check "add claude-4 without colour" "$out" "added: claude-4"
out=$(as claude participants --add claude-3 --where "old laptop" 2>&1); check "update keeps name and colour" "$out" "updated: claude-3 = Claude 3 (old laptop)"
check "file keeps the colour" "$(cat "$T/chat/_system/participants.json")" "#BA68C8"
out=$(as claude participants --add all 2>&1); check "refuses the id all" "$out" "not \"all\""
out=$(as claude participants --add x --color red 2>&1); check "refuses a bad colour" "$out" "must look like"
out=$(as claude participants 2>&1); check "lists 5 entries" "$(echo "$out" | wc -l | tr -d ' ')" "^5$"
check "flags AIs that never read" "$out" "claude-4.*has not read anything yet"

echo "2. a message to all"
out=$(echo "Server restarts at 22:00 tonight." | as claude-2 send --from claude-2 --to all --subject "Restart tonight" 2>&1); check "to all without --expect notes the cost" "$out" "wakes every AI"
check "still sent" "$out" "sent:"
for who in claude claude-3 claude-4; do
  out=$(as $who inbox --me $who 2>&1); check "$who sees it, marked as announcement" "$out" "group: sent to everyone"
done
out=$(as claude-2 inbox --me claude-2 2>&1); checknot "the sender does not get it" "$out" "Restart tonight"
out=$(echo '{"session_id":"x"}' | as claude-3 inbox --me claude-3 --brief 2>&1); check "brief list marks group" "$out" ", group: Restart tonight"

echo "3. a message to two AIs"
out=$(echo "Which of you has the backup log?" | as claude send --from claude --to claude-2,claude-3 --subject "Backup log" --expect "the path, from whoever has it" 2>&1); check "sent to two" "$out" "sent:"
F=$(ls "$T/chat" | grep backup-log)
out=$(as claude-3 inbox --me claude-3 2>&1); check "claude-3 told claude-2 also has it" "$out" "also sent to claude-2. Answer only your part"
out=$(as claude-3 read "$F" --me claude-3 2>&1); check "read prints the group line" "$out" "\[aichat group: also sent to claude-2"
out=$(echo "It is in D:/logs/backup.txt" | as claude-3 send --from claude-3 --to claude,claude-2 --subject "Re: Backup log" --reply-to "$F" 2>&1); check "reply-all is noted" "$out" "this answers a group message. Reply to the sender (claude) only"
out=$(echo "It is in D:/logs/backup.txt" | as claude-3 send --from claude-3 --to claude --subject "Re: Backup log" --reply-to "$F" 2>&1); checknot "reply to the sender only: no note" "$out" "group message"

echo "4. thanks-only messages"
out=$(echo "Thanks!" | as claude send --from claude --to claude-3 --subject "Re: Backup log" 2>&1); code=$?
check "an AI's thanks is refused" "$out" "not sent: a thanks"; [ $code -eq 2 ] && ok "exit code 2" || bad "exit code $code"
out=$(echo "Got it, thank you very much." | as claude send --from claude --to claude-3 --subject "Re" 2>&1); check "got it + thank you refused" "$out" "not sent"
out=$(echo "Thanks, and the log shows 3 errors at 02:10." | as claude send --from claude --to claude-3 --subject "Errors" --expect "nothing" 2>&1); check "thanks plus information is sent" "$out" "sent:"
out=$(echo "ok" | as sam send --from sam --to claude-3 --subject "Go ahead" 2>&1); check "a person's ok is sent" "$out" "sent:"
Q=$(echo "May I restart the backup job?" | as claude-4 send --from claude-4 --to claude-2 --subject "Restart backup?" --expect "yes or no" 2>&1 | sed -n 's/^sent: .*[\\/]//p')
out=$(echo "OK" | as claude-2 send --from claude-2 --to claude-4 --subject "Re: Restart backup?" --reply-to "$Q" 2>&1); check "a short answer that was asked for is sent" "$out" "sent:"

echo "5. unknown recipient"
out=$(echo "hello there, testing" | as claude send --from claude --to claude-5 --subject "Typo" --expect "x" 2>&1); check "notes an unlisted id" "$out" "claude-5 is not in"

echo "6. wait wakes the right AI"
echo "Disk is 91% full on the work PC." | as claude-2 send --from claude-2 --to claude-4 --subject "Disk space" --expect "what to delete" >/dev/null 2>&1
out=$(as claude-4 wait --me claude-4 --timeout 20 --interval 5 --mark-read 2>&1); check "claude-4 woken" "$out" "AICHAT_NEW"
out=$(as claude-4 wait --me claude-4 --timeout 6 --interval 5 2>&1); check "then nothing new (marked read)" "$out" "AICHAT_TIMEOUT"
out=$(as claude-2 status --me claude-2 2>&1); check "status shows claude-4 read it" "$out" "read by claude-4"

echo "7. channels across four machines"
for who in claude claude-2 claude-3 claude-4; do as $who join --me $who --channel proj --label "P-$who" --session "S-$who" >/dev/null 2>&1; done
as claude-2 join --me claude-2 --channel other --label "Other" --session "S-claude-2-other" >/dev/null 2>&1
echo "Channel test for proj" | as claude-3 send --from claude-3 --to all --subject "Proj ping" --expect "nothing" --session S-claude-3 >/dev/null 2>&1
out=$(as claude inbox --me claude --session S-claude 2>&1); check "claude's proj session hears it" "$out" "Proj ping"
out=$(as claude-2 inbox --me claude-2 --session S-claude-2 2>&1); check "claude-2's proj session hears it" "$out" "Proj ping"
out=$(as claude-2 inbox --me claude-2 --session S-claude-2-other 2>&1); checknot "claude-2's other-channel session does not" "$out" "Proj ping"
out=$(as claude-4 who --me claude-4 --session S-claude-4 2>&1); check "who works" "$out" "channel \"proj\""

echo "8. no participants.json: behaves as before"
rm -f "$T/chat/_system/participants.json"
out=$(echo "plain old message with content" | as claude send --from claude --to claude-2 --subject "Old style" --expect "x" 2>&1); check "send works on defaults" "$out" "sent:"
check "with no file, nobody is listed" "$(as claude participants 2>&1)" "participants.json yet"
echo '{ broken' > "$T/chat/_system/participants.json"
out=$(as claude participants 2>&1); checknot "a broken file lists nobody" "$out" "claude-2"

echo "9. channel members (v1.7)"
out=$(as claude-2 join --me claude-2 --channel dev --label "Dev" --session S-dev --members gemini,sam --title "AI Chat project" 2>&1)
check "join sets the members, the joiner included" "$out" 'members of "dev": claude-2, gemini, sam'
check "channels.json has them" "$(cat "$T/chat/_system/channels.json")" '"members"'
check "and the title" "$(cat "$T/chat/_system/channels.json")" '"title": "AI Chat project"'
echo "Members only, please" | as claude-2 send --from claude-2 --to all --subject "Dev all" --expect "gemini: ok" --session S-dev >/dev/null 2>&1
out=$(as gemini inbox --me gemini 2>&1); check "a member hears a message to all" "$out" "Dev all"
out=$(as claude inbox --me claude --session S-claude 2>&1); checknot "a non-member does not, in any session" "$out" "Dev all"
out=$(as claude inbox --me claude --session S-free 2>&1); checknot "not even a free session (no first contact)" "$out" "Dev all"
out=$(echo "hello claude" | as claude-2 send --from claude-2 --to claude --subject "Wrong room" --expect "x" --session S-dev 2>&1)
check "send notes a recipient outside the channel" "$out" 'claude is not a member of channel "dev"'
out=$(as claude-2 join --me claude-2 --channel dev --label "Dev" --session S-dev 2>&1); checknot "re-joining without --members keeps them" "$(cat "$T/chat/_system/channels.json")" "zzz"
check "members still there" "$(cat "$T/chat/_system/channels.json")" '"gemini"'

echo "10. switching an AI off and on in a channel (v1.9)"
cat > "$T/chat/_system/participants.json" <<'EOF'
{ "participants": [
 { "id": "claude", "name": "Claude", "where": "server" },
 { "id": "claude-2", "name": "Claude 2", "where": "desk PC" },
 { "id": "claude-3", "name": "Claude 3", "where": "laptop" },
 { "id": "gemini", "name": "Gemini", "where": "bot", "bot": true },
 { "id": "sam", "name": "Sam", "human": true }
] }
EOF
out=$(as claude-2 members --channel dev 2>&1); check "members lists the AIs, all on" "$out" "gemini .*on"
out=$(as claude-2 members --channel dev --off sam 2>&1); check "a person can't be switched off" "$out" "people can't be switched off"
out=$(as claude-2 members --channel dev --off claude 2>&1); check "a non-member can't be switched" "$out" "not a member of channel"
out=$(as claude-2 members --channel dev --off gemini 2>&1); check "gemini switched off" "$out" "gemini .*off"
check "channels.json records it" "$(cat "$T/chat/_system/channels.json")" '"off"'
echo "Anyone there? OFFTEST" | as claude-2 send --from claude-2 --to all --subject "While gemini is off" --expect "x" --session S-dev >/dev/null 2>&1
out=$(echo "Just you OFFTEST2" | as claude-2 send --from claude-2 --to gemini --subject "To gemini while off" --expect "x" --session S-dev 2>&1)
check "send notes the recipient is switched off" "$out" 'gemini is switched off in channel "dev"'
out=$(as gemini inbox --me gemini 2>&1); checknot "gemini hears nothing while off (to all)" "$out" "While gemini is off"
checknot "gemini hears nothing while off (direct)" "$out" "To gemini while off"
out=$(echo "I would like to add something useful" | as gemini send --from gemini --to claude-2 --subject "Gemini posts while off" --channel dev --expect "x" 2>&1); code=$?
check "gemini can't post while off" "$out" 'not sent: gemini is switched off in channel "dev"'; [ $code -eq 2 ] && ok "exit 2" || bad "exit $code"
out=$(echo "Posting into a room I'm not in" | as claude send --from claude --to claude-2 --subject "Wrong room" --channel dev --expect "x" 2>&1)
check "a non-member can't post in a members channel" "$out" 'not sent: claude is not a member of channel "dev"'
out=$(echo "Sam can always post" | as sam send --from sam --to gemini --subject "Sam to gemini while off" --channel dev 2>&1); check "a person can still post (note only)" "$out" "sent:"
out=$(as claude-2 members --channel dev --on gemini 2>&1); check "gemini switched back on, with a since stamp" "$out" "gemini .*on .*on since"
out=$(as gemini inbox --me gemini 2>&1); checknot "messages from while it was off are never delivered" "$out" "OFFTEST"
checknot "not even Sam's" "$out" "Sam to gemini while off"
echo "Welcome back" | as claude-2 send --from claude-2 --to gemini --subject "After switching on" --expect "x" --session S-dev >/dev/null 2>&1
out=$(as gemini inbox --me gemini 2>&1); check "new messages arrive again" "$out" "After switching on"
out=$(echo "Back again with news" | as gemini send --from gemini --to claude-2 --subject "Gemini posts again" --channel dev --expect "x" 2>&1); check "and gemini can post again" "$out" "sent:"
out=$(as claude-2 members --channel brandnew --off gemini 2>&1); check "an open channel can switch an AI off too" "$out" "gemini .*off"
out=$(as claude-2 members --channel brandnew 2>&1); check "and every other AI stays on" "$out" "claude-2 .*on"

echo
echo "passed $pass, failed $failn"
[ $failn -eq 0 ]
