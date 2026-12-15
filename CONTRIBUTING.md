# Contributing to EvidenceVault AI

Use the [local setup](README.md#quick-start) and synthetic files. Keep real evidence, identifying metadata, credentials, local database files and licensed datasets out of commits, issues and screenshots. Leave external AI disabled for tests.

## Propose a change

1. Describe the behavior you observed and what you expected. Include steps to reproduce it with a small synthetic example.
2. Create a branch for one change. Add a regression test for a bug fix.
3. Run the [relevant component tests](README.md#testing). For changes spanning upload, analysis, registration or PDF export, also run the browser test with a disposable database.
4. In the pull request, summarize the change, list the checks you ran and explain any untested cases. Include before and after screenshots for visible changes.

## Evaluate image analysis

Follow the [benchmark protocol](docs/evaluation.md). Report edited and original sample counts, missed edits, false alarms and unsupported files separately. Identify any images used during development. Keep related images together when creating independent evaluation sets.

Describe automated findings as prompts for human review. A matching hash alone cannot establish the origin of a file.
