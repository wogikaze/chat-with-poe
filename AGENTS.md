# Service changes

After changing application code, run the relevant tests with the service's Node runtime
(`/home/wgkz/deepseek-harness/node-runtime/node_modules/node/bin/node`), then restart
`chat-with-poe.service` with `systemctl --user restart chat-with-poe.service`.
Verify the service is active and inspect startup logs before reporting completion.
For DSH runtime changes, also verify real DSH responses; mocked tests alone are insufficient.
