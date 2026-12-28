import { spawn } from 'node:child_process';

const TIMEOUT = 5 * 60 * 1000;

// Even a clean clone can hold secrets that someone committed by mistake.
const HIDDEN = ['.git', '.git/**', '.env*', '*.env', '.npmrc', '.netrc', '*.pem', '*.key', '*.p12', '*.pfx', 'id_*'];

const SETTINGS = {
  permissions: {
    deny: HIDDEN.flatMap((pattern) => [`Read(${pattern})`, `Read(**/${pattern})`]),
    blockReadsOutsideWorkingDirectories: true,
  },
};

const ANSWER_SCHEMA = {
  type: 'object',
  properties: {
    action: { type: 'string', enum: ['answer', 'ask_human'] },
    message: { type: 'string' },
  },
  required: ['action', 'message'],
  additionalProperties: false,
};

/**
 * Nobody is there to approve anything and the request text is untrusted, so the limits are Claude Code's own:
 * only read and search tools exist, only inside the project folder, and the project can't add settings, hooks or MCP servers.
 */
const ARGS = [
  '--print',
  '--restricted',
  '--tools', 'Read,Grep,Glob',
  '--permission-mode', 'dontAsk',
  '--permission-prompts', 'none',
  '--strict-mcp-config',
  '--disable-slash-commands',
  '--no-session-persistence',
  '--settings', JSON.stringify(SETTINGS),
  '--output-format', 'json',
  '--json-schema', JSON.stringify(ANSWER_SCHEMA),
];

/** Ask Claude Code about the project. Resolves to { action, message }. */
export function askClaude({ prompt, project, claudeToken, signal, extraEnv = {} }) {
  const { PATH, HOME, LANG } = process.env;
  const env = { PATH, HOME, LANG, ...(claudeToken && { CLAUDE_CODE_OAUTH_TOKEN: claudeToken }), ...extraEnv };

  return new Promise((resolve, reject) => {
    const child = spawn('claude', ARGS, {
      cwd: project,
      env,
      signal: AbortSignal.any([AbortSignal.timeout(TIMEOUT), ...(signal ? [signal] : [])]),
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => (stdout += chunk));
    child.stderr.on('data', (chunk) => (stderr += chunk));
    child.stdin.on('error', () => {}); // the exit code below says why it closed early
    child.on('error', (error) =>
      reject(error.code === 'ENOENT' ? new Error('Claude Code is not installed, or not on the PATH.') : error),
    );
    child.on('close', (code) => {
      let result;
      try {
        result = JSON.parse(stdout);
      } catch {
        return reject(new Error(`Claude Code stopped with code ${code}: ${(stderr || stdout).trim().slice(0, 500)}`));
      }
      const answer = result.structured_output;
      if (result.is_error || !answer?.message) {
        return reject(new Error(`Claude Code gave no answer: ${String(result.result ?? result.subtype).slice(0, 500)}`));
      }
      resolve(answer);
    });
    child.stdin.end(prompt);
  });
}
