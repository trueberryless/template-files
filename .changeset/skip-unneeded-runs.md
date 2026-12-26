---
"template-files": minor
---

Skips workflow runs that have nothing to do. CI ignores changes to files it does not use, `autofix.ci` only runs on pull requests, and pull requests from bots get no labels from the labeler and no welcome message.
