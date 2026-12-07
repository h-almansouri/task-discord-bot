# Setting the bot up in your Discord server

About ten minutes. You'll create a Discord application, invite it to your server, and run
it locally.

> **Never paste your bot token into a chat, an issue, or a commit — including to me.**
> It is a password for the bot account. If one leaks, regenerate it immediately in the
> Developer Portal; the old one stops working straight away. `.env` is gitignored, and
> `.gitignore` was committed before any token existed, so there is no window where it
> could be committed by accident.

---

## 1. Create the application

1. Go to <https://discord.com/developers/applications> and click **New Application**.
2. Name it whatever you want — this is the name users see. Accept the terms, **Create**.
3. On **General Information**, copy the **Application ID**. That's your
   `DISCORD_CLIENT_ID`.

## 2. Create the bot user and get a token

1. Open the **Bot** tab in the left sidebar.
2. Click **Reset Token**, confirm, then **Copy**. This is your `DISCORD_TOKEN`, and
   Discord will not show it again — if you lose it, reset it and use the new one.
3. Leave all three **Privileged Gateway Intents** switched **off**. This bot uses only
   slash commands and never reads message content, so it needs none of them. If a guide
   tells you to enable Message Content Intent, it is describing a different kind of bot.

## 3. Invite it to your server

1. Open **Installation** in the sidebar (older portals call this **OAuth2 → URL
   Generator**).
2. Under **Guild Install**, set scopes to **`bot`** and **`applications.commands`**.
   Without `applications.commands`, slash commands will not register.
3. Give it these permissions, and no more:

   | Permission | Why |
   |---|---|
   | View Channels | see the channel it posts in |
   | Send Messages | post the tracker message |
   | Embed Links | the tracker is an embed |
   | Read Message History | find its own message to edit in place |

4. Copy the generated URL, open it, pick your server, **Authorize**.

If you'd rather skip the generator, this is the same thing — replace `YOUR_CLIENT_ID`:

```
https://discord.com/api/oauth2/authorize?client_id=YOUR_CLIENT_ID&permissions=84992&scope=bot%20applications.commands
```

`84992` is exactly the four permissions above. It deliberately does **not** include
Administrator, and you should not grant it.

---

## 4. Run it

> **On Windows PowerShell**, `npm install` may fail with *"npm.ps1 cannot be loaded
> because running scripts is disabled on this system"*. That is PowerShell's execution
> policy blocking npm's `.ps1` wrapper — nothing to do with this project. Three ways
> past it, in order of least disruption:
>
> 1. **Call node directly** and skip npm — every command below has a plain-node form.
> 2. **Use `npm.cmd`** instead of `npm`, which avoids the `.ps1` wrapper entirely.
> 3. **Allow local scripts** for your user only:
>    `Set-ExecutionPolicy -Scope CurrentUser RemoteSigned`. This is a security setting —
>    `RemoteSigned` permits local scripts while still requiring downloaded ones to be
>    signed. Your call whether to change it.

```bash
npm install
```

Copy `.env.example` to `.env` and fill in the two values:

```
DISCORD_TOKEN=your-token-here
DISCORD_CLIENT_ID=your-application-id
```

Generate the rulebook — the list of every task each traveler can give. This reads a
community relay once and writes `data/rulebook.json`:

```bash
npm run rulebook
```

Register the slash commands with Discord. This covers every server the bot is in and any
it joins later, so it only needs running again when a command's shape changes:

```bash
npm run commands
```

Start the bot:

```bash
npm start
```

Each of those has a plain-node equivalent, useful if npm is blocked:

| npm | node |
|---|---|
| `npm run rulebook` | `node scripts/fetch-rulebook.mjs` |
| `npm run commands` | `node scripts/register-commands.mjs` |
| `npm start` | `node src/bot.mjs` |
| `npm test` | `node --test` |

You should see:

```
rulebook loaded: 321 tasks, 6 travelers (from bitjita, …)
logged in as YourBot#1234
serving 1 guild(s): Your Server
```

---

## 5. Using it

**The quick way is `/settings`.** It opens a panel only you can see, with everything the
bot can be told in one place: storage, travelers, targets, channels and the reminder. On a
new server it starts with a short list of what is still to set up. Click through that and
you are done — nothing else in this section is needed. [More on the panel
below](#the-settings-panel).

Everything the panel does can also be done with individual commands, which is what the
rest of this section describes. The two share the same code, so use whichever suits.

**The three-step setup**, in order:

```
/storage add name:Velcruza      pick which containers hold traveler supplies
/traveler add name:Alesi tier_min:1 tier_max:5    who to keep stocked
/setup channel channel:#supplies                  where the tracker lives
```

After `/setup channel` the tracker posts immediately and then updates itself every
20 seconds, editing in place rather than posting new messages. It only edits when the
numbers actually change, so a quiet claim costs nothing.

**Each traveler gets its own message.** They all share the default channel unless you give
one its own:

```
/setup channel channel:#alesi-supply traveler:Alesi
```

That way people can follow the travelers they care about and mute the rest.

| Command | What it does |
|---|---|
| `/settings` | the panel: all of the below, by clicking |
| `/ping` | confirms the bot is connected, shows heartbeat latency |
| `/traveler add name:… tier_min:… tier_max:…` | start tracking a traveler |
| `/traveler update name:… tier_min:… tier_max:…` | change its tiers, keeping everything else |
| `/traveler list` / `/traveler remove` | manage tracked travelers |
| `/traveler ignore traveler:… family:…` | stop watching one material family entirely |
| `/traveler unignore traveler:… family:…` | watch it again |
| `/storage add name:…` | pick which containers count as traveler supply |
| `/storage list` / `/storage remove number:1` | manage tracked storage |
| `/config turnins count:5 [traveler:…]` | how many turn-ins to keep stocked |
| `/config threshold material:… amount:…` | absolute target for one material |
| `/config thresholds-clear` | reset every per-material target at once |
| `/config variable amount:… [traveler:…]` | one target for all varying-quantity materials |
| `/config band tier_min:… tier_max:… turnins:… [traveler:…]` | turn-ins for a tier range |
| `/config bands-clear [traveler:…]` | remove tier bands |
| `/config reminder role:… [hours:…] [channel:…]` | ping that role before the weekly task reroll |
| `/config reminder-off` | stop the reroll ping |
| `/config show` | current settings |
| `/setup channel channel:#… [traveler:…]` | default channel, or one traveler's own |
| `/refresh` | redraw now instead of waiting |

`/traveler name:Alesi` should return five families — Plant Fiber, Grain, Vegetable,
Baitfish, Healing Potion — each spanning T1–T10. That is the grouping described in
DESIGN.md §8, running on real game data.

`/storage add name:Velcruza` fetches every container that character can reach — around
50, across personal slots, house chests, wagons and claim banks — and lets you choose.
Pick a group, tick the containers, then **Save**. Selections carry across groups and
pages, so you can take a few house chests and a claim bank in one go. Nothing is tracked
until you save, and re-running `/storage add` on the same source shows your current
picks ticked so you can edit rather than start over.

Only the person who ran the command sees the picker, and it expires after 14 minutes
(Discord invalidates the interaction after 15).

**Not interested in a whole material family?** `/traveler ignore traveler:Rumbagh
family:Experimental Compounds` drops all ten of its tiers at once, rather than setting
each to zero. Only that traveler is affected, and `/traveler list` shows what's ignored.
To hide a single tier instead, give it a threshold of zero:
`/config threshold material:Flawless Brick amount:0`.

Adding **Svim** or **Ramparte** will prompt you for extra numbers. Those two ask for some
materials at several different quantities — Salt anywhere from 10 to 55 — so "5 turn-ins"
has no single meaning and the bot asks for a plain stock target instead. Anything you
skip stays untracked and shows up in `/traveler list`; nothing is guessed. The other four
travelers add in one step.

To settle all of them at once instead of one by one:

```
/config variable amount:25
```

That covers every varying-quantity material — Ramparte's seven combat drops and Svim's
Salt — and clears the prompts. Narrow it per traveler with
`/config variable amount:5 traveler:Ramparte`, or override a single material with
`/config threshold`, which always wins.

**Want to start over on those per-material numbers?** `/config thresholds-clear` removes
every one of them in a single step — the ones from `/config threshold` and the ones typed
into the Svim and Ramparte prompts alike — and replies with the list it removed, in case
you want any back. Tier bands, turn-ins and the varying-quantity defaults are untouched
and take over again. Two things to expect: a tier you hid with a threshold of zero comes
back, and a varying-quantity material with no default goes back to waiting for a number
(the reply tells you which).

**Want a heads-up before tasks reroll?** Travelers swap their task lists once a week, and
the bot can ping a role ahead of it:

```
/config reminder role:@task-reminders hours:24
```

The ping lands in the tracker channel unless you pass `channel:`, fires once per
rotation (a restart won't re-ping), and reads the in-game reroll clock a few times a
day — so the moment it names is the real one, not a guess. One catch: **the role must be
mentionable** (Server Settings → Roles → "Allow anyone to @mention this role"), or the
bot needs the *Mention @everyone, @here and All Roles* permission — otherwise the message
posts but notifies nobody. The command warns you if that's the case.

### The settings panel

`/settings` opens the home screen. From there:

| Go to | To change |
|---|---|
| **Storage** | which containers count as stock — add a player or claim, change its containers, stop tracking it |
| **Defaults** | turn-ins, tier bands and the varying-quantity default that every traveler uses unless it has its own; reset every manual threshold |
| **Channel and reminder** | the default channel, and the reroll reminder's role, timing and channel |
| **a traveler** (the menu) | its tiers, its channel, its own turn-ins and bands, which families are watched, and its thresholds |
| **Add travelers** | track more of them — pick several at once |
| **Tiers for all** | which tiers every traveler watches, set in one go |

A few things worth knowing:

- **A band changes how much to keep, not which tiers are watched.** Setting a band for
  T1–T5 does not make T6 and up go away — those tiers just fall back to the plain turn-in
  count. To stop watching them, use **Tiers for all** on the first screen (or one
  traveler's own **Tiers**). A traveler added afterwards starts at the same range, when
  the others all agree on one.
- **A traveler's own turn-ins come before the default bands.** Anything set for one
  traveler is used before anything set for everyone, so a traveler showing "25 — its own"
  never reaches the default bands at all, even when 25 is also the default. The default
  bands screen names the travelers it is not reaching; blank **Turn-ins** on a traveler's
  page to put it back on the defaults.

- **A traveler's page says where each setting comes from** — "its own" or "the default".
  Leaving a field blank hands that setting back to the default, which the individual
  commands could never do.
- **Families watched is a tick-list.** Untick a family to stop watching all of its tiers;
  tick it to bring it back. One click instead of a `/traveler ignore` per family.
- **Thresholds are edited a family at a time.** Open a family and every tier is listed
  with its target and the rule that produced it — a band, a turn-in count, a manual
  number. *Edit T1–T5* opens a form with five numbers; a blank field means "work it out
  automatically", so blanking one is how a single manual threshold is removed.
- **Some items are shared.** Rumbagh and Svim both ask for Parchment, and Brico and Svim
  for Cloth Tarp and Timber. A manual threshold belongs to the item, so setting one under
  either traveler sets it for both; the family's page says so.
- **Moving the tracker needs Manage Server**, exactly as `/setup channel` does. Everything
  else on the panel is open to whoever can run `/settings`, like the commands it mirrors.
- **Adding storage opens the container picker in a message of its own**, underneath the
  panel. Finish there, then carry on in the panel.
- **The panel can be left open.** Every click redraws it from what is actually saved, so
  it cannot act on stale numbers, and it keeps nothing in the bot's memory, so a bot
  restart does not break one that is already open. If Discord itself is restarted the
  panel disappears — run `/settings` again.

---

## When something doesn't work

| Symptom | Cause |
|---|---|
| Commands don't appear | Run `npm run commands`, then restart Discord (Ctrl+R). It registers for every server at once, so a server added later needs nothing extra. Still missing in one server? Re-invite with the URL above; you do not need to kick the bot first. |
| Every command is listed twice | That server still holds its own copy from an older, single-server registration. `npm run commands` removes those. |
| `Unauthorized` / 401 | `DISCORD_TOKEN` is wrong or was reset. Copy it again from the Bot tab. |
| `No rulebook at …` | run `npm run rulebook` first. |
| `all relays failed` | both community relays were unreachable. They do have brief outages — wait a few minutes and retry. Nothing is wrong with your setup. |
| `no database called … — has the game renamed it?` | the relays are up, but the game's databases have new names. Waiting will not help: it needs a one-line change to `databaseName` in `src/relay/client.mjs`. Each relay's `/health` page lists the current names. See DESIGN.md §3. |
| Commands appear but nothing happens | the bot process isn't running. `npm start` must stay running; closing the terminal stops it. |

Run `npm test` any time to check the data-handling layer without touching Discord.

---

## Hosting it on Render

The bot needs to run continuously. Two things about Render decide the shape of this:

- **It must be a Background Worker, not a Web Service.** The bot holds an *outbound*
  connection to Discord and never receives inbound HTTP. A free web service spins down
  after 15 minutes without inbound traffic — and since nothing ever calls it, it would
  stay down.
- **Background workers have no free plan**, and neither do persistent disks. Expect about
  **$7/month** for the worker plus a few cents for a 1 GB disk.

The disk matters more than it sounds. Everything outside it is wiped on **every deploy and
restart**, so without one your per-guild settings — channels, travelers, storages,
thresholds — reset each time you push.

### Steps

1. **Push your code to GitHub** (already done if you're reading this from the repo).
2. On Render, **New → Blueprint**, point it at the repository. It picks up
   [`render.yaml`](render.yaml), which already declares the worker, the disk at `/data`,
   and `CONFIG_DIR=/data/config`.
3. Render will prompt for the two values marked `sync: false`. Enter
   `DISCORD_TOKEN` and `DISCORD_CLIENT_ID` **in the dashboard** — never in
   `render.yaml`, which is committed.
4. Deploy. The logs should show:
   ```
   rulebook loaded: 321 tasks, 6 travelers …
   logged in as YourBot#1234
   tracker polling every 20s
   ```
5. **Register the slash commands once, from your own machine:**
   ```bash
   node scripts/register-commands.mjs
   ```
   This only talks to Discord's API, so it doesn't need to run on the server. It covers
   every server at once; re-run it whenever a command's shape changes.

### Worth knowing

- **Run the bot in one place at a time.** Two instances on the same token both answer every
  interaction and both edit the tracker, which looks like the bot fighting itself. Stop
  your local `node src/bot.mjs` once Render is live.
- **The rulebook ships with the repo**, so the server never calls a relay at startup. After
  a game patch, run `npm run rulebook` locally, commit the result, and let it deploy.
- **A disk means no zero-downtime deploys** — Render stops the old instance before starting
  the new one. For this bot a few seconds' gap is invisible; the tracker just redraws.
- **Adding the bot to another server needs no extra step.** Commands are registered for
  every server at once, so they are there when it joins, and each server keeps its own
  settings.

### If you'd rather not pay

There's no free configuration of Render that works for this: the free tier lacks both the
worker type and the persistent disk. The realistic alternatives are another host with a
free always-on tier, a small VPS, or running it on a machine you leave on. `CONFIG_DIR`
makes any of those a one-line change.

---

## Hosting it yourself

Any machine that stays on will do — a small VPS, a free-tier cloud instance, a box in a
cupboard. It needs Node 20 or newer, a clone of the repository, and the `.env` from step
4. Start it with `node src/bot.mjs` under whatever keeps it running: a systemd service,
pm2, a tmux session.

The thing to know is that **nothing redeploys such a machine when the repository
changes.** Pushing to GitHub updates GitHub, not the bot; until the machine pulls and the
bot is restarted, it goes on running the code it was started with. A slash command
registered before that happens appears in Discord and answers *"The application did not
respond"*, because the bot that is running has never heard of it.

### Updating it

On the machine, in the bot's folder:

```bash
git pull
node -e "import('./src/commands/dispatch.mjs').then(() => console.log('new code loads'))"
```

then restart the bot however you normally do. The second line loads everything the bot
loads, without logging in, so a problem shows itself *before* the running bot is touched
rather than after. Then, from wherever your `.env` is, `node scripts/register-commands.mjs`
if a command was added or changed.

Dependencies rarely change. If a pull does touch `package-lock.json`, stop the bot, run
`npm ci --omit=dev`, and start it again — in that order, since `npm ci` rebuilds
`node_modules` underneath anything still running from it.

### Where the settings live

Per-server settings are plain files in `config/` on that machine (or wherever `CONFIG_DIR`
points), and nowhere else. The folder is gitignored, so a pull never touches it — and
nothing backs it up, either. Copy it somewhere now and then. Losing it loses every server's
storage picks, channels and thresholds, though nothing in the game.
