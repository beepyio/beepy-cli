/**
 * Every text the user sees, by key. English is the only language shipped; another language is a new file with the same
 * shape (`Messages`), chosen in ./index.ts. Symbols and colours are added by ui/, never written here: a text whose
 * lead word is stressed takes `em`, which ui/ passes in (bold), so a language may put the word where it belongs.
 */
type Em = (text: string) => string;
const asIs: Em = (text) => text;

export const en = {
  program: {
    description: "Get a ping on your phone when your terminal, script or CI needs you.",
    environment: `
Environment:
  BEEPY_API_KEY   API key to use; wins over a stored key
  BEEPY_API_URL   Another API address
  BEEPY_THEME     dark or light: your terminal's background, when colours read badly
  NO_COLOR        No colour at all
`,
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
    send: "Send a post: a title, then text (from stdin when no title is given)",
    resolve: "Mark a post as resolved",
    ask: "Send an ask; --wait waits for the answer",
    run: "Run a command; post when it starts and ends",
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
    next: "Next",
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
  printf "Backup done\\n12 GB" | beepy send
  df -h | beepy send "Disk report" --body - --channel Ops
  beepy send "Build failed" --body @build.log --body-type log
`,
    sent: (title: string, channel: string, em = asIs) => `${em("Sent")} "${title}" to ${channel}`,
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
      post: "The post id that beepy send printed",
    },
    resolved: (title: string, em = asIs) => `${em("Resolved")} "${title}"`,
    resolvedBy: (name: string) => `resolved by ${name}`,
  },
  ask: {
    args: {
      title: "The question; left out, the first line of stdin",
      text: "Text under the question; left out and piped, stdin",
    },
    options: {
      confirm: "Approve / Deny; exits 0 only on Approve, 5 on Deny",
      option: "An answer to pick, as key=Label; give 2 to 4",
      allowText: "Let the person answer in their own words (up to 280 characters)",
      wait: "Wait for the answer (default 10m), such as --wait=30m",
      expiresIn: "How long the ask stays open: 1m to 7d (default 1h)",
      kind: "What the ask is about: deploy, delete, spend, access, other",
      ref: "Your own id (a job, an order); sent back with the ask",
      testAnswer: "Test keys only: Beepy answers with this option key or text",
    },
    examples: `
Examples:
  beepy ask --confirm "Deploy web@main to prod?" --wait=10m && ./deploy.sh
  env=$(beepy ask "Deploy where?" --option stg=Staging --option prod=Prod --wait)
  beepy ask "Anything to add to the release notes?" --allow-text --wait=1h

With --wait, an --option or --allow-text ask prints only the answer on stdout
(the option key, or the text). Exit codes: 0 answered (--confirm: Approved),
5 Denied, 2 expired, 3 cancelled, 4 no answer before the wait ended.
`,
    approve: "Approve",
    deny: "Deny",
    sentConfirm: (channel: string, dot: string) =>
      `Sent to ${channel} ${dot} Approve or Deny in Beepy`,
    sentOpen: (channel: string, dot: string) => `Sent to ${channel} ${dot} Answer in Beepy`,
    replayed: (channel: string) => `Already sent to ${channel} with this idempotency key`,
    askId: (id: string) => `Ask ${id}`,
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
    expired: (at: string) => `No answer: the ask expired at ${at}.`,
    cancelledBy: {
      sender: "The ask was cancelled by its sender.",
      member: "The ask was cancelled by an Owner or Admin.",
      post_deleted: "The ask was cancelled: its post was deleted.",
    } as Readonly<Record<string, string>>,
    cancelled: "The ask was cancelled.",
    noAnswer: (wait: string, until: string) =>
      `No answer in ${wait}. The ask stays open in Beepy until ${until}.`,
    stopped: (until: string) => `Stopped waiting. The ask stays open in Beepy until ${until}.`,
  },
  run: {
    args: {
      command: "The command to run and its arguments, after --",
    },
    options: {
      title: "Title of the card (default: the program and its subcommand, such as npm run deploy)",
      runKey: "Your id for the run; a run still running with the same key is continued",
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
    channelByName: (name: string) =>
      `The channel "${name}" is looked up by its name when this is sent.`,
    channelImplied: "Without --channel: the key's only channel (more channels need --channel).",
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
    unreachableHint: "Check your connection, then run",
    statusCommand: "beepy status",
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
    ask_question_missing: "The ask needs answers: --confirm, 2 to 4 --option, or --allow-text.",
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
    text_too_long_hint: 'Longer text fits in the body: beepy send "<title>" --body @file.',
    event_invalid: "--event takes up to 64 characters.",
    collapse_key_invalid: "--collapse-key takes up to 128 characters.",
    channel_name_invalid: "--channel takes a channel id, or a name of 1 to 60 characters.",
    options: "Options:",
    fieldError: (field: string, message: string) => `${field}: ${message}`,
    hints: {
      send_not_found: "The channel does not exist, or this key does not reach it.",
      resolve_not_found:
        "A key resolves only the posts it sent, unless it may resolve or trash any post.",
      insufficient_scope: "Change the key's permissions in the web panel, or use another key.",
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
