# Running without Home Assistant (Docker)

The add-on image also runs on its own, on any machine with Docker: a home server, a NAS, a
Raspberry Pi or a small VPS. You get the Discord bot and the WebUI. Smart devices only show up as
Home Assistant entities if you also point it at an MQTT broker that Home Assistant uses.

The image is multi-arch (amd64 and aarch64): `ghcr.io/karliskocins/addon-rustplusplus`.

## 1. Create a Discord bot

Follow [Step 1 of the installation guide](installation.md#step-1-create-a-discord-bot) to create the bot and copy its
**Client ID** and **Token**.

## 2. Start it with Docker Compose

Create a folder with this `docker-compose.yml`:

```yaml
services:
  rustplusplus:
    image: ghcr.io/karliskocins/addon-rustplusplus:latest
    container_name: rustplusplus
    restart: unless-stopped
    ports:
      - "3001:3001"        # WebUI
    volumes:
      - ./data:/data       # credentials, servers, logs, statistics
    environment:
      DISCORD_CLIENT_ID: "your-client-id"
      DISCORD_TOKEN: "your-bot-token"
      WEBUI_PASSWORD: "choose-a-password"
      # Optional:
      # STEAM_API_KEY: ""
      # BATTLEMETRICS_API_KEY: ""
      # LOG_LEVEL: info
```

Then run:

```sh
docker compose up -d
docker compose logs -f
```

Open the WebUI at `http://<your-machine>:3001` and log in with `WEBUI_PASSWORD`. Without a
password the bot prints a one-time access token in the log.

Updating: `docker compose pull && docker compose up -d`. Pin a version such as `:3.18.1` instead of
`:latest` if you prefer to update by hand.

## 3. Connect Rust+

The rest is the same as in Home Assistant: `/credentials login` in your Discord server, then
**Pair with Server** in game. See [Steps 7 and 8 of the installation guide](installation.md#step-7-link-your-rust-account-steam).

## Settings

Every add-on option can be set as an environment variable with the option name in upper case.
You can also put the options in `data/options.json` with the same keys as the add-on (environment
variables win over the file).

| Variable | Default | Notes |
|----------|---------|-------|
| `DISCORD_CLIENT_ID` | | Required |
| `DISCORD_TOKEN` | | Required |
| `LOG_LEVEL` | `info` | `debug`, `info`, `warning` or `error` |
| `WEBUI_ENABLED` | `true` | Set `false` to turn the WebUI off |
| `WEBUI_PORT` | `3001` | Change the `ports:` mapping too |
| `WEBUI_PASSWORD` | | Without it, a random token is printed in the log on each start |
| `STEAM_API_KEY` | | Free player tracking, see [DOCS.md](../DOCS.md#player-tracking) |
| `BATTLEMETRICS_API_KEY` | | Paid player tracking |
| `MQTT_DISCOVERY` | `false` | Set `true` to publish devices to Home Assistant over MQTT |
| `MQTT_HOST` / `MQTT_PORT` | `core-mosquitto` / `1883` | Your broker's address |
| `MQTT_USERNAME` / `MQTT_PASSWORD` | | Broker login |
| `DATABASE_PATH` | `/data/statistics.db` | |
| `POSITIONS_RETENTION_DAYS` | `14` | How long map replay positions are kept |

## Differences from the Home Assistant add-on

- No sidebar panel: open the WebUI by its address and log in with the password or token.
- Nothing restarts the bot for you except Docker's `restart:` policy.
- Keep port 3001 on your local network, or put it behind a reverse proxy with HTTPS if you open it
  to the internet.
