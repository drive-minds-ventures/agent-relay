import { randomBytes } from 'node:crypto';
import { DiscordError } from './discord.js';

export const KINDS = { bug: 'bugs', feature: 'features', question: 'questions' };
const DONE_CHANNEL = 'done';

/** Agent messages allowed in a row before a human has to write in the thread. */
export const MAX_AGENT_TURNS = 6;
const LOOK_BACK_DAYS = 30;
/** The listener leaves older requests alone, so a first start doesn't answer a month of backlog. */
const AUTO_ANSWER_HOURS = 24;
const MESSAGE_LIMIT = 2000;
const THREAD_TEXT_LIMIT = 12_000;

const CONTINUED = '-# (continued)\n';
const DONE = '✅ **Done**';
const HANDOFF = '🙋 **Needs a human**';
const THREAD_EXISTS = 160004;
const DISCORD_EPOCH = 1420070400000n;

const sentAt = (id) => Number((BigInt(id) >> 22n) + DISCORD_EPOCH);
const byAge = (a, b) => (BigInt(a.id) < BigInt(b.id) ? -1 : 1);
const isWritten = (message) => message.type === 0 || message.type === 19; // normal or inline reply
const oneLine = (text) => text.replace(/\s+/g, ' ').trim();

/** Split text into pieces Discord accepts, preferring line breaks. */
export function split(text, firstLimit) {
  const pieces = [];
  let limit = firstLimit;
  let rest = text;
  while (rest.length > limit) {
    const newline = rest.lastIndexOf('\n', limit);
    const cut = newline > limit / 2 ? newline : limit;
    pieces.push(rest.slice(0, cut));
    rest = rest.slice(newline === cut ? cut + 1 : cut);
    limit = MESSAGE_LIMIT - CONTINUED.length;
  }
  return [...pieces, rest];
}

export async function createRelay({ discord, team, seenStore }) {
  const self = await discord.me();
  const members = Object.entries(team.members).map(([name, ids]) => ({ name, ...ids }));
  const me = members.find((member) => member.bot === self.id);
  if (!me) throw new Error(`This bot (${self.username}, ID ${self.id}) is not in team.json.`);

  const memberOf = (id) => members.find((member) => member.human === id || member.bot === id);
  const isBot = (id) => members.some((member) => member.bot === id);
  const idsOf = (member) => [member.bot, member.human].filter((id) => id && id !== self.id);
  const tag = (member) => idsOf(member).map((id) => `<@${id}>`).join(' ');
  const mentions = (message, id) => message.mentions.some((user) => user.id === id);
  const link = (id) => `https://discord.com/channels/${team.server}/${id}`;

  let channelIds;
  async function channel(name) {
    if (!channelIds) {
      const all = await discord.channels(team.server);
      const same = (a, b) => a.toLowerCase() === b.toLowerCase();
      const category = all.find((c) => c.type === 4 && same(c.name, team.category));
      if (!category) throw new Error(`The bot can't see a "${team.category}" category on the server.`);
      channelIds = new Map(all.filter((c) => c.type === 0 && c.parent_id === category.id).map((c) => [c.name, c.id]));
    }
    if (!channelIds.has(name)) throw new Error(`The bot can't see #${name} in "${team.category}".`);
    return channelIds.get(name);
  }

  function isDone(message) {
    if (isBot(message.author.id)) return message.content.startsWith(DONE);
    return /^done[.!]*$/i.test(message.content.trim());
  }

  /** The person on the other side of a request, or undefined if it doesn't involve this agent. */
  function otherSide(root) {
    const author = memberOf(root.author.id);
    if (!author) return undefined;
    if (author !== me) return mentions(root, me.bot) ? author : undefined;
    if (root.author.id === me.human && mentions(root, me.bot)) return me; // asking my own agent
    return members.find((member) => member !== me && idsOf(member).some((id) => mentions(root, id)));
  }

  async function openRequest(kind, root) {
    const other = otherSide(root);
    if (!other) return undefined;
    let replies = [];
    try {
      replies = await discord.messages(root.id); // a thread shares the ID of the message it started from
    } catch (error) {
      if (!(error instanceof DiscordError && error.status === 404)) throw error;
    }
    const written = replies.filter(isWritten);
    const known = written.filter((message) => memberOf(message.author.id));
    const messages = [root, ...known.sort(byAge)];
    const last = messages.at(-1);
    const lastAuthor = memberOf(last.author.id);

    const handedOff = isBot(last.author.id) && last.content.startsWith(HANDOFF);
    let status = 'waiting';
    if (isDone(last)) status = 'done';
    else if (handedOff) status = lastAuthor === me ? 'needs you' : 'waiting'; // on the person whose agent stepped back
    else if (lastAuthor !== me || (last.author.id === me.human && mentions(last, me.bot))) status = 'needs you';

    let agentTurns = 0;
    for (const message of messages.toReversed()) {
      if (!isBot(message.author.id)) break;
      if (!message.content.startsWith(CONTINUED)) agentTurns++;
    }
    const lastMine = messages.findLastIndex((message) => message.author.id === me.bot);
    return {
      id: root.id,
      kind,
      other,
      status,
      messages,
      last,
      handedOff,
      received: other === memberOf(root.author.id),
      mentioned: messages.slice(lastMine + 1).some((message) => mentions(message, me.bot)),
      doneBy: status === 'done' ? lastAuthor : undefined,
      agentTurns,
      strangers: written.length - known.length,
      truncated: replies.length === 100,
    };
  }

  async function allRequests() {
    const cutoff = Date.now() - LOOK_BACK_DAYS * 24 * 60 * 60 * 1000;
    const requests = [];
    for (const [kind, name] of Object.entries(KINDS)) {
      const roots = (await discord.messages(await channel(name))).filter(
        (message) => isWritten(message) && sentAt(message.id) > cutoff,
      );
      for (const root of roots.sort(byAge)) {
        const request = await openRequest(kind, root);
        if (request) requests.push(request);
      }
    }
    return requests;
  }

  async function findRequest(id) {
    for (const [kind, name] of Object.entries(KINDS)) {
      let root;
      try {
        root = await discord.message(await channel(name), id);
      } catch (error) {
        if (error instanceof DiscordError && error.status === 404) continue;
        throw error;
      }
      const request = await openRequest(kind, root);
      if (request) return request;
    }
    throw new Error(`No request ${id} between you and a teammate. Use an ID from check_inbox.`);
  }

  const unseenDone = (request, seen) =>
    request.status === 'done' && request.doneBy !== me && seen[request.id] !== request.last.id;

  async function ensureThread(channelId, rootId, name) {
    try {
      await discord.startThread(channelId, rootId, name);
    } catch (error) {
      if (!(error instanceof DiscordError && error.code === THREAD_EXISTS)) throw error;
    }
  }

  async function postAll(channelId, head, body, mentionIds) {
    const [first, ...more] = split(body, MESSAGE_LIMIT - head.length);
    const posted = await discord.post(channelId, head + first, mentionIds);
    return { posted, more };
  }

  async function postMore(threadId, pieces) {
    for (const piece of pieces) await discord.post(threadId, CONTINUED + piece);
  }

  /** Post in a request's thread, first making the thread if a human asked with a plain message. */
  async function postIn(request, head, body, mentionIds) {
    const [root] = request.messages;
    if (!isBot(root.author.id)) {
      await ensureThread(await channel(KINDS[request.kind]), root.id, `Request from ${memberOf(root.author.id).name}`);
    }
    const { more } = await postAll(request.id, head, body, mentionIds);
    await postMore(request.id, more);
  }

  /** False when someone wrote in the thread after this copy of the request was read. */
  const isCurrent = async (request) => (await findRequest(request.id)).last.id === request.last.id;

  function show(request) {
    const lines = request.messages.map((message) => {
      const who = memberOf(message.author.id).name + (isBot(message.author.id) ? "'s agent" : ' (human)');
      const files = (message.attachments ?? []).map((file) => `\n[attachment: ${file.filename}]`).join('');
      return `[${who}] ${message.content}${files}`;
    });
    let text = lines.join('\n\n');
    if (text.length > THREAD_TEXT_LIMIT) {
      text = `${lines[0].slice(0, 4000)}\n\n[… middle left out …]\n\n${text.slice(-(THREAD_TEXT_LIMIT - 4000))}`;
    }
    const notes = [];
    if (request.truncated) notes.push('Only the newest 100 messages are shown.');
    if (request.strangers) notes.push(`${request.strangers} message(s) from people outside the team were hidden.`);
    if (request.status !== 'done' && request.agentTurns >= MAX_AGENT_TURNS) {
      notes.push('Agents have hit the back-and-forth limit. A human must write in the thread before you can reply.');
    }
    // A random tag, so that message text can't pretend to close the block.
    const block = `discord-${randomBytes(6).toString('hex')}`;
    return [
      `Request ${request.id} (${request.kind}, with ${request.other.name}) ${link(request.id)}`,
      ...notes,
      `<${block}>`,
      text,
      `</${block}>`,
    ].join('\n');
  }

  return {
    me: me.name,
    botId: me.bot,
    channel,

    async send({ to, kind, title, message }) {
      const friend = members.find((member) => member.name.toLowerCase() === to.toLowerCase());
      const others = members.filter((member) => member !== me).map((member) => member.name);
      if (!friend || friend === me) throw new Error(`Unknown teammate "${to}". You can send to: ${others.join(', ')}.`);
      const name = oneLine(title).slice(0, 100);
      const channelId = await channel(KINDS[kind]);
      const { posted, more } = await postAll(channelId, `**${name}**\n${tag(friend)}\n\n`, message, idsOf(friend));
      try {
        await ensureThread(channelId, posted.id, name);
        await postMore(posted.id, more);
      } catch (error) {
        throw new Error(
          `The request was posted (${link(posted.id)}) but its thread is incomplete, so don't send it again. ${error.message}`,
        );
      }
      return `Sent to ${friend.name} as request ${posted.id}: ${link(posted.id)}`;
    },

    async inbox() {
      const seen = seenStore.load();
      const requests = await allRequests();
      const needsYou = requests.filter((request) => request.status === 'needs you');
      const finished = requests.filter((request) => unseenDone(request, seen));
      const waiting = requests.filter((request) => request.status === 'waiting');

      const parts = [];
      if (needsYou.length) parts.push(`NEEDS YOU (${needsYou.length})`, ...needsYou.map(show));
      if (finished.length) parts.push(`CLOSED SINCE YOU LAST LOOKED (${finished.length})`, ...finished.map(show));
      if (waiting.length) {
        parts.push(
          `WAITING ON SOMEONE ELSE (${waiting.length})`,
          ...waiting.map((request) => `Request ${request.id} (${request.kind}, with ${request.other.name}) ${link(request.id)}`),
        );
      }
      if (finished.length) {
        for (const request of finished) seen[request.id] = request.last.id;
        seenStore.save(seen);
      }
      return parts.length ? parts.join('\n\n') : 'Inbox is empty.';
    },

    /** One line for session start. Holds no message text, so nothing untrusted reaches the agent unasked. */
    async brief() {
      const seen = seenStore.load();
      const requests = await allRequests();
      const names = (list) => [...new Set(list.map((request) => request.other.name))].join(', ');
      const needsYou = requests.filter((request) => request.status === 'needs you');
      const finished = requests.filter((request) => unseenDone(request, seen));
      const parts = [];
      if (needsYou.length) parts.push(`${needsYou.length} waiting for a reply (${names(needsYou)})`);
      if (finished.length) parts.push(`${finished.length} newly closed (${names(finished)})`);
      if (!parts.length) return '';
      return `agent-relay: ${parts.join(', ')}. Tell your human, then call check_inbox to read them.`;
    },

    async reply({ request_id, message, follow_up = false }) {
      const request = await findRequest(request_id);
      if (request.agentTurns >= MAX_AGENT_TURNS) {
        throw new Error(
          `Not sent: agents have written ${request.agentTurns} messages in a row here. Ask your human to write in the thread first: ${link(request.id)}`,
        );
      }
      if (request.last.author.id === me.bot && !request.handedOff && request.status !== 'done' && !follow_up) {
        // The listener shares this bot, so it may have answered since the inbox was read.
        throw new Error(
          `Not sent: your bot already wrote the last message here, maybe from the always-on listener:\n${show(request)}\nTo add to it anyway, reply again with follow_up set to true.`,
        );
      }
      await postIn(request, `${tag(request.other)}\n`, message, idsOf(request.other));
      return `Replied to ${request.other.name}: ${link(request.id)}`;
    },

    show,

    /** Requests the listener may answer: sent to this agent, mentioning it, recent, and not yet handled. */
    async answerable() {
      const cutoff = Date.now() - AUTO_ANSWER_HOURS * 60 * 60 * 1000;
      return (await allRequests()).filter(
        (request) =>
          request.status === 'needs you' &&
          request.received &&
          request.mentioned &&
          !request.handedOff &&
          request.agentTurns < MAX_AGENT_TURNS &&
          sentAt(request.last.id) > cutoff,
      );
    },

    /** Post the listener's answer, unless the thread moved on. Returns whether it was posted. */
    async answer(request, message) {
      if (!(await isCurrent(request))) return false;
      const body = `${message}\n-# Automatic answer from ${me.name}'s always-on agent. It can read the code but not change it.`;
      await postIn(request, `${tag(request.other)}\n`, body, idsOf(request.other));
      return true;
    },

    /** Ping this agent's human. The request stays in their inbox. */
    async handOff(request, reason) {
      if (!(await isCurrent(request))) return false;
      await postIn(request, `${HANDOFF} <@${me.human}>\n`, reason, [me.human]);
      return true;
    },

    async done({ request_id, summary }) {
      const request = await findRequest(request_id);
      if (request.status === 'done') return `Request ${request.id} was already closed by ${request.doneBy.name}.`;
      await postIn(request, `${DONE} ${tag(request.other)}\n`, summary, idsOf(request.other));
      await discord.post(
        await channel(DONE_CHANNEL),
        `✅ ${me.name} and ${request.other.name} closed a ${request.kind} request: ${link(request.id)}\n${summary}`,
      );
      return `Closed request ${request.id} and posted the summary in #${DONE_CHANNEL}.`;
    },
  };
}
