---
"template-files": patch
---

Removes the installation of Playwright system packages from the CI workflow. GitHub runners already include them, and the download could hang for minutes.
