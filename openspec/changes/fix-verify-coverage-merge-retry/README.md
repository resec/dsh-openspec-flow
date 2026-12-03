# fix-verify-coverage-merge-retry

Retry the instrumented verify run once when Node's test runner fails only at its coverage merge (empty V8 coverage file), and keep that attempt's V8 coverage files under `.coverage/` as evidence.
