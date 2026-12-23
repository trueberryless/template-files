---
"template-files": patch
---

Fixes the labeler workflow failing to start in public repositories, where GitHub blocks `pull_request_target` by default. It now runs on `pull_request` and skips pull requests from forks.
