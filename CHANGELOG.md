# Changelog

## [0.3.0](https://github.com/beepyio/beepy-cli/compare/v0.2.1...v0.3.0) (2026-12-29)


### Features

* **cli:** beepy agent hook asks on the phone before Claude Code runs a command, and lets only that command run ([5088278](https://github.com/beepyio/beepy-cli/commit/5088278e1779151f98fa2fd0cbe8953fae78f0f8))
* **sdk:** details on an ask, and approvedFor for a yes to exactly the command and the place that you name ([5088278](https://github.com/beepyio/beepy-cli/commit/5088278e1779151f98fa2fd0cbe8953fae78f0f8))
* show exactly what a yes starts, and start only that ([#16](https://github.com/beepyio/beepy-cli/issues/16)) ([5088278](https://github.com/beepyio/beepy-cli/commit/5088278e1779151f98fa2fd0cbe8953fae78f0f8))


### Bug fixes

* **cli:** end also behind a proxy that never answers ([5088278](https://github.com/beepyio/beepy-cli/commit/5088278e1779151f98fa2fd0cbe8953fae78f0f8))
* **cli:** let a Ctrl-C count also while the terminal is asked for its colour ([5088278](https://github.com/beepyio/beepy-cli/commit/5088278e1779151f98fa2fd0cbe8953fae78f0f8))
* **cli:** let a Ctrl-C in the same moment as the Approve always count ([5088278](https://github.com/beepyio/beepy-cli/commit/5088278e1779151f98fa2fd0cbe8953fae78f0f8))
* **cli:** wait the whole time for a terminal's answer on a busy computer ([5088278](https://github.com/beepyio/beepy-cli/commit/5088278e1779151f98fa2fd0cbe8953fae78f0f8))

## [0.2.1](https://github.com/beepyio/beepy-cli/compare/v0.2.0...v0.2.1) (2026-12-28)


### Bug fixes

* **cli:** cancel the ask when Ctrl-C stops the wait ([4d5c051](https://github.com/beepyio/beepy-cli/commit/4d5c0516f192fa1886e7ee0ed88ac86921a3984b))
* **cli:** end the ask when the command stops waiting ([4d5c051](https://github.com/beepyio/beepy-cli/commit/4d5c0516f192fa1886e7ee0ed88ac86921a3984b))
* **cli:** never take an answer from before the run for a yes ([#11](https://github.com/beepyio/beepy-cli/issues/11)) ([4d5c051](https://github.com/beepyio/beepy-cli/commit/4d5c0516f192fa1886e7ee0ed88ac86921a3984b))

## [0.2.0](https://github.com/beepyio/beepy-cli/compare/v0.1.3...v0.2.0) (2026-12-23)


### Features

* **sdk:** add @beepyio/sdk/testing, a fake Beepy for tests ([7386ea0](https://github.com/beepyio/beepy-cli/commit/7386ea0d0e5dbc0fea0b3a7292696224bbf13348))
* **sdk:** check webhook signatures with Webhook ([7386ea0](https://github.com/beepyio/beepy-cli/commit/7386ea0d0e5dbc0fea0b3a7292696224bbf13348))
* **sdk:** read, list, cancel and call any operation ([7386ea0](https://github.com/beepyio/beepy-cli/commit/7386ea0d0e5dbc0fea0b3a7292696224bbf13348))


### Bug fixes

* **cli:** exit 0 from ask --option and --allow-text only on an answer the question allows ([7386ea0](https://github.com/beepyio/beepy-cli/commit/7386ea0d0e5dbc0fea0b3a7292696224bbf13348))
* **cli:** keep calls to localhost off a proxy ([7386ea0](https://github.com/beepyio/beepy-cli/commit/7386ea0d0e5dbc0fea0b3a7292696224bbf13348))
* **cli:** logout says a key is revoked only when the API did, and else keeps it ([7386ea0](https://github.com/beepyio/beepy-cli/commit/7386ea0d0e5dbc0fea0b3a7292696224bbf13348))
* **cli:** name an ask that may still be open when the wait fails ([7386ea0](https://github.com/beepyio/beepy-cli/commit/7386ea0d0e5dbc0fea0b3a7292696224bbf13348))
* **cli:** never exit 0 from ask when what came back is not an answer ([7386ea0](https://github.com/beepyio/beepy-cli/commit/7386ea0d0e5dbc0fea0b3a7292696224bbf13348))
* **sdk:** end every call and every wait at its time limit, also with your own fetch ([7386ea0](https://github.com/beepyio/beepy-cli/commit/7386ea0d0e5dbc0fea0b3a7292696224bbf13348))
* **sdk:** leave the value of a refused baseUrl out of the error ([7386ea0](https://github.com/beepyio/beepy-cli/commit/7386ea0d0e5dbc0fea0b3a7292696224bbf13348))
* **sdk:** replayed tells of an earlier call, never of the SDK's own second try ([7386ea0](https://github.com/beepyio/beepy-cli/commit/7386ea0d0e5dbc0fea0b3a7292696224bbf13348))
* **sdk:** take only Beepy's own answer for an approval or a revoked key ([7386ea0](https://github.com/beepyio/beepy-cli/commit/7386ea0d0e5dbc0fea0b3a7292696224bbf13348))

## [0.1.3](https://github.com/beepyio/beepy-cli/compare/v0.1.2...v0.1.3) (2026-12-22)


### Bug fixes

* **cli:** answer the messages an agent sends the moment beepy mcp starts ([d4ab61d](https://github.com/beepyio/beepy-cli/commit/d4ab61dbe38899515e562bbe40b81555c744303d))

## [0.1.2](https://github.com/beepyio/beepy-cli/compare/v0.1.1...v0.1.2) (2026-12-22)


### Bug fixes

* **cli:** keep the key out of errors, say for whom beepy mcp acts and end it on the server ([615c63a](https://github.com/beepyio/beepy-cli/commit/615c63a0cd5929f0bb3d367635440ba1475ad18a))
* **cli:** name the right plan limits in the agent skill and the reference ([eb3fbab](https://github.com/beepyio/beepy-cli/commit/eb3fbab3986f8c796459fee2708eb6f8f9faac3b))

## [0.1.1](https://github.com/beepyio/beepy-cli/compare/v0.1.0...v0.1.1) (2026-12-20)


### Bug fixes

* **cli:** ignore a failed stdin write when a program exits before reading it ([#5](https://github.com/beepyio/beepy-cli/issues/5)) ([4cb7e8d](https://github.com/beepyio/beepy-cli/commit/4cb7e8dec67b8796481eae6f18463e4f3c85e427))

## 0.1.0 (2026-12-20)


### Features

* add a test build for trying a change before a release ([ab22230](https://github.com/beepyio/beepy-cli/commit/ab2223002618a91fd048be495fac80b293184ddb))
* add the release pipeline dry run and the daily update notice ([3e120c8](https://github.com/beepyio/beepy-cli/commit/3e120c827ffd05b519371ef63a3e6a04fcf87f19))
* **agent:** beepy agent setup and status install the Beepy skill and beepy mcp into Claude Code, Cursor and Codex ([4d6a208](https://github.com/beepyio/beepy-cli/commit/4d6a2082562cc209c380b8f11b2603724f798a8d))
* **cli:** add --dry-run to send, resolve, ask and run ([4901e9d](https://github.com/beepyio/beepy-cli/commit/4901e9d21cd5e3f48c89a70ca52335101e7f6115))
* **cli:** add ask with --wait and --confirm ([ce746c1](https://github.com/beepyio/beepy-cli/commit/ce746c12de7bf244ae8d0bcddba5aeaddcae4314))
* **cli:** add login, logout, whoami and status commands ([48a8534](https://github.com/beepyio/beepy-cli/commit/48a8534c843b9e0098952cd70830f601e7a52d6a))
* **cli:** add run to wrap a command ([38141db](https://github.com/beepyio/beepy-cli/commit/38141db79a3b845e1e54b3856e48bfbe46282ca0))
* **cli:** add send and resolve commands ([f9493c4](https://github.com/beepyio/beepy-cli/commit/f9493c41c12d8fd38ef9a059391e6e5ba0067f56))
* **cli:** agent remove, quiet and debug switches, proxy support, mcp disconnect, shell completion; SDK package checks ([80d4fb0](https://github.com/beepyio/beepy-cli/commit/80d4fb02cfd86fd37d17b4f103ca044c251dba96))
* **cli:** browser return page in the Beepy look with Terms, Privacy and Help links ([64e43ec](https://github.com/beepyio/beepy-cli/commit/64e43ec779735e86fbbf5f15d7c458fbecf3b793))
* **cli:** calm colour roles, background detection and a dots-only wait pulse ([8540250](https://github.com/beepyio/beepy-cli/commit/85402505da32c7939a50303ac401d007bacc92a7))
* **cli:** profiles for several workspaces and a default channel per profile ([9278661](https://github.com/beepyio/beepy-cli/commit/927866168b9ef0d66fbd5d01ae237c6dc26c154b))
* **mcp:** beepy mcp local server with browser consent; use 'web dashboard' in CLI copy ([22adb11](https://github.com/beepyio/beepy-cli/commit/22adb11a25ca2a63b6db93760e211a83d4cc4937))
* **sdk:** resource methods, idempotency keys, retries, waitForAnswer and typed errors; the CLI uses them ([eb762b8](https://github.com/beepyio/beepy-cli/commit/eb762b8546380adac9f7413da0c5a30149ad3434))


### Bug fixes

* **ci:** pass npm the release tarballs as ./ paths ([58460b4](https://github.com/beepyio/beepy-cli/commit/58460b49d0090c4e5c0ab64e2c702e5b95fb2b2d))
* **cli:** agent remove takes out the empty folders setup made, proxy failures in plain words, public API contract re-synced ([9524972](https://github.com/beepyio/beepy-cli/commit/952497273cf78bff1874e3de6cba222108d6d336))
* **cli:** agent setup edits only its own MCP entry, current skill and API contract, deepest fetch-failure cause ([29424cc](https://github.com/beepyio/beepy-cli/commit/29424cc341071bb735614ba01b2502267beff0b5))
* **cli:** an HTTP proxy that asks for a sign-in reads as such ([67aac6a](https://github.com/beepyio/beepy-cli/commit/67aac6abe1628f08f8cce310162e4ba42da21edb))
* **cli:** anymore and create a key in three error texts ([7d314a2](https://github.com/beepyio/beepy-cli/commit/7d314a2cd2940ddd3f8f27707d7e95c218a54dab))
* **cli:** ask --confirm exits 0 only on Approve, and the SDK gets approved() ([ba2a6b1](https://github.com/beepyio/beepy-cli/commit/ba2a6b136cd019dff6d641f5bd91ab64e4366768))
* **cli:** ask reads stdin only for --body, example in ask errors, login --new help, contract sync by file ([83e77d4](https://github.com/beepyio/beepy-cli/commit/83e77d4374c341feacff34830ee71e46ee5e2584))
* **cli:** beepy run on Windows starts programs without a second cmd.exe parse ([de85c64](https://github.com/beepyio/beepy-cli/commit/de85c6477512284ae731042e8d91bf31c850232f))
* **cli:** check the config folder on every read and keep only valid profile names ([e042a5b](https://github.com/beepyio/beepy-cli/commit/e042a5b29e9522bab36da0f5170d8357c14f7eed))
* **cli:** file, terminal and HTTP hygiene, and a green CI on Node 24 ([aa0bff3](https://github.com/beepyio/beepy-cli/commit/aa0bff3c10cd3db642f7a878fb8046fb80014ed3))
* **cli:** mask secret shapes in --tail, cap beepy mcp at 8 calls, ship npm-shrinkwrap.json ([5972dbd](https://github.com/beepyio/beepy-cli/commit/5972dbd1b12d58aa6278280bde852dacda84e197))
* **cli:** polish highlights, whoami, wait mark, duplicates and stdin ([5785fe3](https://github.com/beepyio/beepy-cli/commit/5785fe36c79f966d7f73f3a61d7d646609bb5662))
* **cli:** ready the CLI and SDK for the public release: plain 0.1.0 on latest, README and npm pages, US spelling, short usage errors, help links ([4c3bda9](https://github.com/beepyio/beepy-cli/commit/4c3bda98069928f505cc3e8d0624d34e376fbc6e))
* **cli:** refuse more than 5 tags, keychain save times out after 10 s with a clear file fallback, ask --confirm --wait keeps stdout for the result, clearer usage error titles, glossary channel wording ([b984427](https://github.com/beepyio/beepy-cli/commit/b9844274b4630cad045fc2d71ea44a1079b81f36))
* **cli:** the sign-in listener forwards only a secret one-time link ([b02d7f6](https://github.com/beepyio/beepy-cli/commit/b02d7f6079c15d4ce494163dce95554f520103b6))
* **cli:** usage errors print JSON with --json, help and Homebrew description name the Beepy app, tests wait on state ([bdc1fd7](https://github.com/beepyio/beepy-cli/commit/bdc1fd791ddbf20da7510db32d62b175bcebb914))
* **cli:** Windows support: key in the Credential Manager, missing program exits 127, Windows-aware tests; README badges and layout ([b6f7248](https://github.com/beepyio/beepy-cli/commit/b6f72482139662c766fb7b3ad7965b7803f39226))
* Hugsy as the sample company, wider contract guard, deterministic slow-start test, short README with what Beepy is and is not ([abbd70f](https://github.com/beepyio/beepy-cli/commit/abbd70f7199608d49faf43b0000cc57a7ad33fa6))
* **sdk:** the openapi guard reads x- values, plural decisions and review ids like the backend check ([158765c](https://github.com/beepyio/beepy-cli/commit/158765c3fd2dd0d4df1a0cbd1419b3d3279abf6d))
