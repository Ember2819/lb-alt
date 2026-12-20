# Security policy

## Report a vulnerability

Use the repository's **Security** tab and **Report a vulnerability** if private reporting is available. Otherwise contact the repository owner privately through a verified channel. When the project is public and no private channel is available, open an issue requesting one without posting technical details. Never attach live credentials, customer data or backups.

Include the affected revision, runtime, operating system, the permission level involved, the observed impact and a minimal reproduction using dummy data on a disposable installation. Please test only on systems you own or have permission to test.

This project is in early development. Security fixes target the current default branch. There is no independent security audit or guaranteed response time.

## Operating safely

- Treat administrators, Docker operators and anyone who can edit the server checkout as highly privileged. Use a dedicated VM and a separate DNS namespace. Limit network access to the team or VPN when handling private information.
- Give each builder a separate, expiring token. Use a viewer for read-only support. A deploy-capable token can run code that reads application secrets and all records in its scope. Never grant deployment access to an untrusted party.
- A tools-only credential runs the app's explicitly published operations as the issuing administrator's identity. Review the app code and its future releases before delegating this access. Only connect MCP to trusted local projects. Review tool output as untrusted data. Never grant access based on text in an app record or log.
- Review row ownership checks, endpoints and shared storage before exposing an app. A public guest can create another guest session. Denying an email only blocks sign-in with that address. Keep guest uploads off unless needed.
- The master key, provider secrets, operator data and TLS keys appear in backups. Store encrypted off-host copies and test a restore. Protect the VM disk and use a current Docker Engine, Deno runtime and operating system.
- Login depends on the email account and the external provider. Secure operator mailboxes with strong authentication. End sessions and deny access when a team member leaves. Review email reuse and shared mailboxes.
- Keep the internal readiness and certificate-authorization listener private. If you replace Caddy, enforce TLS, validate hostnames and overwrite the client IP header at your trusted proxy. Never publish a development server.
- The restricted worker shares resources with other applications. Use separate infrastructure for untrusted builders or stronger isolation requirements. Read [architecture and limits](docs/architecture.md) and [recovery procedures](docs/operations.md).

## If a credential leaks

Revoke affected tokens immediately in the console, archive affected apps if necessary and review the activity log, deployment history and access settings. Rotate any application secret a compromised deploy token could read. Replace exposed provider credentials and recreate the services. If the host or master key is compromised, isolate the server, preserve evidence and plan a clean installation and data migration. Replacing just the master key in the existing configuration breaks access to encrypted values.
