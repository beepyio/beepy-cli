/**
 * Every text the user sees, by key. English is the only language shipped; another language is a new file with the same
 * shape (`Messages`), chosen in ./index.ts. Symbols and colours are added by ui/, never written here.
 */
export const en = {
  program: {
    description: "Get a ping on your phone when your terminal, script or CI needs you.",
  },
  options: {
    version: "Show the version number",
    help: "Show help",
    json: "Print one JSON object on stdout; no colour, no spinner",
    noColor: "No colour (same as NO_COLOR=1)",
  },
  commands: {
    help: "Show help for a command",
    login: "Sign in with your browser and keep the API key on this computer",
    logout: "Sign out: revoke the key beepy login made and remove it from this computer",
    whoami: "Show the workspace, key and channels in use",
    status: "Check the connection to Beepy and the key in use",
    send: "Send a post: a title, then text (read from stdin when piped)",
    resolve: "Mark a post as resolved",
  },
  login: {
    options: {
      withKey: "Read an API key from stdin instead of signing in with the browser",
      channel: "Name for a new channel; the consent page suggests it",
      new: "Sign in again although a working key is stored",
      noBrowser: "Do not open the browser; print the address only",
    },
    channelInvalid: "The channel name must be 1 to 60 characters.",
    matchingCode: "Matching code",
    matchingHint: "Only approve if the browser shows the same code.",
    opening: "Opening your browser. If it did not open, go to:",
    openManually: "Open this address in a browser on this computer:",
    waiting: "Waiting for approval in the browser",
    signedIn: "Signed in:",
    alreadySignedIn: "Already signed in:",
    storedIn: (where: string) => `The key is in ${where}.`,
    next: "Next:",
    nextCommand: (machine: string) =>
      `beepy send "Hello from ${machine === "" ? "my computer" : machine}"`,
    again: "To sign in again, run",
    againCommand: "beepy login --new",
    previousRevoked: "The key this computer used before is revoked.",
    previousNotRevoked:
      "The key this computer used before could not be revoked; revoke it in the web panel.",
    envWins: "BEEPY_API_KEY is set, so commands use that key, not the stored one.",
    page: {
      doneTitle: "Signed in to Beepy",
      doneText: "You can close this tab and go back to the terminal.",
      failedTitle: "Sign-in not finished",
      failedText: "Go back to the terminal to see what happened.",
    },
  },
  logout: {
    nothing: (host: string) => `Not signed in: no key is stored for ${host}.`,
    signedOut: "Signed out.",
    revokedAndRemoved: (key: string, where: string) =>
      `The key ${key} is revoked and removed from ${where}.`,
    removedOnly: (key: string, where: string) => `The key ${key} is removed from ${where}.`,
    stillWorks:
      "beepy login did not make this key, so it still works; revoke it in the web panel if you no longer need it.",
    envStill: "BEEPY_API_KEY is still set; commands keep using it.",
  },
  whoami: {
    workspace: "Workspace",
    key: "Key",
    storedIn: "Stored in",
    channels: "Channels",
    mode: "Mode",
    can: "Can",
    thisMonth: "This month",
    none: "none",
    modeLive: "live",
    modeTest: "test, nothing is delivered",
    usage: (posts: string | null, asks: string | null) =>
      [posts === null ? null : `${posts} posts`, asks === null ? null : `${asks} asks`]
        .filter((part) => part !== null)
        .join(", "),
  },
  send: {
    args: {
      title: "First line of the post; left out, the first line of stdin",
      text: "Text under the title; left out and piped, stdin",
    },
    options: {
      channel: "Channel to send to, by name or id (needed when the key reaches more than one)",
      priority: "How the push arrives; low is silent",
      tone: "What the post means, shown as an icon and a colour",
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
  df -h | beepy send "Disk report" --channel Ops
  beepy send "Build failed" --body @build.log --body-type log
`,
    sent: (title: string, channel: string) => `Sent "${title}" to ${channel}`,
    updated: (title: string, channel: string, revision: string) =>
      `Updated "${title}" in ${channel}, revision ${revision}`,
    unchanged: (title: string, channel: string) => `Already up to date: "${title}" in ${channel}`,
    duplicate: (title: string, channel: string) =>
      `Not sent again: "${title}" went to ${channel} less than a minute ago`,
    replayed: (title: string, channel: string) =>
      `Already sent "${title}" to ${channel} with this idempotency key`,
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
      post: "The post id that beepy send printed",
    },
    resolved: (title: string) => `Resolved "${title}"`,
    resolvedBy: (name: string) => `resolved by ${name}`,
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
    version: "Version",
    latency: (ms: string) => `${ms} ms`,
    unreachable: (reason: string) => `not reachable (${reason})`,
    notChecked: "not checked: the API is not reachable",
    notSignedIn: "no · run beepy login, or set BEEPY_API_KEY",
    keyRejected: (status: string, code: string) => `key not valid (${status} ${code})`,
    versionLine: (cli: string, node: string, platform: string) =>
      `beepy ${cli} · Node ${node} · ${platform}`,
  },
  reach: {
    all: "all API channels",
    many: (n: string) => `${n} channels`,
  },
  storage: {
    keychain: { where: "the macOS Keychain", name: "macOS Keychain" },
    keyring: { where: "the system keyring", name: "system keyring" },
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
    loginCommand: "beepy login",
    unreachable: (host: string) => `Could not reach the Beepy API at ${host}.`,
    apiFailed: "The Beepy API answered with an error.",
    not_signed_in: "Not signed in.",
    not_signed_in_hint: "Run beepy login, or set BEEPY_API_KEY.",
    api_url_invalid: "BEEPY_API_URL is not a usable address.",
    api_url_insecure: "BEEPY_API_URL must use https (http only for 127.0.0.1, ::1 or localhost).",
    key_invalid_format: "That does not look like a Beepy API key (bpy_…).",
    key_stdin_required: "Pipe the key in: beepy login --with-key < key.txt",
    login_needs_browser: "beepy login needs a browser on this computer.",
    login_needs_browser_hint: "In CI, make a key in the web panel and set BEEPY_API_KEY.",
    login_timeout: "No approval in 10 minutes. Run beepy login again.",
    login_listener_failed: "Could not open a local address for the browser to come back to.",
    key_store_failed: "Could not store the key on this computer.",
    title_missing: "The post needs a title.",
    title_missing_hint: 'Run beepy send "<title>", or pipe text in (its first line is the title).',
    channel_required: "This key reaches several channels: choose one with --channel <name or id>.",
    channel_not_found: (name: string) => `This key reaches no channel named "${name}".`,
    channel_ambiguous: (name: string) =>
      `More than one channel is named "${name}": pass its id with --channel.`,
    channel_needs_id: "This key reaches all API channels and may not list them.",
    channel_needs_id_hint: "Pass the channel id from the web panel with --channel.",
    channels: "Channels:",
    post_id_invalid: (value: string) =>
      `"${value}" is not a post id (beepy send prints the id of each post).`,
    url_invalid: (value: string) => `--url needs an https address, not "${value}".`,
    expires_in_invalid: (value: string) =>
      `--expires-in takes 1m to 7d, such as 30m, 4h or 2d, not "${value}".`,
    idempotency_key_invalid: "--idempotency-key takes 1 to 255 visible characters, no spaces.",
    input_too_large: "The input is larger than 256 KB, the most a post's body holds.",
    body_file_unreadable: "Could not read the --body file.",
    fieldError: (field: string, message: string) => `${field}: ${message}`,
    hints: {
      send_not_found: "The channel does not exist, or this key does not reach it.",
      resolve_not_found:
        "A key resolves only the posts it sent, unless it may resolve or trash any post.",
      insufficient_scope: "Change the key's permissions in the web panel, or use another key.",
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
