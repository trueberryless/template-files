---
"template-files": patch
---

Fixes sync pull requests without a `CI` check. The CI workflow now runs on every pull request, not only on those that change files it uses.
