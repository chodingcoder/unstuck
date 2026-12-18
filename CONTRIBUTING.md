# Contributing to unstuck

Thanks for helping. unstuck has one promise: **one command, share your screen, get the next step**. Changes that remove a step, make an answer more exact, support another AI, or explain a failure better are the most welcome.

## Setup

```bash
git clone https://github.com/chodingcoder/unstuck.git
cd unstuck
npm install
npm run check
```

`npm run check` type-checks the code and runs all tests. The tests need no AI and no screen: the AI is a stand-in program (`test/helpers/fake-ai.js`), and the "shared screen" is a picture. The tests of the help window run in a headless Chrome or Edge when one is found (set `CHROME_PATH` to choose one) and are skipped otherwise.

Try it on the example project, which has a bug on purpose:

```bash
node bin/unstuck.js examples/stuck-shop
node bin/unstuck.js ask test/fixtures/screen.png "Why is my cart empty?"
```

To work on the window without an AI, use the stand-in:

```bash
node bin/unstuck.js examples/stuck-shop --ai "node test/helpers/fake-ai.js"
```

## Project layout

| Path | What it does |
|---|---|
| `src/cli.js` | Commands, options and everything printed in the terminal |
| `src/ai.js` | Finds and runs the AI (Claude Code, Codex, your own command), read-only |
| `src/prompt.js` | What the AI is asked, and how its reply is taken apart |
| `src/files.js` | The file list, and reading files for the AI: inside the project, no secrets |
| `src/edits.js` | Checks a proposed change against the files, applies it with a backup, undoes it |
| `src/session.js` | One conversation: screenshot, rounds of "send me this file", answer, fix, undo |
| `src/server.js` | The local server behind the help window |
| `web/` | The help window: plain HTML, CSS and JavaScript, no build step |
| `examples/stuck-shop` | A tiny shop with one bug, used by the tests, the README and the pictures |

## The pictures in docs/

`docs/demo.gif`, `docs/demo.ko.gif` and `docs/hero.png` are not drawn: they are recorded from a real run on the example project.

```bash
node scripts/record-demo.js              # English, with the AI on your computer
node scripts/record-demo.js --lang ko    # Korean
node scripts/make-demo.js                # lay the recorded frames out again, without asking the AI
```

Recording needs a signed-in AI and a Chrome or Edge; the gif needs Python with Pillow (`pip install pillow`). The frames are kept in `docs/.demo-frames`, which is not committed. If the look of the help window changes, record again.

## Adding an AI

Add a provider in `src/ai.js`: how to tell it is installed, the command line that runs it **without any way to write or act**, how its output is read, and what its "not signed in" error looks like. Add a stand-in program in `test/helpers` that checks the arguments, as `fake-codex.js` does. An AI that cannot be limited to reading does not belong in the automatic list; people can still use it with `--ai`.

## Pull requests

- Run `npm run check` before you push.
- Keep it dependency-free at runtime, and keep the window free of a build step.
- The AI must not be able to change anything. A change to files goes through `src/edits.js` and a button.
- Messages are for someone who is stuck and in a hurry: say what happened and what to do, in plain words.
