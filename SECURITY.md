# Security policy

## Supported versions

Security fixes are released for the latest version of `@beepyio/cli` and `@beepyio/sdk`. Until 1.0, only the newest minor
version receives fixes, so please upgrade before reporting.

## Reporting a vulnerability

Please do not report security problems in public issues, discussions or pull requests.

Report them privately through GitHub instead: open the **Security** tab of this repository and choose **Report a vulnerability**
([GitHub private vulnerability reporting](https://docs.github.com/en/code-security/security-advisories/guidance-on-reporting-and-writing-information-about-vulnerabilities/privately-reporting-a-security-vulnerability)).

A useful report includes:

- the affected package and version (`beepy --version`),
- the steps or a proof of concept that shows the problem,
- what an attacker could do with it.

We will confirm that we received your report, keep you informed while we work on a fix, and publish a security advisory when the
fix is released. Tell us if you would like to be credited in it.

This policy covers the code in this repository. If you are not sure whether a problem is in the CLI or in the Beepy service,
report it here anyway.

## If an API key leaked

Revoke the key in the Beepy web dashboard right away and make a new one. `beepy` never prints a key in full and never sends it
anywhere but the Beepy API address it is configured for.
