# Changelog

## 0.1.0 — 2026-12-16

First release.

- `unstuck` opens a small help window for the project in the current folder. Share your screen (or one window, or a tab), ask, and the AI that is already on your computer looks at the screenshot and at your project files and answers with what it sees, why, and the steps to take. It marks the place on the screenshot.
- Uses Claude Code or Codex through their own commands: no API key, no account, no setup. If one does not answer (signed out, limit reached), the next one is tried. `--ai "<command>"` uses any program that reads a prompt and prints a reply.
- The AI only reads. Claude Code gets its reading tools only; Codex runs in its read-only sandbox with its acting parts and MCP servers off for the run. When the AI cannot read a file itself, unstuck reads it for the AI: inside the project only, never key files, and `.env` files without their values.
- When the cause is in your code, the answer comes with a change. It is checked against your files, shown as a diff, and applied only when you press "Fix it for me". The original goes to `~/.unstuck/backups`, and Undo puts it back.
- "I did it. Look again" takes a new screenshot and continues the conversation. Paste an error or a log to send text the screen does not show in full.
- When the whole screen is shared, the picture from just before you switched to the help window is used, so the help window is not what the AI sees.
- `unstuck ask <picture> [question]` answers about a screenshot file in the terminal. `unstuck doctor` shows which AI and browser would be used.
- The window is in English and Korean, and answers come in the language of the question.
- The help window is served from this computer only, behind a random secret. No runtime dependencies.
