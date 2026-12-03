# Security Policy

## Reporting a vulnerability

Use a [private GitHub security advisory](https://github.com/enerBydev/nix-super-skill/security/advisories/new). Do not open a public issue for an exploitable vulnerability.

Include the affected version or commit, reproduction steps, impact, and a minimal proof of concept. Remove real credentials and private data from all attachments. Do not run destructive tests against systems you do not own.

## Scope

Relevant areas include Nix process execution, REST authentication and authorization, MCP transports, release workflows, OIDC/Trusted Publishing, dependency supply chain, and accidental disclosure of private documentation or secrets.

The Nix build sandbox is not a general security boundary for `nix run`, impure evaluation, or system configuration changes. REST must not be exposed to an untrusted network without authentication and external network controls.

## Supported code

Security review applies to maintained code on `main` and fixes are integrated into `develop` according to the GitFlow policy. There is currently no published npm package and no formal response-time service-level agreement. Publication remains paused until its separate bootstrap and verification are complete.
