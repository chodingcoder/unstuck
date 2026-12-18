# unstuck

**English** · [한국어](README.ko.md)

Stuck while coding? Share your screen. The AI that is already on your computer (Claude Code or Codex) looks at your screen and at your project, tells you what to do next, and fixes your code when you press the button. No API key, no account, nothing to set up.

[![CI](https://github.com/chodingcoder/unstuck/actions/workflows/ci.yml/badge.svg)](https://github.com/chodingcoder/unstuck/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE)

![unstuck in ten steps: a shop page with an error is shared, the help window says what it sees, why and what to do, marks the error on the screenshot, changes the file with one button, and checks the result](docs/demo.gif)

## Quick start

In your project folder, with Node.js 22 or later:

```bash
npx unstuck
```

> Not on npm yet: `npx github:chodingcoder/unstuck` runs the same command straight from this repository.

A small help window opens.

1. Press **Share your screen** and pick the screen, the window or the browser tab where you are stuck.
2. Type what you are stuck on, in your own words, or press **What's wrong here?**
3. Read the answer. It has three parts: what the AI sees on your screen, why it happens, and the steps to take. The place it is talking about is marked on your screenshot.

When the cause is in your code, the answer comes with the change, shown line by line. Press **Fix it for me** and unstuck changes the file, after keeping a copy of the original. **Undo** puts it back.

Did the steps? Press **I did it. Look again**: unstuck takes a new screenshot and checks the result, or tells you the next step.

unstuck borrows an AI you already use, so one of these has to be installed and signed in:

| AI | Its command | It runs on |
|---|---|---|
| [Claude Code](https://www.anthropic.com/claude-code) | `claude` | your Claude plan |
| [Codex](https://developers.openai.com/codex/cli) | `codex` | your ChatGPT plan |

`npx unstuck doctor` shows which ones it found. When both are there, Claude Code is asked first, and Codex if it does not answer (signed out, limit reached).

## Try it on the example

The repository has a tiny shop with one bug in it:

```bash
git clone https://github.com/chodingcoder/unstuck.git
cd unstuck
node examples/stuck-shop/server.js
```

Open http://localhost:3000. The cart is empty and there is a red error at the bottom. In a second terminal, in the same folder:

```bash
npx unstuck examples/stuck-shop
```

Share the browser tab with the shop and ask *"Why is my cart empty?"* The animation at the top is this question, recorded in a real run with Codex: it read the error on the screenshot, asked for `public/cart.js`, `server.js` and `public/index.html`, answered in 25 seconds, and its one-line change made the three products appear.

## What you can ask

Anything that is on your screen while you work on the project in that folder:

- an error in the browser, in the terminal, or in a red box in your editor
- a page that looks wrong, or shows nothing
- a settings page, a dashboard or an installer where you do not know what to click next
- a build, a deploy or a test run that stopped

The AI answers from two things: the screenshot, and the files of your project that the screen points to. If the screen does not show enough, it says what it needs to see ("share the terminal window"). Long text the screen cuts off, such as a stack trace, can be pasted with **+ Paste an error or a log**.

The window is in English and Korean. The answer comes in the language of your question.

## What the AI can and cannot do

- **It only reads.** Claude Code is started with its three reading tools and nothing else. Codex is started in its read-only sandbox, with its plugins, apps, browser and computer use off, and with the MCP servers from your Codex settings off for that run. Your settings files are not touched.
- **It does not click or type for you.** unstuck tells you where to click; you click. It never controls the mouse or the keyboard.
- **It changes a file only through the button.** The AI proposes a change. unstuck checks that it fits your file exactly, shows it, and writes it when you press **Fix it for me**. The original is copied to `~/.unstuck/backups` first.
- **It sees one screenshot per question**, taken when you press Ask. It is not a video call: nothing is watched or recorded in between.

## What leaves your computer

- The screenshot, your question, the names of the project's files, and the content of the files the AI asks for go to the AI you use, through its own command, the same as if you attached them there yourself. unstuck has no server, no account and no telemetry.
- Look at the preview before you ask: what is in it is what is sent. Share one window instead of the whole screen when other things are open.
- Files outside the project folder, key and certificate files, `credentials.*` and the like are not handed over. From `.env` files the AI gets the names of the settings, never the values.
- The help window is served from your computer only (`127.0.0.1`), behind a random secret in its address. Another website cannot ask, read answers or press Fix.
- Screenshots are kept in a temporary folder while unstuck runs and are deleted when it stops.

More in [SECURITY.md](SECURITY.md).

## Commands

| Command | What it does |
|---|---|
| `unstuck [folder]` | Open the help window for the project in that folder (default: the current folder) |
| `unstuck ask <picture> [question]` | Ask about a screenshot file (`.png` or `.jpg`) and print the answer in the terminal. Nothing is changed |
| `unstuck doctor` | Show which AI and which browser unstuck would use, and where backups go |

```bash
npx unstuck ask error.png "why does the build stop here?"
```

## Options

| Option | What it does |
|---|---|
| `--ai <name>` | `claude`, `codex`, or your own command (see below). Default: the first one that answers. Also `UNSTUCK_AI` |
| `--model <name>` | The model that AI should use. Default: the AI's own default |
| `--tab` | Open the help window as a normal browser tab instead of a small window |
| `--no-open` | Do not open a browser; print the address only |
| `--port <number>` | The port for the help window. Default: a free one |
| `-v`, `--version` | Print the version |
| `-h`, `--help` | Print the help |

The small window is a Chrome or Edge app window when one of them is installed; otherwise the help window opens as a tab in your default browser. Closing the window, or Ctrl+C in the terminal, stops unstuck. To choose the browser, set `UNSTUCK_BROWSER` to its path; `UNSTUCK_BROWSER_ARGS` adds arguments, for example `--profile-directory=Work`.

### Your own AI

`--ai` takes any command that reads the prompt on standard input and prints the reply. `{image}` in the command becomes the path of the screenshot (also in the `UNSTUCK_IMAGE` environment variable):

```bash
npx unstuck --ai "my-ai {image}"
```

unstuck cannot limit what such a command does. The files it reads for the AI and the button for changes work the same way.

## Troubleshooting

| What you see | What to do |
|---|---|
| `No AI found on this computer` | Install Claude Code or Codex and sign in once, or pass `--ai` |
| `Claude Code is not signed in` | Run `claude`, type `/login`, then ask again. If Codex is installed, unstuck has already moved on to it |
| `Codex is not signed in` | Run `codex login` |
| The preview is black | A minimized window has no picture. Bring it back, or share the whole screen |
| The help window itself is in the screenshot | Share the window or the tab you are stuck in. When you share the whole screen, unstuck sends the picture from just before you switched to the help window |
| `… changed since the AI looked at it. Nothing was changed.` | You edited the file after the answer, so the change is not applied. Ask again |

## How it works

1. `unstuck` starts a small server on `127.0.0.1` and opens the help window. Screen sharing is the browser's own (`getDisplayMedia`), so it works on Windows, macOS and Linux without installing anything.
2. When you press Ask, the window takes one frame, and unstuck starts your AI's command with the screenshot, your question, the earlier questions of this conversation and the list of project files.
3. The AI reads the files it needs. Codex cannot run commands in its read-only sandbox, so it asks unstuck for files by name, and unstuck reads them: inside the project only, without secrets.
4. The reply comes back as three parts: the answer, up to three places on the screenshot, and, when it applies, the change. A change that does not match the file exactly once is not offered.
5. **Fix it for me** copies the original to `~/.unstuck/backups/<time>-<project>` (the newest 30 are kept) and writes the file. **Undo** copies it back, unless you edited the file again in the meantime.

## What has been tested

- The automated tests need no AI and no screen: the AI is a stand-in program, the shared screen is a picture, and the help window is driven in a headless Chrome. They run on Linux and Windows on every push.
- Real runs: **Codex on Windows 11**, on the example project, through the real help window: ask, answer, fix, "look again", undo, in English and in Korean. In these runs the shared screen was a picture of the example page, so that no real desktop went to an AI. `unstuck ask` with a picture file was run with Codex too.
- Sharing a real screen was checked once, in a visible Chrome on Windows 11: the whole screen (1920×1080) arrived as a picture and was handed to a stand-in for the AI. That picture was measured and deleted; it went nowhere.
- The `unstuck` command opening the small window (460×820), and stopping four seconds after the window was closed, was checked once with Chrome.
- **Claude Code has not answered a real question yet.** On the author's computer its sign-in had expired. What was seen for real is unstuck noticing that and moving on to Codex within two seconds. The command line unstuck uses for Claude Code is checked by a stand-in program in the tests.
- macOS and a Linux desktop have not been tried by hand. Gemini CLI is not supported yet; use `--ai` for other AIs.

If something does not work on your computer, please [open an issue](https://github.com/chodingcoder/unstuck/issues) with the output of `npx unstuck doctor`.

## Development

```bash
git clone https://github.com/chodingcoder/unstuck.git
cd unstuck
npm install
npm run check
```

`npm run check` type-checks the code and runs all tests. There are no runtime dependencies and no build step. The pictures in `docs/` are recorded from a real run by `node scripts/record-demo.js` (it needs a signed-in AI, and Python with Pillow for the gif). See [CONTRIBUTING.md](CONTRIBUTING.md).

## License

[MIT](LICENSE)
