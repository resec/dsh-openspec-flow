# fix-macos-host-test-failures

Make the three host-dependent test cases pass on macOS by reading the PR review run-lock owner start time portably and choosing a non-host platform in the toolchain staleness test.
