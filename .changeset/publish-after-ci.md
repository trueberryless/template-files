---
"template-files": patch
---

Fixes the publish workflow of plugins, which published to npm without waiting for the CI checks and could leave a version without its GitHub release. A running publish is no longer cancelled, and a missing release of the current version is created on the next push.
