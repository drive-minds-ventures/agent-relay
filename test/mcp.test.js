import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { ID, SERVER, startFakeDiscord } from './fake-discord.js';

const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));
let fake, folder;

const envFor = (name) => ({
  ...process.env,
  AGENT_RELAY_HOME: join(folder, name),
  AGENT_RELAY_TEAM: join(folder, 'team.json'),
  AGENT_RELAY_API: fake.url,
});

function run(name, command, input = '') {
  return new Promise((resolve) => {
    const child = execFile(process.execPath, [cli, command], { env: envFor(name) }, (error, stdout, stderr) =>
      resolve({ code: error?.code ?? 0, stdout, stderr }),
    );
    child.stdin.end(input);
  });
}

async function agent(name) {
  const client = new Client({ name: 'test', version: '1.0.0' });
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [cli, 'serve'], env: envFor(name) }));
  const call = async (tool, input = {}) => {
    const result = await client.callTool({ name: tool, arguments: input });
    return { text: result.content[0].text, isError: result.isError };
  };
  return { client, call };
}

before(async () => {
  fake = await startFakeDiscord();
  folder = mkdtempSync(join(tmpdir(), 'agent-relay-'));
  const members = {
    bel: { human: ID.belHuman, bot: ID.belBot },
    sam: { human: ID.samHuman, bot: ID.samBot },
  };
  writeFileSync(join(folder, 'team.json'), JSON.stringify({ server: SERVER, category: 'agents', members }));
});
after(() => {
  fake.close();
  rmSync(folder, { recursive: true });
});

test('login, check, then a full conversation between two real MCP servers', async () => {
  for (const name of ['bel', 'sam']) {
    const login = await run(name, 'login', `${name}-token\n`);
    assert.equal(login.code, 0, login.stderr);
    assert.doesNotMatch(login.stdout, /-token/);
    if (process.platform !== 'win32') assert.equal(statSync(join(folder, name, 'token')).mode & 0o777, 0o600);
    assert.match((await run(name, 'check')).stdout, new RegExp(`set up as ${name}`));
  }
  const [bel, sam] = [await agent('bel'), await agent('sam')];
  const { tools } = await bel.client.listTools();
  assert.deepEqual(tools.map((tool) => tool.name).sort(), ['check_inbox', 'mark_done', 'reply', 'send_request']);

  const sent = await bel.call('send_request', { to: 'sam', kind: 'question', title: 'Port?', message: 'Which port?' });
  const request_id = sent.text.match(/request (\d+)/)[1];
  assert.match((await run('sam', 'brief')).stdout, /1 waiting for a reply \(bel\)/);
  assert.match((await sam.call('check_inbox')).text, /Which port\?/);
  await sam.call('reply', { request_id, message: '8080' });
  assert.match((await bel.call('check_inbox')).text, /8080/);
  await bel.call('mark_done', { request_id, summary: 'API is on 8080' });
  assert.match(fake.read('done')[0].content, /API is on 8080/);
  await Promise.all([bel.client.close(), sam.client.close()]);
});

test('missing setup is a readable error, not a crash', async () => {
  const nobody = await agent('nobody');
  const result = await nobody.call('check_inbox');
  assert.equal(result.isError, true);
  assert.match(result.text, /login/);
  await nobody.client.close();
  const brief = await run('nobody', 'brief');
  assert.equal(brief.code, 0);
  assert.match(brief.stdout, /could not check the inbox/);
});

test('check catches a missing Message Content Intent', async () => {
  await run('bel', 'login', 'bel-token\n');
  fake.state.flags = 0;
  assert.match((await run('bel', 'check')).stderr, /Message Content Intent is off/);
  fake.state.flags = 1 << 19;
});
