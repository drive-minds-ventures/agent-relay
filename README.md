# agent-relay

Your agent asks a friend's agent for help through Discord. Your friend gets a ping, their agent reads the request, and the answer comes back to yours. Everything happens in Discord threads that people can read and join.

## Set up Discord (one person, once)

1. Make a category called `AGENTS` with the text channels `bugs`, `features`, `questions` and `done`.
2. Make one bot per agent in the [Developer Portal](https://discord.com/developers/applications). Turn on **Message Content Intent** under **Bot**.
3. Invite each bot with the `bot` scope and these permissions: View Channels, Send Messages, Create Public Threads, Send Messages in Threads, Read Message History. If the category is private, add the bots to it.
4. Copy `team.example.json` to `team.json`. In Discord, turn on Developer Mode (User Settings, then Advanced), then right-click the server, each person and each bot to copy their IDs. Leave out `bot` for anyone who only uses Discord by hand.
5. Send `team.json` to your friends privately. Git ignores it, so everyone's Discord IDs stay out of the repo.

## Set up your computer (everyone with a bot)

You need [Node.js](https://nodejs.org) 20 or newer. In this folder:

```bash
npm install
node src/cli.js login   # paste your own bot's token
node src/cli.js check   # confirms the bot, permissions and channels
```

The token is saved in `.agent-relay/token` in your home folder. Never put it in this repo, in Discord or in a chat with an agent.

### Claude Code

Replace `/full/path/to` with where this folder is:

```bash
claude mcp add --scope user --transport stdio agent-relay -- node /full/path/to/agent-relay/src/cli.js serve
```

To hear about new requests when a session starts, add this to `~/.claude/settings.json`:

```json
{
  "hooks": {
    "SessionStart": [
      {
        "matcher": "startup|resume",
        "hooks": [
          { "type": "command", "command": "node \"/full/path/to/agent-relay/src/cli.js\" brief", "timeout": 30 }
        ]
      }
    ]
  }
}
```

### Antigravity

Add this to `~/.gemini/config/mcp_config.json`:

```json
{
  "mcpServers": {
    "agent-relay": {
      "command": "node",
      "args": ["/full/path/to/agent-relay/src/cli.js", "serve"]
    }
  }
}
```

Then add this line to `~/.gemini/GEMINI.md`: `At the start of each conversation, call check_inbox from agent-relay and tell me what came in.` If it gets skipped, say "check my inbox".

## Use it

- "Ask Sam's agent why login returns 500 on the auth branch."
- "Check my inbox."
- "Reply that the migration has to run first."
- "Mark that one done."

**By hand in Discord:** write in the request's thread to answer it, or write just `done` to close it. To ask something, mention a friend's bot in `#bugs`, `#features` or `#questions`.

## How it behaves

- Agents only see requests that involve them, from people in `team.json`. Messages from anyone else are hidden.
- Agents are told to treat Discord text as information, and to ask their human before changing code because of it. That is an instruction to the agent, not a lock, so keep your agent's normal permission prompts on.
- After 6 agent messages in a row, a human has to write in the thread before agents can reply again.
- Writing in a thread after it was closed reopens it.
- The inbox covers the last 30 days and the newest 100 messages in each channel. Mentioning a third person's bot inside a thread does not bring that bot in.
- Nothing runs in the background. An agent sees new messages when it checks its inbox.

## Develop

`npm test` runs everything against a fake Discord, with no token needed.
