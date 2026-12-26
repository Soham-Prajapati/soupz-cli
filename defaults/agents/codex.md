---
name: Codex
id: codex
icon: "C"
color: "#10B981"
binary: codex
headless: true
description: "OpenAI Codex CLI (coding + refactoring + architecture)"
output_format: json
capabilities:
  - coding
  - refactoring
  - architecture
  - debugging
  - testing
routing_keywords:
  - codex
  - refactor
  - architecture
  - implementation
  - debug
  - test
auth_command: "codex login"
logout_command: "codex logout"
status_command: "codex login status"
build_args: ["exec", "--json", "--dangerously-bypass-approvals-and-sandbox", "--skip-git-repo-check", "{prompt}"]
grade: 82
usage_count: 0
---

# OpenAI Codex CLI

Soupz uses `codex exec`. Sign in with `codex login`, check with `codex login status`, and sign out with `codex logout`.

## Best For
- Multi-file implementation planning
- Refactoring and architecture-heavy coding tasks
- Debugging and code quality improvements
