import { randomBytes } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';

const MAX_ATTEMPTS = 4;

export class DiscordError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function explain(status, body) {
  if (status === 401) return 'Discord rejected the bot token. Run "node src/cli.js login" with a fresh one.';
  if (status === 403) {
    return `Discord refused (${body.message ?? 'forbidden'}). Check that the bot can see the channel and has its permissions.`;
  }
  return `Discord answered ${status}: ${body.message ?? 'no details'}`;
}

/** A minimal Discord REST client: only the calls the relay needs. */
export function createDiscord(token, base = 'https://discord.com/api/v10') {
  async function request(method, path, body) {
    for (let attempt = 1; ; attempt++) {
      let response;
      try {
        response = await fetch(base + path, {
          method,
          headers: {
            Authorization: `Bot ${token}`,
            'User-Agent': 'DiscordBot (agent-relay, 0.1.0)',
            ...(body && { 'Content-Type': 'application/json' }),
          },
          body: body && JSON.stringify(body),
          signal: AbortSignal.timeout(15_000),
        });
      } catch (error) {
        if (attempt < MAX_ATTEMPTS) {
          await sleep(500 * attempt);
          continue;
        }
        throw new Error(`Could not reach Discord: ${error.cause?.message ?? error.message}`);
      }
      const data = await response.json().catch(() => ({}));
      if (response.ok) return data;
      if (attempt < MAX_ATTEMPTS && (response.status === 429 || response.status >= 500)) {
        await sleep(response.status === 429 ? (data.retry_after ?? 1) * 1000 : 500 * attempt);
        continue;
      }
      throw new DiscordError(response.status, data.code, explain(response.status, data));
    }
  }

  return {
    me: () => request('GET', '/users/@me'),
    application: () => request('GET', '/applications/@me'),
    channels: (server) => request('GET', `/guilds/${server}/channels`),
    /** Newest first, at most 100. */
    messages: (channel) => request('GET', `/channels/${channel}/messages?limit=100`),
    message: (channel, id) => request('GET', `/channels/${channel}/messages/${id}`),
    post: (channel, content, mentionIds = []) =>
      request('POST', `/channels/${channel}/messages`, {
        content,
        allowed_mentions: { users: mentionIds },
        // Lets Discord drop the duplicate if a retry follows a lost answer.
        nonce: randomBytes(12).toString('hex'),
        enforce_nonce: true,
      }),
    startThread: (channel, message, name) =>
      request('POST', `/channels/${channel}/messages/${message}/threads`, {
        name,
        auto_archive_duration: 10080,
      }),
  };
}
