import { createServer } from 'node:http';

export const SERVER = '100000000000000001';
export const ID = {
  belHuman: '200000000000000001',
  belBot: '200000000000000002',
  samHuman: '200000000000000003',
  samBot: '200000000000000004',
  alexHuman: '200000000000000005',
  stranger: '200000000000000006',
};
export const TOKENS = { 'bel-token': ID.belBot, 'sam-token': ID.samBot };

/** An in-memory Discord with the endpoints, limits and error codes the relay relies on. */
export async function startFakeDiscord() {
  let counter = 0n;
  const nextId = () => String(((BigInt(Date.now()) - 1420070400000n) << 22n) + counter++);
  const messages = new Map();
  const channels = [{ id: '300000000000000000', type: 4, name: 'AGENTS', parent_id: null }];
  for (const name of ['bugs', 'features', 'questions', 'done']) {
    const id = `30000000000000000${channels.length}`;
    channels.push({ id, type: 0, name, parent_id: channels[0].id });
    messages.set(id, []);
  }
  const state = { flags: 1 << 19, failNext: [], threads: new Map() };

  function add(channelId, authorId, content, type = 0) {
    const mentions = [...content.matchAll(/<@(\d+)>/g)].map(([, id]) => ({ id }));
    const message = { id: nextId(), type, content, author: { id: authorId }, mentions, attachments: [] };
    messages.get(channelId).push(message);
    return message;
  }

  const http = createServer(async (request, response) => {
    let raw = '';
    for await (const chunk of request) raw += chunk;
    const body = raw ? JSON.parse(raw) : undefined;
    const send = (status, data) => {
      response.writeHead(status, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify(data));
    };
    const user = TOKENS[request.headers.authorization?.replace('Bot ', '')];
    if (!user) return send(401, { message: '401: Unauthorized', code: 0 });
    if (state.failNext.length) return send(...state.failNext.shift());

    const { pathname } = new URL(request.url, 'http://fake');
    const [, root, id, part, messageId, last] = pathname.split('/');
    if (pathname === '/users/@me') return send(200, { id: user, username: 'fake-bot' });
    if (pathname === '/applications/@me') return send(200, { id: user, flags: state.flags });
    if (root === 'guilds' && id === SERVER && part === 'channels') return send(200, channels);
    if (root !== 'channels' || !messages.has(id)) return send(404, { message: 'Unknown Channel', code: 10003 });

    if (request.method === 'GET' && !messageId) return send(200, messages.get(id).toReversed().slice(0, 100));
    const found = messages.get(id).find((message) => message.id === messageId);
    if (request.method === 'GET') {
      return found ? send(200, found) : send(404, { message: 'Unknown Message', code: 10008 });
    }
    if (last === 'threads') {
      if (messages.has(messageId)) {
        return send(400, { message: 'A thread has already been created for this message', code: 160004 });
      }
      messages.set(messageId, []);
      state.threads.set(messageId, body.name);
      add(messageId, user, '', 21);
      return send(201, { id: messageId, name: body.name });
    }
    if (body.content.length > 2000 || !body.content) return send(400, { message: 'Invalid Form Body', code: 50035 });
    const message = add(id, user, body.content);
    message.allowed = body.allowed_mentions;
    return send(200, message);
  });
  await new Promise((resolve) => http.listen(0, '127.0.0.1', resolve));
  return {
    url: `http://127.0.0.1:${http.address().port}`,
    state,
    say: (channel, author, text) => add(channels.find((c) => c.name === channel)?.id ?? channel, author, text),
    read: (channel) => messages.get(channels.find((c) => c.name === channel)?.id ?? channel),
    close: () => http.close(),
  };
}
