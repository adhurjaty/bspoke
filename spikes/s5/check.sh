#!/bin/sh
# Compares heartbeats sent (heartbeat.log) with events received (sync.log).
cd "$(dirname "$0")"
sent=$(grep -c "HB sent" heartbeat.log)
missing=0
grep "HB sent" heartbeat.log | while read -r t _ _ space n rkey; do
  if ! grep -q "EVENT $space .* create $rkey " sync.log; then echo "MISSING $space $n $rkey (sent $t)"; fi
done > missing.txt
missing=$(wc -l < missing.txt | tr -d ' ')
echo "heartbeats sent: $sent, missing from stream: $missing"
cat missing.txt
echo "access renewals (AUTHZ) per space:"; grep AUTHZ sync.log | awk '{print $3}' | sort | uniq -c
echo "first/last AUTHZ:"; grep AUTHZ sync.log | sed -n '1p;$p' | cut -c1-60
echo "consumer restarts/errors:"; grep -c -E "consumer: .*(restart|error|EOF)|control:" sync.log
echo "quiet space events:"; grep -c "EVENT s5-quiet" sync.log
grep "HB sent" heartbeat.log | tail -1 | cut -c1-40
