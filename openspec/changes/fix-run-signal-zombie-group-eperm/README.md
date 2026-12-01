# fix-run-signal-zombie-group-eperm

Fix the macOS-only flake where stopRunChild treats EPERM from a zombie-only process group as a failure.
