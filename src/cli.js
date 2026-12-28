#!/usr/bin/env node
import { createInterface } from 'node:readline/promises';
import { Writable } from 'node:stream';
import { loadTeam, loadToken, saveToken, seenStore } from './config.js';
import { createDiscord } from './discord.js';
import { createRelay, KINDS } from './relay.js';

const API = process.env.AGENT_RELAY_API; // only for tests
const MESSAGE_CONTENT_FLAGS = (1 << 18) | (1 << 19);

const connect = () => createRelay({ discord: createDiscord(loadToken(), API), team: loadTeam(), seenStore });

async function login() {
  process.stdout.write('Paste your bot token (it stays hidden), then press Enter: ');
  const hidden = new Writable({ write: (chunk, encoding, done) => done() });
  const input = createInterface({ input: process.stdin, output: hidden, terminal: process.stdin.isTTY });
  const token = (await input.question('')).trim();
  input.close();
  console.log();
  if (!token) throw new Error('No token entered.');
  const bot = await createDiscord(token, API).me();
  console.log(`Saved the token for ${bot.username} (bot ID ${bot.id}) in ${saveToken(token)}`);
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

const commands = { login, check, brief, serve };
const command = commands[process.argv[2]];
if (!command) {
  console.error('Usage: node src/cli.js login | check | brief | serve');
  process.exit(1);
}
try {
  await command();
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
