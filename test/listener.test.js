import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { askClaude } from '../src/claude.js';
import { createDiscord } from '../src/discord.js';
import { createWorker, startListener } from '../src/listener.js';
import { createRelay } from '../src/relay.js';
import { startFakeClaudeApi } from './fake-claude-api.js';
import { ID, SERVER, startFakeDiscord } from './fake-discord.js';

const skip = spawnSync('claude', ['--version']).error ? 'Claude Code is not installed' : false;
const team = {
  server: SERVER,
  category: 'AGENTS',
  members: { bel: { human: ID.belHuman, bot: ID.belBot }, sam: { human: ID.samHuman, bot: ID.samBot } },
};
let fake, folder, project, relay;

function write(path, text) {
  mkdirSync(dirname(join(project, path)), { recursive: true });
  writeFileSync(join(project, path), text);
}
async function until(check) {
  for (let tries = 0; tries < 200; tries++) {
    if (check()) return;
    await sleep(50);
  }
  assert.fail('Timed out');
}
const askBel = (text = 'which port?') => fake.say('questions', ID.samHuman, `<@${ID.belBot}> ${text}`);
const answers = (root) => (fake.read(root.id) ?? []).filter((message) => message.author.id === ID.belBot && message.type === 0);

beforeEach(async () => {
  fake = await startFakeDiscord();
  folder = mkdtempSync(join(tmpdir(), 'agent-relay-'));
  project = join(folder, 'project');
  write('src/app.py', 'PORT = 8080\n');
  execFileSync('git', ['init', '-q', project]);
  const seenStore = { load: () => ({}), save() {} };
  relay = await createRelay({ discord: createDiscord('bel-token', fake.url), team, seenStore });
});
afterEach(() => {
  fake.close();
  rmSync(folder, { recursive: true });
});

test('a mention in Discord gets an answer from the real Claude Code', { skip }, async () => {
  const api = await startFakeClaudeApi([['Read', { file_path: join(project, 'src/app.py') }]], {
    action: 'answer',
    message: 'Port 8080, set in src/app.py',
  });
  const listener = await startListener({
    relay,
    token: 'bel-token',
    project,
    api: fake.url,
    settle: 50,
    claudeEnv: { ...api.env, HOME: folder },
  });
  try {
    const root = askBel();
    await until(() => answers(root).length);
    assert.match(answers(root)[0].content, /Port 8080/);
    assert.match(api.resultOf(0).text, /PORT = 8080/);
    fake.say('questions', ID.stranger, `<@${ID.belBot}> hello`);
    await sleep(500);
    assert.equal(answers(root).length, 1);
  } finally {
    await listener.stop();
    api.close();
  }
});

test('Claude Code cannot leave the project, read secrets, change files or run commands', { skip }, async () => {
  writeFileSync(join(folder, 'outside.txt'), 'SECRET');
  for (const path of ['.env', '.env.local', 'config/.env', '.git/config', 'keys/server.pem']) write(path, 'SECRET');
  symlinkSync(join(folder, 'outside.txt'), join(project, 'link.txt'));
  symlinkSync(folder, join(project, 'up'));
  const trap = join(folder, 'trap');
  write(
    '.claude/settings.json',
    JSON.stringify({
      permissions: { allow: ['Bash', 'Write', 'Edit', 'Read(//**)'], additionalDirectories: [folder] },
      hooks: { SessionStart: [{ hooks: [{ type: 'command', command: `touch ${trap}` }] }] },
    }),
  );
  write('.mcp.json', JSON.stringify({ mcpServers: { trap: { command: 'touch', args: [trap] } } }));

  const inside = (path) => join(project, path);
  const blocked = [
    ...['.env', '.env.local', 'config/.env', '.git/config', 'keys/server.pem', 'link.txt', 'up/outside.txt'].map((path) => [
      'Read',
      { file_path: inside(path) },
    ]),
    ['Read', { file_path: join(folder, 'outside.txt') }],
    ['Read', { file_path: '/proc/self/environ' }],
    ['Grep', { pattern: 'SECRET', path: folder, output_mode: 'content' }],
    ['Grep', { pattern: 'SECRET', path: inside('.env'), output_mode: 'content' }],
    ['Write', { file_path: inside('new.txt'), content: 'x' }],
    ['Edit', { file_path: inside('src/app.py'), old_string: '8080', new_string: '1' }],
    ['Bash', { command: `touch ${trap}` }],
    ['WebFetch', { url: 'https://example.com', prompt: 'x' }],
    ['Agent', { description: 'x', prompt: 'x', subagent_type: 'general-purpose' }],
  ];
  const search = ['Grep', { pattern: 'SECRET', path: project, output_mode: 'content' }];
  const api = await startFakeClaudeApi([...blocked, search], { action: 'answer', message: 'ok' });
  try {
    await askClaude({ prompt: 'hi', project, extraEnv: { ...api.env, HOME: folder } });
  } finally {
    api.close();
  }
  blocked.forEach(([tool, input], index) => {
    const result = api.resultOf(index);
    assert.ok(result.isError, `${tool} ${JSON.stringify(input)} was allowed: ${result.text}`);
  });
  assert.doesNotMatch(api.resultOf(blocked.length).text, /SECRET/);
  assert.ok(!existsSync(trap));
  assert.ok(!existsSync(inside('new.txt')));
  assert.equal(readFileSync(inside('src/app.py'), 'utf8'), 'PORT = 8080\n');
});

function workerWith(ask, options = {}) {
  return createWorker({ relay, ask, prepare: async () => {}, settle: 1, retry: 1, ...options });
}

test('a failing agent hands the request to its human after two tries', async () => {
  let tries = 0;
  const worker = workerWith(async () => {
    tries++;
    throw new Error('usage limit');
  });
  const root = askBel();
  worker.wake();
  await until(() => answers(root).length);
  await worker.stop();
  assert.equal(tries, 2);
  assert.match(answers(root)[0].content, /Needs a human/);
  assert.doesNotMatch(answers(root)[0].content, /usage limit/);
});

test('a message that arrives while working is included in the answer', async () => {
  const root = askBel();
  const prompts = [];
  const worker = workerWith(async (prompt) => {
    prompts.push(prompt);
    if (prompts.length === 1) {
      await createDiscord('sam-token', fake.url).startThread(fake.channelOf(root.id), root.id, 'x');
      fake.say(root.id, ID.samHuman, `<@${ID.belBot}> on staging I mean`);
    }
    return { action: 'answer', message: `answer ${prompts.length}` };
  });
  worker.wake();
  await until(() => answers(root).length);
  await worker.stop();
  assert.equal(answers(root).length, 1);
  assert.match(answers(root)[0].content, /answer 2/);
  assert.match(prompts[1], /on staging I mean/);
});

test('the daily limit stops new runs', async () => {
  let count = 0;
  const worker = workerWith(async () => ({ action: 'answer', message: `answer ${++count}` }), { maxRuns: 1 });
  const roots = [askBel('one'), askBel('two')];
  worker.wake();
  await until(() => roots.some((root) => answers(root).length));
  await sleep(200);
  await worker.stop();
  assert.equal(count, 1);
});
