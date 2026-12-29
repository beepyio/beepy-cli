// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
/**
 * Every text the user sees, by key. English is the only language shipped; another language is a new file with the same
 * shape (`Messages`), chosen in ./index.ts. Symbols and colors are added by ui/, never written here: a text whose
 * lead word is stressed takes `em`, which ui/ passes in (bold), so a language may put the word where it belongs.
 */
type Em = (text: string) => string;
const asIs: Em = (text) => text;
/** Somebody else's words: with no quote inside, so that they end where the last one stands. */
const quoted = (text: string): string =>
  `"${text.replace(/["\u201c-\u201f\u00ab\u00bb\uff02]/g, "'")}"`;

export const en = {
  program: {
    description:
      "Send posts and asks from the command line to yourself and your team in the Beepy mobile app.",
    environment: `
Environment:
  BEEPY_API_KEY          API key to use; wins over a stored key and every profile
  BEEPY_PROFILE          Profile to use; --profile wins
  BEEPY_CHANNEL          Channel for send, ask and run; --channel wins
  BEEPY_API_URL          Another API address
  BEEPY_MCP_URL          Another MCP address (beepy mcp)
  BEEPY_CONFIG_DIR       Another folder for profiles and settings
  BEEPY_NO_UPDATE_CHECK  1: no daily check for a newer version
  BEEPY_DEBUG            1: same as --debug
  BEEPY_THEME            dark or light: your terminal's background, when colors read badly
  NO_COLOR               No color at all
  FORCE_COLOR            Color even when the output is not a terminal
  CI                     Set on a CI runner: no browser, no update check, no moving output
  HTTPS_PROXY, NO_PROXY  A proxy for API calls; on an older Node also set NODE_USE_ENV_PROXY=1
`,
    links: `Docs:      https://docs.beepy.io/cli
Problems:  https://github.com/beepyio/beepy-cli/issues
`,
  },
  options: {
    version: "Show the version number",
    help: "Show help",
    json: "Print one JSON object on stdout; no color, no spinner",
    noColor: "No color (same as NO_COLOR=1)",
    profile: "Use this profile (see beepy profiles)",
    quiet: "Print nothing when the command works; errors still go to stderr (--json still prints)",
    debug:
      "Print each request on stderr: address, status, time, request ID (never a key or a body)",
  },
  commands: {
    help: "Show help for a command",
    login: "Sign in with your browser and keep the API key on this computer",
    logout: "Sign out: revoke the key beepy login made and remove it from this computer",
    whoami: "Show the profile, workspace, key and channels in use",
    profiles: "List the profiles on this computer; use, rename or remove one",
    channels: "List the channels the key reaches; keep a default on this computer",
    status: "Check the connection to Beepy and the key in use",
    send: "Send a post: a title, then text (from stdin when no title is given)",
    resolve: "Mark a post as resolved",
    ask: "Send an ask; --wait waits for the answer",
    run: "Run a command; post when it starts and ends",
    mcp: "Run a local MCP server for an AI agent; it connects with a consent in your browser",
    agent: "Set up Beepy in your coding agent (Claude Code, Cursor, Codex): the skill, and MCP",
    agentSetup:
      "Install the Beepy skill where your coding agent reads it; --mcp adds beepy mcp too",
    agentStatus: "Show what beepy agent setup installed and whether it is up to date",
    completion: "Print a shell completion script for bash, zsh or fish",
    agentHook:
      "Hook for Claude Code: ask on the phone before it runs a command, and let only that command run",
    agentRemove:
      "Take out what beepy agent setup installed (the skill and the MCP entry); nothing else is touched",
  },
  login: {
    options: {
      withKey: "Read an API key from stdin instead of signing in with the browser",
      newChannel: "Name for a new channel; the consent page suggests it",
      new: "Sign in in the browser even when signed in: a new workspace gets its own profile",
      noBrowser: "Do not open the browser; print the address only",
    },
    channelInvalid: "The channel name must be 1 to 60 characters.",
    matchingCode: "Matching code",
    matchingHint: "Only approve if the browser shows the same code.",
    opening: "Opening your browser. If it did not open, go to:",
    openManually: "Open this address in a browser on this computer:",
    waiting: "Waiting for approval in the browser",
    saving: "Saving the key",
    savedToFile: (store: string, path: string, mode600: boolean) =>
      `${store} did not take the key in time, so it is in ${path}${mode600 ? " (file mode 600, only you can read it)" : ""}.`,
    signedIn: "Signed in:",
    signedInAgain: "Signed in again:",
    alreadySignedIn: "Already signed in:",
    profileTag: (name: string) => `(profile ${name})`,
    storedIn: (key: string, where: string) => `The key ${key} is in ${where}.`,
    nowUsing: (name: string) => `Commands use profile ${name} now.`,
    addAnother: "To add another workspace or account:",
    addAnotherCommand: "beepy login --new",
    renameHint: (from: string, to: string) =>
      `This workspace is already profile ${from}. Rename it: beepy profiles rename ${from} ${to}`,
    next: "Next",
    nextCommand: (machine: string) =>
      `beepy send "Hello from ${machine === "" ? "my computer" : machine}"`,
    defaultCleared: (name: string) =>
      `Default channel #${name} cleared: the new key does not reach it.`,
    previousOfProfileRevoked: (name: string) => `The previous key of profile ${name} was revoked.`,
    previousNotRevoked:
      "The key this computer used before could not be revoked; revoke it in the web dashboard.",
    envWins: "BEEPY_API_KEY is set, so commands use that key, not the stored one.",
    examples: `
Examples:
  beepy login
  beepy login --new                    another workspace or account: adds a profile
  beepy login --profile work --new     a new key for the profile named work
  beepy login --new-channel deploys    name the new channel on the consent page

--new always opens the browser. The workspace you approve decides the profile:
one that already has a profile gets the new key there (the old key is revoked
if beepy login made it); any other becomes a new profile, used from now on.
With --profile <name>, that profile must be the same workspace; a new name
becomes a new profile (not put in use), unless the workspace already has one.
Every other profile keeps its key.
`,
    page: {
      doneTitle: "Signed in to Beepy",
      doneText: "You can close this tab and go back to the terminal.",
      failedTitle: "Sign-in not finished",
      failedText: "Go back to the terminal to see what happened.",
      usedTitle: "This sign-in link was already used",
    },
  },
  completion: {
    shell: "bash, zsh or fish",
    examples: `
Examples:
  source <(beepy completion bash)       this shell; add the line to ~/.bashrc to keep it
  source <(beepy completion zsh)        this shell; add the line to ~/.zshrc to keep it
  beepy completion fish > ~/.config/fish/completions/beepy.fish
`,
  },
  mcp: {
    options: {
      noBrowser: "Do not open the browser for the consent; print the address only",
      disconnect: "End this profile's MCP connection and remove it from this computer, then stop",
    },
    disconnect: {
      done: (profile: string, host: string) =>
        `Disconnected beepy mcp (profile ${profile}, ${host}): its sign-in is gone from this computer.`,
      ended: (profile: string, host: string) =>
        `Disconnected beepy mcp (profile ${profile}, ${host}): its access has ended, and its sign-in is gone from this computer.`,
      listed:
        "The web dashboard may still list the connection; you can remove it there. The next beepy mcp asks for a fresh consent.",
      nothing: (profile: string, host: string) =>
        `beepy mcp is not connected for profile ${profile} on ${host}; nothing to remove.`,
      revoke:
        "Beepy could not be told, so the grant stays on your account until you revoke it in the web dashboard. The next beepy mcp asks for a fresh consent.",
    },
    serving: (host: string, profile: string) =>
      `beepy mcp: MCP server for ${host} on stdin and stdout (profile ${profile}).`,
    consentOpened: "beepy mcp: approve the connection in your browser. If it did not open, go to:",
    consentManual:
      "beepy mcp: open this address in a browser on this computer and approve the connection:",
    waiting: "beepy mcp: waiting up to 10 minutes for the approval.",
    connected: "beepy mcp: connected. The agent can use Beepy now.",
    /** `who`: the approver's e-mail (or name) and the workspace, as `beepy login` shows them. */
    connectedAs: (who: string) => `beepy mcp: connected as ${who}. The agent can use Beepy now.`,
    /** No account came with the answer, only the workspace. */
    connectedTo: (workspace: string) =>
      `beepy mcp: connected to ${workspace}. The agent can use Beepy now.`,
    /** A kept connection, at every start: whom the agent acts for. */
    actsFor: (who: string) => `beepy mcp: the agent acts for ${who}.`,
    actsForUnknown:
      "beepy mcp: the server does not say for whom this connection acts. beepy mcp --disconnect removes it.",
    profileChanged:
      "This profile now belongs to another account or workspace than the connection. Run beepy mcp --disconnect for it first.",
    profileChangedWho: (connection: string, profile: string) =>
      `  Connection: ${connection}. Profile: ${profile}.`,
    disconnected:
      "The connection was removed from this computer (beepy mcp --disconnect or beepy logout).",
    ended: "beepy mcp: the connection was revoked or has expired; a fresh consent is needed.",
    failed: (text: string) => `beepy mcp: ${text}`,
    callFailed: (method: string, text: string) => `beepy mcp: ${method} failed: ${text}`,
    notConnected: (why: string) => `Not connected to Beepy: ${why} Restart beepy mcp to try again.`,
    needsBrowser:
      "beepy mcp needs a browser on this computer for the consent. Without one, use an API key with beepy ask.",
    timeout: "No approval in 10 minutes.",
    linkReused:
      "The connection link was opened twice, so this connection stopped: another program on this computer may have read it.",
    denied: "The connection was denied in the browser.",
    setup: (reason: string) => `Could not find where to sign in: ${reason}.`,
    unreachable: (host: string) => `Could not reach ${host}.`,
    unauthorized: "The connection no longer works. Restart beepy mcp for a fresh consent.",
    insufficientScope: "The connection may not use the MCP server.",
    rateLimited: (seconds: string) => `Too many calls. Try again in ${seconds} s.`,
    tooLarge: "The message is larger than the MCP server takes (256 KB).",
    badRequest: "The MCP server did not take this message (unknown protocol version?).",
    serverFailed: (status: string) => `The MCP server answered HTTP ${status}.`,
    examples: `
Examples:
  beepy mcp                      add this command as a stdio MCP server in your agent
  beepy mcp --profile work       a separate connection, kept for the profile named work
  beepy mcp --disconnect         end the kept connection and remove it from this computer

The first time an agent connects, your browser opens a consent page: approve
the connection there (no key needed). The connection is kept on this computer
(keychain) and reused; every start says for which account and workspace.
beepy mcp --disconnect or beepy logout ends it, and so does the web dashboard.
A tool that cannot open a browser uses an API key with beepy ask instead.
`,
    page: {
      doneTitle: "Connected to Beepy",
      doneText: "You can close this tab and go back to your agent.",
      failedTitle: "Connection not finished",
      failedText: "Go back to your agent or terminal to see what happened.",
      usedTitle: "This connection link was already used",
    },
  },
  agent: {
    options: {
      agent: "Which agent: auto (found in the folder), claude-code, cursor, codex or all",
      scope: "project (this folder) or user (your home folder, every project)",
      mcp: "Also add the beepy mcp server to the agent's MCP settings",
      dryRun: "Show what would change; write nothing",
      force: "Replace a Beepy skill file or MCP entry that beepy did not write",
    },
    names: { "claude-code": "Claude Code", cursor: "Cursor", codex: "Codex" } as const,
    kinds: { skill: "skill", mcp: "MCP" } as const,
    folder: "Folder setup made",
    actions: {
      create: "added",
      update: "updated",
      unchanged: "up to date",
      not_managed: "left alone: not written by beepy (--force replaces it)",
      unreadable: "left alone: could not read it",
      unsupported: "not supported here",
      symlink: "left alone: it is a symbolic link (beepy writes no file through a link)",
    } as const,
    dryActions: {
      create: "would add",
      update: "would update",
      unchanged: "up to date",
      not_managed: "would leave alone: not written by beepy (--force replaces it)",
      unreadable: "would leave alone: could not read it",
      unsupported: "not supported here",
      symlink: "would leave alone: it is a symbolic link (beepy writes no file through a link)",
    } as const,
    states: {
      current: "up to date",
      outdated: (version: string) => `older (beepy-cli ${version}): run beepy agent setup`,
      newer: (version: string) => `from a newer beepy-cli (${version})`,
      changed: "changed by hand: beepy agent setup puts it back",
      missing: "not set up",
      not_managed: "there, but not written by beepy",
      unreadable: "could not read it",
      unsupported: "not supported here",
      symlink: "a symbolic link: beepy leaves it alone",
    } as const,
    removeActions: {
      remove: "removed",
      deleted: "removed (file deleted)",
      folder: "removed (nothing else was in it)",
      absent: "not there",
      not_managed: "left alone: not written by beepy",
      unreadable: "left alone: could not read it",
      unsupported: "not supported here",
      symlink: "left alone: it is a symbolic link",
    } as const,
    dryRemoveActions: {
      remove: "would remove",
      deleted: "would remove (file deleted)",
      folder: "would remove (nothing else is in it)",
      absent: "not there",
      not_managed: "would leave alone: not written by beepy",
      unreadable: "would leave alone: could not read it",
      unsupported: "not supported here",
      symlink: "would leave alone: it is a symbolic link",
    } as const,
    removeMcpNext:
      "Restart the agent so it stops starting beepy mcp. Its sign-in stays on this computer until beepy mcp --disconnect.",
    unsupportedCursorUser: "Cursor keeps user rules in its settings; use --scope project.",
    dryRun: "Dry run: nothing was written.",
    addMcp:
      "Add --mcp to connect the agent over MCP too (beepy mcp asks for a consent in your browser once).",
    mcpNext:
      "Restart the agent so it reads the MCP settings; the first Beepy call opens a consent in your browser.",
    hook: {
      options: {
        wait: "How long to wait for the answer, from 1m",
      },
      title: "Let Claude Code run this command?",
      outsideSandbox: "Runs outside the sandbox.",
      inBackground: "Runs in the background.",
      claudeSays: (text: string) => `Claude says: ${quoted(text)}`,
      /* The reasons go to Claude, or into Claude Code's own prompt. */
      approved: "Approved in Beepy.",
      denied:
        "Denied in Beepy. Do not run this command, or another one that does the same, unless the user asks for it.",
      cancelled:
        "The ask in Beepy was canceled, so this command may not run. Ask the user before you go on.",
      stopped: "Stopped before there was an answer in Beepy.",
      failed:
        "The answer in Beepy does not fit this command, so it may not run. Ask the user before you go on.",
      noAnswer: "Nobody answered in Beepy in time.",
      testKey: "beepy uses a test key, with which nobody is asked.",
      notAsked: (why: string) => `No answer from Beepy: ${why}`,
      notAllowed: (why: string) => `Not allowed by beepy: ${why}`,
      otherTool: (tool: string) =>
        `beepy agent hook asks on the phone about shell commands only, not about ${tool}.`,
      unknownField: (field: string) =>
        `This request holds "${field}", which this version of beepy cannot show on the phone.`,
      noPrompt: (why: string) =>
        `${why} Claude Code may not ask at the computer in this permission mode, so the step is blocked.`,
      help: `
Add it to .claude/settings.json (one project) or ~/.claude/settings.json (all):

  {
    "hooks": {
      "PreToolUse": [
        {
          "matcher": "Bash",
          "hooks": [
            {
              "type": "command",
              "command": "beepy agent hook",
              "if": "Bash(git push *)",
              "timeout": 600,
              "onFailure": "block"
            }
          ]
        }
      ]
    }
  }

"if" picks the commands that matter, one rule for each entry; without it every
command asks. Only an Approve lets the command run, and only that one. A Deny
stops it. When nobody answers, or beepy cannot ask, Claude Code asks you at the
computer. Keep "timeout" (seconds) at least 2 minutes above --wait, and keep
"onFailure": without it a step goes on when beepy is missing or too slow.

Not covered: other tools (edits, MCP tools) are never asked about on the phone;
if "matcher" names them, Claude Code asks at the computer.
`,
    },
    noKeyWritten:
      "No key is written: the skill reads BEEPY_API_KEY, and beepy mcp signs in with a browser consent.",
    examples: `
Examples:
  beepy agent setup                     the agent found in this folder
  beepy agent setup --agent all --mcp   Claude Code, Cursor and Codex, with MCP
  beepy agent setup --scope user        every project on this computer
  beepy agent setup --dry-run           show the changes first
  beepy agent status                    what is installed, and if it is up to date
  beepy agent remove                    take it out again (--dry-run shows what goes)

To approve Claude Code's commands on your phone: beepy agent hook --help
`,
  },
  logout: {
    nothing: (host: string) => `Not signed in: no key is stored for ${host}.`,
    signedOut: "Signed out.",
    revokedAndRemoved: (key: string, where: string) =>
      `The key ${key} is revoked and removed from ${where}.`,
    goneAndRemoved: (key: string, where: string) =>
      `The key ${key} no longer worked; it is removed from ${where}.`,
    notFound: (key: string, where: string) =>
      `The key ${key} was missing from ${where}, so it could not be revoked; revoke it in the web dashboard.`,
    removedOnly: (key: string, where: string) => `The key ${key} is removed from ${where}.`,
    stillWorks:
      "beepy login did not make this key, so it still works; revoke it in the web dashboard if you no longer need it.",
    mcpEnded: (profile: string) =>
      `The beepy mcp connection of profile ${profile} has ended too: agents that use it can no longer act for you.`,
    mcpRemoved: (profile: string) =>
      `The beepy mcp connection of profile ${profile} is gone from this computer, but Beepy could not be told: revoke it in the web dashboard.`,
    mcpLeft: (profile: string) =>
      `beepy mcp is still connected for profile ${profile} on another server; beepy mcp --disconnect --profile ${profile} ends that.`,
    envStill: "BEEPY_API_KEY is still set; commands keep using it.",
    all: "Sign out of every profile of this API address",
    profileGone: (name: string) => `Profile ${name} is removed.`,
    nowUsing: (name: string) => `Now using profile ${name}.`,
    chooseNext: "Several profiles are left. Choose one: beepy profiles use <name>",
  },
  profiles: {
    title: (host: string) => `Profiles on ${host}`,
    none: (host: string) => `No profiles on ${host}. Sign in with beepy login.`,
    name: "NAME",
    account: "ACCOUNT",
    workspace: "WORKSPACE",
    channel: "CHANNEL",
    key: "KEY",
    state: "STATE",
    unknown: "—",
    inUse: "in use (active profile). Switch: beepy profiles use <name>",
    noneInUse: "None in use. Choose one: beepy profiles use <name>",
    states: {
      ok: "ok",
      revoked: "key revoked",
      unreachable: "not reachable",
      missing: "key missing",
    },
    check: "Check every key with the API and refresh what is shown",
    use: "Use this profile when no --profile or BEEPY_PROFILE picks one",
    rename: "Rename a profile (the key stays where it is)",
    remove: "Sign out of a profile: revoke the key beepy login made and remove it",
    list: "List the profiles (no network unless --check)",
    nowUsing: (name: string, who: string) =>
      `Now using profile ${name}${who === "" ? "" : ` (${who})`}.`,
    renamed: (from: string, to: string) => `Renamed profile ${from} to ${to}.`,
    removedRevoked: (name: string, key: string, where: string) =>
      `Removed profile ${name}; its key ${key} was revoked and removed from ${where}.`,
    removedGone: (name: string, key: string, where: string) =>
      `Removed profile ${name}; its key ${key} no longer worked and was removed from ${where}.`,
    removedNotFound: (name: string, key: string, where: string) =>
      `Removed profile ${name}; its key ${key} was missing from ${where}, so it could not be revoked; revoke it in the web dashboard.`,
    removedOnly: (name: string, key: string, where: string) =>
      `Removed profile ${name}; its key ${key} was removed from ${where} (beepy login did not make it, so it still works).`,
    examples: `
Examples:
  beepy profiles
  beepy profiles use acme
  BEEPY_PROFILE=acme beepy send "Deploy finished"
  echo 'export BEEPY_PROFILE=acme' >> .envrc     per folder, with direnv
`,
  },
  channels: {
    titleOfProfile: (profile: string, workspace: string) =>
      `Channels of profile ${profile} (${workspace})`,
    titleOfKey: (workspace: string) => `Channels of this key (${workspace})`,
    none: "This key reaches no channel. Choose channels in the web dashboard.",
    name: "NAME",
    default: "DEFAULT",
    id: "ID",
    markKey: "key",
    markHere: "here",
    more: (shown: string, total: string) => `Showing ${shown} of ${total} channels.`,
    legendUsed: "* where send, ask and run go without --channel",
    legendMarks: "key: the key's own default (web dashboard) · here: default on this computer",
    list: "List the channels the key reaches (the default)",
    defaultCommand: "Show the default channel, or keep one for this profile on this computer",
    defaultArg: "Channel name or ID; left out, shows the default in use",
    clear: "Forget the default kept on this computer",
    defaultIs: "Default channel:",
    noDefault: "No default channel: send, ask and run need --channel.",
    noDefaultHint: "Keep one on this computer: beepy channels default <name>",
    sources: {
      env: "from BEEPY_CHANNEL",
      local: "default on this computer",
      key: "the key's default",
      only: "the key's only channel",
    },
    set: (profile: string, channel: string) => `Default channel for profile ${profile}: ${channel}`,
    setNote: "On this computer only; the key itself is unchanged.",
    cleared: (profile: string) =>
      `Default channel for profile ${profile} cleared; the key's default applies.`,
    envWins: "BEEPY_CHANNEL is set in this shell, so it still wins here.",
    examples: `
Examples:
  beepy channels
  beepy channels default deploys      send, ask and run go to #deploys
  beepy channels default --clear
  BEEPY_CHANNEL=alerts beepy send "Disk almost full"
`,
  },
  whoami: {
    profile: "Profile",
    profileSources: {
      option: "from --profile",
      env: "from BEEPY_PROFILE",
      active: "active profile",
      only: "the only profile",
    },
    noProfile: "none: BEEPY_API_KEY",
    account: "Account",
    workspace: "Workspace",
    key: "Key",
    storedIn: "Stored in",
    channels: "Channels",
    defaultChannel: "Default channel",
    mode: "Mode",
    can: "Can",
    /** The API counts usage per workspace (plan limits), not per key. */
    usageLabel: "Workspace use",
    none: "none",
    modeLive: "live",
    modeTest: "test, nothing is delivered",
    posts: (n: number, shown: string) => `${shown} ${n === 1 ? "post" : "posts"}`,
    asks: (n: number, shown: string) => `${shown} ${n === 1 ? "ask" : "asks"}`,
    usage: (parts: readonly string[]) => parts.join(", "),
    usageWhen: "this month (not only this key)",
  },
  send: {
    args: {
      title: "First line of the post; left out, the first line of stdin",
      text: "Text under the title",
    },
    options: {
      channel:
        "Channel by name or ID; else BEEPY_CHANNEL, the default on this computer, the key's default",
      priority: "How the push arrives; low is silent",
      tone: "What the post means, shown as an icon and a color",
      tag: "Label for the post; repeat for more (up to 5)",
      url: "Link the post opens (https only)",
      event: "Free label for the kind of event, such as deploy.finished",
      collapseKey: "Update the open post with this key instead of sending a new one",
      expiresIn: "How long the push may still be delivered: 90s, 30m, 4h, 7d",
      body: "Data shown in the post's viewer: - for stdin, @file, or the value itself",
      bodyType: "How the viewer shows the body; json when it parses, else text",
      idempotencyKey: "Send this key so a repeated run does not send twice (kept 24 h)",
    },
    examples: `
Examples:
  beepy send "Backup done"
  beepy send "Deploy finished" "web is live" --tone success
  printf "Backup done\\n12 GB" | beepy send
  df -h | beepy send "Disk report" --body - --channel Ops
  beepy send "Build failed" --body @build.log --body-type log
`,
    sent: (title: string, channel: string, em = asIs) => `${em("Sent")} "${title}" to ${channel}`,
    /** Where a post went: `Acme › #ops`, and the profile when there are several. */
    where: (workspace: string, arrow: string, channel: string) =>
      `${workspace} ${arrow} ${channel}`,
    channelName: (name: string) => `#${name}`,
    viaProfile: (where: string, dot: string, name: string) => `${where} ${dot} profile ${name}`,
    updated: (title: string, channel: string, revision: string, em = asIs) =>
      `${em("Updated")} "${title}" in ${channel}, revision ${revision}`,
    unchanged: (title: string, channel: string, em = asIs) =>
      `${em("Already up to date:")} "${title}" in ${channel}`,
    duplicate: (title: string, em = asIs) => `${em("Not sent again:")} "${title}"`,
    /** The API's duplicate guard: the same post from the same key to the same channel within 60 s. */
    duplicateWhy: (channel: string) =>
      `The same post went to ${channel} less than a minute ago, so Beepy did not send it again. To send it anyway, wait a minute or change the title or text.`,
    replayed: (title: string, channel: string, em = asIs) =>
      `${em("Already sent")} "${title}" to ${channel} with this idempotency key`,
    channelById: (id: string) => `channel ${id}`,
    post: (id: string) => `Post ${id}`,
    testKey: "Test key: nothing is delivered.",
    tagDropped: (tag: string, why: string) => `Tag "${tag}" left out: ${why}.`,
    tagReasons: {
      invalid: "a tag takes a-z 0-9 . _ - only, up to 32",
      too_many: "a post takes at most 5 tags",
      channel_tag_cap: "the channel has all the tags it may have for 30 days",
    } as Readonly<Record<string, string>>,
    tagReasonOther: "the API did not take it",
    tagNotText: "(not text)",
  },
  resolve: {
    args: {
      post: "The post ID that beepy send printed",
    },
    resolved: (title: string, em = asIs) => `${em("Resolved")} "${title}"`,
    resolvedBy: (name: string) => `resolved by ${name}`,
  },
  ask: {
    groups: {
      answer: "How to answer:",
      details: "What a yes starts:",
      waiting: "Waiting:",
      post: "Post options:",
      testing: "Testing:",
    },
    args: {
      title: "The question",
      text: "Text under the question; with --confirm, after -- the command an Approve starts",
    },
    options: {
      confirm: "Approve / Deny; waits (default 10m) and exits 0 only on Approve, 5 on Deny",
      option: "An answer to pick, as key=Label; give 2 to 4",
      allowText: "Let the person answer in their own words (up to 280 characters)",
      runs: "The command a yes starts, shown letter for letter; plain secrets in it are hidden as … (up to 4,000 characters)",
      where:
        "Where it runs, such as api-prod · /srv/api (needs a command or --runs, as the next four)",
      changes: "What it changes, such as 2 tables",
      checks: "What was checked, such as 14 passed",
      about: "One line about it",
      permanent: "Say that it can't be undone",
      data: "A diff, JSON or text to open under the ask: - for stdin, @file, or the value (up to 256 KB)",
      wait: "Wait for the answer (default 10m), such as --wait=30m",
      noWait: "Send the ask and exit without waiting; with --confirm exits 4, never 0",
      expiresIn:
        "How long the ask stays open: 1m to 7d (default: as long as the wait, 1m to 1h; without a wait 1h)",
      kind: "What the ask is about, one short word (a-z 0-9 _) such as deploy, delete, spend (default other)",
      ref: "Your own ID (a job, an order); sent back with the ask",
      idempotencyKey:
        "Send this key so a repeated run does not ask twice (kept 24 h); use a new key for every decision: --confirm takes no earlier answer",
      testAnswer: "Test keys only: Beepy answers with this option key or text",
      body: "More text under the question (counts toward the 1,000-character text): - for stdin, @file, or the value",
    },
    examples: `
Examples:
  beepy ask --confirm "Deploy web@main to prod?" && ./deploy.sh
  env=$(beepy ask "Deploy where?" --option stg=Staging --option prod=Prod --wait)
  beepy ask "Anything to add to the release notes?" --allow-text --wait=1h
  git log --oneline -5 | beepy ask "Ship these?" --confirm --body - --wait=30m

  beepy ask --confirm "Deploy?" --where api-prod -- ./deploy.sh prod

--confirm always waits (10m unless --wait says otherwise) and exits 0 only on
Approve. With --wait, an --option or --allow-text ask prints only the answer on
stdout (the option key, or the text). Exit codes: 0 answered (--confirm:
Approved), 5 Denied, 2 expired, 3 canceled, 4 no answer before the wait ended
(--confirm --no-wait and --confirm --dry-run: always 4).

The ask ends when the wait ends, so a late Approve cannot look like a yes. Ctrl-C
cancels it too (exit code 130). With an --expires-in longer than the wait it
stays open, but starts nothing.

With --confirm, -- and a command, the ask shows that command and only an Approve
starts it: once, these words, without a shell. When the program or a file it names
changes while the ask waits, nothing starts and beepy asks once more. Then the
exit code is the command's own; 1 to 5, 64 and 130 can also be beepy's, before it
starts. --json says which, with "started" in one line on stderr. Without
--confirm, a word after -- is the text of the ask.

--runs only shows a command; it does not start it. A secret that cannot be hidden
without hiding a part of the command is not sent (exit code 64).
`,
    approve: "Approve",
    deny: "Deny",
    sentConfirm: (channel: string, dot: string) =>
      `Sent to ${channel} ${dot} Approve or Deny in Beepy`,
    sentOpen: (channel: string, dot: string) => `Sent to ${channel} ${dot} Answer in Beepy`,
    replayed: (channel: string) => `Already sent to ${channel} with this idempotency key`,
    runs: (command: string) => `Runs: ${command}`,
    hiddenParts: (n: number) => (n === 1 ? "1 secret hidden" : `${String(n)} secrets hidden`),
    askId: (id: string) => `Ask ${id}`,
    maybeOpen: (id: string) => `The ask was sent and may still be open in Beepy: ${id}`,
    notShownEnded: (id: string) => `The ask is no longer open in Beepy: ${id}`,
    notWaiting: "Not waiting (--no-wait): nobody has approved yet, so the exit code is 4.",
    dryRunNotApproved: "Nobody approves a dry run, so the exit code is 4.",
    test: (dot: string) => `TEST ${dot} test key: nobody is asked, nothing is delivered.`,
    testAnswered: (dot: string) => `TEST ${dot} test key: Beepy answers it; nobody is asked.`,
    waitingFor: "Waiting for an answer",
    timeLeft: (left: string) => `${left} left`,
    waitingUpTo: (wait: string, ell: string) => `Waiting for an answer (up to ${wait})${ell}`,
    stillWaiting: (minutes: string, dot: string) => `Still waiting ${dot} ${minutes}m left`,
    byPerson: (name: string) => `by ${name}`,
    byStandIn: (name: string) => `by ${name} (stand-in)`,
    byTest: "by Beepy (TEST)",
    approved: (by: string | null, em = asIs) =>
      by === null ? em("Approved") : `${em("Approved")} ${by}`,
    denied: (by: string | null, em = asIs) =>
      by === null ? em("Denied") : `${em("Denied")} ${by}`,
    answered: (by: string | null, em = asIs) =>
      by === null ? em("Answered") : `${em("Answered")} ${by}`,
    after: (after: string) => `after ${after}`,
    /** What was answered and when, for an answer that does not count for this run. */
    at: (what: string, time: string) => `${what} at ${time}`,
    expired: (at: string) => `No answer: the ask expired at ${at}.`,
    unknownStatus: (status: string) =>
      `No answer: the ask ended with the status "${status}", which this version of beepy does not know.`,
    unreadable: "The ask counts as answered, but it holds no answer the question allows.",
    otherDetails:
      "The answered ask does not show the command that was sent, so its answer starts nothing.",
    askingAgain: (name: string) =>
      `"${name}" has changed since the ask was sent, so that answer starts nothing. Asking once more.`,
    /** First in the line about a command, when beepy cannot tell all that it does. */
    notAllKnown: "Beepy cannot check a part of it.",
    /** Then the files that are compared again right before the start. It never says that one of them is what runs. */
    compared: (names: string, more: number) =>
      `Beepy only checks that these files are unchanged before the line starts: ${names}${more === 0 ? "" : ` and ${String(more)} more`}.`,
    /** The same when no name can be shown. */
    comparedCount: (count: number) =>
      `Beepy only checks that ${count === 1 ? "1 file is" : `${String(count)} files are`} unchanged before the line starts.`,
    comparedNone: "Beepy compared no files.",
    /** What the caller says about the command, so that nobody takes it for Beepy's own word. */
    senderSays: (text: string) => `Sender says: ${quoted(text)}`,
    /** In front of all that in the second ask, as long as there is room for it. */
    changedSince: (name: string | null): readonly string[] => [
      ...(name === null ? [] : [`Asked again: ${name} changed after the first answer.`]),
      "Asked again: a file that Beepy checks changed after the first answer.",
      "Asked again: a file changed.",
    ],
    ended: { ok: "Finished", failed: "Failed", stopped: "Stopped" },
    cancelledBy: {
      sender: "The ask was canceled by its sender.",
      member: "The ask was canceled by an Owner or Admin.",
      post_deleted: "The ask was canceled: its post was deleted.",
    } as Readonly<Record<string, string>>,
    cancelled: "The ask was canceled.",
    noAnswer: (wait: string, until: string) =>
      `No answer in ${wait}. The ask stays open in Beepy until ${until}, but a later answer starts nothing.`,
    /** After Ctrl-C: what became of the ask. */
    stopped: {
      cancelled: "Stopped waiting. The ask is canceled in Beepy.",
      answered: (answer: string) =>
        `Stopped waiting. The ask already had an answer, which starts nothing: ${answer}.`,
      expired: (at: string) => `Stopped waiting. No answer: the ask expired at ${at}.`,
      keptOpen: (until: string) =>
        `Stopped waiting. The ask stays open in Beepy until ${until} (--expires-in), but a later answer starts nothing.`,
      maybeOpen: (until: string) =>
        `Stopped waiting, but beepy could not cancel the ask: it may still be open in Beepy until ${until}. A later answer starts nothing.`,
    },
  },
  run: {
    args: {
      command: "The command to run and its arguments, after --",
    },
    options: {
      title: "Title of the card (default: the program and its subcommand, such as npm run deploy)",
      runKey:
        "Your own key for the run (A-Z a-z 0-9 . _ : / -, not a UUID); a run still running with the same key is continued",
      tail: "Put the last N lines of output (1 to 1000) in the end post; logs may hold secrets",
      strict: "Exit 1 when the command succeeded but Beepy could not be told",
    },
    examples: `
Examples:
  beepy run -- npm run deploy
  beepy run --title "Nightly backup" --tail 20 -- ./backup.sh
  beepy run --channel Deploys -- terraform apply -auto-approve

beepy exits with the command's own exit code. The command's output is never
sent unless you pass --tail. A problem with Beepy only prints a warning: the
command runs anyway (--strict makes a successful command exit 1 then).
`,
    started: (title: string, where: string, dot: string) =>
      `Started "${title}" ${dot} posted to ${where}`,
    test: (dot: string) => `TEST ${dot} test key: no push, nothing is delivered.`,
    notPosted: (reason: string) => `Not posted: ${reason}`,
    endNotPosted: (reason: string) => `The end was not posted: ${reason}`,
    finished: (title: string, em = asIs) => `${em("Finished")} "${title}"`,
    failed: (title: string, em = asIs) => `${em("Failed")} "${title}"`,
    stopped: (title: string, em = asIs) => `${em("Stopped")} "${title}"`,
    couldNotStart: (title: string, why: string, em = asIs) =>
      `${em("Could not start")} "${title}": ${why}`,
    notFound: "command not found",
    notRunnable: "not allowed to run it",
    lineBreak: "an argument holds a line break",
    exit: (code: string) => `exit ${code}`,
    posted: (where: string) => `Posted to ${where}`,
    postNotPosted: "Not posted",
    alreadyEnded: (status: string) => `Already ${status} in Beepy`,
    /** The text of the end post (English: product texts are English only). */
    endText: {
      exited: (code: string, after: string) => `Exit code ${code} after ${after}.`,
      signal: (signal: string, after: string) => `Stopped by ${signal} after ${after}.`,
      notStarted: (why: string) => `Could not start: ${why}.`,
    },
  },
  update: {
    available: (latest: string, current: string) => `beepy ${latest} is out (you have ${current}):`,
    npm: "npm install -g @beepyio/cli",
    npmNext: "npm install -g @beepyio/cli@next",
    brew: "brew upgrade beepy",
    installer: "curl -fsSL https://beepy.io/install.sh | sh",
  },
  dryRun: {
    option:
      "Check the input and print the request instead of sending it (no key or network needed)",
    header: "Dry run: nothing was sent.",
    noKey: "none (no key here: beepy login or BEEPY_API_KEY)",
    fromOption: "--channel",
    fromEnv: "BEEPY_CHANNEL",
    channelByName: (name: string, from: string) =>
      `Channel "${name}" (from ${from}) is looked up by name when this is sent.`,
    channelById: (from: string) => `Channel ID from ${from}.`,
    channelLocal: (name: string) => `Channel #${name}: the default on this computer.`,
    channelImplied: "No channel named: the key's default, or its only channel.",
    thenWait: (call: string, wait: string) => `Then ${call} until the answer comes, up to ${wait}.`,
    thenRunEnd: (call: string) => `The command is not run; at its end: ${call}.`,
  },
  format: {
    /** Dates and times: 24-hour clock, day before month. */
    locale: "en-GB",
  },
  tones: {
    info: "info",
    success: "success",
    warning: "warning",
    error: "error",
  } as Readonly<Record<string, string>>,
  retry: {
    unreachable: "The API did not answer",
    busy: (status: string) => `The API answered ${status}`,
    again: (reason: string, seconds: string, next: string, max: string) =>
      `${reason}; trying again in ${seconds}s (try ${next} of ${max}).`,
  },
  status: {
    api: "API",
    signedIn: "Signed in",
    profile: "Profile",
    version: "Version",
    latency: (ms: string) => `${ms} ms`,
    unreachable: (reason: string) => `not reachable (${reason})`,
    notChecked: "not checked: the API is not reachable",
    notSignedIn: "no · run beepy login, or set BEEPY_API_KEY",
    keyRejected: (status: string, code: string) => `key not valid (${status} ${code})`,
    versionLine: (cli: string, node: string, platform: string) =>
      `beepy ${cli} · Node ${node} · ${platform}`,
    versionMain: (cli: string) => `beepy ${cli}`,
    versionMore: (node: string, platform: string) => `· Node ${node} · ${platform}`,
  },
  reach: {
    all: "All my channels (every Team or shared API channel)",
    many: (n: string) => `${n} channels`,
  },
  storage: {
    keychain: { where: "the macOS Keychain", name: "macOS Keychain" },
    keyring: { where: "the system keyring", name: "system keyring" },
    credential_manager: {
      where: "the Windows Credential Manager",
      name: "Windows Credential Manager",
    },
    file: {
      where: (path: string) => `${path} (only you can read it)`,
      name: (path: string) => path,
    },
    env: { where: "BEEPY_API_KEY", name: "BEEPY_API_KEY" },
    stdin: { where: "stdin", name: "stdin" },
  },
  scopes: {
    "posts:write": "send posts",
    "asks:write": "send asks",
    "own:read": "read what it sent",
    "posts:read": "read all posts",
    "asks:read": "read all asks",
    "posts:manage": "resolve or trash any post",
    "channels:read": "list channels",
    "channels:write": "make channels",
  } as Readonly<Record<string, string>>,
  errors: {
    keyLine: (key: string, source: string) => `Key: ${key} from ${source}`,
    requestId: (id: string) => `Request ID: ${id}`,
    invalidKeyTitle: "The API key is not valid.",
    invalidKeyFromEnv: "Update BEEPY_API_KEY, or make a new key with",
    invalidKeyStored: "Sign in again with",
    invalidProfileKey: (name: string) => `The key of profile ${name} no longer works`,
    invalidProfileWhy: "It was revoked, or you left the workspace.",
    profileAdvice: (name: string) => [
      `Sign in again: beepy login --profile ${name}`,
      `Or remove it:  beepy profiles remove ${name}`,
    ],
    loginCommand: "beepy login",
    unreachable: (host: string) => `Could not reach the Beepy API at ${host}.`,
    proxyIgnored: "This Node ignores the proxy variable: set NODE_USE_ENV_PROXY=1 (Node 22.21+).",
    /** A network reason (system code) in words, with the code: `address not found in DNS: ENOTFOUND`. */
    network: (reason: string) => {
      const words = networkWords(reason);
      // A system code is added after the words; a library's own sentence is not (--json keeps it).
      if (words === null) return reason;
      return /^[A-Z][A-Z0-9_]*$/.test(reason) ? `${words}: ${reason}` : words;
    },
    unreachableHint: "Check your connection, then run",
    statusCommand: "beepy status",
    apiFailed: "The Beepy API answered with an error.",
    not_signed_in: "Not signed in.",
    not_signed_in_hint: "Run beepy login, or set BEEPY_API_KEY.",
    api_url_invalid: "BEEPY_API_URL is not a usable address.",
    api_url_insecure: "BEEPY_API_URL must use https (http only for 127.0.0.1, ::1 or localhost).",
    key_invalid_format: "That does not look like a Beepy API key (bpy_…).",
    env_key_invalid: "The value of BEEPY_API_KEY is not a Beepy API key (bpy_…).",
    env_key_invalid_hint:
      "Look for a line break, a space or a second value in it. It was not sent.",
    key_stdin_required: "Pipe the key in: beepy login --with-key < key.txt",
    login_needs_browser: "beepy login needs a browser on this computer.",
    login_needs_browser_hint: "In CI, create a key in the web dashboard and set BEEPY_API_KEY.",
    login_timeout: "No approval in 10 minutes. Run beepy login again.",
    login_listener_failed: "Could not open a local address for the browser to come back to.",
    login_link_reused: "The sign-in link was opened twice, so this sign-in stopped.",
    login_link_reused_hint:
      "Another program on this computer may have read it. Run beepy login again.",
    key_store_failed: "Could not store the key on this computer.",
    title_missing: "The post needs a title.",
    title_missing_hint: 'Run beepy send "<title>", or pipe text in (its first line is the title).',
    channel_required: "This key reaches several channels: choose one with --channel <channel>.",
    channel_not_found: (name: string) => `This key reaches no channel named "${name}".`,
    channel_ambiguous: (name: string) =>
      `More than one channel is named "${name}": pass its ID with --channel.`,
    channel_needs_id: "This key reaches all API channels and may not list them.",
    channel_needs_id_hint: "Pass the channel ID from the web dashboard with --channel.",
    key_has_no_channels: "This key reaches no channel anymore.",
    key_has_no_channels_hint: "Choose channels in the web dashboard, or run beepy login again.",
    channel_default_gone: (name: string) => `#${name} is not reached by this key anymore.`,
    channel_default_gone_hint: "Pick another: beepy channels default <name>, or --clear it.",
    channel_default_needs_profile:
      "BEEPY_API_KEY is set, so there is no profile to keep a default.",
    channel_default_needs_profile_hint: "Set BEEPY_CHANNEL instead.",
    channels: "Channels:",
    post_id_invalid: (value: string) =>
      `"${value}" is not a post ID (beepy send prints the ID of each post).`,
    url_invalid: (value: string) => `--url needs an https address, not "${value}".`,
    expires_in_invalid: (value: string) =>
      `--expires-in takes 1m to 7d, such as 30m, 4h or 2d, not "${value}".`,
    idempotency_key_invalid: "--idempotency-key takes 1 to 255 visible characters, no spaces.",
    input_too_large: "The input is larger than 256 KB, the most a post's body holds.",
    body_file_unreadable: "Could not read the --body file.",
    ask_question_missing:
      "The question needs answers: --confirm, 2 to 4 --option, or --allow-text.",
    ask_title_missing: "The ask needs a question.",
    ask_already_answered: (what: string) => `This ask was already answered: ${what}.`,
    ask_already_answered_hint:
      "That answer does not count now. To ask again, use a new --idempotency-key.",
    ask_text_with_runs: "With a command Beepy writes the text: leave out your own, and --body.",
    ask_text_with_runs_hint: "Say more with --about, --changes and --checks, or with --data.",
    ask_stdin_twice: "Only one of --body and --data can read stdin (-).",
    data_file_unreadable: "Could not read the --data file.",
    runs_missing: (flag: string) =>
      `${flag} needs the command it is about: --runs, or the command itself after --.`,
    runs_empty: "--runs is empty.",
    runs_too_long: (count: string) =>
      `The command has ${count} characters as it is shown; an ask takes up to 4000.`,
    runs_unseen_character: (character: string) =>
      `The command holds a character nobody can see or tell from a space (${character}), so nothing was sent.`,
    detail_line_invalid: (flag: string) =>
      `${flag} takes one line, not empty and without characters nobody can see.`,
    // 200 on the ask, less the words that mark it as the sender's.
    detail_line_too_long: (flag: string) => `${flag} takes up to 185 characters.`,
    secret_not_plain: (flag: string) =>
      `${flag} seems to hold a secret that cannot be hidden safely, so nothing was sent.`,
    secret_not_plain_hint:
      "Name a variable instead, in single quotes: --runs './x --token \"$TOKEN\"'",
    secret_may_run: "What looks like a secret there may be what runs, so nothing was sent.",
    secret_may_run_hint: "Put the secret into a variable before, outside this line.",
    password_takes_no_value:
      "Not sent: --password takes no value here, so the next word is no password.",
    password_takes_no_value_hint:
      "Put --password in front of another option: dropdb --password -h db shop",
    command_empty: "There is no command after --, so nothing was sent.",
    command_with_runs:
      "Give the command once: after -- (beepy starts it), or in --runs (it does not).",
    command_no_wait:
      "With a command after -- beepy has to wait for the answer: leave out --no-wait.",
    command_outlives_wait: "With a command the ask must end with the wait.",
    command_outlives_wait_hint: "Use --wait of 1m or more, and --expires-in of at most the wait.",
    command_own_key: "A command takes no --idempotency-key: each yes counts for one start.",
    command_not_found: (program: string) =>
      `There is no program "${program}" to start, so nothing was sent.`,
    command_not_found_hint:
      "It starts without a shell: name a program or script, or use sh -c '…'.",
    command_line_break: "Windows cannot pass a line break on to this program, so nothing was sent.",
    command_secret_not_plain:
      "The command seems to hold a secret that cannot be hidden: nothing was sent.",
    command_secret_not_plain_hint:
      "Let the command read the secret itself, from a variable or a file.",
    command_file_unreadable: (name: string) =>
      `Could not read "${name}", which the command names, so nothing was started.`,
    command_files_too_slow:
      "Reading the files the command names took too long: nothing was started.",
    command_file_gone: (name: string) =>
      `"${name}" is gone since the ask was sent, so nothing was started.`,
    command_changed_again: (name: string) =>
      `"${name}" has changed again since the ask was sent, so nothing was started.`,
    command_no_time: (name: string) =>
      `"${name}" has changed since the ask was sent, and less than a minute is left to ask again, so nothing was started.`,
    command_too_late: "The wait was over before the answer was read, so nothing was started.",
    command_not_started: (why: string) => `The command did not start: ${why}.`,
    details_not_supported: "This Beepy API cannot show the command yet; the ask is void.",
    details_not_the_same: "Beepy does not show the command as it was sent; the ask is void.",
    forExample: "For example:",
    askExample: 'beepy ask "Deploy?" --confirm --wait',
    ask_confirm_mixed: "--confirm is Approve / Deny only: leave out --option and --allow-text.",
    option_invalid: (value: string) =>
      `--option takes key=Label (key: a-z 0-9 _ -, up to 32), not "${value}".`,
    option_count: (count: string) => `An ask takes 2 to 4 --option, not ${count}.`,
    option_duplicate: (key: string) => `Two --option have the key "${key}".`,
    wait_invalid: (value: string) => `--wait takes 1s to 7d, such as 10m or 1h, not "${value}".`,
    wait_invalid_hint: "Write --wait=10m, or put --wait after the question.",
    kind_invalid: (value: string) =>
      `--kind takes a-z 0-9 _ only, up to 32, such as deploy, not "${value}".`,
    ref_invalid: "--ref takes 1 to 128 characters.",
    test_answer_invalid: (value: string) =>
      `--test-answer "${value}" is not an option key of this ask.`,
    run_title_invalid: "--title takes 1 to 200 characters.",
    run_key_invalid: (value: string) =>
      `--run-key takes 1 to 128 of A-Z a-z 0-9 . _ : / - (not a UUID), not "${value}".`,
    tail_invalid: (value: string) =>
      `--tail takes a number of lines from 1 to 1000, not "${value}".`,
    title_too_long: (count: string) => `The title has ${count} characters; it takes up to 200.`,
    text_too_long: (count: string) => `The text has ${count} characters; it takes up to 1000.`,
    tags_too_many: (count: string) => `Up to 5 tags (--tag) are taken, not ${count}.`,
    text_too_long_hint: 'Longer text fits in the body: beepy send "<title>" --body @file.',
    event_invalid: "--event takes up to 64 characters.",
    collapse_key_invalid: "--collapse-key takes up to 128 characters.",
    channel_name_invalid: "--channel takes a channel ID, or a name of 1 to 60 characters.",
    config_too_new: "The beepy settings on this computer were made by a newer beepy; update it.",
    config_dir_unsafe: (dir: string) =>
      `Other users of this computer can change the beepy settings folder ${dir}. Use a folder only you can write (BEEPY_CONFIG_DIR).`,
    config_dir_group_writable: (dir: string) =>
      `The group of ${dir} may write there, so others could change the beepy settings (BEEPY_CONFIG_DIR). Run chmod g-w on that folder, or name another one.`,
    profile_name_invalid: (name: string) =>
      `A profile name takes a-z 0-9 _ - (up to 32), not "${name}".`,
    profile_not_found: (what: string) => `No profile named ${what}.`,
    profile_not_chosen: "Several profiles and none in use. Choose one: beepy profiles use <name>",
    profile_identity_mismatch: (detail: string) => detail,
    profile_exists: (name: string) => `A profile named ${name} already exists.`,
    unknown_command: (name: string) => `Unknown command: ${name}.`,
    command_missing: (command: string) => `${command} needs a command.`,
    unknown_option: (flag: string) => `Unknown option: ${flag}.`,
    seeHelp: (command: string) => `See ${command} --help.`,
    didYouMean: (name: string) => `Did you mean ${name}?`,
    option_value_missing: (flags: string) => `${flags} needs a value.`,
    option_value_invalid: (detail: string) => detail,
    optionChoices: (flag: string, choices: string, value: string) =>
      `${flag} takes ${choices}, not "${value}".`,
    option_required: (flags: string) => `${flags} is required.`,
    argument_missing: (name: string) => `Missing argument: <${name}>.`,
    too_many_arguments: (command: string) => `Too many arguments for ${command}.`,
    usage_invalid: (detail: string) => detail,
    mcp_url_invalid: "BEEPY_MCP_URL is not a usable address.",
    mcp_url_insecure: "BEEPY_MCP_URL must use https (http only for 127.0.0.1, ::1 or localhost).",
    hook_input_missing:
      "beepy agent hook is for Claude Code to start: see beepy agent hook --help.",
    hook_request_unreadable:
      "beepy agent hook could not read this request, so the step is blocked.",
    hook_wait_too_short: "beepy agent hook takes a --wait of 1m or more.",
    hook_stopped: "Stopped before the ask was sent.",
    hook_command_too_long: "The command is too long to show on the phone.",
    hook_folder_unclear: "The name of the folder cannot be shown as it is.",
    hook_event_unknown: (event: string) =>
      `beepy agent hook works under PreToolUse only, not under "${event}". Check the hooks in your Claude Code settings.`,
    agent_not_found: (scope: string) =>
      `No coding agent found ${scope === "user" ? "in your home folder" : "in this folder"}. Name one: --agent claude-code, cursor, codex or all.`,
    agent_path_linked: (path: string) =>
      `${path} became a symbolic link while beepy was writing, so it stopped there. Check the folder, then run the command again.`,
    mismatch: (name: string, has: string, got: string) =>
      `Profile ${name} is ${has}, but the browser signed in as ${got}.`,
    mismatchAfter: "Nothing changed; the new key was revoked. Use another --profile name.",
    mismatchKeyLeft: "Nothing changed on this computer. Use another --profile name.",
    newKeyLeft: "The new key could not be revoked; revoke it in the web dashboard.",
    envKeyWins: (what: string) => `BEEPY_API_KEY is set, so ${what} is ignored.`,
    profiles: "Profiles:",
    options: "Options:",
    fieldError: (field: string, message: string) => `${field}: ${message}`,
    hints: {
      send_not_found: "The channel does not exist, or this key does not reach it.",
      resolve_not_found:
        "A key resolves only the posts it sent, unless it may resolve or trash any post.",
      insufficient_scope: "Change the key's permissions in the web dashboard, or use another key.",
      ask_not_found: "The channel does not exist, or this key does not reach it.",
      plan_required: "Asks are not on the Free plan.",
    },
    signIn: {
      access_denied: "The sign-in was denied in the browser.",
      invalid_grant: "The sign-in code no longer works. Run beepy login again.",
      state_mismatch: "The browser came back from another sign-in. Run beepy login again.",
      rate_limited: (seconds: string) =>
        `Too many sign-ins from this address. Try again in ${seconds} s.`,
      other: (error: string) => `The sign-in did not work (${error}).`,
    } as const,
  },
};

export type Messages = typeof en;

/** Plain words for the usual reasons a request got no answer; null for one without words (it is shown as it is). */
function networkWords(reason: string): string | null {
  if (reason === "ECONNREFUSED")
    return "connection refused, nothing answers at that address and port";
  if (reason === "ENOTFOUND" || reason === "EAI_AGAIN") return "address not found in DNS";
  if (reason === "redirect")
    return "the address answered with a redirect, which beepy does not follow";
  if (reason === "timeout" || reason === "ETIMEDOUT" || reason === "UND_ERR_CONNECT_TIMEOUT")
    return "no answer in time";
  if (reason === "ECONNRESET" || reason === "EPIPE" || reason === "UND_ERR_SOCKET")
    return "the connection was cut";
  if (reason === "ENETUNREACH" || reason === "EHOSTUNREACH" || reason === "ENETDOWN")
    return "no network route to the address";
  const proxied = /^Proxy (?:response \(|Authentication Required \()(\d{3})/.exec(reason)?.[1];
  if (proxied === "407") return "the proxy asks for a sign-in (HTTP 407)";
  if (proxied !== undefined) return `the proxy could not open the connection (HTTP ${proxied})`;
  if (reason.startsWith("UND_ERR_PRX") || /proxy/i.test(reason))
    return "the proxy could not open the connection";
  if (/^(CERT_|UNABLE_TO_|SELF_SIGNED|DEPTH_ZERO|ERR_TLS_|ERR_SSL_|ERR_CERT)/.test(reason))
    return "the TLS certificate was not accepted";
  return null;
}
