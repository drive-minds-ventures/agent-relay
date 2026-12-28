import { createServer } from 'node:http';

/**
 * Stands in for the Claude API: plays a fixed list of tool calls through the real Claude Code,
 * then answers. This tests what Claude Code allows, whatever a model could be talked into.
 */
export async function startFakeClaudeApi(calls, answer) {
  const seen = { tools: [], results: [] };
  const http = createServer(async (request, response) => {
    let raw = '';
    for await (const chunk of request) raw += chunk;
    if (!request.url.startsWith('/v1/messages') || request.url.includes('count_tokens')) {
      response.writeHead(404, { 'Content-Type': 'application/json' });
      return response.end('{"type":"error","error":{"type":"not_found_error","message":"no"}}');
    }
    const body = JSON.parse(raw);
    const tools = (body.tools ?? []).map((tool) => tool.name);
    const last = body.messages.at(-1);
    const results = Array.isArray(last.content) ? last.content.filter((part) => part.type === 'tool_result') : [];
    let content = [{ type: 'text', text: 'ok' }];
    if (tools.length) {
      seen.tools = tools;
      if (results.length && !seen.results.length) seen.results = results;
      content = results.length
        ? [{ type: 'tool_use', id: 'toolu_answer', name: 'StructuredOutput', input: answer }]
        : calls.map(([name, input], index) => ({ type: 'tool_use', id: `toolu_${index}`, name, input }));
      if (results.some((result) => result.tool_use_id === 'toolu_answer')) content = [{ type: 'text', text: 'done' }];
    }
    const stop_reason = content[0].type === 'tool_use' ? 'tool_use' : 'end_turn';
    const usage = { input_tokens: 1, output_tokens: 1 };
    const message = { id: 'msg_1', type: 'message', role: 'assistant', model: body.model, stop_sequence: null, usage };
    if (!body.stream) {
      response.writeHead(200, { 'Content-Type': 'application/json' });
      return response.end(JSON.stringify({ ...message, content, stop_reason }));
    }
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const send = (type, data) => response.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
    send('message_start', { message: { ...message, content: [], stop_reason: null } });
    content.forEach((block, index) => {
      const isTool = block.type === 'tool_use';
      send('content_block_start', { index, content_block: isTool ? { ...block, input: {} } : { type: 'text', text: '' } });
      const delta = isTool
        ? { type: 'input_json_delta', partial_json: JSON.stringify(block.input) }
        : { type: 'text_delta', text: block.text };
      send('content_block_delta', { index, delta });
      send('content_block_stop', { index });
    });
    send('message_delta', { delta: { stop_reason, stop_sequence: null }, usage });
    send('message_stop', {});
    response.end();
  });
  await new Promise((resolve) => http.listen(0, '127.0.0.1', resolve));
  return {
    seen,
    env: {
      ANTHROPIC_BASE_URL: `http://127.0.0.1:${http.address().port}`,
      ANTHROPIC_API_KEY: 'fake',
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
    },
    resultOf: (index) => {
      const result = seen.results.find((item) => item.tool_use_id === `toolu_${index}`);
      return { isError: Boolean(result.is_error), text: JSON.stringify(result.content) };
    },
    close: () => http.close(),
  };
}
