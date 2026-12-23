# NightWatch `runs/`

Local runtime artifacts (isolated Git checkouts, Maven logs, and machine-specific paths) are generated here at runtime and excluded from Git via `.gitignore`.

For **published, sanitized run evidence** (safe to inspect directly in this repository), see [`../evidence/`](../evidence/):

- **Completed 6-hour shift (`overnight-01`, 21,696s):** [`../evidence/six-hour-shift-overnight-01/`](../evidence/six-hour-shift-overnight-01/)
- **Crash / restart proof (`858ec223`):** [`../evidence/crash-proof-858ec223/`](../evidence/crash-proof-858ec223/)
- **Verified VNC repairs:** [`2f97a3fa`](../evidence/verified-vnc-2f97a3fa/), [`6673ebb9`](../evidence/verified-vnc-6673ebb9/), [`0772a693`](../evidence/verified-vnc-0772a693/)
- **Blocked guard proof (`89732909`):** [`../evidence/blocked-run-89732909/`](../evidence/blocked-run-89732909/)
- **Partial 7-hour shift log (`seven-hour-01`):** [`../evidence/seven-hour-01-partial/`](../evidence/seven-hour-01-partial/)
- **Recovery controls rehearsal (`v2-rehearsal-01`):** [`../evidence/v2-rehearsal-01/`](../evidence/v2-rehearsal-01/)
