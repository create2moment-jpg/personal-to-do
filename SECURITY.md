# Security policy

Personal OS runs on your own computer and keeps your data there. Please report suspected
vulnerabilities privately so that they can be fixed before they are public.

## Reporting

- Preferred: use GitHub's **private vulnerability reporting** — on the repository open
  *Security → Report a vulnerability*.
- If that is not available to you, open an issue titled "Security: please contact me" **without
  technical details**, and a maintainer will arrange a private channel.

Please include the version (`ppos --version`), what you did, what you expected and what happened.
Never include real personal data, backup archives or your API token.

## Supported versions

Only the latest release receives security fixes.

## Scope and design

The protections (local token, Host/Origin checks, pairing link, Content-Security-Policy, locked
content, encrypted backups) and the risks we accept are described in
[docs/threat-model.md](docs/threat-model.md). Reports about exposing the app to a network
without TLS, or about other programs running as the same user reading your data folder, are
known limitations rather than vulnerabilities.
