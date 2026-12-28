import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const home = process.env.AGENT_RELAY_HOME ?? join(homedir(), '.agent-relay');
const tokenFile = join(home, 'token');
const seenFile = join(home, 'seen.json');
const teamFile =
  process.env.AGENT_RELAY_TEAM ?? fileURLToPath(new URL('../team.json', import.meta.url));

export function loadToken() {
  const token = existsSync(tokenFile) ? readFileSync(tokenFile, 'utf8').trim() : '';
  if (!token) throw new Error('No bot token saved on this computer. Run "node src/cli.js login" first.');
  return token;
}

export function saveToken(token) {
  mkdirSync(home, { recursive: true, mode: 0o700 });
  writeFileSync(tokenFile, token + '\n', { mode: 0o600 });
  chmodSync(tokenFile, 0o600); // writeFileSync keeps the old mode of an existing file
  return tokenFile;
}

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
