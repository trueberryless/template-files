---
"template-files": patch
---

Fixes sync pull requests merging before CI started. A sync pull request now only merges once its check named `CI` passed.
