import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const home = process.env.AGENT_RELAY_HOME ?? join(homedir(), '.agent-relay');
const tokenFile = join(home, 'token');
const claudeTokenFile = join(home, 'claude-token');
const seenFile = join(home, 'seen.json');
const teamFile =
  process.env.AGENT_RELAY_TEAM ?? fileURLToPath(new URL('../team.json', import.meta.url));

const readSecret = (file) => (existsSync(file) ? readFileSync(file, 'utf8').trim() : '');

export function loadToken() {
  const token = readSecret(tokenFile);
  if (!token) throw new Error('No bot token saved on this computer. Run "node src/cli.js login" first.');
  return token;
}

function saveSecret(file, secret) {
  mkdirSync(home, { recursive: true, mode: 0o700 });
  writeFileSync(file, secret + '\n', { mode: 0o600 });
  chmodSync(file, 0o600); // writeFileSync keeps the old mode of an existing file
  return file;
}

export const saveToken = (token) => saveSecret(tokenFile, token);

/** Optional: without it, Claude Code uses the sign-in already on this computer. */
export const loadClaudeToken = () => readSecret(claudeTokenFile);
export const saveClaudeToken = (token) => saveSecret(claudeTokenFile, token);

export function loadTeam() {
  if (!existsSync(teamFile)) {
    throw new Error(`No team file at ${teamFile}. Copy team.example.json to team.json and fill it in.`);
  }
  const team = JSON.parse(readFileSync(teamFile, 'utf8'));
  const isId = (value) => typeof value === 'string' && /^\d{15,22}$/.test(value);
  if (!isId(team.server)) throw new Error('team.json: "server" must be a Discord ID in quotes.');
  for (const [name, member] of Object.entries(team.members ?? {})) {
    if (!isId(member.human)) throw new Error(`team.json: ${name}'s "human" must be a Discord ID in quotes.`);
    if (member.bot !== undefined && !isId(member.bot)) {
      throw new Error(`team.json: ${name}'s "bot" must be a Discord ID in quotes. Leave it out if they have no bot.`);
    }
  }
  return team;
}

// Which finished requests this person's agent has already been told about.
export const seenStore = {
  load() {
    try {
      return JSON.parse(readFileSync(seenFile, 'utf8'));
    } catch {
      return {};
    }
  },
  save(seen) {
    mkdirSync(home, { recursive: true, mode: 0o700 });
    writeFileSync(seenFile, JSON.stringify(seen));
  },
};
