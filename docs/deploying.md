# Deploying

One Blindfold is for one person. Whoever has the key sees all results and can use all connections. For a team, run one for each person.

## Docker

The [README](../README.md#run-it-on-a-server) shows Docker Compose with Caddy. To use your own proxy, run only Blindfold:

```sh
docker run -d --name blindfold --restart unless-stopped \
  -p 127.0.0.1:4321:4321 -v blindfold:/data \
  -e BLINDFOLD_PUBLIC_URL=https://blindfold.example.com \
  ghcr.io/withwillowai/blindfold-mcp
```

The image has Node.js, so servers that run with `npx` work. For anything else, such as Python, make your own image from this one.

## Without Docker

```ini
# /etc/systemd/system/blindfold.service
[Unit]
Description=Blindfold
After=network-online.target
Wants=network-online.target

[Service]
User=blindfold
Environment=BLINDFOLD_PUBLIC_URL=https://blindfold.example.com
Environment=BLINDFOLD_HOME=/var/lib/blindfold
StateDirectory=blindfold
ExecStart=/usr/bin/npx -y blindfold-mcp start --no-open
Restart=on-failure

[Install]
WantedBy=multi-user.target
```

To print your sign-in link, run `blindfold-mcp open --no-open` as the same user with the same `BLINDFOLD_HOME` and `BLINDFOLD_PUBLIC_URL`.

## The proxy

- Use HTTPS. Blindfold refuses a public address without it.
- Pass the original `Host` header. Blindfold answers only to the name in `BLINDFOLD_PUBLIC_URL`.
- Use exactly one proxy in front. Rate limits use the visitor's address from the last `X-Forwarded-For` entry.
- Don't buffer responses. The page and MCP both use event streams. In nginx: `proxy_buffering off;`.
- Give Blindfold its own subdomain. It doesn't work under a path.

## Keys, backups and updates

- `config.json` and `secrets.json` in the data folder are all there is to back up. They hold keys and tokens in plain text, readable by their owner only, so protect the backup too.
- To replace your key, set `BLINDFOLD_KEY`, or delete `userKey` from `secrets.json` and restart. Everyone is signed out.
- To replace the agent key, use the **Agents** page.
- An update restarts Blindfold, which deletes the results. Agents reconnect by themselves.
- `GET /healthz` answers when the server is up.
