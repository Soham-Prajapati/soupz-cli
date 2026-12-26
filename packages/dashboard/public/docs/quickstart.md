# Soupz Quickstart

## 1. Start the daemon

```bash
npx soupz-cli
```

## 2. Open the dashboard

- On the laptop open the address printed in your project terminal.
- For a phone use `npx soupz-cli --lan` on trusted Wi-Fi (unencrypted) or `npx soupz-cli --cloud` from anywhere. Scan the QR within five minutes.

## 3. Verify providers

Open Setup Wizard and make sure these are ready:
- Gemini CLI
- Copilot/Codex via `gh` + `gh-copilot`
- Optional: Claude Code, Kiro

## 4. Build workflow

1. Start in Chat mode for planning.
2. Switch to Code mode for file edits and git.
3. Use deep/team orchestration for complex work.

## 5. Troubleshooting

- If pairing fails, verify daemon URL and token in local storage.
- If an agent is missing, check `/api/agents?detailed=true` readiness.
- If setup install fails, use manual install hints in Setup Wizard.
