# Orbit Chat website

Temporary address: https://mag-sh-1.github.io/orbit-chat-site/

This is a small static loader hosted on GitHub Pages. Each time it opens, it reads the current Orbit Chat bootstrap and chunk list from the AppLoader of the configured Xahau account, assembles the base-99 encoded chunks from one validated ledger, verifies the SHA-256 hash, decompresses the gzip data, and runs the app in the top-level page.

If the hash does not match because a new version is being published, the loader waits and retries. The last verified version is cached for offline use. This repository does not contain a copy of the app or any wallet data.

The app's login and chat history persist in this origin's localStorage and IndexedDB. Moving to a different domain creates a separate storage origin, so users need to log in again there.

No build step is required. GitHub Pages publishes the root of the `main` branch.

## Network

Edit `ORBIT_NETWORK` in `config.js`. The default is `"testnet"` (21338).

To switch to mainnet:

1. Publish the Orbit Chat app to a mainnet app account, with the app itself configured for mainnet.
2. Set `networks.mainnet.appAccount` in `config.js`.
3. Set `ORBIT_NETWORK` to `"mainnet"` (21337), then commit and push.

The testnet loader uses `https://xahau-test.net`, with `https://rpc.xahau-test.net` and `wss://xahau-test.net` as fallbacks.

## Custom domain: orbitchat.space

Do this only after buying the domain. A `CNAME` file has intentionally not been added yet, so the temporary github.io address remains usable.

At Porkbun, open the domain's DNS records, remove any conflicting parking, URL-forwarding, or existing records for the same hosts, and add:

| Type | Host | Value | TTL |
| --- | --- | --- | --- |
| A | `@` (blank host at Porkbun) | `185.199.108.153` | 600 |
| A | `@` (blank host at Porkbun) | `185.199.109.153` | 600 |
| A | `@` (blank host at Porkbun) | `185.199.110.153` | 600 |
| A | `@` (blank host at Porkbun) | `185.199.111.153` | 600 |
| AAAA | `@` (blank host at Porkbun) | `2606:50c0:8000::153` | 600 |
| AAAA | `@` (blank host at Porkbun) | `2606:50c0:8001::153` | 600 |
| AAAA | `@` (blank host at Porkbun) | `2606:50c0:8002::153` | 600 |
| AAAA | `@` (blank host at Porkbun) | `2606:50c0:8003::153` | 600 |
| CNAME | `www` | `mag-sh-1.github.io` | 600 |

Recommended before pointing DNS: verify domain ownership under GitHub account Settings → Pages, using the TXT record GitHub provides. This protects against domain takeover.

Then add the domain to the site:

1. Create a file named `CNAME` in the root of this repository containing exactly `orbitchat.space`:
   ```sh
   echo orbitchat.space > CNAME
   git add CNAME
   git commit -m "Connect orbitchat.space"
   git push origin main
   ```
   Alternatively, enter `orbitchat.space` under the repository's Settings → Pages → Custom domain.
2. After GitHub issues the certificate, enable **Enforce HTTPS** in Settings → Pages.
3. Open https://orbitchat.space/. GitHub Pages will redirect the old github.io address and the `www` subdomain to the custom domain.

See [GitHub's custom domain documentation](https://docs.github.com/en/pages/configuring-a-custom-domain-for-your-github-pages-site/managing-a-custom-domain-for-your-github-pages-site).
