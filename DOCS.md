# RustPlusPlus Discord Bot — Documentation

Full reference for the add-on: configuration, Home Assistant integration, WebUI, usage and troubleshooting. For a step-by-step first-time walkthrough see the [installation guide](https://github.com/KarlisKocins/homeassistant-addon-rustplusplus/blob/main/docs/installation.md).

## Configuration

### Discord Bot Setup

Before using this add-on, you need to create a Discord bot:

1. Go to the [Discord Developer Portal](https://discord.com/developers/applications)
2. Click **New Application** and give it a name
3. Go to the **Bot** section and click **Add Bot**
4. Copy the **Token** (this is your Discord Token)
5. Under **Privileged Gateway Intents**, enable both **Server Members Intent** and **Message Content Intent**, then click **Save Changes**. The bot will not come online without both
6. Go to **OAuth2** → **General** and copy the **Client ID**
7. In **OAuth2** → **URL Generator**:
   - Select **bot** scope
   - Select required permissions (Administrator recommended for full functionality)
   - Use the generated URL to invite the bot to your Discord server

### Rust+ Credentials

The bot needs each Steam account's Rust+ login. One Steam login in the Steam mobile app sets up
everything: the notification link (so pairing and alarm notifications reach the bot) and the Rust+ auth
token for the relay. No PC application and no files are needed. For a beginner walkthrough see
[Step 7 of the installation guide](docs/installation.md#step-7-link-your-rust-account-steam).

**Discord: `/credentials login`**

The bot answers (only to you) with a Steam QR code and an **Open in the Steam app** button. Approve the
login in the Steam mobile app (on the phone: tap the button; on a PC: Steam app, Steam Guard, QR icon,
scan). The account is added for you, or, if it already exists, gets its new token. Discord fields
cannot hide a password, so the password login is only in the WebUI.

**WebUI: Settings, Rust+ relay token**

- **Add account with the Steam app**: choose the Discord member the account belongs to, then scan the
  QR code in the Steam mobile app and approve.
- **No QR code? Log in with Steam name and password**: enter the Steam account name and password,
  then approve in the Steam app or type the Steam Guard code (from the Steam app, SIH or another
  authenticator, or from Steam's email). You can also type the code in the login form right away. The password is passed to
  Steam only and is never stored or logged.
- In the Home Assistant phone app the "open it in the Steam app" link may not reach the Steam app;
  **Copy link** and open it in the phone's browser, or use the password login.

What happens: the add-on logs in to Rust+ with that approval, registers its own notification device
with Google, Expo and Facepunch, and stores the account. The first account becomes the hoster. Then pair your server in game (Esc, Rust+, Pair with
Server) and click **Connect** in the #servers channel.

### Rust+ Auth Token (relay connection)

Since the November 2026 Rust update, game servers no longer accept direct Rust+ connections. The bot
connects through the Facepunch Rust+ relay instead, which needs two things:

- the **relay server id**, which the bot stores when you pair a server in game, and
- the **Rust+ auth token** of the Steam account that paired it. This is the Steam login token from the
  Rust+ companion login. It is **not** the same thing as the notification link, and it is valid for about
  **14 days**.

**Getting a token (easiest)**

Do **not** open `companion-rust.facepunch.com/login` in your browser for this: that page only hands the
token to the Rust+ phone app. In a normal browser it gives you nothing and moves on to
`rust.facepunch.com/companion`. The add-on does the login itself instead:

- **Discord:** type `/credentials login` and approve the login in the Steam mobile app (on the phone,
  tap **Open in the Steam app**; on a PC, scan the QR code in the Steam app under Steam Guard).
- **WebUI:** **Settings**, **Rust+ relay token**, **Get token with the Steam app** next to the account,
  then scan and approve. Or use **No QR code? Log in with Steam name and password** and confirm with
  Steam Guard.

A few seconds later the token is saved and any server waiting for it reconnects.

How it works: the add-on starts the Facepunch login, logs in to Steam with the login you approved,
signs in to Facepunch with that Steam session and reads the token from Facepunch's answer before the
page redirects. The Steam session is kept only in memory for that one login and then dropped. You must
log in with the same Steam account the token is for; another account is refused. Repeat this when the
token expires (about every 14 days), or turn on automatic renewal (below).

**Other ways (advanced)**

1. Get a Rust+ auth token some other way, for example from another Rust+ tool you already use.
2. Give the token to the bot in one of three ways:
   - **WebUI:** open **Settings** in the sidebar and use the **Rust+ relay token** panel. This also
     works through Home Assistant ingress. The token is write-only: the page shows its state and expiry
     but never the token itself.
   - **Discord:** `/credentials set_token rustplus_auth_token:<token>`. You can paste the whole
     `.../callback?token=...` address or just the token.
3. **Re-pair each server once in game** (Rust+ menu, pair). Servers paired before the update do not
   have a relay server id yet. Pairing adds it to the existing server entry, so your Smart Devices and
   their Home Assistant entities stay as they are.

**Automatic renewal (opt-in)**

Off by default. If you tick **Renew the token automatically** at the WebUI Steam login, or pass
`auto_renew:True` to `/credentials login`, the add-on keeps the Steam login it just used and renews the
Rust+ token by itself about 4 days before it runs out, with the same Facepunch sign-in as a manual login.

Read this before you turn it on:

- What is kept is a **Steam refresh token**. Whoever has it can be logged in to your Steam account on
  the web (store, community, market) until it expires, about **200 days** after the login, and could
  for example spend Steam Wallet funds. It does not carry your password, and with the Steam mobile
  authenticator, trades and market listings still need your confirmation in the Steam app. Treat it
  like a password.
- It is stored only in the add-on data, in the guild's file under `credentials/` (readable by the
  add-on only), and is never logged, shown or sent anywhere except to Steam. Add-on backups contain it.
- Steam does not let it be renewed, so after about 200 days automatic renewal stops and you log in once
  more (with the box ticked again if you want it).
- Turn it off at any time: **Turn off** under the account in the WebUI **Rust+ relay token** panel, or
  `/credentials stop_auto_renew` in Discord. This deletes the stored Steam login. To revoke it on
  Steam's side as well, use **Deauthorize all other devices** on the **Manage Steam Guard** page of your Steam account.
- Nothing in the WebUI, Discord or Home Assistant can show it, so it can only be read from the add-on's
  files: by a Home Assistant administrator with file access (for example the Samba or SSH add-on) or
  from a backup. Keep backups encrypted (Home Assistant's default backup encryption key) and do not
  turn renewal on in a Home Assistant install other people administer.

If a renewal fails the owner gets a Discord DM. A failure that may be temporary is retried every
6 hours; if Steam refuses the stored login, it is deleted and the DM says renewal stopped. The normal
expiry warnings below still apply.

**When the token expires**

Unless automatic renewal is on, the token is not renewed by itself. The bot makes the expiry visible:

- the credential owner gets a Discord DM about 3 days before it expires, and again if it expires, the
  relay rejects it, or a paired account has no token at all (once per token, so restarts do not repeat
  it). If their DMs are closed, the bot mentions them in the activity channel instead;
- if the token is expired or the relay rejects it (HTTP 401/403), the bot **stops retrying** that
  server instead of hammering the relay, and resumes by itself as soon as you store a new token. Other
  failures are retried with a growing delay (up to 5 minutes) instead of a fixed interval;
- Home Assistant gets a **Token needs attention** problem sensor, a **Token expires** timestamp sensor
  and a **Token status** sensor for each account (see below), so you can build your own notification.

Servers that have no relay server id yet are still tried directly, so servers that have not moved to
the relay keep working. A server that was only ever paired through the relay is stored as
`relay-<server id>`.

### Configuration Options

| Option | Type | Default | Description |
|--------|------|---------|-------------|
| `discord_client_id` | string | **Required** | Your Discord application's client ID |
| `discord_token` | password | **Required** | Your Discord bot token |
| `log_level` | list | `info` | Logging level (debug, info, warning, error) |
| `mqtt_host` | string | `core-mosquitto` | MQTT broker hostname |
| `mqtt_port` | integer | `1883` | MQTT broker port |
| `mqtt_username` | string | _(empty)_ | MQTT broker username |
| `mqtt_password` | password | _(empty)_ | MQTT broker password |
| `mqtt_discovery` | boolean | `true` | Enable/disable MQTT auto-discovery of Rust devices in Home Assistant |
| `battlemetrics_api_key` | password | _(empty)_ | BattleMetrics API token, required for player tracking. See [Player Tracking](#player-tracking) |
| `steam_api_key` | password | _(empty)_ | Free Steam Web API key: `/steam` lookups, and Steam-based trackers when no BattleMetrics key is set. See [Player Tracking](#player-tracking) |
| `webui_enabled` | boolean | `false` | Enable/disable the built-in RustPlusPlus WebUI |
| `webui_port` | integer | `3001` | Port used by the WebUI when enabled |
| `webui_password` | password | _(empty)_ | Password for the WebUI login on direct access. If left empty, a random access token is generated and printed in the add-on log on every start |
| `database_path` | string | `/data/statistics.db` | Path for the statistics database used by WebUI/statistics features |
| `positions_retention_days` | integer | `14` | How many days of player position history to keep for map replay; older rows are deleted during hourly maintenance |
| `rustplus_browser` | boolean | `true` | Use only the official Rust+ web app (in a headless Chromium) for login, the Rust+ connection, pairing and alarms. See [Connecting through the official Rust+ web app](#connecting-through-the-official-rust-web-app) |

### Connecting through the official Rust+ web app

With `rustplus_browser: true` the bot uses the official Rust+ web app (`https://app.playrust.com`, also
what Rust+ Desktop shows in its internal browser), run in a headless Chromium inside the add-on, instead
of its own Rust+ code.

**Logging in.** Use `/credentials login` in Discord or the WebUI login as usual. The bot opens the web
app, presses its log-in button and shows you Steam's QR code. Scan it in the Steam mobile app and
approve; the bot then presses Steam's Sign In and the web app gets the token. The Steam name and
password login is not available in this mode. If you tick automatic renewal, the account's browser
profile is kept in `credentials/webapp-profiles/` (it holds the Steam sign-in, so keep backups of
`/data` private) and the token is renewed through the web app without a QR code while Steam keeps you
signed in. Removing the account deletes its profile.

**The connection** is opened from the web app's page to the web app's own address
(`wss://api.facepunch.com/companion/socket/...`). Everything that uses it keeps working: server info,
team, map, chat, devices and switching them.

**Pairing and alarms.** A headless browser cannot receive push notifications. Facepunch also keeps
every notification of the account in its notification history, which the web app reads too. The bot
reads it every 2 minutes, as often as the web app does, from inside the web app page and handles each new entry as before: pairing a
server, switch, alarm or storage monitor, alarm messages, deaths and team logins. After pairing in
game, wait up to 2 minutes for it to appear. Alarms of the server the bot is connected to are not
delayed: they arrive over the live connection. If Facepunch refuses a read (e.g. HTTP 429, too many
requests), the bot tries again after 2 to 10 minutes; pairings made since the login are still picked up
then. Log lines start with `Rust+ web app:`.

**In-game chat.** As in Rust+ Desktop 13, the bot writes nothing in the in-game team chat. People can
still use in-game commands (`!pop`, `!time`, switch commands, ...): the answer appears in the Discord
team chat channel instead. Automated in-game alerts are not sent (their Discord messages are), and
messages typed in the Discord team chat channel or sent from Home Assistant are not passed on to the
game; Discord marks them with 🚫. Automatic switching works as before.

**Not available in this mode:** player pictures in the WebUI (they came from
`companion-rust.facepunch.com`).

After each login the add-on log also shows the structure (only key names and value types, never
values) of the web app's notification history and synced data, in lines like `Rust+ web app
history/read POST (HTTP 200) has this structure (no values): ...`.

Other notes:
- Uses roughly 150-300 MB more memory, more during a login.
- Accounts added in this mode have no push device of the bot's own. If you turn the option off again,
  log those accounts in again to get push notifications.
- It does not by itself prevent the Rust+ blocks described in the README.

## Player Tracking

Player trackers, the `/players` command and the information-channel player list all read the server's
player list from the **BattleMetrics API**.

BattleMetrics used to serve this for free. It no longer does — every endpoint now answers
`403 Access denied. A subscription is required to use the API.` A subscription and an API key are
therefore required for these features.

### Setting the API key

1. Subscribe to a plan at [battlemetrics.com](https://www.battlemetrics.com/)
2. Generate a token at [battlemetrics.com/developers/token](https://www.battlemetrics.com/developers/token)
3. Paste it into the **battlemetrics_api_key** option in the add-on **Configuration** tab
4. Restart the add-on

The key is stored as a Home Assistant secret and sent as a `Bearer` token. Requests are pinned to
`api.battlemetrics.com` and redirects are refused, so the token is never forwarded to another host.

### Free alternative: a Steam Web API key

Without a BattleMetrics key, a free Steam Web API key gives you player lookups and Steam-based
trackers. Steam cannot say **which server** a player is on, so this is not the same as
BattleMetrics: it shows who is **playing Rust right now** (on any server).

1. Get a key at [steamcommunity.com/dev/apikey](https://steamcommunity.com/dev/apikey) (log in with
   Steam; any domain name works, for example `localhost`)
2. Paste it into the **steam_api_key** option in the add-on **Configuration** tab
3. Restart the add-on

What you get:

- **`/steam player:<SteamID or profile link>`** shows a player's name, whether they are playing Rust
  now, Rust hours (total and last 2 weeks), account age and VAC, game, community and trade bans.
  Only you see the answer.
- **Trackers follow Steam presence** when no BattleMetrics key is set. Add players with a SteamID64,
  a profile link (`steamcommunity.com/profiles/...` or `/id/...`) or a custom URL name, in Discord or
  the WebUI. The tracker shows each player as *Playing Rust*, *Online on Steam* or *Offline*, with
  how long, and posts "started / stopped playing Rust" to the activity channel (and in game if the
  tracker's in-game option is on). Names are kept up to date from Steam.
- If both keys are set, BattleMetrics drives the trackers as before; `/steam` still works.

Limits:

- A **private profile** hides the current game, hours and account age, so such a player shows as
  offline. Bans are always visible.
- Rust+ only knows your own team's SteamIDs. For other players, copy the profile link from
  BattleMetrics' website, a Steam friend list, Discord and so on.
- `/players` and the information-channel player list still need BattleMetrics (they list everyone
  on your server, which Steam cannot).
- All tracked players are checked once a minute in one request per 100 players. The key is sent
  only to `api.steampowered.com` and never written to the log.

### Without an API key

The rest of the add-on is unaffected — smart devices, alarms, storage monitors, team chat,
the map and the WebUI all work normally. Only the player-tracking features are unavailable:

- Tracker buttons, the BattleMetrics settings buttons, `/players` and the in-game `!player` /
  `!players` commands reply with a notice that a BattleMetrics API key is needed. Deleting an
  existing tracker still works
- The information-channel player list is removed rather than shown empty

The add-on log prints a warning at startup when neither key is set. With only a Steam key, trackers
and `/steam` work as described above.

## Home Assistant MQTT Integration

This add-on can automatically publish your Rust smart devices to Home Assistant via MQTT Discovery. When enabled, your devices appear natively in Home Assistant without any manual configuration.

### Prerequisites

1. Install the **Mosquitto broker** app from the Home Assistant App store (**Settings** → **Apps** → **Install app**)
2. Create an MQTT user in **Settings** → **People** → **Users** (or use an existing one)
3. Configure the MQTT options in this add-on's configuration

### Supported Device Types

| Rust Device | HA Entity Type | Capabilities |
|-------------|---------------|--------------|
| Smart Switch | `switch` | On/Off control from HA dashboard, automations, scripts |
| Smart Alarm | `binary_sensor` (safety, or power in [power sensor mode](#smart-alarm-modes)) | Alarm state visible in HA, usable in automations |
| Storage Monitor | `sensor` | Total number of items; contents and TC upkeep as attributes |

### Server, team and events

Besides the smart devices, every Rust server device gets these entities (entity ids depend on the
server name; check the device page):

| Entity | Type | What it shows |
|--------|------|---------------|
| *teammate name* | `sensor` (enum) | `online`, `afk`, `dead` or `offline`. Attributes: `grid`, `monument`, `leader`, `afk_minutes`, `spawned_at`, `died_at`, `offline_since`, `x`, `y` |
| Teammates online | `sensor` | How many teammates are online (`team_size` attribute) |
| In-game time | `sensor` | The Rust clock, like `21:15` (`sunrise`, `sunset` attributes) |
| Night | `binary_sensor` | `on` at in-game night |
| Next sunrise or sunset | `sensor` (timestamp) | When it turns day or night next (`next_phase`). Empty until the bot has seen one full day |
| Wipe started | `sensor` (timestamp) | When the server last wiped |
| Rust+ connected | `binary_sensor` (connectivity) | Whether the bot is connected to the server. Stays readable while the other entities are unavailable |
| *TC name* protected until | `sensor` (timestamp) | One per Storage Monitor on a Tool Cupboard. Empty while decaying. Attributes: `hours_left`, `first_out`, `decaying`, `materials` |
| Raid | `event` | `started` (alarm, location) when a [raid incident](#raid-incident) opens, `ended` with `triggers`, `duration_minutes`, `responders`, `deaths`, `storage_lost` |
| Team | `event` | `died` (with `location`), `came_online`, `went_offline`, `went_afk`, `joined`, `left`, each with `name` and `steam_id` |
| Team chat message | `event` | Every in-game team chat message (`name`, `steam_id`, `message`) |
| Team chat | `notify` | Writes in the in-game team chat |
| Map | `image` | The server map with monument icons |

Send to the in-game team chat from an automation or script:

```yaml
action: notify.send_message
target:
  entity_id: notify.eu_main_team_chat
data:
  message: "Base alarm went off, logging in"
```

React to a teammate dying (event entities change state on every event; the type is an attribute):

```yaml
trigger:
  - platform: state
    entity_id: event.eu_main_team
condition:
  - condition: template
    value_template: "{{ trigger.to_state.attributes.event_type == 'died' }}"
```

### Rust++ dashboard

Open the WebUI and press **Home Assistant** in the top bar, then **Create or update the Rust++ dashboard**.
It adds a *Rust++* dashboard to the Home Assistant sidebar with one page per server: server and time,
team, Tool Cupboards, raid and team activity, the map, switches, alarms and storage monitors. It reads the
real entity ids from Home Assistant, so renamed entities are picked up.

Pressing it again rebuilds the dashboard (for example after pairing new devices) and **replaces** any
changes made to it in Home Assistant. To keep your own layout, use **Show YAML** and paste the result into a
dashboard of your own (*Edit dashboard → ⋮ → Raw configuration editor*). This needs the add-on's Home
Assistant API access, which it asks for since 3.19.0.

### How It Works

1. The add-on connects to your MQTT broker on startup
2. When you pair smart devices in Rust, they are automatically published to HA via MQTT Discovery
3. State changes (e.g., a switch toggled in-game) are reflected in HA in real time
4. Commands from HA (e.g., toggling a switch) are sent back to the Rust server

### Entity Availability

Rust entities go **unavailable** in Home Assistant instead of showing stale state. Availability is
tracked on two retained topics, and every entity requires both to be `online`:

| Topic | Meaning |
|-------|---------|
| `rustplus/bridge/availability` | The add-on is running and connected to the broker |
| `rustplus/<serverId>/availability` | The Rust+ connection to that server is up |

The add-on registers a Last Will with the broker, so entities also go unavailable if it crashes
rather than shutting down cleanly. Everything recovers automatically on reconnect.

This matters for automations: a switch that reads `off` because the add-on is down is very different
from one that is genuinely off. Use `unavailable` as a guard in templates and conditions.

### Rust+ Token Health

Each registered Steam account gets its own device, `Rust+ account <steamId>`, with:

| Entity | Meaning |
|--------|---------|
| `Token needs attention` (problem) | `on` when the token is missing, invalid, expired, or was rejected by the relay |
| `Token expires` (timestamp) | When the stored token expires |
| `Token status` | `ok`, `expiring` (under 3 days left), `expired`, `missing`, `invalid` or `rejected` |

These follow only the bridge availability, not a server connection: a token problem is exactly when no
server is connected, so tying them to a server would hide it. Example automation trigger:

```yaml
trigger:
  - platform: state
    entity_id: binary_sensor.rust_account_76561198000000000_token_needs_attention
    to: "on"
```

The entity id depends on your Steam id and Home Assistant's naming; check the device page.

### Example Configuration

```yaml
mqtt_host: core-mosquitto
mqtt_port: 1883
mqtt_username: mqtt_user
mqtt_password: your_mqtt_password
mqtt_discovery: true
```

### Blueprints

Every paired Smart Alarm is a `binary_sensor` in Home Assistant, so you can be woken up wherever you are
without anyone needing to be in Discord. The ready-made **Rust++ raid alert** blueprint does it in one click:

[![Open your Home Assistant instance and show the blueprint import dialog.](https://my.home-assistant.io/badges/blueprint_import.svg)](https://my.home-assistant.io/redirect/blueprint_import/?blueprint_url=https%3A%2F%2Fgithub.com%2FKarlisKocins%2Fhomeassistant-addon-rustplusplus%2Fblob%2Fmain%2Fblueprints%2Fautomation%2Frustplusplus%2Fraid_alert.yaml)

When the alarm triggers it can:

- send a **critical notification** to your phone that breaks through silent / Do Not Disturb (Home Assistant Companion app)
- **flash lights red**
- turn on a **siren** or a switch (for example a smart plug with a loud siren) for a set time

Pick the Smart Alarm and the alerts you want when you create the automation from the blueprint.

More blueprints (import each from its link, like the one above):

| Blueprint | What it does |
|-----------|--------------|
| [Tool Cupboard upkeep low](https://github.com/KarlisKocins/homeassistant-addon-rustplusplus/blob/main/blueprints/automation/rustplusplus/tc_upkeep_low.yaml) | Phone alert when a Tool Cupboard has less than a chosen number of hours left, or starts decaying |
| [Teammate alerts](https://github.com/KarlisKocins/homeassistant-addon-rustplusplus/blob/main/blueprints/automation/rustplusplus/team_event_notify.yaml) | Phone and/or speaker announcement when a teammate dies, comes online, goes offline, ... |
| [In-game night lights](https://github.com/KarlisKocins/homeassistant-addon-rustplusplus/blob/main/blueprints/automation/rustplusplus/night_lights.yaml) | Lights dim and turn warm at Rust sunset and come back at sunrise, optionally only while a teammate is online |

### WebUI / Statistics

The add-on can run an optional RustPlusPlus WebUI. When enabled, it listens on the configured `webui_port`.
Statistics and related feature data are stored in the SQLite database at `database_path` (default: `/data/statistics.db`).

There are two ways to open the WebUI:

- **Through Home Assistant (recommended)**: use the add-on's **Open Web UI** button or the sidebar panel (ingress). No extra login is needed — Home Assistant's own authentication protects it.
- **Directly** at `http://HOME_ASSISTANT_IP:<webui_port>`: a login is required. Set `webui_password` in the configuration, or use the random access token printed prominently in the add-on log at startup (a new token is generated on every restart until a password is set).

**The new look.** The WebUI is being redesigned step by step. Press **Try the new look** on the map,
or use **Settings**, **Look**. **Classic** brings the old look back, and each browser remembers its
own choice. The new look follows the in-game time: light by day, warm around sunrise and sunset, dark at night. The
sun and moon button at the top, or **Colours** under **Look**, keeps it on day or night. The wall display and the
login page still have the old look.

**Devices.** The **Devices** button in the WebUI header lists the Smart Switches, Smart Alarms and
Storage Monitors of the connected server. You can edit a device's name (and an alarm's message,
in-game command and @everyone mention), remove it, or add one by its entity ID. Rust+ has no way to
pair a device from outside the game: pairing it in-game with the Rust+ app is still the normal way.
Adding by ID is for a device whose ID you already know, for example one you removed or one a
teammate paired; the bot asks the server about that ID first and only saves it when the server answers
with a device of that type. Every change also updates the Discord channels and Home Assistant.

**Tool Cupboard upkeep.** A Tool Cupboard monitor shows its upkeep like the game's TC panel, in the
Discord storage monitor message and in the Devices panel: how much stones, metal fragments, high
quality metal and wood the cupboard used per 24 hours, with their icons, and how long the base is
protected. Rust+ does not send the upkeep cost, so the add-on measures how fast the cupboard empties;
it appears after about 2 hours of tracking. Rust only charges a block after its decay delay ends, so
new building pays nothing at first and the measured use can be below the in-game cost (a material
shows "not used yet" until the TC takes some). The protection time comes straight from the game.

**Reaching the WebUI from the internet.** The add-on uses the host network, so the WebUI port is open on
every network interface of the Home Assistant machine. Keep it that way only on your home network:

- Away from home, open the WebUI through Home Assistant (ingress), for example with Home Assistant
  Cloud or your existing Home Assistant HTTPS address. Home Assistant's login, including two-factor
  authentication, then protects it.
- Do **not** forward `webui_port` on your router. The direct WebUI is plain HTTP, so the password and
  the session cookie would cross the internet unencrypted.
- If you must put the direct WebUI behind your own reverse proxy, use HTTPS and a long random
  `webui_password` (the add-on warns about one shorter than 12 characters). After 30 failed logins
  in 15 minutes from all addresses together, password logins pause for the rest of that window; ingress
  keeps working. Changing `webui_password` ends all existing WebUI sessions.

The WebUI never returns a stored Rust+ token, Steam refresh token or credentials file, so even someone
who gets into it cannot read them. They could still pair, change and switch your devices, and start a
Steam login (which only works if you approve it in the Steam app).

WebUI highlights:

- Live map with teammate pins, death markers and a minimap. Pins glide between the 10-second updates
  with a small arrow for the direction of travel, a teammate who dies fades out, and the map darkens at
  in-game night (**Darken at night** under Map Controls). With your system's *reduce motion* setting on,
  pins jump instead of gliding.
- Team statistics: sessions, deaths, chat history, a 7×24 activity heatmap and a player-count forecast
- Map replay of recorded team positions (retention controlled by `positions_retention_days`)

**On a phone** (for example in the Home Assistant app): the map fills the screen. Drag to move it, pinch to
zoom and double-tap to zoom in. A bar at the bottom opens Squad, Chat and Settings as a drawer, and
**More** holds Switches, Trackers, Raid Planner, Genetics Lab and the wall display.

#### Genetics Lab

**Genetics Lab** in the menu plans plant breeding from the clones you own.

- Pick the plant and type your clones into the numbered rows (six genes each: G, Y, H, W, X), or use
  **Paste a list**. They are saved in your browser, per plant.
- Choose a goal: **Best**, a preset such as **3G 3Y** (genes in any order) or **Exact** genes, with `?` for
  any gene. **Steps** allows routes of up to three generations that breed helper clones first.
- Each route card shows whether you can plant it now, the chance of reaching the goal, and how many of
  your clones and plants it needs. The rows of the clones a route uses are marked with ✓.
- The route inspector shows each planter run in a 3D large planter with Rust's own models: which clone
  goes in which slot, and seeds flying into the centre for each winning gene. Drag to turn, scroll to
  zoom, click a plant for its genes.
- Rules used: green genes (G, Y, H) weigh 0.6 and red genes (W, X) weigh 1. For each gene the type with
  the highest total among the neighbours wins; the centre keeps its own gene if it weighs at least as
  much; a tie is a coin flip.

#### Wall display

**Wall display** in the menu (or the WebUI address with `?mode=wall`) turns an old tablet or phone into
a base screen: the whole map on one side, and big tiles on the other with the in-game time and a
real-time countdown to night or day, the squad, each Tool Cupboard's upkeep (amber under 24 hours, red
under 6 hours or decaying) and the last Smart Alarm.

- **Raid alarm:** when a Smart Alarm goes off, the whole screen turns red with the alarm's name and stays
  that way until someone taps it. Browsers only allow sound after the page was touched, so tap
  **Tap to enable alarm sound** once after opening it to get a beep as well.
- **Screen on:** it asks the browser to keep the screen on (Wake Lock). Browsers only allow that over
  HTTPS, so open it through Home Assistant (ingress). The footer says whether it worked; if not, use your
  tablet's kiosk or "stay awake" setting.
- **Dimming:** after 10 minutes without a change (a teammate going online or offline, a death, an alarm,
  day or night) the screen dims; any change or tap brings it back. Use `?mode=wall&dim=30` for another
  number of minutes, or `dim=0` to never dim. The layout also shifts a few pixels every minute so nothing
  burns into the screen.
- The countdown to night or day is measured from the server's clock while the page is open, so it shows
  after about 20 seconds, and again after each change between day and night.
- **✕** in the corner leaves the wall display. A direct-access WebUI login lasts 7 days; through Home
  Assistant, the tablet stays signed in with Home Assistant.

Example optional settings:

```yaml
webui_enabled: true
webui_port: 3001
webui_password: "choose-a-strong-password"
database_path: /data/statistics.db
positions_retention_days: 14
```

## Usage

### First Time Setup

1. After starting the add-on, join your Discord server where the bot was invited
2. Type `/credentials login` and approve the login in the Steam mobile app (see
   [Rust+ Credentials](#rust-credentials))
3. In Rust, press Esc, open **Rust+** and click **Pair with Server**, then click **Connect** in the
   bot's #servers channel
4. Configure your desired features using the bot's commands

### Discord channels

The bot sorts its channels into three categories. Every channel has a short topic under its name.

| Category | Channels | What it is for |
|---|---|---|
| 🎮 Rust+ Control | 🏠・information, ⌨️・commands, 🔌・switches, 🧩・switch-groups, 🚨・alarms, 📦・storage-monitors | Panels you press and commands you type |
| 📡 Rust+ Feeds | 💬・teamchat, 📰・activity, 🎯・trackers | What the bot posts on its own |
| 🛠️ Rust+ Admin | 🖥️・servers, ⚙️・settings (and 🐞・debug-map-markers with debug logging) | Setting the bot up |

Channel names follow the bot's language. A server set up by an older version is moved over once, at the
first start: the old `rustplusplus` category becomes 🎮 Rust+ Control, the other two categories are
created, and every channel keeps its messages and is renamed and moved into its category. After that the
bot never renames a channel again, so names you change by hand stay. A channel dragged into another
category is put back at the next start.

### Common Commands

- `/help` - Show all available commands
- `/credentials` - Set up Rust+ credentials
- `/pair` - Connect to a Rust server
- `/map` - View the server map
- `/players` - See online players
- `/upkeep` - Your Tool Cupboards' upkeep and how much to add (`days:` 1–14), or with `name`/`id` the
  upkeep cost of a building block or item
- `/notify` - Your personal alerts by direct message (see [Personal alerts](#personal-alerts))
- `/camera id:` - An HD picture from a CCTV camera, PTZ camera, auto turret or drone (see [Cameras](#cameras))
- `!rig` (in game or in #commands) - The running Oil Rig crate countdowns

### Cameras

The WebUI **Cameras** window shows a camera live: CCTV cameras, PTZ cameras, auto turrets and drones that
you gave an ID in game, and the fixed monument cameras. Add a camera by its ID (case-sensitive) and an
optional name; the list is kept per server.

- **HD / Classic:** Rust+ sends a 320×180 depth picture (distance, surface angle and material for each
  pixel). *HD* lights it from the depth, adds haze and a sky that follows the in-game time, and upscales it
  3× with sharp edges. *Classic* shows the flat colours of the Rust+ app.
- **Controls:** drag the picture or use the arrow keys to look (PTZ cameras, turrets, drones). PTZ: *Zoom*
  (or Z). Turret: hold *Fire* (or F), *Reload* (or R). Drone: WASD to fly, Space to climb, Ctrl to descend.
- Players in view are labelled with their names. *Save* downloads the picture.
- One camera at a time per server: the Rust+ connection carries one camera. Opening another camera while
  someone watches asks first.
- `/camera id:` in Discord takes one HD picture (about 3 to 5 seconds) and replies only to you, or to the
  channel with `share:`.

**Rust+ Premium view.** With Rust+ Premium on the Steam account paired with the bot, the server can also
send the objects in view: building pieces with their grade, deployables, and players with their pose (names
within about 10 m). Turn on **Premium** in the Cameras window (saved per server). Players then get a name tag
and every other object a small marker coloured by building grade. Without Premium the server quietly sends
rays only, and the window says so. The full 3D drawing of these objects comes with the 3D camera view.

**3D view.** *3D* rebuilds what the camera looks at in 3D when the Rust server offers its map file (the log
says "Server map file: offered" on connect): terrain, water, roads and rocks from the map, trees and grass on
the map's forest and grass areas, players in view, and the bases and rocks the camera sees, rebuilt from its
depth. Steering works the same as in the picture views. Trees are placed from the forest layer, not where the
real trees stand.

**Online in game:** the server refuses cameras while the paired account is online in game
("The camera is unavailable while you are online in game"). That check is on the Rust server.

**Player alerts (optional, off by default).** The bot can watch your saved cameras while you are offline
and send the camera picture when a camera sees a player who is not in your team. The easiest place is the
**📷・camera-alerts** channel: its panel has buttons and menus for everything below, and the alerts are
posted there. The same settings are in the Cameras window (*Player alerts*) and `/cameraalert`. Options:

- **Post in #camera-alerts** (on by default) and/or **direct messages** to chosen members (`/cameraalert on
  dm:True` adds you; a member whose DMs are closed is mentioned in the channel instead).
- **Cameras**: all saved cameras, or only the ones you tick (`cameras:BASECAM1,ROOF`).
- **Cooldown**: the same player on the same camera alerts again only after this many minutes (default
  10), and one camera alerts at most once a minute.

Rust+ allows one camera at a time, so the bot looks through the cameras one after another, a few seconds
each. Teammates are never reported (matched by Steam ID and name). Rust+ shows a player's name only
when they are close to the camera and often sends no Steam ID, so such players are reported as *an
unknown player*, unless an online teammate is within 60 m of the camera. Watching pauses while you are in game
(Rust+ blocks cameras then) and while someone has a camera open; opening a camera always takes priority.
With Home Assistant MQTT, each alert is also a *Camera player spotted* event (camera, players, Steam IDs)
and the picture is shown by the *Camera alert picture* image entity, so you can build your own automations.

### Base HQ board

The top of **#information** is one status board for the connected server (a Discord *Components V2*
message). It replaced the separate *Server Information* and *Team Member Information* messages in 3.9.0;
the old messages are deleted once when the add-on updates. The map image stays below it.

- **Colour and status line:** green when all is fine; amber when a Tool Cupboard has less than 24 hours of
  upkeep or a paired device is unreachable; red when a Tool Cupboard has less than 6 hours or is decaying,
  or a Smart Alarm went off in the last 15 minutes. The reasons are listed next to the status.
- **Server:** population and queue, when it was wiped, the in-game time and when night or day starts.
- **Team:** online players first, with grid, AFK and offline times.
- **Base:** each Tool Cupboard monitor with when its upkeep ends and which resource runs out first,
  how many switches are on, and the last alarm.
- **Refresh** updates it straight away; otherwise it is checked every minute and only edited when
  something changed.

All times are Discord timestamps: each reader's Discord app shows them in their own time zone and counts
them down by itself.

### Tool Cupboard upkeep

Put a Storage Monitor on a Tool Cupboard and pair it, and the bot follows its upkeep:

- The Tool Cupboard message shows when upkeep ends as a live countdown, which resource runs out first and
  the upkeep per day.
- **Low-upkeep alerts** go to #activity (and in game, if the monitor's in-game notifications are on) when
  the time left first drops to **24 hours** and again at **6 hours**. Refilling re-arms them. The existing
  "is decaying" alert at zero is unchanged.
- **Top-ups:** `/upkeep days:3` in Discord, or `!upkeep 3d` (or `!upkeep 36h`) in team chat, says what to
  add so each Tool Cupboard lasts that long, for example `For 3d add +3200 Metal Fragments`.

The upkeep per day is learned from what the Tool Cupboard uses, checked every 5 minutes, so it is shown
after about two hours. Rust+ also gives the exact time left, which caps the estimate: taking resources
out of a Tool Cupboard cannot make the bot ask for more than the time left allows. Building or upgrading
raises the cost, and the estimate follows within a few hours.

### Switch and group panels

**#switches** and **#switchgroups** each show one compact panel for the connected server instead of a
large message per device:

- **#switches:** one line per Smart Switch (on or off, grid, auto mode, in-game command, unreachable)
  with a single **Turn on** / **Turn off** button. The header counts how many are on.
- **#switchgroups:** one line per group with how many of its switches are on, and **Turn on** and
  **Turn off** buttons.
- **⚙ Manage…** under each panel opens a device's full card (auto mode, day/night offsets, edit, delete,
  add or remove switches, image) as a message only you can see.

A panel page holds 11 switches or 8 groups (a Discord limit); larger bases get more pages. Changes from
the game, the WebUI, Home Assistant or auto modes update the panel within a couple of seconds, batched
into one edit. The old per-device messages are deleted once when the add-on updates.

### Settings channel

**#settings** is three panels (General, Notifications and alarms, BattleMetrics) instead of a long column
of messages with pictures. Every button and menu works as before and the panel updates in place. The
first panel says who changed a setting last, and when.

### Team chat in Discord

Messages from in-game team chat appear in **#teamchat** under each player's in-game name and Steam
picture, like a normal Discord conversation. This needs the bot to have the **Manage Webhooks**
permission in #teamchat (re-invite it or add the permission to its role); without it, the old coloured
messages are used and the bot logs a warning.

When you write in #teamchat, the bot reacts to say what happened: ✅ sent to the game, 🔇 not sent
because the bot is muted in game (`!unmute` or the setting), 💤 not sent because no teammate is online.

### Smart Switch Auto Modes

Smart Switch automation includes `AUTO-NIGHT-ANY-ONLINE`.
This mode turns switches on only at night when at least one teammate is online, and turns them off during daytime or when all teammates are offline.

#### Day/night offsets

Switches in `AUTO-DAY`, `AUTO-NIGHT` or `AUTO-NIGHT-ANY-ONLINE` mode have two offsets, **turn on** and **turn off**,
each set in minutes from -120 to 120 (0 by default). A negative value switches earlier and a positive value later.
For example, a night light with turn on `-15` and turn off `+15` comes on about 15 minutes before sunset and goes off
about 15 minutes after sunrise. Set them from the **Edit** button on the switch in Discord, or in the Switches editor
in the WebUI. Switches set up before 3.18.0 with a single offset keep it for both until you edit them.

The offsets are in real minutes, converted to in-game time using the server's day length. Rust runs the night at a
different speed from the day, so treat it as approximate rather than exact.

### Smart Alarm modes

Each Smart Alarm card in #alarms has a **mode** menu:

| Mode | What happens when it goes off | Home Assistant |
|------|-------------------------------|----------------|
| 🔔 **Alarm** (default) | A message in #activity (with @everyone if set), the voice siren and an in-game message, every time. | ON for 10 seconds |
| 🚨 **Raid incident** | One alert card and a thread for the whole raid (see below). | ON for 10 seconds |
| 🔌 **Power sensor** | A message when it gets power and when it loses it. | Follows the power: ON while powered |
| 🛢️ **Oil Rig crate** | A 15 minute countdown with reminders. | ON for 10 seconds |

The 📩 **DM me** button on the card turns a direct message on or off for you alone when that alarm goes
off.

#### Raid incident

The first trigger posts an alert card in #activity and opens a thread under it. The card shows what went
off and when, who is responding, and has three controls:

- **I'm on it**: adds you to the responders, in the thread and in game.
- **Snooze 15m**: no more notifications from the incident's alarms for 15 minutes (the card and thread
  still update).
- **Turn on a switch group**: for example your turrets or lights (only shown if you have groups).

The thread collects what happens next: repeat triggers (at most one line a minute per alarm), teammate
deaths, storage monitors that lose items (one line per minute, not one per item) or stop answering
(probably destroyed). After 30 minutes without a trigger the incident ends: a summary is posted in the
thread (duration, triggers, responders, deaths, what was lost and the Tool Cupboard upkeep now) and the
thread is archived. The WebUI dashboard has a **Raids** card with the last 20 incidents, what happened in
order, and a **Replay on map** button that plays the team's movements for that time.

The bot needs the **Create Public Threads** permission in #activity. Without it, the thread lines go to
#activity itself.

#### Power sensor

In this mode the Smart Alarm is a sensor for "does this have power": Home Assistant shows it ON while it
gets power and OFF when it does not (device class *power*), instead of a short pulse. Uses:

- **Power loss:** feed the alarm from your base power (after the battery or the solar panels). If the
  power fails or someone destroys the battery, it goes OFF.
- **Cut wire / tripwire:** run the power to the alarm through a long wire around the area you want to
  watch; cutting it turns the alarm OFF.

Discord gets one message when it turns on and one when it loses power. The state is also checked every
5 minutes, in case a change was missed.

#### Oil Rig crate

When someone starts hacking the locked crate on the Oil Rig, the rig broadcasts on an RF frequency. Put an
**RF Receiver** set to that frequency next to a Smart Alarm and wire them, then set the alarm to *Oil Rig
crate* mode. When it goes off, the bot posts the unlock time and says in game how long is left at 5
minutes, 1 minute and when the crate unlocks (about 15 minutes). `!rig` gives the time left. A trigger
while the countdown runs is ignored.

Community guides give **4765** as the Oil Rig frequency. This could not be checked here, so test it in game
before relying on it. The RF Receiver must be within range of the rig.

### Personal alerts

`/notify` sends you a direct message instead of relying on @everyone. Only you see the answers.

- `/notify alarm alarm:<ID or name>`: when a Smart Alarm goes off. With `only_when_offline:true`, only when
  you are not in game.
- `/notify player player:<name or Steam ID>`: when that player comes online (from your team, a tracker or
  the BattleMetrics/Steam player lists).
- `/notify upkeep hours:<1–168>`: when a Tool Cupboard drops below that many hours of upkeep.
- `/notify link steamid:<your Steam ID>`: tells the bot which teammate you are, for `only_when_offline`.
  Not needed if you registered your own Rust+ credentials with `/credentials`.
- `/notify list` and `/notify remove id:<number>`.

The same alert is sent at most once every 5 minutes, and each member can have up to 25. If your direct
messages are closed for the server, the bot mentions you in #activity instead (only you are pinged).

### Alarm Siren in Discord Voice

The bot can play a siren in your Discord voice channel when a Smart Alarm triggers, which is useful while
your team is in a call. It is off by default:

1. Join a voice channel and run `/voice join`.
2. Turn on **Should a siren play in the voice channel when a Smart Alarm triggers?** in the settings channel.

The bot leaves the voice channel when everyone else has left, so the siren only plays while someone is in
the call. For alerts when nobody is in Discord, use the raid alert blueprint above. Discord does not let bots
stream video, so cameras cannot be shown in a call.

### Discord Bot Presence

When connected to a Rust server, the bot's Discord status automatically displays:
- The server name
- The number of online teammates (e.g., `My Rust Server | 3/5 Online`)

### Data Persistence

The add-on stores data in the following locations:
- **Credentials**: `/data/credentials/`
- **Server Instances**: `/data/instances/`
- **Logs**: `/data/logs/`
- **Maps**: `/data/maps/`
- **Statistics Database**: `/data/statistics.db` (default, configurable via `database_path`)

All data persists between add-on restarts and updates.

## Troubleshooting

### First Installation Issues

If you encounter issues during the first installation, try restarting the add-on:

1. Go to the **Info** tab
2. Click **Stop** to stop the add-on
3. Wait a few seconds, then click **Start**
4. Check the **Log** tab to verify the add-on is running correctly

Sometimes a restart can resolve initialization problems or temporary configuration issues that may occur during the initial setup.

### Bot Not Responding

1. Check the add-on logs for errors
2. Verify your Discord token and client ID are correct
3. Ensure the bot has proper permissions in your Discord server
4. Check if the bot is online in your Discord server

### Bot Shows Offline in Discord

If the bot is in your server but stays offline (MQTT may still connect fine — it does not depend on
Discord), the add-on never finished logging in to Discord:

1. `Discord gateway closed (... code 4014 DisallowedIntents)` in the log: in the
   [Discord Developer Portal](https://discord.com/developers/applications) → your application →
   **Bot** → **Privileged Gateway Intents**, enable **Server Members Intent** and
   **Message Content Intent**, click **Save Changes**, then restart the add-on
2. `code 4004 AuthenticationFailed` or `Discord login failed: [TokenInvalid]`: the token is wrong or was
   reset. Click **Reset Token** on the **Bot** page, paste the new value into `discord_token` and restart
3. A successful login logs `LOGGED IN AS: <bot name>`. Until that line appears, the WebUI does not
   start either, so the sidebar panel reports a connection failure

### Connection Issues

1. Verify your Rust+ credentials are valid
2. Check if the Rust server supports Rust+ (most official servers do)
3. Ensure you're paired with the correct server
4. Try restarting the add-on
5. Look for `Relay` lines in the log. `Rust+ auth token expired` or `rejected` means the token needs
   replacing: see [Rust+ Auth Token](#rust-auth-token-relay-connection). Pair the server again in game if
   it was paired before the November 2026 update.

### MQTT / Home Assistant Issues

1. Verify the Mosquitto broker add-on is running
2. Check MQTT credentials are correct (`mqtt_username` / `mqtt_password`)
3. Look for `[HA] Connected to MQTT broker.` in the add-on logs
4. If devices don't appear in HA, check **Settings** → **Devices & Services** → **MQTT**
5. Ensure `mqtt_discovery` is set to `true`
6. If entities show as **unavailable**, check the two availability topics (see
   [Entity Availability](#entity-availability)). `rustplus/bridge/availability` reading `offline`
   means the add-on is stopped or lost the broker; `rustplus/<serverId>/availability` reading
   `offline` means the Rust+ connection to that server is down — look for reconnect messages in the log

### Player Tracking Issues

1. `Access denied. A subscription is required to use the API` in the log means BattleMetrics rejected
   the request. Either no `battlemetrics_api_key` is set, the token is wrong, or the subscription
   lapsed. Verify the token at [battlemetrics.com/developers/token](https://www.battlemetrics.com/developers/token)
2. After adding or changing the key, restart the add-on — it is read from the environment at startup
3. Empty player lists with no error in the log usually mean the server has no BattleMetrics ID stored.
   Check the server's settings in the Discord `settings` channel
4. Player tracking is the only feature that needs the key. If devices or the map are also
   broken, the cause is elsewhere — see the sections above

### WebUI Fails to Connect

The sidebar panel / **Open Web UI** button shows a connection error when nothing is listening:

1. Set `webui_enabled: true` (it is `false` by default) and restart the add-on
2. The WebUI starts only after the bot has logged in to Discord. If the bot is offline, fix that first —
   see [Bot Shows Offline in Discord](#bot-shows-offline-in-discord)
3. Look for `WebUI: server running on http://0.0.0.0:<port>` in the log; a `Port ... is already in use`
   error means another service holds `webui_port`

### WebUI Login Issues

1. When opening the WebUI on its direct URL, a login is required — this is expected since v2.0.0
2. If you haven't set `webui_password`, find the auto-generated access token in the add-on **Log** tab (printed in a highlighted block at startup)
3. Opening the WebUI through the Home Assistant sidebar or the **Open Web UI** button never asks for this login
4. After changing `webui_password`, restart the add-on and hard-refresh the browser (Ctrl+F5)

### Log Analysis

Check the add-on logs in the **Log** tab for detailed error messages. Common issues include:
- Invalid Discord credentials
- Missing Rust+ credentials
- Network connectivity problems
- Server pairing issues
- `[HA] MQTT error:` messages indicating broker connection issues
