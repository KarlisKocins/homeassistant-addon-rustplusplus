# RustPlusPlus Home Assistant Add-on Installation Guide

This guide will walk you through setting up the RustPlusPlus Discord bot as a Home Assistant add-on, complete with MQTT-based device integration.

## Prerequisites

Before starting, ensure you have:
- A Home Assistant instance with Supervisor access
- A Discord account and server where you want the bot
- Access to a Rust server that supports Rust+ (most official servers do)
- *(Optional)* The **Mosquitto broker** add-on installed for Home Assistant device integration

## Step 1: Create a Discord Bot

1. **Go to Discord Developer Portal**
   - Visit [https://discord.com/developers/applications](https://discord.com/developers/applications)
   - Click "New Application" and give it a name (e.g., "RustPlusPlus Bot")

2. **Create the Bot**
   - Go to the "Bot" section in the left sidebar
   - Click "Add Bot"
   - Copy the **Token** (keep this secure — you'll need it later)
   - Under **Privileged Gateway Intents**, enable both **Server Members Intent** and **Message Content Intent**, then click **Save Changes** — the bot will not come online without both

3. **Get Client ID**
   - Go to "OAuth2" → "General"
   - Copy the **Client ID**

4. **Invite Bot to Your Server**
   - Go to "OAuth2" → "URL Generator"
   - Select "bot" scope
   - Select "Administrator" permission (recommended for full functionality)
   - Use the generated URL to invite the bot to your Discord server

## Step 2: Set Up the Add-on Repository

1. **Add Custom Repository**
   - In Home Assistant, go to **Settings** → **Apps** → **Install app** to open the **App store**
     (before Home Assistant 2026.2 this was **Settings** → **Add-ons** → **Add-on Store**)
   - Click the **⋮** menu (three dots) in the top right
   - Select **Repositories**
   - Add this URL: `https://github.com/KarlisKocins/homeassistant-addon-rustplusplus`
   - Click **Add**

2. **Refresh the Store**
   - The App store should refresh automatically
   - Look for "RustPlusPlus Discord Bot" in the store

## Step 3: Install the Add-on

1. **Install**
   - Click on "RustPlusPlus Discord Bot"
   - Click **Install**
   - Wait for installation to complete (this may take several minutes)

2. **Don't Start Yet**
   - Do not start the add-on until you've configured it

## Step 4: Configure the Add-on

1. **Go to Configuration Tab**
   - Click on the **Configuration** tab
   - You'll see the configuration options

2. **Enter Your Discord Credentials**
   ```yaml
   discord_client_id: "YOUR_CLIENT_ID_HERE"
   discord_token: "YOUR_BOT_TOKEN_HERE"
   log_level: info
   ```

3. **Configure MQTT (Optional but Recommended)**

   If you want your Rust smart devices to appear in Home Assistant:
   ```yaml
   mqtt_host: core-mosquitto
   mqtt_port: 1883
   mqtt_username: "YOUR_MQTT_USERNAME"
   mqtt_password: "YOUR_MQTT_PASSWORD"
   mqtt_discovery: true
   ```

   > **Note**: The default `mqtt_host` of `core-mosquitto` works if you're using the official Mosquitto broker add-on. If you're using an external MQTT broker, replace this with your broker's hostname or IP.

4. **Configure WebUI/Statistics (Optional)**

   If you want to enable the RustPlusPlus WebUI and statistics database:
   ```yaml
   webui_enabled: true
   webui_port: 3001
   webui_password: "choose-a-strong-password"
   database_path: "/data/statistics.db"
   positions_retention_days: 14
   ```

   There are two ways to open the WebUI:
   - **Through Home Assistant (recommended)**: use the add-on's **Open Web UI** button or the sidebar panel. Home Assistant's own login protects it — no extra password needed.
   - **Directly** at `http://HOME_ASSISTANT_IP:3001`: a login is required. Use your `webui_password`, or — if you left it empty — the access token printed in the add-on **Log** tab at startup (a new token is generated on every restart until a password is set).

   `positions_retention_days` controls how much player position history is kept for the map replay feature (default 14 days).

5. **Save Configuration**
   - Click **Save**

## Step 5: Set Up MQTT Broker (Optional)

If you want Home Assistant integration with your Rust devices:

1. **Install Mosquitto Broker**
   - Go to **Settings** → **Apps** → **Install app**
   - Search for "Mosquitto broker" and install it
   - Start the Mosquitto broker app

2. **Create an MQTT User**
   - Go to **Settings** → **People** → **Users**
   - Create a new user for MQTT (e.g., `mqtt_user`)
   - Use these credentials in the RustPlusPlus add-on configuration

3. **Verify MQTT Integration**
   - Go to **Settings** → **Devices & Services**
   - MQTT should appear as an integration
   - If not, click **Add Integration** and search for MQTT

## Step 6: Start the Add-on

1. **Start the Add-on**
   - Go to the **Info** tab
   - Click **Start**
   - Enable "Start on boot" if you want it to auto-start

2. **Check Logs**
   - Go to the **Log** tab
   - Look for successful startup messages:
     - `Starting RustPlusPlus Discord Bot...` — bot is launching
     - `[HA] Connected to MQTT broker.` — MQTT integration is working
   - The bot should connect to Discord

## Step 7: Link your Rust+ account (Steam)

The bot needs to log in to Rust+ as you, the same way the Rust+ phone app does. You do this once per
Steam account, and again about every 14 days when the login (the "Rust+ auth token") runs out. The bot
tells you in Discord when that is due.

You do **not** need the old Windows credential application, a PC or any files. Pick one of the three
ways below. All of them need the **Steam mobile app** on your phone, logged in to the Steam account you
play Rust on (it is the app that shows your Steam Guard codes).

### Way 1: In Discord (easiest)

1. In your Discord server, type `/credentials login` and press Enter.
2. Only you can see the bot's answer. It has a QR code and an **Open in the Steam app** button.
   - **On your phone:** tap **Open in the Steam app**, then tap **Approve** (or "Sign in") in Steam.
   - **On a PC:** open the Steam app on your phone, tap the **shield icon (Steam Guard)**, tap the
     **QR icon** at the top and point the camera at the QR code on your screen. Then approve.
3. Wait a few seconds. The bot answers **Rust+ account ... added**. The first account becomes the
   "hoster", the account the bot listens with.

### Way 2: In the WebUI with the QR code

1. In Home Assistant, open the add-on and click **Open Web UI** (or use the sidebar panel).
2. Click **Settings** and scroll to **Rust+ relay token**.
3. Choose your name in the **Discord member** list and click **Add account with the Steam app**.
   For an account that is already there, click **Get token with the Steam app** next to it instead.
4. Scan the QR code with the Steam app as in Way 1 and approve.

Tip: if you opened the WebUI in the Home Assistant phone app, the "open it in the Steam app" link may do
nothing there. Use **Copy link** and paste it in your phone's browser, use Way 1 or Way 3, or scan
the QR code from another screen.

### Way 3: In the WebUI with your Steam name and password (no QR code)

1. In **Settings > Rust+ relay token**, click **No QR code? Log in with Steam name and password**.
2. Enter your Steam **account name** (the name you log in with, not your profile name) and password,
   then click **Log in**. The password goes to Steam only; the add-on does not save or log it.
3. Steam then asks for Steam Guard: approve the login in the Steam app, **or** type the 5-character
   code and click **Send code**. The code can come from the Steam app, from a browser extension such as
   SIH, from another Steam Guard authenticator, or from the email Steam sent you. You can also put the
   code in the optional **Steam Guard code** field before clicking **Log in**.

If your Steam Guard is in SIH or another authenticator and not in the Steam phone app, use this way: the
QR code and the "Open in the Steam app" button need the Steam phone app.

### When the token runs out (every ~14 days)

Do the same again: `/credentials login` in Discord, or **Get token with the Steam app** in the WebUI.
The account is kept; only its token is renewed.

Or let the add-on do it: tick **Renew the token automatically** in the WebUI, or use
`/credentials login auto_renew:True`. This keeps your Steam login in the add-on data for about 200 days,
which also gives web access to your Steam account, so read
[Automatic renewal](../DOCS.md#rust-auth-token-relay-connection) first. It is off by default, and
`/credentials stop_auto_renew` turns it off again.

### Still have a credentials file from the credential application?

That works too: `/credentials add` with the values from the application, then add a token with one of
the ways above. See [DOCS.md](../DOCS.md#rust-credentials).

## Step 8: Connect to a Rust Server

1. **Join the server in Rust** on your PC (most official and many community servers support Rust+).
2. **Pair it:** press **Esc**, open the **Rust+** menu and click **Pair with Server**.
   You do not need the Rust+ phone app for this.
3. The bot gets the pairing notification and posts the server in the **#servers** channel of its
   `rustplusplus` category in Discord. Click **Connect** there.
4. A few seconds later the server shows as connected and the other channels fill in.

Nothing appears in #servers after pairing? Check that Step 7 finished (the WebUI shows the account
with a valid token), and look at the add-on **Log** tab for errors.

## Step 9: Configure Features

Once connected, you can set up various features:

### Smart Devices
- Use `/switch` to set up smart switches
- Use `/alarm` to configure smart alarms
- Use `/storagemonitor` for storage monitoring
- If MQTT is enabled, these devices will **automatically appear** in your Home Assistant dashboard
- Smart switch automation includes `AUTO-NIGHT-ANY-ONLINE` (on only at night while any teammate is online; off during daytime or when all teammates are offline)

### Notifications
- Choose the in-game notifications (teammate connections, AFK, deaths) in `#settings`
- Set up team chat bridging

### Information Channels
- The bot will create information channels automatically
- These show server status and team information

### Discord Bot Presence
- When connected, the bot's Discord status displays the server name and online teammate count
- Example: `Playing My Rust Server | 3/5 Online`

## Troubleshooting

See the [Troubleshooting section of DOCS.md](../DOCS.md#troubleshooting).

## File Locations

The add-on stores data in these locations:
- **Credentials**: `/data/credentials/`
- **Server Data**: `/data/instances/`
- **Logs**: `/data/logs/`
- **Maps**: `/data/maps/`
- **Statistics Database**: `/data/statistics.db` (default, configurable via `database_path`)

## Support

For help and support:
- [Official Documentation](https://github.com/alexemanuelol/rustplusplus/blob/master/docs/documentation.md)
- [Discord Support Server](https://discord.gg/vcrKbKVAbc)
- [GitHub Issues](https://github.com/KarlisKocins/homeassistant-addon-rustplusplus/issues)

## Next Steps

After successful setup:
1. Explore the bot's commands with `/help`
2. Set up your preferred smart devices
3. Configure notification preferences
4. If MQTT is enabled, build Home Assistant automations around your Rust devices
5. Enjoy enhanced Rust gameplay with Discord and Home Assistant integration!
