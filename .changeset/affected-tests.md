---
"template-files": minor
---

Runs only the tests a pull request affects in the CI workflow of every repository whose `test` script is Vitest. Pushes to the default branch and a weekly run keep the full suite with coverage. A pull request also gets the full suite when it changes config, data or fixture files, or when no test is selected.
