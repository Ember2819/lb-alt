# Install Pierkit on one VM

The server checkout lives on the VM. Developers and agents install the CLI from your server and work from their own machines. They need network access to your domain and a credential. They do not need SSH or Docker access.

## 1. Prepare the VM

For light use, start with a Debian 13 or Ubuntu 24.04 LTS VM, **1 vCPU, 1 GiB RAM**, a bridged NIC with a stable address, and 20 GiB or more of local SSD storage. Run Docker inside the VM. Keep SQLite on local storage with filesystem locking. Plan extra disk for builds, releases, exports, logs, backups and upgrades. Set the correct system time. Enable guest startup on boot in Proxmox if desired.

**Trying a very small VM?** One Debian 13 test VM with 1 vCPU, 512 MiB of RAM and no swap served 12 small to-do apps through a single worker slot. They can take turns because each app stores its data on disk. Allow more RAM for builds, upgrades, file uploads, large responses, or other services on the same machine. A single long action can delay other apps. For heavier use, start with 2 vCPUs and 4 GiB.

There is no sizing prompt. The installer detects RAM, and the runtime adapts to available memory and CPU limits. If you resize the VM, run `sudo ./pierkit restart` after boot. In **Server settings**, refresh to see busy, idle and waiting counts. See [resource allocation](operations.md#resource-allocation) for optional limits.

```sh
sudo apt-get update
sudo apt-get install -y git ca-certificates
git clone https://github.com/Ember2819/lb-alt.git pierkit
cd pierkit
```

Private repositories require an authorized Git credential or SSH key. Keep the checkout under a trusted administrator's control. The installer runs as root. It uses the Docker repository for [Debian](https://docs.docker.com/engine/install/debian/) or [Ubuntu](https://docs.docker.com/engine/install/ubuntu/) and checks the repository signing key before enabling it. With Docker already installed, supply a working modern Docker Engine and Compose plugin with `up --wait`, `start --wait` and healthcheck `start_interval` support. Use the official Docker packages if a distro release is too old.

Allow outbound DNS and HTTPS to fetch Docker images, npm packages, certificates and hosted email APIs. The VM needs outbound access to the selected mail relay if you choose SMTP. No inbound mail ports are needed. Set a firewall on the upstream router or Proxmox too. Review [Docker's packet filtering rules](https://docs.docker.com/engine/network/packet-filtering-firewalls/) when using published container ports.

## 2. Pick a domain

| Domain entered in the installer | DNS record in the `example.com` zone | Console                    | Example app                 |
| ------------------------------- | ------------------------------------ | -------------------------- | --------------------------- |
| `apps.example.com`              | `*.apps`                             | `console.apps.example.com` | `requests.apps.example.com` |
| `example.com`                   | `*`                                  | `console.example.com`      | `requests.example.com`      |

Create an A record pointing at the public address of your VM or NAT gateway. Add AAAA only if the same service is reachable on IPv6. Existing exact records take priority over a wildcard. Keep the main site's apex record. Pick a dedicated subdomain to avoid conflicts with existing services. Apps on sibling hosts share the browser's notion of a site. Never put unrelated sensitive parent-domain cookies within reach of app hosts.

For LAN-only use, add a wildcard with the VM's private address in your local DNS resolver. For example, a dnsmasq resolver can serve `address=/apps.example.com/192.168.1.40`. Give clients that DNS resolver via DHCP or VPN. A hosts file cannot implement wildcard DNS. For public access from inside a NAT, use a resolver override or NAT reflection if needed.

Check both addresses from a machine that will use the service.

```sh
getent ahosts console.apps.example.com
getent ahosts anything.apps.example.com
```

### Public TLS

Choose `public` to use [Caddy's automatic HTTPS](https://caddyserver.com/docs/automatic-https). Forward TCP 80 and 443 to the VM. UDP 443 is optional for HTTP/3. Keep DNS records in DNS-only mode during setup. Caddy checks the internal host allowlist before requesting a certificate. It issues an individual certificate on first use for each known hostname. The first visit can take longer. Public certificate issuance can expose hostnames in transparency logs and is subject to CA rate limits. For large preview volumes or existing wildcard certificates, use your own proxy.

### Internal TLS

Choose `internal` for a private CA and no public inbound connectivity. After installation export the public certificate on the VM.

```sh
sudo ./pierkit ca > pierkit-ca.crt
openssl x509 -in pierkit-ca.crt -noout -fingerprint -sha256
```

Copy the certificate over a trusted channel. Verify the fingerprint before installing it in the trust store of each client that will use the apps. A trusted CA can issue certificates for other sites, so protect the VM and its backups. On Debian or Ubuntu clients, for example, use these commands.

```sh
sudo install -m 0644 pierkit-ca.crt /usr/local/share/ca-certificates/pierkit-ca.crt
sudo update-ca-certificates
export NODE_EXTRA_CA_CERTS="$PWD/pierkit-ca.crt"
```

Set `NODE_EXTRA_CA_CERTS` in the agent process environment as well, pointing to the absolute certificate path. Some browsers have separate certificate stores. Keep certificate verification enabled. Never distribute the private key.

### External TLS

Choose `external` for an existing HTTPS proxy **on the same host**. Pierkit binds the app service to `127.0.0.1:8787`. Terminate TLS on the proxy, handle redirects and certificates there, preserve the original hostname, and overwrite `X-Pierkit-IP` with the actual client address. Allow uploads up to 20 MiB, long-lived event streams and unbuffered responses. The application expects the browser's default HTTPS port. Never expose ports 8787 or 8788 directly to the Internet.

Example Nginx block for a wildcard certificate already managed by the operator follows. Adjust certificate paths and configure HTTP redirects and renewals separately.

```nginx
server {
    listen 443 ssl;
    server_name *.apps.example.com;
    ssl_certificate /etc/ssl/pierkit/fullchain.pem;
    ssl_certificate_key /etc/ssl/pierkit/privkey.pem;
    client_max_body_size 20m;
    location / {
        proxy_pass http://127.0.0.1:8787;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Pierkit-IP $remote_addr;
        proxy_set_header Connection "";
        proxy_buffering off;
        proxy_read_timeout 120s;
    }
}
```

If a CDN or another trusted proxy precedes Nginx, configure trusted client IP extraction before setting the header. Proxy and certificate configuration for each custom domain are also your responsibility in this mode.

## 3. Choose one email provider

### WorkOS Magic Auth (default)

This is the shortest setup for hosted email authentication. The same WorkOS environment serves every hostname. Pierkit handles app permissions and issues its own host-specific session after successful verification.

1. Open the [WorkOS dashboard](https://dashboard.workos.com). Use a dedicated project and a production environment for regular use.
2. Enable [Magic Auth](https://workos.com/docs/authkit/magic-auth) and allow new users to sign up with email. Leave [email delivery](https://workos.com/docs/email) set to WorkOS. Enabling custom-code email delivery requires a separate integration.
3. Copy the client ID (`client_…`) and secret API key (`sk_…`) from that environment. The installer reads the key without echoing it. It checks access to the users API without sending a message.
4. Sign in once through the console to verify creation, delivery and verification of a real six-digit code. Check spam, provider logs and `sudo ./pierkit logs app` if delivery fails.

[AuthKit currently includes the first million monthly active users free](https://workos.com/authkit). Check current pricing, [rate limits](https://workos.com/docs/reference/rate-limits) and abuse controls for your traffic. WorkOS's default sender works without your own mail domain. Paid branding or custom domain add-ons are optional. All login addresses authorized by Pierkit are sent to WorkOS. WorkOS can create user records. Pierkit supports the direct [create code](https://workos.com/docs/reference/authkit/magic-auth) and [authenticate](https://workos.com/docs/reference/authkit/authentication) flow. Additional provider challenges like mandatory MFA or organization selection need a different integration. An incomplete challenge never grants access.

### Resend

Choose option 2 if you want emails from your own domain. [Verify a sending domain](https://resend.com/domains), create a sending-only key for it, and enter a sender like `login@notify.example.com` and the `re_…` key. Pierkit creates and checks codes and uses the [Resend API](https://resend.com/docs/api-reference/emails/send-email) for delivery. The [free plan](https://resend.com/pricing) has daily and monthly sending limits. A restricted key may prevent the installer from listing domains. Complete a real login to verify sender access.

### SMTP relay

Choose option 3 to use a mail provider's existing SMTP service. Port 465 defaults to implicit TLS. Other ports require STARTTLS. The relay must be reachable from the app container. Its `localhost` refers to the container. Use the provider's SMTP credentials and an approved sender.

You can switch providers later using `sudo ./pierkit email`. It checks the new configuration before replacing the file and recreating services. The master key and app data stay in place. Complete a fresh sign-in and revoke the old provider credentials once the new flow works.

## 4. Install and verify

```sh
sudo ./install.sh
sudo ./pierkit status
sudo ./pierkit doctor
```

The checkout's `./pierkit` is the **server administration script**. The npm command `pierkit` is the **developer CLI**. You can keep both on the same machine. Server commands use a fixed Compose project called `pierkit`, one installation per VM. Services restart after a reboot. Setup persists outside Git under `/var/lib/pierkit`.

Visit the printed console address. Use your administrator email and the latest code. Create a Team inbox, open it, sign in again and add a request. Try the URL in a signed-out browser. Confirm that only permitted addresses receive a code. Check the [agent instructions](../templates/AGENTS.md) and take your first [backup](operations.md#backup-and-restore).

### Non-interactive configuration

Copy [the sample](../deploy/host.example.json) to a protected file outside Git, replace both placeholders and set your DNS names and administrators. Omit `key` on first install. The installer generates it once.

```sh
sudo install -m 0600 deploy/host.example.json /root/pierkit-install.json
sudoedit /root/pierkit-install.json
sudo ./install.sh --config /root/pierkit-install.json
```

The live configuration is `/var/lib/pierkit/config/host.json`. Remove the temporary input securely after setup. Use exactly one of the three provider objects. Replace the `workos` entry with one of the following for an alternate provider.

```json
{ "resend": { "apiKey": "re_REPLACE_ME", "from": "login@notify.example.com" } }
```

```json
{
  "smtp": {
    "host": "smtp.example.com",
    "port": 587,
    "user": "mailer",
    "password": "REPLACE_ME",
    "from": "login@example.com"
  }
}
```

On subsequent installs the live configuration is preserved. If the initial key check fails, fix the configuration with `sudoedit` or `sudo ./pierkit email` and rerun `sudo ./install.sh`. Use `--skip-email-check` only when intentionally deferring preflight. It does not bypass authentication. If DNS or HTTPS setup is pending, `sudo ./pierkit token` can issue a private builder credential for use once the console is reachable.

## Optional Google sign-in

Create a [Google web OAuth client](https://developers.google.com/identity/openid-connect/openid-connect) with the exact redirect URI `https://console.apps.example.com/_pk/google/callback`. Add a `google` object with `clientId` and `clientSecret` to the live configuration and run `sudo ./pierkit restart`. This single callback serves the console and every app. The flow binds a short-lived handoff to the browser where it began. Only verified Gmail and matching Google Workspace addresses are accepted. Others can still use email codes. The same access rules apply.

## Custom domains

Every app already has a working wildcard subdomain. To attach a second hostname outside the installation domain, use the app's Settings page or an administrator login.

```sh
pierkit domains add tools.example.org requests
pierkit domains status tools.example.org requests
pierkit domains list requests
```

Create the returned CNAME and TXT records, then run `status` to verify. The proof under `_pierkit.tools.example.org` must match. Caddy can then serve that hostname. Each hostname requires its own sign-in. Keep control of the DNS records and remove aliases before retiring a domain with `pierkit domains remove tools.example.org requests`.
