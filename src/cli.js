#!/usr/bin/env node
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { Writable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import {
  loadClaudeToken,
  loadTeam,
  loadToken,
  saveClaudeToken,
  saveToken,
  seenStore,
} from './config.js';
import { createDiscord } from './discord.js';
import { createRelay, KINDS } from './relay.js';

const API = process.env.AGENT_RELAY_API; // only for tests
const MESSAGE_CONTENT_FLAGS = (1 << 18) | (1 << 19);

const connect = () => createRelay({ discord: createDiscord(loadToken(), API), team: loadTeam(), seenStore });

async function askSecret(what) {
  process.stdout.write(`Paste your ${what} (it stays hidden), then press Enter: `);
  const hidden = new Writable({ write: (chunk, encoding, done) => done() });
  const input = createInterface({ input: process.stdin, output: hidden, terminal: process.stdin.isTTY });
  const secret = (await input.question('')).trim();
  input.close();
  console.log();
  if (!secret) throw new Error('Nothing entered.');
  return secret;
}

async function login() {
  const token = await askSecret('bot token');
  const bot = await createDiscord(token, API).me();
  console.log(`Saved the token for ${bot.username} (bot ID ${bot.id}) in ${saveToken(token)}`);
}

async function loginClaude() {
  console.log(`Saved in ${saveClaudeToken(await askSecret('token from "claude setup-token"'))}`);
}

async function check() {
  const discord = createDiscord(loadToken(), API);
  const { flags = 0 } = await discord.application();
  if (!(flags & MESSAGE_CONTENT_FLAGS)) {
    throw new Error('Message Content Intent is off. Turn it on under Bot in the Discord Developer Portal.');
  }
  const relay = await connect();
  for (const name of [...Object.values(KINDS), 'done']) await discord.messages(await relay.channel(name));
  console.log(`All good. This computer is set up as ${relay.me}, and the bot can read all four channels.`);
}

/** Runs when a session starts, so a problem is reported but never blocks the session. */
async function brief() {
  try {
    const line = await (await connect()).brief();
    if (line) console.log(line);
  } catch (error) {
    console.log(`agent-relay could not check the inbox: ${error.message}`);
  }
}

async function serve() {
  const { serve } = await import('./server.js');
  let relay;
  serve(() => {
    relay ??= connect().catch((error) => {
      relay = undefined;
      throw error;
    });
    return relay;
  });
}

function projectFolder() {
  const folder = process.argv[3] && resolve(process.argv[3]);
  if (!folder || !existsSync(join(folder, '.git'))) {
    throw new Error('Give the folder of a git clone of your project, for example: node src/cli.js listen ~/project');
  }
  return folder;
}

async function listen() {
  const project = projectFolder();
  const token = loadToken();
  const { startListener } = await import('./listener.js');
  const listener = await startListener({
    relay: await connect(),
    token,
    project,
    claudeToken: loadClaudeToken(),
    api: API,
  });
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => listener.stop());
}

/** Prints a systemd user service that keeps the listener running. */
function service() {
  const project = projectFolder();
  const cli = fileURLToPath(import.meta.url);
  const path = [dirname(process.execPath), join(homedir(), '.local/bin'), '/usr/local/bin', '/usr/bin', '/bin'];
  // systemd reads % as the start of a placeholder.
  const quote = (text) => `"${text.replaceAll('%', '%%')}"`;
  console.log(`[Unit]
Description=agent-relay listener

[Service]
ExecStart=${[process.execPath, cli, 'listen', project].map(quote).join(' ')}
Environment=${quote(`PATH=${path.join(':')}`)}
Restart=always
RestartSec=30

[Install]
WantedBy=default.target`);
}

const commands = { login, 'login-claude': loginClaude, check, brief, serve, listen, service };
const command = commands[process.argv[2]];
if (!command) {
  console.error('Usage: node src/cli.js login | check | brief | serve | login-claude | listen <project> | service <project>');
  process.exit(1);
}
try {
  await command();
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
