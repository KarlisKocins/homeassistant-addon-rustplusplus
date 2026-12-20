![Rust++: Rust+ Discord bot for Home Assistant](docs/media/banner.jpg)

# RustPlusPlus Discord Bot Add-on

[![Release](https://img.shields.io/github/v/release/KarlisKocins/homeassistant-addon-rustplusplus)](https://github.com/KarlisKocins/homeassistant-addon-rustplusplus/releases)
[![Tests](https://github.com/KarlisKocins/homeassistant-addon-rustplusplus/actions/workflows/tests.yml/badge.svg)](https://github.com/KarlisKocins/homeassistant-addon-rustplusplus/actions/workflows/tests.yml)
[![License: GPL-3.0](https://img.shields.io/badge/license-GPL--3.0-blue.svg)](LICENSE)
![Architectures](https://img.shields.io/badge/arch-aarch64%20%7C%20amd64-green.svg)
[![Open your Home Assistant instance and show the add add-on repository dialog.](https://my.home-assistant.io/badges/supervisor_add_addon_repository.svg)](https://my.home-assistant.io/redirect/supervisor_add_addon_repository/?repository_url=https%3A%2F%2Fgithub.com%2FKarlisKocins%2Fhomeassistant-addon-rustplusplus)

<p align="center">
  <a href="docs/media/rustplusplus-raid.mp4" title="Watch the full video with sound">
    <img src="docs/media/rustplusplus-raid.gif" alt="Rust++ raid alarm demo: 3 a.m. raid, Smart Alarm triggers in Home Assistant, switches and team chat respond, live map shows teammates converging" width="720">
  </a>
  <br>
  <sub>🔊 <a href="docs/media/rustplusplus-raid.mp4">Watch the full video with sound</a></sub>
</p>

A Home Assistant add-on for running the RustPlusPlus Discord bot, which connects to Rust game servers via the Rust+ Companion App — with native Home Assistant MQTT device integration.

---

> [!WARNING]
> ## Rust+ blocks for third-party tools (since 14 Dec 2026)
>
> Facepunch has changed Rust+ so that third-party connections (bots like this one, desktop apps,
> websites) can get your Steam account's **Rust+ access blocked**, usually for about 24 hours. While
> blocked, `/credentials login` fails with **HTTP 423 Locked** and the **official Rust+ phone app
> usually stops working too**. Logging in with the bot is enough to trigger it. This affects every
> third-party Rust+ tool, and Facepunch hasn't said how long this policy will last.
>
> **Until this is clearer, don't use the bot on a Steam account whose Rust+ you need.** If you're
> blocked: stop the add-on, turn off "Start on boot", don't retry, wait a day or more, and contact
> Facepunch support if the phone app is still locked. Since 3.24.17 the bot contacts Facepunch as
> rarely as possible, but that can't prevent the block. Since 3.26.0 it runs in **read-only
> companion mode** by default, like RustPlusDesktop v13: no in-game chat bot, no automatic
> switching, slower polling and no automatic retries ([DOCS](DOCS.md#read-only-companion-mode)).
> That lowers the risk; it doesn't remove it.
> Details in **[Announcement #158](https://github.com/KarlisKocins/homeassistant-addon-rustplusplus/issues/158)**.

---

> ## Event and vending machine features were removed in 3.7.0
>
> In the **Power Trip** update (6 August 2026) Facepunch
> [stopped sending vending machine and event map markers to Rust+](https://rust.facepunch.com/news/power-trip).
> This affects every Rust+ app and bot. Since **3.7.0** the add-on no longer carries the features that
> depended on them: Cargo Ship / Patrol Helicopter / Chinook / Oil Rig / Traveling Vendor / Deep Sea
> notifications and their commands, the `#events` channel posts, `/market` and market subscriptions,
> the WebUI Shops Browser and Insta-Profit, event and shop pins on the map, and event predictions.
>
> For Oil Rig alerts there is still an in-game way: an RF Receiver on **4765** (Small) or **4768**
> (Large) wired to a Smart Alarm. Details in **[Announcement #48](https://github.com/KarlisKocins/homeassistant-addon-rustplusplus/issues/48)**.

---

## About

RustPlusPlus is a powerful Discord bot that provides Quality-of-Life features for Rust players by integrating with the Rust+ Companion App. This add-on packages the bot for easy deployment on Home Assistant, with built-in MQTT discovery so your Rust smart devices appear as native Home Assistant entities.

### Features

- 🏠 **Home Assistant Integration**: Smart devices auto-discovered via MQTT — control switches, monitor alarms, and view storage directly from your HA dashboard
- 🔌 **Smart Device Control**: Control Smart Switches and Smart Switch Groups via Discord (one compact panel per channel), in-game chat, or Home Assistant
- 🚨 **Smart Alarms**: Alarms that notify you when triggered, or open a **raid incident** (one alert card with a thread for the whole raid and a summary of what was lost), work as a **power-loss / cut-wire sensor** in HA, or time the **Oil Rig crate** — also exposed as binary sensors in HA
- 📩 **Personal alerts**: `/notify` sends you a direct message for an alarm (optionally only when you are not in game), a player coming online or low upkeep
- 🏠 **Base HQ board**: one live status board in Discord: base state at a glance, team, server and Tool Cupboard upkeep
- 📦 **Storage Monitoring**: Tool Cupboard upkeep countdowns, low-upkeep alerts at 24h and 6h and `!upkeep 3d` top-up amounts, plus container contents — also exposed as sensors in HA
- 💬 **Team Communication**: Bridge Discord and in-game team chat, with each player's name and Steam picture in Discord
- 👥 **Player Tracking**: Track other teams with BattleMetrics (paid API key), or for free with a Steam Web API key: who is playing Rust now, plus `/steam` lookups (hours, bans, account age)
- 🎮 **Discord Bot Presence**: Bot status shows the connected server name and online teammate count
- 🛠️ **QoL Commands**: Extensive list of helpful commands for Discord and in-game use
- 🗺️ **WebUI**: Live map with gliding teammate pins and night shading, touch gestures and a phone layout, a wall display mode for an old tablet (latched raid alarm, upkeep tiles), team statistics with an activity heatmap and player forecast, map replay, and a raids timeline with replay
- 🔐 **Secured WebUI**: Password/token login on direct access, or open it from the Home Assistant sidebar (ingress) behind HA's own authentication

## Installation

> Since Home Assistant 2026.2, add-ons are called **apps** and the Add-on Store is the **App store**.
> Not using Home Assistant? Run it with Docker instead: see [docs/docker.md](docs/docker.md).

### Step 1: Add the Repository

The quickest way is the **Add repository** button at the top of this page. To do it by hand:

1. Go to **Settings** → **Apps** → **Install app** in Home Assistant (on versions before 2026.2: **Settings** → **Add-ons** → **Add-on Store**)
2. Select the **⋮** menu in the top right corner, then **Repositories**
3. Add this repository URL: `https://github.com/KarlisKocins/homeassistant-addon-rustplusplus`
4. Select **Add**

### Step 2: Install the Add-on

1. Find "RustPlusPlus Discord Bot" in the App store (use the search field)
2. Select it and press **Install**
3. Wait for the installation to complete

### Step 3: Configure the Add-on

1. Go to the **Configuration** tab
2. Fill in the required fields:
   - **Discord Client ID**: Your Discord application's client ID
   - **Discord Token**: Your Discord bot token
   - **Log Level**: Choose your preferred logging level (info recommended)
3. Optionally configure MQTT for Home Assistant integration (see [DOCS.md](DOCS.md#home-assistant-mqtt-integration))

### Step 4: Start the Add-on

1. Go to the **Info** tab
2. Click **Start**
3. Check the **Log** tab to ensure everything is running correctly

## Documentation

| Topic | Where |
|-------|-------|
| Configuration options, Discord bot and Rust+ credential setup | [DOCS.md](DOCS.md#configuration) |
| Player tracking (BattleMetrics or free Steam API key) | [DOCS.md](DOCS.md#player-tracking) |
| Home Assistant MQTT integration, availability, raid alert blueprint | [DOCS.md](DOCS.md#home-assistant-mqtt-integration) |
| WebUI and statistics | [DOCS.md](DOCS.md#webui--statistics) |
| Troubleshooting | [DOCS.md](DOCS.md#troubleshooting) |
| Step-by-step installation walkthrough | [docs/installation.md](docs/installation.md) |
| Running without Home Assistant (Docker) | [docs/docker.md](docs/docker.md) |
| How the code is organised (for contributors) | [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) |
| Maintaining and releasing | [docs/maintaining.md](docs/maintaining.md) |
| Changelog | [CHANGELOG.md](CHANGELOG.md) |

## Support

- [Official RustPlusPlus documentation](https://github.com/alexemanuelol/rustplusplus/blob/master/docs/documentation.md)
- [Discord support server](https://discord.gg/vcrKbKVAbc)
- [GitHub Issues](https://github.com/KarlisKocins/homeassistant-addon-rustplusplus/issues)

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). Security issues: [SECURITY.md](SECURITY.md).

## License

Licensed under the [GNU GPL v3.0](LICENSE). This add-on is based on
[RustPlusPlus](https://github.com/alexemanuelol/rustplusplus) by Alexander Emanuelsson (alexemanuelol).
