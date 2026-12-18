import assert from 'node:assert/strict';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { codexMcpServers, commandLabel, commandProvider, detectProviders, fallbackProvider, pickProvider, shortCommand, StoppedError } from '../src/ai.js';
import { UnstuckError } from '../src/util.js';
import { SCREEN_PNG } from './helpers/fake-screen.js';
import { FAKE_AI, fakeBin, pathWith, tempShop, withEnv } from './helpers/project.js';

/** @type {ReturnType<typeof tempShop>} */
let shop;
/** @type {string} */
let codexHome;
beforeEach(() => {
  shop = tempShop();
  codexHome = join(shop.work, 'codex-home');
  mkdirSync(codexHome);
});
afterEach(() => shop.clean());

/**
 * Run `fn` on a computer that has exactly these AI commands.
 * @template T
 * @param {('codex' | 'claude')[]} installed
 * @param {Record<string, string | undefined>} vars
 * @param {() => Promise<T>} fn
 */
const computer = (installed, vars, fn) =>
  withEnv({ PATH: pathWith(fakeBin(join(shop.work, `bin-${installed.join('-') || 'none'}`), installed)), CODEX_HOME: codexHome, UNSTUCK_AI: undefined, FAKE_AI_LOG: shop.log, FAKE_AI_MODE: undefined, FAKE_CODEX_OLD: undefined, FAKE_CODEX_MODE: undefined, FAKE_CLAUDE_OLD: undefined, FAKE_CLAUDE_MODE: undefined, ...vars }, fn);
const logged = () =>
  readdirSync(shop.log)
    .sort()
    .map((f) => JSON.parse(readFileSync(join(shop.log, f), 'utf8')));
const job = () => ({ prompt: 'Why is my cart empty?', cwd: shop.root, image: SCREEN_PNG });

test('unstuck finds the AIs that are installed', async () => {
  await computer(['codex'], {}, async () => {
    assert.deepEqual(
      detectProviders().map((p) => [p.id, p.available]),
      [
        ['claude', false],
        ['codex', true],
      ],
    );
    assert.equal(pickProvider(undefined).label, 'Codex');
    assert.equal(pickProvider('auto').label, 'Codex');
    assert.throws(() => pickProvider('claude'), (e) => e instanceof UnstuckError && /--ai claude: .* was not found\. Install it with: npm install -g @anthropic-ai\/claude-code/.test(e.message));
  });
  await computer([], {}, async () => {
    assert.throws(() => pickProvider(undefined), (e) => e instanceof UnstuckError && /No AI found on this computer[\s\S]*claude-code[\s\S]*@openai\/codex[\s\S]*--ai "<command>"/.test(e.message));
    assert.equal(pickProvider('node my-ai.js').label, 'my-ai.js', 'your own command needs nothing installed');
  });
  await computer(['claude', 'codex'], { UNSTUCK_AI: 'codex' }, async () => {
    assert.equal(pickProvider(undefined).label, 'Codex', 'UNSTUCK_AI picks one');
    assert.equal(pickProvider('claude').label, 'Claude Code', '--ai wins over UNSTUCK_AI');
  });
});

test('Codex runs read-only, with the screenshot, without saving the session, and with its acting parts off', async () => {
  writeFileSync(join(codexHome, 'config.toml'), 'model = "x"\n\n[mcp_servers.node_repl]\ncommand = "node"\n\n[mcp_servers.my-tool.env]\nA = "1"\n\n[features]\nplugins = true\n');
  await computer(['codex'], {}, async () => {
    /** @type {string[]} */
    const activity = [];
    const reply = await pickProvider('codex').run(job(), { model: 'gpt-test', onActivity: (a) => activity.push(a) });
    assert.equal(reply, '<need>\npublic/cart.js\nserver.js\n</need>');
    assert.deepEqual(activity, ['I will look at the screen first.'], 'a warning item and the tagged reply are not shown as activity');
    const [{ argv, prompt, image }] = logged();
    const line = argv.join(' ');
    assert.equal(prompt, 'Why is my cart empty?');
    assert.equal(image, SCREEN_PNG);
    assert.match(line, /^exec --ephemeral --skip-git-repo-check --color never --json --sandbox read-only /);
    for (const off of ['features.plugins=false', 'features.apps=false', 'features.computer_use=false', 'features.browser_use=false', 'features.multi_agent=false', 'mcp_servers.node_repl.enabled=false', 'mcp_servers.my-tool.enabled=false']) {
      assert.ok(argv.includes(off), `${off} is passed`);
    }
    assert.match(line, / -m gpt-test --image .*screen\.png --output-last-message .*last\.md -$/);
    assert.equal(readFileSync(join(codexHome, 'config.toml'), 'utf8').includes('plugins = true'), true, 'the settings file itself is not touched');
  });
});

test('the MCP servers in the Codex settings are found by name', () => {
  writeFileSync(join(codexHome, 'config.toml'), '[mcp_servers.a]\n  [mcp_servers.b-2.env]\n[mcp_servers.a.tools]\n# [mcp_servers.c]\n[other.mcp_servers.d]\n');
  assert.deepEqual(codexMcpServers({ CODEX_HOME: codexHome }), ['a', 'b-2']);
  assert.deepEqual(codexMcpServers({ CODEX_HOME: join(shop.work, 'nowhere') }), []);
});

test('an older Codex that does not know --ephemeral still answers', async () => {
  await computer(['codex'], { FAKE_CODEX_OLD: '1', FAKE_AI_MODE: 'plain' }, async () => {
    assert.match(await pickProvider('codex').run({ ...job(), image: null }, {}), /^Restart the dev server\./);
    const [{ argv }] = logged();
    assert.ok(!argv.includes('--ephemeral') && !argv.includes('--image'));
    assert.ok(argv.includes('read-only'));
  });
});

test('a Codex that is signed out says how to sign in', async () => {
  await computer(['codex'], { FAKE_CODEX_MODE: 'signedout' }, async () => {
    await assert.rejects(pickProvider('codex').run(job(), {}), (e) => e instanceof UnstuckError && /^Codex is not signed in\. Run `codex login` once\./.test(e.message));
  });
});

test('Claude Code gets its reading tools only, and may open the screenshot', async () => {
  await computer(['claude'], {}, async () => {
    /** @type {string[]} */
    const activity = [];
    const prompt = `Look.\nIt is also saved here: ${SCREEN_PNG}\nThanks.`;
    const reply = await pickProvider(undefined).run({ ...job(), prompt }, { model: 'opus', onActivity: (a) => activity.push(a) });
    assert.match(reply, /^<answer>\n\*\*What I see:\*\*/);
    assert.deepEqual(activity, ['reading your screen', 'reading public/cart.js']);
    const [{ argv, imageExists }] = logged();
    assert.ok(imageExists);
    const line = argv.join(' ');
    assert.match(line, /^-p --output-format stream-json --verbose --model opus --tools Read,Grep,Glob --allowedTools Read,Grep,Glob --strict-mcp-config --no-session-persistence --add-dir /);
    assert.doesNotMatch(line, /dangerously|bypassPermissions|acceptEdits/);
  });
});

test('an older Claude Code is given a block list instead, never more tools', async () => {
  await computer(['claude'], { FAKE_CLAUDE_OLD: '1', FAKE_AI_MODE: 'plain' }, async () => {
    assert.match(await pickProvider('claude').run({ ...job(), image: null }, {}), /^Restart the dev server\./);
    const [{ argv }] = logged();
    assert.ok(!argv.includes('--tools'));
    assert.equal(argv[argv.indexOf('--allowedTools') + 1], 'Read,Grep,Glob');
    assert.equal(argv[argv.indexOf('--disallowedTools') + 1], 'Bash,PowerShell,Edit,Write,MultiEdit,NotebookEdit,WebFetch,WebSearch,Task,Agent');
  });
});

test('a Claude Code whose sign-in ran out says how to sign in', async () => {
  await computer(['claude'], { FAKE_CLAUDE_MODE: 'expired' }, async () => {
    await assert.rejects(pickProvider('claude').run(job(), {}), (e) => e instanceof UnstuckError && /^Claude Code is not signed in\. Run `claude` once and type \/login\./.test(e.message));
  });
});

test('when the first AI cannot answer, the next one does, and is kept', async () => {
  await computer(['claude', 'codex'], { FAKE_CLAUDE_MODE: 'expired', FAKE_AI_MODE: 'plain' }, async () => {
    const provider = pickProvider(undefined);
    assert.equal(provider.label, 'Claude Code');
    /** @type {string[][]} */
    const fallbacks = [];
    const opts = { onFallback: (/** @type {string} */ failed, /** @type {string} */ error, /** @type {string} */ next) => fallbacks.push([failed, error, next]) };
    assert.match(await provider.run(job(), opts), /^Restart the dev server\./);
    assert.equal(fallbacks.length, 1);
    assert.deepEqual([fallbacks[0][0], fallbacks[0][2]], ['Claude Code', 'Codex']);
    assert.match(fallbacks[0][1], /not signed in/);
    assert.equal(provider.label, 'Codex');
    await provider.run(job(), opts);
    assert.equal(fallbacks.length, 1, 'the AI that failed is not tried again for every question');
  });
});

test('when no AI can answer, each one\'s reason is shown', async () => {
  await computer(['claude', 'codex'], { FAKE_CLAUDE_MODE: 'expired', FAKE_CODEX_MODE: 'signedout' }, async () => {
    const provider = pickProvider(undefined);
    await assert.rejects(provider.run(job(), {}), (e) => e instanceof UnstuckError && /^No AI could answer\.\n {2}Claude Code: Claude Code is not signed in.*\n {2}Codex: Codex is not signed in/.test(e.message));
    assert.equal(provider.label, 'Claude Code', 'the next question starts from the first AI again');
    assert.deepEqual(provider.backups, ['Codex']);
  });
});

test('pressing Stop does not move on to the next AI', async () => {
  let second = 0;
  const provider = fallbackProvider([
    { id: 'a', label: 'A', run: async () => Promise.reject(new StoppedError('stopped')) },
    { id: 'b', label: 'B', run: async () => (second++, 'answer') },
  ]);
  await assert.rejects(provider.run(job(), {}), StoppedError);
  assert.equal(second, 0);
});

test('it is known who else would get the question, until one AI has answered', async () => {
  const provider = fallbackProvider([
    { id: 'a', label: 'A', run: async () => Promise.reject(new UnstuckError('A is not signed in')) },
    { id: 'b', label: 'B', run: async () => 'answer' },
    { id: 'c', label: 'C', run: async () => 'never asked' },
  ]);
  assert.equal(provider.label, 'A');
  assert.deepEqual(provider.backups, ['B', 'C']);
  assert.equal(await provider.run(job(), {}), 'answer');
  assert.equal(provider.label, 'B');
  assert.deepEqual(provider.backups, [], 'B answered: nobody else is asked from now on');
  assert.equal(commandProvider('node x.js').backups, undefined);
});

test('your own command gets the prompt on stdin and the screenshot path', async () => {
  await withEnv({ FAKE_AI_LOG: shop.log, FAKE_AI_MODE: 'plain' }, async () => {
    const provider = commandProvider(`${FAKE_AI} --picture {image}`);
    assert.match(await provider.run(job(), {}), /^Restart the dev server\./);
    await provider.run({ ...job(), image: null }, {});
    const [withImage, without] = logged();
    assert.deepEqual(withImage.argv, ['--picture', SCREEN_PNG]);
    assert.equal(withImage.image, SCREEN_PNG);
    assert.equal(withImage.prompt, 'Why is my cart empty?');
    assert.deepEqual(without.argv, ['--picture', '']);
  });
  await assert.rejects(commandProvider('no-such-ai-command-xyz').run(job(), {}), (e) => e instanceof UnstuckError && /`no-such-ai-command-xyz` did not answer/.test(e.message));
});

test('a command gets a short name for the window', () => {
  assert.equal(commandLabel('ollama run llava'), 'ollama');
  assert.equal(commandLabel('node "C:\\my tools\\my-ai.js" --fast'), 'my-ai.js');
  assert.equal(commandLabel('python3 -u tools/ask.py'), 'ask.py');
  assert.equal(commandLabel('C:\\bin\\llm.exe -m x'), 'llm');
  assert.equal(commandLabel('npx'), 'npx');
});

test('what the AI runs is shown the way a person would type it', () => {
  const j = { prompt: '', cwd: 'C:\\proj\\shop' };
  assert.equal(shortCommand('"C:\\WINDOWS\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" -Command "Get-Content C:\\proj\\shop\\public\\cart.js"', j), 'Get-Content .\\public\\cart.js');
  assert.equal(shortCommand("/bin/bash -lc 'cat  server.js'", { prompt: '', cwd: '/proj' }), 'cat server.js');
  assert.equal(shortCommand('x'.repeat(200), j).length, 90);
});
