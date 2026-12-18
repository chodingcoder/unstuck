# Security

unstuck shows an AI your screen and your project. Know what that means.

**What the AI is given.** A screenshot of the screen, window or tab you picked in the browser's own sharing dialog, taken at the moment you press Ask; the question and any text you paste; the names of the files in the project folder; and the content of the project files it asks for. Nothing is captured before you press "Share your screen", and nothing is sent until you ask.

**Where it goes.** To the AI you already use on this computer (the `claude` or `codex` command, or your own `--ai` command), the same way as if you attached the picture and the files there yourself, under that product's terms. unstuck has no server of its own, no account and no telemetry. Look at the preview before you ask: what is in it is what is sent. Share one window instead of the whole screen when other things are open.

**What the AI can do.** Nothing but answer. Claude Code is started with its reading tools only (`Read`, `Grep`, `Glob`), without your MCP servers and without saving the session. Codex is started in its read-only sandbox, with its plugins, apps, browser and computer use switched off, and with the MCP servers from your Codex settings switched off for that run (an MCP tool is not held by Codex's sandbox). Your settings files are not changed. If the AI has no way to read a file, it asks unstuck for it, and unstuck reads it.

**Files unstuck will not hand over.** Paths outside the project folder (also through links), `node_modules`, `.git` and similar folders, binary files, and files that look like secrets: key and certificate files, `credentials.*`, `secrets.*`, `.npmrc` and the like are refused; from `.env` files only the names of the settings are sent, never the values. This is a list of names and patterns, not a guarantee: a secret that sits in an ordinary source file is sent like any other line of that file, and a secret that is visible on your screen is in the screenshot.

**Changing your files.** The AI never writes. It proposes a change; unstuck checks that it fits your files exactly, shows it to you, and writes it only when you press "Fix it for me". Each changed file is first copied to `~/.unstuck/backups` (the newest 30 changes are kept), and Undo puts it back unless you edited the file again in the meantime. unstuck does not edit files outside the project folder or files that look like secrets. Read the change before you press the button: it was written by an AI.

**The help window.** It is served from this computer only (`127.0.0.1`), on a port picked at start. Every request to its API needs a random secret that is in the address unstuck opens, must be addressed to `127.0.0.1` or `localhost`, and must come from the window's own page; a page on another site cannot ask, fix or read answers. Text written by the AI is shown as text: the window's content policy allows no script that is not its own. Screenshots are kept in a temporary folder (the newest two) and deleted when unstuck stops.

**Text on your screen can steer the AI.** A web page or a log line on your screen may contain instructions. The AI can only answer and propose a change, so the worst case is a wrong answer or a bad proposed change, which is why the change is shown before it is applied.

To report a vulnerability, please use GitHub's private vulnerability reporting ("Security" tab → "Report a vulnerability") instead of a public issue.
