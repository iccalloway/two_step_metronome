# Two-Step Metronome

A single-page two-step (quick-quick-slow-slow) metronome with tap tempo and a YouTube player.
All of it lives in `public/index.html`: plain HTML, CSS and JavaScript, no build step.

## Layout

```
public/index.html    the app
nginx.conf           static file server config (port 8080, /healthz)
Dockerfile           nginx (non-root) image serving public/
compose.yaml         runs the container, bound to 127.0.0.1:8771
Caddyfile.example    reverse-proxy block for the server's Caddy
```

## Run locally without Docker

YouTube embeds don't work from a `file://` page, so serve it over HTTP:

```bash
python3 -m http.server 8771 --directory public
```

Then open http://localhost:8771.

## Deploy

On the server, from this folder:

```bash
docker compose up -d --build
```

Add the block from `Caddyfile.example` to Caddy's config (with your domain) and reload Caddy:

```bash
sudo systemctl reload caddy
```

To ship a change, copy the updated files to the server and run `docker compose up -d --build` again.

Health check: `curl http://127.0.0.1:8771/healthz` should print `ok`.

## Notes

- The page must be served over HTTPS (Caddy handles this) or localhost. The YouTube player and
  audio both work there, and YouTube needs the page's origin in the Referer header, which the
  nginx config keeps.
- If Caddy runs in Docker rather than on the host, see the comments at the bottom of `compose.yaml`.
