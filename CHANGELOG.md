# Changelog

## v3.26.0 (2026-12-23)

### Added

- **A new look for the WebUI, off by default.** Press **Try the new look** on the map, or choose it in
  **Settings**, **Look**; **Classic** brings the old look back. Every browser keeps its own choice. This is
  the first part of a redesign: new colours, typefaces, buttons and line icons on every screen, in the
  same places as before. New layouts follow in later versions.
- **The new look follows the in-game time**: light by day, warm around sunrise and sunset, dark at night. The button
  with the sun and moon, or **Settings**, **Look**, **Colours**, keeps it on day or night instead.
- The menu, window titles, map buttons, squad list, server info and raids of the WebUI are now translated to
  Spanish. The text inside some windows (Raid Planner, Genetics Lab, Cameras, parts of the statistics) is
  still English.

### Fixed

- Changing the WebUI language no longer shows "Disconnected" and "Last update: Never" while connected.
- The notifications list has English buttons and questions in English, not Spanish.
- The Trackers window shows how many minutes, hours or days ago in English; the number was missing.
- **Statistics**, **Map Replay** no longer shows a piece of HTML at the top.
- On a phone, the three parts of the Genetics Lab no longer overlap, and switch cards fit the screen.

## v3.25.3 (2026-12-22)

### Changed

- **The Rust+ notification history is read every 2 minutes** (was 15 seconds), as often as the
  official web app reads it: Facepunch answered with HTTP 429 (too many requests). A pairing made in
  game can take up to 2 minutes to appear. Alarms of the connected server are not delayed; they arrive
  over the live connection.

### Fixed

- **Pairings made since the login are no longer lost** when the first reads of the history fail. Before,
  the first successful read only took the last 2 minutes.
- A server and a device paired within the same read are handled one after the other, so the device is not
  dropped because its server is not saved yet.
- A pairing without a description or picture no longer fails.
- A web app page that stops answering no longer stops pairing and alarms for good: each read has a time
  limit, and a hung browser is restarted.
- The log says when the history was first read, and repeats a lasting failure every half hour with the
  time of the next attempt.

## v3.25.2 (2026-12-21)

### Fixed

- **The web app login now finds Steam's QR code.** On Steam's current sign-in page
  (`steamcommunity.com/openid/loginform/`) the bot never saw the QR code in Steam's network answers,
  so 3.25.1 showed a screenshot instead. The bot now also reads the QR code from the page itself
  every 3 seconds, so Discord and the WebUI get the real "Open in the Steam app" button and a fresh
  code whenever Steam replaces it. Automatic renewal notices a QR request within seconds too.
- The log names Steam's login service answer (address, method, HTTP status) to show how Steam's page
  gets its code.

## v3.25.1 (2026-12-21)

### Changed

- **The official Rust+ web app is now on by default** (option `rustplus_browser`). To keep the bot's
  own Rust+ code, set the option to off. After switching, log in again with `/credentials login`:
  tokens from the bot's own login are refused by the web app's notification history (HTTP 403).

### Fixed

- **The web app login showed "scan this code" without a QR code.** When the bot does not see Steam's
  QR code within 90 seconds (was 45, which a slow machine needs just to start the browser), Discord
  and the WebUI now show a screenshot of the login page instead: scan it if it shows Steam's QR code,
  otherwise it shows where the login stopped.
- The login logs each step: Facepunch's answer to the login address, each page the browser opens
  (host and path only, never login codes), whether Steam's login answered with a QR code, and the
  login exchange. A login the web app opens in a new window is followed there.

## v3.25.0 (2026-12-20)

### Added

- **Use only the official Rust+ web app (option `rustplus_browser`, off by default).** With it on,
  the bot runs the official Rust+ web app (`https://app.playrust.com`, the page Rust+ Desktop shows
  in its internal browser) in a headless Chromium and goes through it instead of its own Rust+ code:
  - **Login:** `/credentials login` and the WebUI login run the web app's own login in the browser:
    the bot presses its "log in" button, shows Steam's QR code, presses Steam's Sign In after you
    approve, and takes the token the web app gets (`/login/exchange`). The Steam name/password login
    is not available with it.
  - **Automatic renewal** (if ticked) runs the same web app login again in the account's kept
    browser profile (`credentials/webapp-profiles/`), without a QR code while Steam keeps the
    sign-in. No Steam refresh token is stored. If Steam wants a QR code again, renewal stops and you
    are told to log in again.
  - **Connection:** opened from the web app's page to the web app's address
    (`wss://api.facepunch.com/companion/socket/...`, with the web app's build as `?v=`), not
    `companion-rust.facepunch.com`. All features that use the connection work as before.
  - **Not used any more with the option on:** the bot's own Steam login, its push device sign-up
    (`companion-rust.facepunch.com/api/push/register`), the Google/Expo push registration, the FCM
    notification listeners, and the WebUI avatar request to `companion-rust.facepunch.com`.
  - **Pairing, alarms, deaths and team logins** come from Facepunch's notification history
    (`/api/history/read`), which the bot reads every 15 seconds from inside the web app page, the way
    Rust+ Desktop 13 reconciles pairings. Each new entry goes to the same handling as before (pairing
    a server, switch, alarm or storage monitor; alarm messages). The last entry handled is kept in
    `instances/webapp-notifications.json`, so a restart neither repeats old ones nor misses ones that
    came while the bot was down. Up to 15 seconds slower than push. A headless browser cannot get push
    notifications, so this replaces them.
  - **No bot messages in the in-game chat**, as in Rust+ Desktop 13. People can still use in-game
    commands (`!pop`, `!time`, switch commands, ...); the answer is posted in the Discord team chat
    channel instead. Automated in-game alerts are not sent (they already go to Discord), and messages
    typed in the Discord team chat channel or sent from Home Assistant are not passed on to the game
    (Discord marks them 🚫). Automatic switching is unchanged.
  - After each login the bot also logs the structure (key names and value types, never values) of
    the web app's notification history and synced data, to help check the format.
  - The add-on image now contains Chromium (larger download); with the option on the add-on uses
    roughly 150-300 MB more memory, more during a login.

## v3.24.17 (2026-12-16)

### Changed

- **The bot contacts Facepunch as rarely as it can.** Since 14 Dec Facepunch locks Rust+ for a
  Steam account that asks for tokens often (HTTP 423 "Locked" on the push sign-up; the phone app
  then can't turn on notifications either), and nobody knows for how long.
  - After a 423 the account counts as locked for 24 hours: no automatic token renewal and no push
    sign-up until then. `/credentials login` and the WebUI now say the account is locked and until
    when, instead of only "HTTP 423".
  - Automatic token renewal runs at most once per 12 hours per account (also when the relay refuses
    the token; that renewal was once per 30 minutes, now once per 6 hours).
  - The bot's push device is signed up again at most once a day per account.
  - Reconnect attempts back off up to 30 minutes between tries (was 5 minutes).
  - After the add-on restarted itself because Rust+ stopped answering, the next such restart waits
    1 hour instead of 10 minutes (for 3 hours).
  - These times are kept in `instances/facepunch-guard.json`, so a restart does not reset them.

## v3.24.16 (2026-12-15)

### Fixed

- **Pairing and alerts stopped reaching the bot after Facepunch dropped the Rust+ sign-in.** On
  15 Dec the game showed "Install and sign in to the Rust+ app" and pairing said "Failed to send the
  push notification". A new token alone did not bring the bot's notifications back. Now, whenever
  the bot gets a new token (automatic renewal, `/credentials login` or the WebUI), it also signs its
  notification device up with Facepunch again and restarts its listener.

## v3.24.15 (2026-12-15)

### Fixed

- **Token renewal storm (3.24.14).** On 15 Dec the Rust+ relay refused even brand-new tokens, and
  3.24.14 renewed the token on every refusal: about 200 new tokens in a minute until Steam refused
  (InvalidParam) and renewal paused for 6 hours. Renewal on a refusal now runs at most once per
  30 minutes, and a token issued in the last 30 minutes that the relay refuses is treated as a
  relay problem: the bot keeps retrying the connection with growing pauses instead of giving up.
- **A dead connection was never restarted.** When every Rust+ request timed out, each poll gave up
  early but still counted as finished, so the "no update for 10 minutes" restart never came (the
  bot sat 35 minutes with no updates). Only a poll that gets every answer counts now.

## v3.24.14 (2026-12-14)

### Fixed

- **A refused Rust+ token is replaced at once.** On 14 Dec the relay refused the token at 09:27 and
  the bot stayed offline until the hourly renewal check at 10:01. With automatic renewal on, the
  bot now gets a new token the moment the relay refuses one, and only tells you when that fails.
- **No restart right after the token works again.** The "no update for 10 minutes" restart counted
  the time the token was blocked, so the bot restarted 2 seconds after reconnecting with the new
  token. That time no longer counts.

## v3.24.12 (2026-12-13)

### Fixed

- **Real cause of the refused Tool Cupboard edits.** The 3.24.11 log showed who edits it: Rust+
  sends a Tool Cupboard update every time upkeep is taken, sometimes several a second, and the bot
  edited the Discord message for each one. Discord allows 5 edits of one message per 5 seconds, so
  it refused them. A storage monitor message is now edited at most once a minute; updates inside
  that minute are shown together in one edit at its end. Button presses still update it at once.

## v3.24.11 (2026-12-13)

### Fixed

- **The 3.24.10 back-off never kicked in.** discord.js names its error
  `RateLimitError[/channels/:id/messages/:id]`, not `RateLimitError`, so a refused edit was still
  retried every few seconds. A refused message is now left alone for 2 minutes, then 4, 8 ... 30.

### Changed

- The back-off log line says which code edited the message, to find what edits one message every
  few seconds (Discord answered with a per-message "shared" limit of 5).

## v3.24.10 (2026-12-13)

### Fixed

- **No more duplicate messages when Discord is busy.** A message is posted again only when Discord
  says it was deleted. Before, any failure to read it (a 429, a network error) made the bot post a
  new copy.
- **Refused edits are not retried at every poll.** When Discord refuses an edit with 429 the
  message is left alone for 2 minutes, then 4, 8 ... up to 30, until an edit goes through.

### Changed

- The rate limit log line names the message and shows Discord's retry-after, scope, global flag and
  bucket, to find out why Discord refuses the edits. Re-sent and re-posted messages are logged.
- Each new reason Discord gives for a 429 (its JSON error code and message, and the scope) is
  logged once.

## v3.24.9 (2026-12-13)

### Fixed

- **Messages were reposted again and again (3.24.8).** Discord answered every message edit with
  429, not only the Tool Cupboard message, so reposting a refused message as a new one only made a
  new message that was refused too, and the bot reposted messages every few seconds. The repost is
  removed. A request that gets 429 three times in a row still fails instead of hanging, and the
  message stays as it was until a later edit goes through.

## v3.24.8 (2026-12-13)

### Fixed

- **Tool Cupboard message edit never finished (real cause).** The 3.24.7 Discord trace showed
  Discord answering every edit of that one message with 429 (too many requests) and discord.js
  retrying it every second without end. After 3 such answers in a row the request now fails, and
  the bot posts the message again as a new one and deletes the old one, which starts with a clean
  limit. This applies to every message the bot edits.

## v3.24.7 (2026-12-12)

### Fixed

- **Tool Cupboard message edits hung.** On 3.24.6 the edit of the storage monitor message still hung
  (25+ minutes) without any error or rate limit. The message is now edited only when something it
  shows has changed (items, upkeep time, name, settings), instead of every 5 minutes with both
  pictures re-uploaded each time.

### Changed

- **Discord request trace.** Every Discord HTTP request is kept in a small in-memory trace (start,
  end, status, time taken). When a storage monitor's Discord work hangs, the log shows the last
  lines, so it is clear whether the request was sent, waiting in the queue, or never answered.

## v3.24.6 (2026-12-12)

### Changed

- **Memory log runs a full garbage collection.** The add-on now starts Node with `--expose-gc`, and
  the 10-minute memory line adds what is left after a full GC. Memory has been growing about 80 MB
  every 10 minutes until Home Assistant kills the add-on; this shows whether that is a real leak or
  garbage that was not collected yet.
- **Long Discord waits are logged.** Any Discord rate limit wait of 10 seconds or more is logged
  (route, sublimit, global), including Discord's hidden sublimits, which discord.js waits out
  silently. On 3.24.5, editing the Tool Cupboard message hung for over 15 minutes.

### Fixed

- **Bot stayed offline after a reconnect.** On 2026-12-12 at 23:26 the Rust+ connection dropped and
  reconnected, but the connect sequence waits for Discord messages, and Discord requests in that
  state never finished, so polling never restarted (Discord showed everyone offline until a
  restart). A Discord rate limit wait of more than a minute now fails that one request, which is
  logged, instead of hanging everything behind it.
- **Self-restart when updates stop.** If the bot should be connected but no Rust+ update has
  finished for 10 minutes, it logs why and exits, and the Home Assistant Supervisor starts it again
  (skipped while the Rust+ token is rejected, since a restart can't fix that).

## v3.24.5 (2026-12-12)

### Fixed

- **Every storage monitor round froze polling for 90 seconds.** Live logs on 3.24.4 showed each
  storage monitor round (every 5 minutes) stuck in "storageMonitors" until the 90-second guard gave up,
  so team, time and switches paused each time. Discord messages and pictures for a storage monitor
  (card, upkeep alerts, decaying/disconnect notices) are now waited for at most 30 seconds; if one is
  still running, the log names the exact part ("card picture", "Discord fetch message", "Discord edit
  message", ...) and later rounds skip that work until it ends instead of stacking more on top.

## v3.24.4 (2026-12-12)

### Fixed

- **Teammates stayed offline and nothing updated after a start.** One polling round never finished
  (an await that never settled), and every later round waited for it, so team, time, switches, Base HQ
  and Home Assistant entities froze until the next restart. A round that runs longer than 90 seconds is
  now given up, the log names the step it was stuck in, and polling carries on.

## v3.24.3 (2026-12-12)

### Changed

- The memory line in the add-on log now comes every 10 minutes and also shows Buffer memory and the
  size of the places that could hold on to it (pending Rust+ requests, the relay send buffer, camera
  listeners, MQTT queues, WebUI clients, timers, Rust+ messages and camera frames received), to find
  the memory leak behind the restarts.
- Camera frames that keep arriving after a camera was closed are counted, and the bot asks the server
  again (at most every 30 seconds) to stop streaming that camera.

## v3.24.2 (2026-12-12)

### Fixed

- **The add-on was restarted about every 50 minutes while camera alerts were on** (exit code 137,
  "Watchdog missing application response"), and in the minutes before each restart Rust+ requests
  timed out, so teammates showed offline and boards stopped updating. The camera watcher checked a
  camera every 3 seconds and drew a full HD picture each time. It now checks every 20 seconds and
  draws the picture only when it sends an alert.

### Added

- The add-on log shows memory use every 30 minutes (a warning when it passes 800 MB).

## v3.24.1 (2026-12-12)

### Fixed

- **Camera alerts named a Steam ID that does not exist.** Rust+ camera ray entities do not always carry
  a Steam ID (live: `12803022388819912826`, which is no Steam account). Only real Steam IDs are linked
  or matched against the team now; other players are shown as *an unknown player*, share one cooldown
  per camera, and are not alerted when an online teammate stands within 60 m of the camera.

## v3.24.0 (2026-12-12)

### Added

- **#camera-alerts channel** (in Rust+ Feeds) with a control panel at the top: turn alerts on or off,
  post in the channel, *DM me* (for whoever presses it), add a camera, pick the cameras and the cooldown
  from menus, and see the status and the last alert. Camera alerts are posted in this channel now
  (#activity only if the channel is missing). WebUI and `/cameraalert` changes update the panel.

## v3.23.0 (2026-12-11)

### Added

- **Camera player alerts (optional, off by default).** While you are offline, the bot looks through your
  saved cameras one after another and sends the camera picture when a camera sees a player outside your
  team: in #activity and/or as a direct message to chosen members, with a cooldown per player and camera.
  Set it up in the Cameras window (*Player alerts*) or with `/cameraalert on|off|status`. Home Assistant
  gets a *Camera player spotted* event and a *Camera alert picture* image entity. Opening a camera always
  takes priority over the background watching.

## v3.22.1 (2026-12-11)

### Changed

- **Guides no longer mention the old credential application or FCM values.** One Steam login
  (`/credentials login`, or the WebUI Steam login) sets up the notification link and the Rust+ token
  together, so the PC application steps are gone from DOCS.md and the installation guide. The
  information channel's *Credentials* button and `/help` now open the Steam login guide of this add-on.
  `/credentials` command texts talk about Rust+ accounts instead of FCM credentials; `/credentials add`
  stays as an advanced fallback.

## v3.22.0 (2026-12-11)

### Added

- **3D camera view.** A *3D* switch in the Cameras window shows the camera's surroundings in 3D from the
  camera's real position: terrain, ground colours, water, roads and rocks from the server's map file, trees
  on the map's forest areas and grass on its grass areas, and players in view with name tags. Bases,
  deployables and rocks the camera sees are rebuilt from its depth as shaded surfaces (Rust+ does not say
  which building piece was hit; with the Premium view that comes later). Sun and sky follow the in-game time.
  The models are our own; no game assets. *Save* saves the 3D picture.
- The terrain API also returns the map's grass and forest layers.

### Fixed

- **Bot stopped answering after a player walked in front of a camera.** Rust+ sends a player's Steam ID as
  the camera entity id, which is larger than the 32-bit field our protocol file had, so the camera frame
  failed to decode. The error was thrown inside the websocket handler, which stops that socket from reading
  anything else: switches, polls and commands then timed out until the add-on was restarted. Entity ids are
  now 64-bit, and a Rust+ message that still fails to decode is logged and skipped (a camera frame keeps its
  picture without the entities) instead of stalling the connection.

## v3.21.0 (2026-12-11)

### Added

- **Rust+ Premium camera view.** A *Premium* switch in the Cameras window (saved per server) asks the server
  for the objects in view as well as the rays. With Rust+ Premium on the paired Steam account, players get a
  name tag with their pose and every building piece and deployable a marker coloured by grade. Without
  Premium the server sends rays only and the window says so. `/camera` and snapshots follow the same switch.

### Changed

- The vendored rustplus.js proto (rpp4) has `AppCameraView` (broadcast field 12).
- Test fixture: a live Premium camera stream from HandyS11/RustPlusApi (MIT).

## v3.20.3 (2026-12-11)

### Fixed

- Current Rust map files (version 10) failed to load with "Map file chunk uses several passes": they have an
  8-byte timestamp after the version, which is now skipped.

## v3.20.2 (2026-12-11)

### Added

- Groundwork for the 3D camera world: when the Rust server offers its map file, the add-on downloads it once
  (kept in `/data/maps/level`, the newest 3 maps), reads the terrain, ground types, prefab positions, roads and
  rivers, and logs what the map holds. New WebUI API: `/api/world3d/<guild>/status`, `/terrain` and `/objects`.
- The log shows each camera's position and rotation once, as the server reports them.
- Our own low-poly models for the coming 3D view (`public/js/camera/fallback-models.js`): building pieces in
  every grade, doors, high walls, deployables, trees, ores, rocks and players. No game assets.

### Security

- The map file URL comes from the game server, so it must be https to a public host name (no IP address,
  localhost or port), every redirect is checked the same way, and the download is capped at 400 MB and 5 minutes.

## v3.20.1 (2026-12-11)

### Changed

- The log now says once per connection whether the Rust server offers its map file (needed for the planned
  3D camera world), whether cameras are enabled, and the map size and seed.

## v3.20.0 (2026-12-11)

### Added

- **Live cameras in the WebUI.** A new *Cameras* window shows CCTV cameras, PTZ cameras, auto turrets and
  drones live, with an HD render: lighting rebuilt from the depth Rust+ sends, haze, a sky that follows the
  in-game time and a sharp 3× upscale (*Classic* shows the flat Rust+ app colours). Look around by dragging
  or with the arrow keys, zoom PTZ cameras, fire and reload turrets, fly drones with WASD. Players in view
  get name labels. Cameras are saved per server, and the fixed monument cameras are one click away.
- **`/camera id:`** posts an HD picture of a camera in Discord.

### Fixed

- **Cameras work with the December 2026 Rust update.** The update changed the camera protocol (a view
  version on subscribe, a new ray encoding and sampling pattern). The add-on now speaks the new protocol;
  the bundled rustplus.js camera code no longer works with current servers.

## v3.19.2 (2026-12-11)

### Fixed

- **The bot could go offline for hours and fill the log with "Tokens did not replenish in time".** When the
  Rust+ connection dropped while it was still starting up, the bot never reconnected, and the dead connection
  later started polling with an empty request budget. Switches and refreshes from Discord, the WebUI and Home
  Assistant stopped working until the add-on was restarted.
  - A connection that closed or was replaced stops and never starts polling.
  - The Rust+ request budget refills from the clock instead of a separate timer, so it cannot get stuck at zero.
  - Polls no longer overlap, and polling skips a round when the budget runs low, so switch presses go first.
  - A watchdog checks every minute: if the bot should be connected but has no connection and no reconnect
    pending for 2 minutes, it reconnects.
  - The team leader's extra connection no longer cancels the main reconnect, and a missing team info no longer
    crashes the startup.

## v3.19.1 (2026-12-11)

### Fixed

- **Rust++ dashboard tiles showed only the server name.** Home Assistant puts the server (device) name in
  front of every entity name, so on the tiles "Rustafied.com - EU Long - ..." cut off the part that matters.
  Each tile now shows the entity's own name (Player Count, Night, the teammate's name, the Tool Cupboard's
  name, ...), or the name you gave it in Home Assistant. Press *Create or update the Rust++ dashboard* in the
  WebUI again to get the new names.

## v3.19.0 (2026-12-11)

### Added

- **Much more of the game in Home Assistant.** Next to the smart devices, each Rust server device now has:
  - a sensor per **teammate**: `online`, `afk`, `dead` or `offline`, with grid, monument, leader, AFK minutes
    and spawn, death and offline times as attributes. Teammates who leave the team are removed.
  - **In-game time**, **Night** (on at in-game night), **Next sunrise or sunset** (a timestamp),
    **Wipe started** and **Teammates online**.
  - **Rust+ connected**, which stays readable when the server connection is down.
  - a **"<name> protected until"** timestamp sensor for every Tool Cupboard (empty while decaying), with
    hours left, the resource that runs out first and the materials as attributes.
  - three **event entities**: **Raid** (`started`, `ended` with a summary), **Team** (`died`, `came_online`,
    `went_offline`, `went_afk`, `joined`, `left`) and **Team chat message**.
  - a **Team chat** notify entity: `notify.send_message` to it writes in the in-game team chat.
  - the server **Map** as an image entity (with monument icons, as on Discord).
- **A ready-made Rust++ dashboard.** The new *Home Assistant* window in the WebUI creates (or updates) a
  "Rust++" dashboard in the Home Assistant sidebar with one page per server: server and time, team, Tool
  Cupboards, raid and team activity, the map, switches, alarms and storage monitors. *Show YAML* gives the
  same dashboard to paste into one of your own. The add-on now asks for Home Assistant API access
  (`homeassistant_api`) for this: it reads the entity ids from Home Assistant's registry and saves the
  dashboard.
- **Three new blueprints:** Tool Cupboard upkeep low (phone alert under a number of hours or when it
  starts decaying), teammate alerts (phone and/or a speaker when a teammate dies, comes online, ...), and
  in-game night lights (lights dim at Rust sunset and come back at sunrise).

### Fixed

- Storage monitor sensors showed `<built-in method items ...>` instead of a value: the template read the
  Jinja dict's `items` method. The state is now the total number of items, the contents stay attributes.

## v3.18.1 (2026-12-11)

### Added

- **Run it without Home Assistant.** The same image now starts with plain Docker: settings come from
  environment variables (`DISCORD_TOKEN`, `WEBUI_PASSWORD`, ...) or `/data/options.json`. Compose
  example and all variables in [docs/docker.md](docs/docker.md). Outside Home Assistant the WebUI
  never treats a request as coming through ingress, so it always asks for the password or token.

### Changed

- **Install steps use the new Home Assistant names.** Since Home Assistant 2026.2 add-ons are called
  apps: **Settings** → **Apps** → **Install app**.
- **Releases publish themselves.** When a version bump lands on `main`, the Release workflow creates
  the `vX.Y.Z` tag and the GitHub release from this changelog, so the release badge stays current.

## v3.18.0 (2026-12-11)

### Changed

- **Auto lights: separate "turn on" and "turn off" timing.** Smart switches in AUTO-DAY, AUTO-NIGHT and
  AUTO-NIGHT-ANY-ONLINE now have two offsets instead of one: when the switch turns on and when it turns
  off, each in real minutes from -120 (earlier) to +120 (later). For example on -15 and off +15 keeps a
  night light on 15 minutes longer at both ends. Edit them in the switch's Edit dialog in Discord or the
  WebUI. Switches that had the old single offset keep it for both until edited.

## v3.17.1 (2026-12-10)

### Changed

- **Raid planner with Rust item icons.** The WebUI raid planner shows the game's own icons for doors,
  hatches, high external walls, the Tool Cupboard, C4, rockets, satchels, explosive ammo and sulfur
  instead of emoji. Walls, foundations and floors show their building material. If an icon can't be
  loaded, the old emoji is shown.

## v3.17.0 (2026-12-10)

### Added

- **Recipe cards with item icons.** `/craft`, `/recycle` and `/research` answer with a picture of the
  recipe in the loot-window style: ingredients + ... > result for crafting (amounts multiplied by the
  quantity), the item > what the recycler gives for recycling (chances shown as a percentage), and the
  item + research table scrap > blueprint for research. The craft time, the workbench scrap and the
  calculated recycle breakdown stay as text. The Recycle button on a storage monitor shows what the box
  turns into the same way. If the picture can't be drawn, the old text lists are used.

## v3.16.0 (2026-12-10)

### Added

- **Storage boxes look like the in-game loot window.** A storage monitor on a box (anything but a Tool
  Cupboard) now shows its contents as a grid of slots with Rust's own item icons and amounts, blueprints
  marked "BP", in Discord (as a picture in the message) and in the WebUI (Devices > Storage Monitors).
  What changed since the box last changed gets a green +N or red -N, items taken out entirely show as
  faded slots, and the message says when it changed.
- **Icons for every Rust item.** The add-on downloads an item's icon the first time it is needed and
  keeps it in `/data/icons`, so the repository ships no copies. Icons come from a Rust wiki that serves
  Facepunch's 180 px item renders; only items listed in the add-on's item list are fetched. When an icon
  can't be had, the slot shows the item's name. The WebUI serves them under `/images/items/`.

## v3.15.2 (2026-12-10)

### Changed

- **Upkeep numbers say what they are.** Rust+ does not send the Tool Cupboard's upkeep cost, so the
  card shows what the TC actually used. It is now titled "Used per 24 hours", a material the TC has
  not taken yet says "not used yet" instead of a bare x0, and a note says the numbers can be below
  the in-game cost (Rust only charges a block for upkeep after its decay delay ends, so new building
  pays nothing at first). The protection time still comes straight from the game. The wall display
  shows "used/day".

## v3.15.1 (2026-12-10)

### Changed

- **Upkeep materials in colour.** On the Tool Cupboard upkeep card (Discord and WebUI) each material has
  its own colour: stones grey, metal fragments blue, high quality metal teal, wood orange. The one that
  runs out first gets a gold frame and a "FIRST OUT" tab, and the others are dimmed a little. The
  Discord card also shows how much of each is in the cupboard and how long it lasts. The wall
  display's per-day upkeep uses the same colours.

### Fixed

- The Discord Tool Cupboard message no longer lists the upkeep resources and the "learning" note twice:
  the item list under the card now holds only the other items (and is left out when there are none).

## v3.15.0 (2026-12-10)

### Added

- **Tool Cupboard upkeep with item icons, like in game.** A Tool Cupboard's storage monitor message in
  Discord now carries a card drawn like the game's TC panel: "Cost per 24 hours" with the icons and
  amounts of stones, metal fragments, high quality metal and wood, and "Protected for 0d 15h 28m 48s"
  in green (amber under 6 hours, red when decaying). The resource that runs out first is amber. The
  card is redrawn every time the monitor updates; the live countdown stays in the text above it.
- The WebUI **Devices** panel shows the same card for each Tool Cupboard, with how long each resource
  lasts, a "first out" badge, a countdown that ticks every second and what is in the cupboard. The wall
  display's Tool Cupboard tiles show the upkeep per day with icons.
- Rust+ does not send the upkeep cost, so it is estimated from how fast the cupboard empties (as
  `!upkeep` already did). Until about 2 hours of data are in, the card shows what is in the cupboard
  and says it is still learning.
- The four item icons are Facepunch's own (`src/resources/images/items/`, see the README there).

## v3.14.0 (2026-12-10)

### Added

- **Devices in the WebUI.** A new **Devices** panel lists the connected server's Smart Switches, Smart
  Alarms and Storage Monitors in three tabs. Edit a device's name (alarms: also the message, in-game
  command and @everyone mention; Tool Cupboards: the @everyone decay mention), remove it, or add one by
  entity ID. Rust+ cannot pair a device from outside the game, so adding by ID asks the server about
  the entity first and only saves it when the server answers with the right device type; a wrong type,
  unknown ID or duplicate gets a clear message. Adds, edits and removals send or delete the Discord
  message and the Home Assistant entity, exactly like pairing in-game and the Discord buttons.

### Changed

- In-game pairing (both notification listeners) and the WebUI now share one implementation in
  `src/util/smartDevices.js` instead of three copies of each pairing function.

## v3.13.1 (2026-12-10)

### Fixed

- **Pairing a Tool Cupboard storage monitor no longer crashes on relay servers.** Buttons, menus and
  forms carried their server and device ids as JSON in the Discord custom id, which is capped at 100
  characters. With a relay server key (`relay-<uuid>`) the Tool Cupboard "everyone" button came to
  115 characters and the pairing failed with `Invalid string length`. The ids now use a compact form
  (`src/util/customId.js`) that stays well under the cap for every button, menu and form, and buttons
  on messages sent by older versions still work.

## v3.13.0 (2026-12-08)

### Changed

- **Monument icons on the WebUI map and the Discord map image.** Each monument now has a flat white
  icon on a coloured disc (red for monuments, green for safe zones, blue out at sea, grey for train
  tunnels) in place of the emoji badges and the text-only Discord labels. The WebUI keeps the name
  label above the icon; the Discord map prints the name under it. The 37 icons are drawn for this
  add-on (`public/js/map/monument-icons.js`); the Discord map uses PNG copies made by
  `scripts/render-monument-icons.js`. Monuments the WebUI did not know now show their proper name.

## v3.12.0 (2026-12-08)

### Added

- **Genetics Lab in the WebUI.** Enter your clones per plant in numbered gene rows, pick a breeding
  goal (best clone, 3G 3Y, 4G 2Y and other presets, or exact genes with `?` for any gene) and get ranked
  route cards with their chance, generations, clones and plants, including routes of up to three
  generations that breed helper clones first. The route inspector walks through each planter run. A 3D large planter shows where each clone goes, with numbered slots,
  gene labels and seeds flying into the centre for each winning gene. It uses Facepunch's own Rust
  models of the large planter and each plant (see `public/models/genetics/README.md`). three.js (MIT)
  and the models are served by the add-on, so the lab works offline. The lab's code is written for
  this add-on; the idea comes from the Genetics Lab in RustPlusDesktop.

## v3.11.0 (2026-12-08)

### Changed

- **Discord channels in three categories:** 🎮 Rust+ Control (information, commands, switches, switch
  groups, alarms, storage monitors), 📡 Rust+ Feeds (team chat, activity, trackers) and 🛠️ Rust+ Admin
  (servers, settings). Channels get an emoji and a kebab-case name (`📦・storage-monitors`) and a topic.
  Existing servers are moved over once at the first start: channels keep their ids and messages. See
  [Discord channels](DOCS.md#discord-channels).
- **Every bot message now uses Discord's newer layout (Components V2)**, like the settings and switch panels.
  - Server, tracker, Smart Alarm and Storage Monitor cards: a coloured card with the title and picture at
    the top, the details below and the buttons inside the card.
  - Trackers list one player per line with links to Steam and BattleMetrics.
  - Storage Monitor contents read as "Item · Quantity" rows.
  - The activity feed, the BattleMetrics player list and the raid summary use the same cards.
  - The map in #information is a card with the server name and when it was last updated.
  - Slash command replies (/craft, /recycle, /upkeep, /players, errors and so on) are cards too.
  - Only an @everyone alarm pings: names and chat text inside cards never do.
- Existing cards switch over the next time they update: the bot posts the new card and deletes the old one,
  so a card can move to the bottom of its channel once. Raid cards posted before the update keep their old
  look, because their thread hangs off that message.
- Team chat sent as embeds (when the webhook can't be used) stays as before.

## v3.10.1 (2026-12-07)

### Changed

- **New artwork.**
  - Add-on store icon and logo.
  - New bot avatar (the bot sets it at its next start).
  - Pictures on the raid card for raid in progress, snoozed and over.
  - A tab icon for the WebUI, and a background on the WebUI login page.
  - A picture on the empty Raids card.
  - A README banner.

## v3.10.0 (2026-12-07)

### Added

- **Smart Alarm modes:** a menu on each alarm card in #alarms chooses what the alarm does: *Alarm* (as
  before), *Raid incident*, *Power sensor* or *Oil Rig crate*. See [Smart Alarm modes](DOCS.md#smart-alarm-modes).
- **Raid incidents:** the first trigger posts one alert card in #activity with *I'm on it*, *Snooze 15m*
  and a menu to turn on a switch group, and opens a thread for repeat triggers, teammate deaths and items
  lost from storage monitors. After 30 quiet minutes it posts a summary and archives the thread. Needs
  the *Create Public Threads* permission (without it, the lines go to #activity).
- **Raids card in the WebUI dashboard:** the open incident and the last 20, in order, with a *Replay on
  map* button for the incident's time.
- **Personal alerts (`/notify`):** a direct message when an alarm goes off (optionally only when you are
  not in game), a player comes online, or a Tool Cupboard drops below a number of hours. The 📩 *DM me*
  button on an alarm card does the same for that alarm. See [Personal alerts](DOCS.md#personal-alerts).
- **Power sensor mode:** Home Assistant follows the alarm's power (device class *power*, ON while
  powered) instead of a 10 second pulse, for power-loss and cut-wire set-ups.
- **Oil Rig crate timer:** an alarm wired to an RF Receiver on the Oil Rig frequency starts a 15 minute
  countdown, with in-game reminders at 5 and 1 minutes and at the unlock. `!rig` shows the time left.

### Changed

- The Smart Alarm *entity_update* event sent to Home Assistant includes the alarm's `mode`.

## v3.9.0 (2026-12-07)

### Added

- **Base HQ board** in #information: one status message (Discord Components V2) for the connected server.
  Its colour and status line give the base state at a glance (green, amber for a Tool Cupboard under 24h
  or an unreachable device, red under 6h, decaying or an alarm in the last 15 minutes). Below that are
  the server, the team and the base: each Tool Cupboard's upkeep, switches on and the last alarm. It has a
  Refresh button. It replaces the *Server Information* and *Team Member Information* messages, which
  are deleted once. See [Base HQ board](DOCS.md#base-hq-board).
- **Tool Cupboard upkeep runway:** which resource runs out first and the upkeep per day, learned from the
  Tool Cupboard's own use. Alerts go out at 24 hours and 6 hours left, not only when it is already decaying.
  `/upkeep days:3` and `!upkeep 3d` say what to add. See [Tool Cupboard upkeep](DOCS.md#tool-cupboard-upkeep).
- **WebUI wall display** (`?mode=wall`, or *Wall display* in the menu): map plus big tiles for the in-game
  clock with a countdown to night or day, squad, Tool Cupboard upkeep and the last alarm. A Smart Alarm
  turns the screen red until tapped (with a beep once sound is enabled), it keeps the screen on where the
  browser allows, dims when nothing changes and shifts against burn-in. See [Wall display](DOCS.md#wall-display).
- **WebUI on phones:** pinch to zoom, drag and double-tap on the map, and a bottom bar (Map, Squad, Chat,
  Settings, More). Before this, the map could not be moved by touch and the sidebar could not be opened
  on a phone.
- **Living map:** teammate pins glide between updates with an arrow for the direction of travel, a
  teammate who dies fades out, and the map darkens at in-game night (can be turned off). Respects the
  system's reduce-motion setting.

### Changed

- **#switches and #switchgroups are compact panels:** one line and one button per switch, on/off buttons
  per group, and a *⚙ Manage…* menu that opens a device's full card only for you. Many changes at once are
  batched into one edit. The old per-device messages are deleted once.
  See [Switch and group panels](DOCS.md#switch-and-group-panels).
- **#settings is three panels** instead of 18 messages with header images, and shows who changed a
  setting last.
- **#teamchat uses a webhook:** in-game messages appear under the player's name and Steam picture (needs
  *Manage Webhooks* in #teamchat; otherwise the old embeds are kept). Messages you send from Discord get a
  ✅, 🔇 or 💤 reaction saying whether they reached the game. See [Team chat in Discord](DOCS.md#team-chat-in-discord).
- **Times are live Discord timestamps** (shown in each reader's time zone and counted down by their
  Discord app): Tool Cupboard upkeep, Smart Alarm last trigger, Steam tracker "since" times, and the
  wipe, day/night, AFK and offline times on the Base HQ board. Fewer message edits are needed.
- `/upkeep` without an item now shows your Tool Cupboards instead of an error.

### Fixed

- Instance files from older versions now get the `battlemetricsPlayers` information message id.
- WebUI: an error at start-up when the statistics loaded before team data arrived.

## v3.8.0 (2026-12-07)

### Added

- **Free player tracking with a Steam Web API key** (new option `steam_api_key`, free at
  steamcommunity.com/dev/apikey). Without a BattleMetrics key, trackers now follow Steam presence:
  each player shows as playing Rust, online on Steam or offline, with how long, and "started / stopped
  playing Rust" is posted to the activity channel and in game. Players can be added by SteamID64,
  profile link or custom URL name, in Discord and the WebUI. Steam cannot tell which server a player
  is on, and private profiles show as offline; see [Player Tracking](DOCS.md#player-tracking).
- **`/steam player:<id or link>`**: Rust hours (total and last 2 weeks), account age, VAC, game,
  community and trade bans, and whether the player is in Rust now. Only the asker sees it.

### Security

- The WebUI showed the server name, map name and player counts without escaping them. A server
  owner could put HTML in the server name and run script in the WebUI (which, through ingress,
  runs on the Home Assistant origin). They are escaped now.

## v3.7.0 (2026-12-07)

### Added

- **Automatic token renewal (opt-in, off by default).** Tick **Renew the token automatically** at the
  WebUI Steam login, or use `/credentials login auto_renew:True`, and the add-on renews the Rust+ token
  about 4 days before it runs out. It keeps the Steam refresh token of that login (about 200 days) in
  the guild's credentials file. That token gives web access to the Steam account, so read
  [Automatic renewal](DOCS.md#rust-auth-token-relay-connection) first. Turn it off in the WebUI or
  with `/credentials stop_auto_renew`; failures are told to the owner by DM.
- **Daily live check of the login.** A scheduled GitHub workflow walks the logged-out part of the
  Facepunch and Steam login every day and opens an issue when either side changes.

### Removed

- **Features Facepunch broke in the Power Trip update (6 Aug 2026):** vending machine search and
  notifications (`/market`, `!market`), the WebUI Shops Browser and Insta-Profit, and event
  notifications and predictions (cargo ship, patrol helicopter, CH47, oil rigs, traveling vendor, deep
  sea) with their text commands (`!cargo`, `!heli`, `!chinook`, `!small`, `!large`, `!events`,
  `!deepsea`, `!vendor`). Their settings are removed from existing instances and the settings
  menu is rebuilt once. The bot no longer creates the **#events** channel; an existing one can be
  deleted by hand.
- **The "Automatic saving" token userscript** and its endpoint. It no longer worked after Facepunch's
  login rework; use `/credentials login` or the WebUI Steam login.

### Security

- **All Dependabot alerts fixed** (`npm audit`: 0). `rustplus.js` is vendored without its CLI, jimp is
  updated to 2.x, and the outdated `request`, `request-promise` and `uuid` used by the push receiver are
  replaced by small built-in shims. GraphicsMagick is no longer installed.
- The credentials file is now written readable by its owner only.
- **WebUI hardening for direct access:** changing `webui_password` ends all existing sessions; password
  logins pause after 30 failures in 15 minutes from all addresses together (per-address limits do not
  help behind a reverse proxy); a warning is logged for a `webui_password` shorter than 12 characters.
  DOCS now explains why the WebUI port should not be forwarded to the internet.
- WebUI rate limits now use `express-rate-limit`. IPv6 clients are counted per network, so rotating
  addresses no longer gets around a limit.
- Renewal errors are cleaned of the Steam refresh token and anything shaped like a JWT before they
  are stored, logged, sent or shown.

## v3.6.3 (2026-12-06)

### Fixed

- **Steam login: "Invalid Params" from Steam.** Steam's OpenID "Sign in" form is
  `multipart/form-data`, and Steam answers a URL-encoded post of the same fields with "Invalid Params".
  The add-on now sends the form with the form's own encoding. Checked against the live Steam endpoint.
- **No token after the Steam sign-in (Facepunch's October 2026 login rework).** The Facepunch login now
  starts with the Rust+ app's return address (`/login?returnUrl=/app?returnUrl=rust-plus://rust-auth-session`)
  and reads the token from the `rust-plus://rust-auth-session/?token=...&steamId=...` redirect, which it
  never follows. Without it the login ends on `rust.facepunch.com/companion` with no token.
- **Facepunch refuses Windows browsers at its `/app` step**, so the add-on now identifies as Chrome on
  Linux. Checked live: `/app` redirects for Linux and answers with a page for Windows.

## v3.6.2 (2026-12-06)

### Fixed

- **Steam sign-in step: the right form is submitted.** When Steam's OpenID page holds more than one form
  posting to `/openid/login`, the add-on now submits the sign-in form (`action=steam_openid_login`,
  `id="openidForm"`) instead of the first one.
- **Clearer error when Steam refuses the sign-in.** The error now includes Steam's own error message from
  its "Steam Community :: Error" page and the names of the fields that were sent (never their values or
  other page content).

## v3.6.1 (2026-12-06)

### Fixed

- **"Steam did not send the sign-in back to Facepunch (answered 200)".** After a successful Steam login,
  Steam can answer the OpenID sign-in with a page (a form that posts the sign-in to Facepunch, or a
  page redirect) instead of an HTTP redirect. The add-on only followed HTTP redirects; it now also
  posts that form to Facepunch the way a browser does, or follows the page redirect. If Steam shows
  anything else, the error names the page title and where its forms point (no page content).
- **Token messages no longer send people to the Facepunch login page.** Opening
  `companion-rust.facepunch.com/login` in a browser does not give a token any more (outside the Rust+
  app it just moves on to `rust.facepunch.com/companion`). The expiry, missing and rejected token
  messages and `/credentials get_token` now point to `/credentials login` and the WebUI's
  **Get token with the Steam app**.
- **Steam Guard codes from any authenticator.** The WebUI password login has an optional Steam Guard code
  field, so you can log in in one step, and the texts no longer assume the Steam mobile app: a code
  from SIH or another Steam Guard authenticator works the same.

## v3.6.0 (2026-12-06)

### Added

- **Add a Rust+ account from the WebUI, without the credential application.** The Rust+ relay token panel
  now has **Add account with the Steam app**: choose the Discord member, scan the Steam QR code in the
  Steam mobile app and approve. The add-on gets the Rust+ token, registers its own push device with
  Google (FCM), Expo and Facepunch, stores the account in the same shape `/credentials add` writes (the
  first account becomes the hoster) and starts its notification listener. An account that already exists
  only gets the new token.
- **`/credentials login` in Discord.** The bot answers (only to the member) with the Steam QR code and an
  **Open in the Steam app** button, so on a phone you approve the login without scanning anything. The
  account is added for that member, or its token is renewed.
- **Steam login without a QR code.** The WebUI can log in with the Steam account name and password, then
  Steam Guard: approve in the Steam app or enter the code from the app or email. The password goes to
  Steam only and is never stored or logged.
- **Copy link** next to the QR code, for the Home Assistant phone app, where the "open in the Steam app"
  link may not reach the Steam app.
- **Beginner guide.** Installation guide Step 7 (link your Rust+ account) and Step 8 (pair and connect)
  are rewritten step by step; the nonexistent `/pair` command is gone from the docs.

### Fixed

- **Empty Rust+ relay token panel.** A server with no accounts yet showed "No credentials are registered
  yet" and nothing to do; it now shows the add-account form. The Facepunch login link, which does nothing
  in a normal browser, moved into the automatic-saving details.
- **Stale WebUI after an update.** The WebUI's HTML, JavaScript and CSS are now served with
  `Cache-Control: no-cache`, so the browser picks up new panels after an add-on update instead of running
  the cached old scripts.

## v3.5.0 (2026-12-06)

### Added

- **Get the Rust+ token with the Steam app.** The Facepunch login page does nothing useful in a normal
  browser: after the Steam login it only hands the token to the Rust+ phone app. The WebUI's Rust+ relay
  token panel now has a **Get token with the Steam app** button. It shows a Steam QR code. You scan and
  approve it in the Steam mobile app, and the add-on does the rest itself: it starts the Facepunch login,
  logs in to Steam with the approved QR session (no password), submits Steam's sign-in form, finishes the
  Facepunch sign-in and saves the token. The Steam session lives only in memory for that one login. Only
  `steamcommunity.com` and `companion-rust.facepunch.com` are contacted, and the token is never returned to
  the browser or logged. New dependencies: `steam-session` and `qrcode`.

## v3.4.0 (2026-12-06)

### Changed

- **Existing Discord channels are reused and duplicates are deleted on startup.** The bot loads all channels in
  the server and keeps one `rustplusplus` category: the one it already uses, otherwise the oldest. Other
  `rustplusplus` categories are deleted **together with every channel inside them**. Inside the kept category, an
  existing channel with the right name is reused instead of a new one being created, and extra same-named
  channels are deleted. This cleans up the duplicate categories left behind when the add-on lost its instance
  data (reinstall, wiped `/data`). The bot needs the Manage Channels permission for the deletes.

## v3.3.0 (2026-11-12)

### Added

- **Connect through the Rust+ relay.** The November 2026 Rust update removed direct Rust+ connections, so the
  bot now connects through `companion-rust.facepunch.com` using the server's relay id (from the in-game
  pairing) and the account's Rust+ auth token. Servers without a relay id are still tried directly. Based on
  upstream alexemanuelol/rustplusplus 257edd6, with these differences:
  - **Servers are not re-keyed.** A pairing that carries only a relay id is matched to the existing server
    (by relay id, then by player token) and the relay id is added to it, so Smart Devices, alarms and their
    Home Assistant entities stay exactly where they are. Only a server never seen before is stored as
    `relay-<id>`.
  - **Expiry is handled, not silent.** The auth token lasts about 14 days. An expired token, or a relay
    answer of 401/403, stops the reconnect loop for that account instead of retrying forever, and the bot
    resumes by itself as soon as a new token is stored. Other failures are retried with a growing delay (up to
    5 minutes). A relay connection only counts as working once it has delivered data, so a relay that accepts
    the connection and then drops it backs off instead of looping at a fixed interval.
  - The credential owner gets a Discord DM about 3 days before expiry, when it expires or is rejected, and
    when a paired account has no token (once per token; a mention in the activity channel if DMs are closed).
  - Home Assistant gets a device per Steam account with `Token needs attention`, `Token expires` and
    `Token status` entities.
  - **Token entry:** `/credentials set_token`, the optional `rustplus_auth_token` on `/credentials add`, and
    a **Rust+ relay token** panel in the WebUI Settings (works through ingress). The token is write-only:
    it is never logged or returned by any API.
  - **Getting the token:** the Facepunch login link (`https://companion-rust.facepunch.com/login`) is in the
    WebUI panel, in `/credentials get_token` and in every expiry message. A per-account **userscript**
    (Tampermonkey/Violentmonkey, downloaded from the WebUI) saves the token automatically each time you log in
    there, so after the first setup only the login itself is left. It authenticates with a per-account key that
    can only store a token for that account. Untested against the live login page.
  - One transport layer (`RelayRustPlus`) under both the main and the Lite connections.

  After updating, add a Rust+ auth token and pair each server once in game. See "Rust+ Auth Token" in
  DOCS.md. The relay handshake follows upstream's implementation and is tested against a local fake relay;
  it has not been verified against the live Facepunch relay.

## v3.2.0 (2026-11-12)

### Added

- Smart Switches in `AUTO-DAY`, `AUTO-NIGHT` or `AUTO-NIGHT-ANY-ONLINE` mode now have a **day/night offset**
  (-120 to 120 minutes, 0 by default), so a switch can turn on or off a little before or after sunset and
  sunrise. Set it from the Edit button on the switch in Discord or in the WebUI. Existing switches keep an
  offset of 0 and behave exactly as before. The offset is in real minutes and approximate. See "Day/night
  offset" in DOCS.md. Closes the upstream request alexemanuelol/rustplusplus#316.

### Changed

- Dependency updates: discord.js 14.28.1, ws 8.22.1 and ESLint 10.14.0.

### Removed

- The Russian (`ru`) translation: the bot's language file, the WebUI's Russian language and its language
  picker entry, the Russian voice actors and the Russian settings logos. A guild, `RPP_LANGUAGE` or browser that
  still has Russian selected now falls back to English instead of failing to load. The translate commands
  can still translate into Russian.

## v3.1.0 (2026-11-02)

### Added

- Smart Alarms can play a siren in the Discord voice channel the bot is in (`/voice join`). It is a
  new setting, off by default, in the settings channel. The siren does not restart if several alarms
  trigger within 15 seconds.
- A Home Assistant blueprint, **Rust++ raid alert**, in `blueprints/automation/rustplusplus/`. It sends a
  critical phone notification, flashes lights red and turns on a siren when a Smart Alarm triggers. See
  "Raid Alerts (Blueprint)" in the README.

## v3.0.0 (2026-10-22)

A cleanup release. No configuration changes are needed to upgrade.

### Added

- Player tracking: without a `battlemetrics_api_key`, the tracker buttons, the BattleMetrics
  settings buttons, `/players` and the in-game `!player` / `!players` commands now reply with a
  notice explaining that an API key is needed and how to set it. Previously they did nothing or
  reported that the BattleMetrics instance could not be found. Deleting an existing tracker still
  works.

### Fixed

- `/despawn` showed the `/stack` command's description in Discord.
- The add-on log no longer shows discord.js's "The ready event has been renamed to clientReady"
  deprecation warning on startup. The bot now listens for `clientReady`, so it keeps working in
  discord.js v15. The minimum discord.js version is now 14.22.0, the first with that event (the
  lockfile already uses 14.27.0).
- Routine Discord rate-limit lines (`RATELIMITED: Timeout: 4354, Limit: 5, ...`) no longer flood
  the log, for example while the settings channel is set up for a new server. discord.js already
  waits and retries these by itself. They are still shown with `log_level: debug`, and global
  rate limits or waits over 30 seconds are always logged.
- Portuguese (`pt`) had no settings channel header images, so the general and notification
  settings headers failed to post. Languages without their own image now use the English one.

### Changed

- Build: moved off the deprecated `build.yaml` (Supervisor now logs "uses build.yaml which is
  deprecated" when building the add-on locally). The base image is now the multi-platform
  `ghcr.io/home-assistant/base:3.22`, the same Alpine release as before, and the image labels
  live in the `Dockerfile`.
- Dependencies: bumped `@formatjs/intl` from 4.1.18 to 6.1.4 (major update; every message in all
  12 languages formats identically to before) and `discord-api-types` to 0.38.57.
- CI: replaced the retired `home-assistant/builder` action with the new `build-image`,
  `prepare-multi-arch-matrix` and `publish-multi-arch-manifest` actions. Image names are
  unchanged (`ghcr.io/karliskocins/{arch}-addon-rustplusplus`), so existing installs update
  as before. A released version's image is no longer overwritten by later pushes to `main`, and
  a multi-arch `ghcr.io/karliskocins/addon-rustplusplus` image is published as well.

### Removed

- Unused `cors` dependency.
- Dead code in the WebUI, webserver and statistics modules: about 20 functions nothing called,
  the never-written command history methods, socket listeners for events the server never sends,
  unused CSS, imports and variables. The `command_history` table is kept so existing databases are
  untouched.
- Unused files: `src/statistics/index.js`, 7 unreferenced images, and the unused
  `RUSTPLUSPLUS_VERSION` build argument in `build.yaml`.

## v2.5.6 (2026-10-22)

### Changed

- Dependencies: bumped `axios` to 1.20.0, `compression` to 1.8.2, `discord-api-types` to 0.38.56,
  `express` to 5.3.0, `mqtt` to 5.16.1, `socket.io` to 4.8.4 and `ws` to 8.22.0 (minor and
  patch-level updates, no functional changes).
- CI: bumped `actions/setup-node` to 7.1.0.

## v2.5.5 (2026-10-22)

### Fixed

- Discord: when Discord refuses the gateway connection, the add-on now logs the reason and how to
  fix it. Previously the bot just stayed offline with nothing in the log, and the WebUI never
  started. Close code 4014 (missing privileged intent) and 4004 (invalid token) get specific
  instructions (#58).
- Discord: failed logins now log the error code and message instead of a bare `{}`.

### Changed

- Documentation: Discord setup now says to enable both **Server Members Intent** and
  **Message Content Intent**. Added troubleshooting for a bot that shows offline and a WebUI that
  fails to connect.

## v2.5.4 (2026-08-17)

### Changed

- Documentation: added a notice that Facepunch has removed event and vending machine data from the
  Rust+ API, so the related features no longer report data.
- Dependencies: bumped `ws` to 8.21.3 (patch-level update, no functional changes).

## v2.5.3 (2026-08-10)

### Changed

- Dependencies: bumped `better-sqlite3` to 13.0.3, `discord-api-types` to 0.38.53, and `ws` to
  8.21.2 (patch-level updates only, no functional changes).

## v2.5.2 (2026-08-03)

### Changed

- Security: inlined the BattleMetrics API host/protocol allowlist check into `Battlemetrics#request`
  so the guard sits next to the outgoing request it protects, addressing a CodeQL `js/request-forgery`
  alert flagged against the separate validation helper. No behavior change — the same host is still
  enforced and redirects remain refused.

## v2.5.1 (2026-08-03)

### Changed

- CI: added a build timeout and switched to a native ARM runner for `aarch64` builds; dropped Node 20
  from the test matrix (`better-sqlite3` 13 requires Node 22); pinned `home-assistant/builder` to a
  tag with a published builder image.
- Dependencies: bumped `@discordjs/rest`, `jimp` (with a migration to the v1 API), `translate` (now
  ESM-only, default export), `better-sqlite3`, `@formatjs/intl`, and other npm dependencies to their
  latest minor/patch versions; bumped `docker/login-action` to 4.6.0.

## v2.5.0 (2026-07-28)

### Fixed — Rust entities no longer show stale state in Home Assistant

Entities published over MQTT had no availability topic and the add-on registered no Last Will with
the broker. When the add-on was stopped, crashed, or lost its Rust+ connection, every Rust switch,
alarm, storage monitor and server sensor kept displaying its last known state forever. Automations
had no way to tell a genuinely-off switch from one whose state was hours out of date.

Availability is now tracked on two levels and every entity depends on both:

- `rustplus/bridge/availability` — the add-on itself. Published as `online` on connect, `offline` on
  a clean shutdown, and set to `offline` by the broker via Last Will if the add-on dies without one.
- `rustplus/<serverId>/availability` — the Rust+ connection to that specific server. Goes `offline`
  when the server disconnects and back to `online` when it reconnects.

Entities are published with `availability_mode: all`, so they show as **unavailable** in Home
Assistant whenever either level is down, and recover automatically.

### Added

- `SIGTERM`/`SIGINT` handling: stopping or restarting the add-on now announces `offline` and closes
  the MQTT connection cleanly, so Home Assistant reacts immediately instead of waiting for the
  broker's keepalive timeout to fire the Last Will.
- CI now runs the `node --test` suite on Node 20 and 22 for every pull request. Previously the
  tests only ran locally.
- Dependabot configuration for npm and GitHub Actions updates.

### Changed

- Removed two redundant keys from `config.yaml`: `startup` (it was set to the Supervisor default)
  and `webui` (Ingress already provides the **Open Web UI** entry point). No behaviour change —
  direct access on `webui_port` is unaffected, since `host_network` still exposes it.

### Tests

- 11 new tests covering the Last Will options, per-server availability publishing, the availability
  block on all six discovery configs, publish ordering, retained-topic cleanup and clean shutdown.

## v2.4.0 (2026-07-28)

### ⚠️ BattleMetrics now requires an API key

BattleMetrics closed their free API. Every endpoint the bot used — server details, player lists,
profiles and leaderboards — now answers `403 Access denied. A subscription is required to use the
API.` Player tracking, `/players` and the information-channel player list stopped working for
everyone.

This release adds a **battlemetrics_api_key** add-on option so a BattleMetrics subscription can be
used to restore those features.

**What you need to do:** if you want player tracking, subscribe to a BattleMetrics plan, generate a
token at [battlemetrics.com/developers/token](https://www.battlemetrics.com/developers/token), paste
it into the add-on configuration and restart. If you do not need player tracking, leave it empty —
everything else works unchanged.

### Added

- New `battlemetrics_api_key` add-on option (stored as a Home Assistant secret). When set, it is sent
  as a `Bearer` token on every BattleMetrics request, restoring player trackers, `/players`, the
  information-channel player list and the WebUI player panel.
- The key is read fresh on each request, so it takes effect as soon as the add-on restarts.
- The startup log now states whether player tracking is enabled or unavailable, instead of failing
  silently once requests start being denied.

### Fixed

- Fixed a crash on every polling cycle when the information-channel BattleMetrics player list was
  enabled and the API was unavailable: the message was built from a BattleMetrics instance whose
  fields were all `null`, throwing on `server_name.length`. The message is now removed instead.

### Security

- BattleMetrics requests remain pinned to `api.battlemetrics.com` with redirects refused, so the API
  token cannot be forwarded to another host.

## v2.2.0 (2026-07-28)

### Map

- Team members are no longer drawn as teardrop pins. Each player is now a compact disc outlined in their own color with their Steam avatar filling it — roughly a third of the footprint of the old pin, while the avatar itself is about twice as large and readable. The marker also sits centered on the player's actual position instead of hanging above it, so crowded areas and overlapping squadmates stay legible.
- The team leader keeps a badge (a green dot on the upper-right edge of the disc), and dead players keep the dimmed color and 💀 overlay.
- The minimap, which already used avatar discs, now shows the same leader badge so the two views match.

## v2.1.0 (2026-07-18)

### WebUI redesign — "Ops Console"

- Reworked the WebUI visual identity into a tactical operations console: a cooler gunmetal ground, the Rust-red brand pushed slightly warmer to oxide, and — importantly — semantic state colors (good / warning / critical) kept separate from the brand accent so status reads at a glance. The new palette flows through the whole UI (dashboard, map, modals, stats, shops) via the design-token layer.
- New **telemetry strip** above the map: glanceable readouts for server population (with a live sparkline), squad online/alive, in-game time (with a day/night arc), wipe age, and the latest event — all in monospace instrument-style numerals.
- Rebuilt the dashboard **Squad** panel as roster cards (avatar, status dot, leader/dead badges, grid coordinate) and the **Event Feed** with color-coded severity stripes so threats stand out from routine events.
- The telemetry strip hides automatically in fullscreen-map mode and until a server is selected.

## v2.0.1 (2026-07-18)

### Fixes

- Fixed the Stats page not opening: the server-selection code referenced `StatisticsManager` without importing it after the ES-module split, so the statistics manager was never created.
- Fixed map dragging only moving player icons: the drag handler did not mark the static map layer for redraw (previously masked by a redundant per-frame redraw that v2.0.0 removed).
- Fixed the Predictions modal rendering garbage "success/error" cards when the statistics PIN had not been verified yet: non-OK API responses are no longer rendered as event data, and a clear "PIN verification required" message is shown instead. The same response guard was added to achievements loading.

## v2.0.0 (2026-07-18)

### ⚠️ Upgrade notes — read before updating

- **The WebUI now requires a login on direct/public URLs.** Set `webui_password` in the add-on configuration, or use the auto-generated access token printed prominently in the add-on log on every start. When opened through the new Home Assistant ingress panel, no extra login is needed (HA's own authentication applies).
- **Player position history older than 14 days is now deleted** during hourly maintenance. Raise or change `positions_retention_days` in the add-on configuration if you want a longer replay window.

### Security

- Authentication (HMAC-signed session cookies) in front of every WebUI route, static asset, and the websocket. Previously all endpoints — including smart-switch control, tracker create/delete (Discord channels!), and statistics reset — were unauthenticated.
- The statistics PIN is now enforced server-side with signed per-guild access cookies; previously it was client-side only. `set-pin` can no longer overwrite an existing PIN.
- CORS fully closed (same-origin UI); cross-origin mutations rejected; login rate-limited with constant-time password comparison.

### Home Assistant integration

- **Ingress support**: the WebUI now appears in the HA sidebar behind HA's login. All frontend URLs are prefix-aware; direct port access keeps working.
- Supervisor **watchdog** via the new `/api/health` endpoint, and an "Open Web UI" button on the add-on page.

### Runtime & image

- Dropped `ts-node` from production: the app now runs under plain Node (`node index.js`). TypeScript tooling removed from dependencies.
- Multi-stage Docker build: compilers (`g++`, `python3`, `make`), `git` and `npm` no longer ship in the runtime image — significantly smaller and faster to pull.

### Performance

- Fixed a perpetual full-redraw loop in the map renderer (every frame re-dirtied all canvas layers). Idle CPU drops substantially; rendering also pauses while the tab is hidden.
- HTTP compression for all WebUI/API responses; server data cache no longer rebuilt per request; deaths queries filtered in SQL instead of JS; death heatmap prerendered off-screen; player trails pruned once per update.

### Frontend architecture

- The WebUI is now native ES modules: `app.js` (was 2,940 lines) and `statistics.js` (was 2,137) split into focused modules under `js/core/`, `js/map/`, `js/panels/`, `js/stats/` with a single module entry point.

### Features

- **Activity tab** in Statistics: 7×24 team-activity heatmap (4-week average, local timezone) and a per-hour player-count forecast for today with live overlay.
- **Map shop hover cards**: hovering a vending machine on the map shows its sell orders with item icons, prices, and stock — including out-of-stock strikethrough.

### Tests

- New `node --test` suite (18 tests) covering auth token signing/verification, scope isolation, SQL death filtering, retention cleanup, and the new activity/forecast aggregations. `npm test` runs it.

## v1.3.6 (2026-07-17)

### Features

- Added item icons throughout the WebUI shop views: the Shops Browser now shows an icon next to every product and its price currency, and Insta-Profit route cards show icons in the buy/sell trade lines, the total profit, and the leftover amount.
- Added a new `/api/items/icon/:itemId` endpoint that resolves the item's shortname from the bundled item database and proxies the icon from the rusthelp.com CDN with in-memory caching (only confirmed 404s are negative-cached, so transient network failures can be retried).

## v1.3.5 (2026-07-17)

### Fixes

- Fixed the Insta-Profit finder returning zero routes on real servers: Rust item ids are signed hashes and usually negative, but order normalization clamped them to 0 and the route guard then rejected every order. Ids are now kept as plain integers. Verified against live server data producing the same routes as the rustplus-desktop app.
- Removed a dead replay-mode block in the map monument renderer that referenced undefined variables and would throw a ReferenceError when replay mode rendered monuments.

### Chores

- Bumped addon/package version to 1.3.5.

## v1.3.4 (2026-07-07)

### Features

- Reworked the WebUI map with desktop-style markers: color-tinted teammate pins (gold crown for the team leader, dimmed with a skull when dead), shop/vending discs with a cart glyph, monument icon badges with rounded name labels, and event markers with a colored backing ring.

### Fixes

- Fixed the Insta-Profit finder hiding profitable reciprocal flips when a vending machine's current stock was below one full balanced trade cycle. Route detection now simulates trades within available stock, keeps the most profitable run, and shows any leftover middle item.

### Chores

- Bumped addon/package version to 1.3.4.

## v1.3.3 (2026-02-25)

### Fixes

- Updated WebUI live update handling to re-render Shops Browser and Insta-Profit views while their modals are open.
- Fixed Insta-Profit route identity to avoid coordinate-based machine collisions by using per-update machine indexing during route pairing/deduping.
- Fixed Insta-Profit stock undercounting when a vending machine contains duplicate matching orders by aggregating in-stock amounts per normalized order key.
- Bumped addon/package version to 1.3.3.

## v1.3.2 (2026-02-19)

### Hotfix

- Rolled back recently upgraded runtime dependency ranges to the known-working pre-1.3.0 compatibility set to address Home Assistant startup failures after Dependabot updates.
- Regenerated `package-lock.json` with the rollback.
- Bumped addon/package version to 1.3.2.

## v1.3.1 (2026-02-19)

### Fixes

- Updated slash command registration to Discord API v10 in `RegisterSlashCommands`.
- Removed startup hard-exit behavior on Discord error events and slash registration failures to prevent restart loops and surface real runtime errors in logs.
- Added global `uncaughtException` logging during startup/runtime to improve crash diagnostics.
- Bumped addon/package version to 1.3.1.

## v1.3.0 (2026-02-19)

### Security

- Hardened BattleMetrics outbound requests to only allow HTTPS calls to `api.battlemetrics.com` to mitigate SSRF risk.
- Added strict guild ID validation and safe path resolution for instance/credentials file reads and writes.
- Added per-IP + per-guild rate limiting for statistics PIN endpoints (`verify`, `set`, `update`).
- Added prototype-pollution guards for dynamic Web API object keys and tracker/server identifier validation.
- Added stricter tracker player ID validation before state mutations.
- Replaced ad-hoc markdown escaping with centralized Discord link-text escaping for BattleMetrics player names in embeds and command output.
- Strengthened RustLabs parser string handling (`%20` / `%` replacements) and HTML decode behavior for repeated replacements.
- Bumped addon/package version to 1.3.0.

## v1.2.29 (2026-02-19)

### Improvements

- Added a new `fertilizerScrapMaxStockSetting` notification toggle in Discord settings.
- Added edge-triggered notifications for Scrap-for-Fertilizer max stock at safe-zone NPC vending machines.
- Added observed-peak tracking for fertilizer->scrap stock (`amountInStock`) with automatic re-arming after stock drops.
- Added a dedicated event image asset for `fertilizerScrapMaxStockSetting` (`fertilizer_scrap_max_stock_logo.png`).
- Updated the fertilizer max-stock notification setting to use the dedicated image.
- Added instance migration logic to update existing guild notification settings to the new image automatically.
- Bumped addon/package version to 1.2.29.

## v1.2.28 (2026-02-18)

### WebUI

- Added `Undo` and `Erase all` buttons to map annotation controls.
- Added undo support to remove the most recently saved annotation path.
- Improved annotation clear/toggle behavior to redraw immediately after changes.
- Bumped addon/package version to 1.2.28.

## v1.2.27 (2026-02-17)

### Improvements

- Added a new Smart Switch auto mode: `AUTO-NIGHT-ANY-ONLINE`.
- This mode turns switches on only during night when at least one teammate is online.
- Switches now turn off automatically during daytime or when all teammates are offline in this mode.
- Added the new mode to Discord switch auto-setting select menus and labels.
- Added the new mode to WebUI switch auto-configuration options and translations.
- Bumped addon/package version to 1.2.27.

## v1.2.26 (2026-02-17)

### Maintenance

- Bumped addon/package version to 1.2.26.

## v1.2.25 (2026-02-17)

### Fixes

- Published Home Assistant MQTT discovery/state immediately when a smart device is paired (host and lite listeners).
- Fixed MQTT state publishing when Supervisor REST token is unavailable by allowing MQTT updates without REST events.
- Republished known server/device discovery on MQTT reconnect to recover cleanly after broker restarts.
- Removed retained MQTT discovery/state topics when devices or servers are deleted to prevent stale entities.
- Synced MQTT discovery updates when device names are edited from Discord modals or WebUI switch edit API.
- Bumped addon/package version to 1.2.25.

## v1.2.24 (2026-02-17)

### WebUI

- Fixed map annotation drawing by storing and rendering world points in a consistent format.
- Added backward-compatible annotation rendering support for previously saved `{ worldX, worldY }` points.
- Fixed annotation mode cursor handling to target the dynamic map canvas.
- Removed the WebUI distance measure tool (button, tooltip, handlers, and related styles).
- Bumped addon/package version to 1.2.24.

## v1.2.23 (2026-02-17)

### WebUI

- Changed team member online indicators in the WebUI to use each player's map color instead of fixed green.
- Updated player list modal online status dots to use each team member's mapped player color when available.
- Bumped addon/package version to 1.2.23.

## v1.2.22 (2026-02-17)

### Fixes

- Fixed Insta-Profit false-positive route pairs caused by invalid/missing item IDs.
- Added stricter reciprocal trade validation to reject malformed/self-referential pairs.
- Normalized per-cycle leg item labeling so both legs consistently show the same swapped pair context.
- Bumped addon/package version to 1.2.22.

## v1.2.21 (2026-02-17)

### WebUI

- Updated Insta-Profit route rendering to show per-cycle player actions with the same swapped middle item across both route legs.
- Added explicit cycle middle-amount consistency validation to reciprocal route matching.
- Added per-cycle route search matching for improved item/action discoverability.
- Added dedicated `#instaProfitSearch` styling and focus state in modal controls.
- Added translation keys for buy/sell action labels used in per-cycle route text.
- Bumped addon/package version to 1.2.21.

## v1.2.20 (2026-02-17)

### WebUI

- Moved Insta-Profit routes from the Shops Browser modal into a dedicated navbar page/modal (`Insta Profit`).
- Kept Shops Browser focused on shop listings and routed all profit discovery/search to the new page.
- Added/updated EN, ES, and RU translation keys for the new navbar/page labels.
- Bumped addon/package version to 1.2.20.

## v1.2.19 (2026-02-17)

### WebUI

- Added Insta-Profit routes to Shops Browser in the WebUI.
- Clicking a shop trade row now opens a detail panel in the same modal.
- Added strict reciprocal 2-shop arbitrage matching with blueprint-aware validation.
- Added profit math with normalized trade cycles, per-cycle gain, and stock-limited total gain.
- Added route sorting by highest net gain and side-by-side Buy From / Sell To route display.
- Added responsive styles for profit routes and mobile stacking behavior.
- Added new translation keys for profit labels and messages in EN, ES, and RU.
- Bumped addon/package version to 1.2.19.

## v1.2.18 (2026-02-17)

### Fixes

- Fixed vending modal instant-profit filtering to use the correct `showInstantProfitOnly` checkbox id.
- Removed duplicate instant-profit matcher logic and kept a single key-based matching path.
- Enforced in-stock-only instant-profit matching (`amountInStock > 0`) for key generation and shop filtering.
- Bumped addon/package version to 1.2.18.

## v1.2.17 (2026-02-17)

### Fixes

- Fixed intermittent live map player color assignment by reloading missing team colors after live team updates.
- Fixed live chat player names showing as unknown by accepting backend `player_name` / `steam_id` payload fields and resolving fallback names from current team data.
- Bumped addon/package version to 1.2.17.

## v1.2.16 (2026-02-17)

### Fixes

- Fixed Web UI player-click zoom/coordinate conversion to use `worldRect`-aligned mapping so selecting a player centers correctly on the map.
- Bumped addon/package version to 1.2.16.

## v1.2.15 (2026-02-17)

### Improvements

- Added a Web UI notification for newly earned player achievements. The notification appears in the Web UI notifications panel when a player earns an achievement.
- Added an "Achievements" toggle to Web UI notification settings so achievement notifications can be enabled or disabled.
- Bumped addon/package version to 1.2.15.

## v1.2.12 (2026-02-16)

### New Features

- **Event Prediction Engine** — Tracks in-game events (Cargo, Heli, Chinook, Oil Rigs, Deep Sea) and predicts when they'll next occur based on historical interval data. Live countdowns, progress bars, and confidence indicators in a dedicated modal.
- **Raid Planner Tool** — Client-side calculator for planning raids. Select target structures (walls, doors, TCs, etc.), adjust quantities, and see total explosive costs with cheapest-method recommendations.
- **Achievement / Badge System** — Computed achievements for each player based on playtime, session count, deaths, and chat activity. Displayed in the player details view with earned/locked states, progress bars, and icons.

### Backend

- Added `event_history` table to statistics database for persisting game events
- Added `recordEvent`, `getEventHistory`, `getEventPredictionData`, and `computeAchievements` methods to `StatisticsDatabase`
- Added pass-through methods in `StatisticsTracker` for event tracking and achievements
- Hooked `RustPlus.sendEvent()` to automatically persist all events to the database
- Added API routes: `/api/statistics/events/:guildId/predictions` and `/api/statistics/achievements/:guildId/:steamId`

### Frontend

- Added navigation buttons for Predictions and Raid Planner in header
- Added modal overlay system with backdrop blur and slide-in animations
- Integrated achievement display into player statistics detail view
- Added ~520 lines of CSS for predictions, raid planner, achievements, and modal components
