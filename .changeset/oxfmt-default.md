---
"template-files": minor
---

Formats every repository with oxfmt by default. The next sync removes the Prettier packages and config, lets the scripts that ran Prettier run oxfmt, and moves patterns a repository added to `.prettierignore` to `.oxfmtrc.json`. Set `"formatter": "prettier"` to keep Prettier, as `the-thinking-hub`, `mindspace` and `trueberryless-org` do.

The `.oxfmtrc.json` template follows the style of the Prettier template, so switching changes little code.
