# NorthGate Studios Staff Management

**Status:** Done

The HR bot is built and live (two-server split, HR panel, roster-writing HR commands, staff reports, termination letters); promotion requests and staff applications were talked about but are not built.

The staff management bot for NorthGate Studios. Handles hiring, promotions,
infractions, leave, the staff roster sheet, and staff reports. Built by Beanz,
with Brooks over Live Share.

It runs across two servers with different jobs:

| Server | What lives there |
| --- | --- |
| **Staff hub** (NorthGate Studios) | Staff Leadership role, promotion log, infraction log, locked HR report forum |
| **Main server** (NGC) | The staff report panel |

The bot is told which server is which with `/config server:hub` and
`/config server:main`. Hub settings are always read from the hub, whichever server
a command is run in, so leadership can promote and infract from either server and
everything still logs in the hub.

## Setup

1. `npm install`
2. Fill in `.env`:

   ```
   DISCORD_TOKEN=your_bot_token_here
   CLIENT_ID=your_application_id_here
   OWNER_ID_1=first_owner_id
   OWNER_ID_2=second_owner_id
   ```

   Optional: `ROSTER_SHEET_ID` (point at a test copy of the sheet),
   `GOOGLE_CREDENTIALS_FILE`, `STAFF_HANDBOOK_URL`, `HR_PANEL_INTERVAL`,
   `GIT_SYNC_INTERVAL`.
3. Turn on the **Server Members** and **Message Content** intents in the Discord
   Developer Portal, under Bot > Privileged Gateway Intents.
4. `node index.js`
5. Nothing to run: the slash commands register themselves in every server on each
   start, and in any new server the bot joins. They show up straight away.
6. **In the staff hub:** `/config server:hub`, plus `staff_leadership`,
   `promote_channel`, `infract_channel`, `report_forum` and `loa_channel` (a forum). They can
   all go in the same command.
7. **In the main server:** `/config server:main`, plus `report_channel`, `hr_role`
   and `log_channel`, then `/reportembed` to post the panel.
8. **In both:** `/config hr_panel_channel:#channel` for the auto-updating HR panel.
9. **In the server with the hiring tickets:** `/config ticket_bot:@TicketBot`.

A server only accepts its own settings. Trying to set a hub setting in the main
server is refused and says why, rather than being saved where nothing reads it.
For a single test server, run both `server:hub` and `server:main` in it.

Until both servers are marked, the bot keeps working the way it did before the
split, reading settings from whichever server a command runs in. That is what
lets an existing install update without its logs or reports stopping. The one
exception is `/fire`, which refuses to do anything until a hub is marked, because
removing people from the hub is part of what it does.

`npm run check` runs `tools/check.js` (the two-server behaviour, with fake Discord
objects) and `tools/check-hr.js` (every roster change, against a simulated sheet).
It needs no token and no network, and never touches `data/`.

## Commands

| Command | Who can run it | What it does |
| --- | --- | --- |
| `/hire` | HR | Adds them to the roster under a department as New Hire (Active two weeks later), gives the rank role, welcomes them with the staff handbook. In a hiring ticket, the person, nickname and Roblox ID come from the ticket bot's `bc!hire` |
| `/promote` | Staff Leadership | Sets their roster title (`sheet_rank`), takes away `previous_rank`, gives `new_rank`, logs it in the promotion log, DMs them |
| `/demote` | Staff Leadership | The same as `/promote`, logged in the infraction log instead |
| `/fire` | HR | Moves them out of one department to the same department on the Former Staff Roster, as Retired or Terminated. Removes them from the staff hub when it was their last department |
| `/suspend`, `/unsuspend` | HR | Sets their roster status to Suspended, or back to Active |
| `/loalog` | HR | Starts a Leave of Absence or Reduced Activity with an end date, or ends one early. They return to Active by themselves |
| `/infract` | HR | Logs an infraction, DMs them, and records it under Warnings or Infractions on the roster |
| `/addnote` | HR | Adds a dated, signed note to their roster Notes. Posts nothing anywhere else |
| `/setperformancerating`, `/setactivityrating` | HR | Sets a 0 to 5 star rating on the roster |
| `/reportembed` | Staff Leadership | Posts the staff report panel |
| `/hrpanel` | Administrators | Private snapshot of low performance and leave |
| `/config` | Bot owners only | Sets every role and channel the bot uses |
| `d!forcerestart ops` | Bot owners only | Restarts the bot straight away |
| `d!impersonate <user> <command>` | Bot owners only | Says whether that person could run one of this bot's commands, without running it. `d!impersonate list` lists them all |

## HR panel

Shows who is at or below 3 stars on **Performance** and who is on **Leave of
Absence, Reduced Activity or Administrative Leave**, read from the NGC Employee
Database Google Sheet.

- An **auto-updating panel** in each server, edited in place every 30 seconds
- **`/hrpanel`** gives an Administrator a private snapshot that does not update

Setup:

1. The sheet is shared, as **Editor**, with the Google service account whose
   key is used below. The panel only reads, but the HR commands below write to
   the same sheet.
2. Copy that service account's key file into the bot folder as
   **`credentials.json`**. On the Pi this is done by hand: the file is gitignored
   and must never go through GitHub.
3. `/config hr_panel_channel:#channel` in the staff hub, and again in the main
   server. Both must be staff-only channels. The bot refuses a channel @everyone
   can read, because the panel shows performance ratings.

The bot reads only four columns (nickname, Discord ID, Performance, Employment
Status), finds them by header name, and never requests Infractions or Notes.
Department header rows and blank rows are skipped. Someone listed in two
departments appears once, at their lowest rating. A rating of 0 shows as "not
rated yet". If a read fails, the panel keeps showing the last good data and says
so.

## Editing the roster

`/hire`, `/fire`, `/suspend`, `/unsuspend`, `/loalog`, `/infract`, `/addnote` and
the two rating commands change the Employee Database directly, so HR never has to
edit the sheet by hand. "HR" in the table above means the HR role in the main
server, Staff Leadership in the hub, or an Administrator.

The service account must be an **Editor** on the sheet. How the bot writes, and
why (see `handlers/rosterWriter.js`):

- It re-reads the roster before every change and finds people by Discord ID, never
  by a remembered row number
- One command is one all-or-nothing change, so a `/fire` can never leave someone on
  both rosters or on neither
- Commands wait their turn, so two HR members acting at once cannot overwrite each
  other
- Dropdown values are read from the sheet's own dropdown, because Google silently
  accepts a near miss like "Active" for "Active "
- Discord IDs are written as text, since a 19-digit number cannot be stored exactly

Someone listed in two departments has two rows. Statuses, notes, warnings and
infractions apply to both. Ratings and the roster title apply to one, so those
commands ask for the `department` when it is needed.

**Firing.** `/fire` always asks which department they are leaving, and moves only
that row. It lands under the same department on the Former Staff Roster, never
just in the first empty row. The Former roster has its own list of department
headers (it has Bot Development and Legal, and no Technology and Information Security or Sales), so when
the department is missing there the bot adds its header, in the same order as the
Official roster and formatted like the other headers. They are only removed from
the staff hub when that was their last department.

**Rank changes.** `/promote` and `/demote` take the role to take away
(`previous_rank`) and the role to give (`new_rank`). Both roles are checked before
anything changes. The new role is given before the old one is taken away, so a
failure halfway leaves them with both ranks, never with none.

**Leave that ends by itself.** `/loalog` takes the last day away (`2026-10-01`) or a
length (`7d`, `2w`). A check every minute puts them back to Active once it passes,
remembered in `data/leave.json` across restarts. It only undoes its own change: if
HR has set them to something else in the meantime, such as Suspended, it is left
alone and the leave log says so. The leave log is a forum: each leave gets its own
post, and a new end date, ending it early, or the bot ending it are all added inside
that same post.

**Termination letters.** A `/fire` with type Terminated also makes the Employment
Termination letter: HR's Canva design filled in with the person's roster name and
title, the reason, the date, whether they can appeal (`appealable`), any
`statement`, and typed signatures for whoever ran `/fire`, `authorized_by` and
`cosigned_by`, each with their roster title. It goes with their DM and onto the
infraction log post as a PDF. Retired gets none.

The design is a blank export at `assets/private/termination-template.png`. It is
NorthGate copyright and this repo is public, so it is gitignored and copied onto the
Pi by hand. Without it, `/fire` works exactly as before and says no letter was made.
To change the design, export the new blank from Canva at the same size (1366 x 3489)
and replace the file; if anything moved, nudge its numbers in `SPOTS` at the top of
`handlers/letters.js`. Fonts are DM Sans and Sacramento (`assets/fonts/`, SIL Open
Font License), the closest free match to the Canva ones.

**New Hires.** `/hire` puts someone on the roster as **New Hire**, not Active. Two
weeks later a check (every hour) sets them to Active, remembered in
`data/newhires.json` across restarts. Like leave, it only undoes its own change:
only rows that still say New Hire are changed, so if HR has already set them to
anything else, that stands. The status dropdown on the roster must include a
"New Hire" option, or `/hire` refuses with a layout error.

**Hiring from a ticket.** When a hiring ticket opens, the ticket bot sends
`bc!hire <ticket channel ID> <Discord ID> <nickname> <Roblox ID>` in the bot
communication channel, #the-techie-cave ("bc" is bot communication). The nickname can
have spaces. This bot reacts with a check mark and remembers the details for that
ticket channel. The old form, `bc!hire <Discord ID> <nickname> <Roblox ID>` sent
inside the ticket itself, still works and is saved for the channel it was sent in. When the ticket is done, HR runs `/hire` in the same
channel with only `department`, `sheet_rank` and `rank`, and the rest is filled in.
Typed `user`, `nickname` or `roblox_id` still win, and details sent about one person
are never used for another.

- In a developer test ticket marked `test:1` in its topic, `/hire` requires
  confirmation before changing the official spreadsheet or assigning roles.
  Earlier test tickets are identified by their ticket-bot message; if their
  status cannot be checked, confirmation is required as a precaution.
  Cancelling or letting the confirmation expire changes nothing.
- Only the bot set with `/config ticket_bot` is listened to. The same message from a
  person or any other bot is ignored. A broken `bc!hire` from the ticket bot gets a
  reply saying what was wrong
- Both bots need to see #the-techie-cave: the ticket bot posts there and this bot
  reads it. A new-form line naming a channel this bot cannot see, or one in another
  server, is refused with a reply and nothing is saved
- Details are kept in `data/pendinghires.json` only until `/hire` uses them, the
  ticket channel is deleted, or 30 days pass

**Command log.** Every command used in the hub or the main server is posted to the
main server's `log_channel`: the command, who ran it, where, and when. Never what
was typed into it.

**Testing against a copy.** Set `ROSTER_SHEET_ID` in `.env` to a copy of the sheet
(shared with the service account as Editor) and restart. Remove it to go back to
the real one.

## How staff reports work

1. Someone presses the button on the panel in the main server.
2. A form asks who they are reporting and what happened.
3. The bot opens a post in the locked HR forum in the staff hub.
4. The reporter's name is on the post. Reports are **not anonymous**, so HR can
   follow up with them.

The forum is locked with Discord channel permissions, not by the bot. Give the HR
role View Channel and take it away from everyone else.

## Vault mode (following NorthCore OS)

NorthCore OS can move NorthGate Studios to its backup server, the Vault, when Main is taken over (`d!launch`). This bot follows it, so a takeover of Main cannot reach HR.

NorthCore posts `bc!vault <main|test|launch> <Main ID> <Vault ID> <time>` in #bc-comms in Beanz can o' beanz Bot Home on every switch and every time it starts. Only NorthCore OS (`NORTHCORE_BOT_ID`, default `1536279872127762492`) is listened to, and only in that channel (`BC_CHANNEL_ID`, default `1576318168413114418`). A line older than the last one applied is ignored. The state is kept in `data/vault-state.json` (gitignored), so a restart remembers it.

| Mode | What this bot does |
| --- | --- |
| `main` | Normal. |
| `test` (`d!launch test`) | Nothing changes. Practice runs never block anyone. |
| `launch` (`d!launch`) | The Vault becomes the main server for every main-server setting (HR role, log channel, report panel channel, ticket bot). Every command, button and prefix command from the original Main gets the "security protocol is active" notice. Nothing in the original Main is trusted: not its Administrators and not its HR role, even for commands run in the staff hub. The HR panel stops updating there. `/config server:main` is refused until NorthCore lands. |

When NorthCore lands (`bc!vault main`), everything goes back to how it was. Nothing in `data/settings.json` is changed by a switch.

`bc!hire` now also arrives in #bc-comms. There it must name the ticket, and the ticket must be in the main server as things stand (the Vault while launched).

### One-time setup, before an emergency

1. Invite NorthOperations OS to the Vault server with the same permissions it has in Main: View Channels, Send Messages, Embed Links, Read Message History, Manage Roles, Manage Nicknames.
2. In the Vault, drag the NorthOperations OS role above every rank role it gives out with `/hire`, `/promote` and `/demote`.
3. Run `/config` in the Vault as a bot owner: `hr_role`, `log_channel`, `report_channel` (and `hr_panel_channel` if wanted). The Vault (`VAULT_GUILD_ID`, default `1573642456900309053`) accepts these without being marked as the main server; they are only used while NorthCore runs from the Vault.
4. Run `/reportembed` in the Vault's report channel so members there have the staff report button.

Until the Vault is set up, HR commands during a launch say so plainly, and only Staff Leadership in the staff hub can use them. The bot never falls back to the compromised Main.

## Files

| File | What it does |
| --- | --- |
| `index.js` | Starts the bot, loads commands, routes interactions, registers the slash commands, handles `d!impersonate` |
| `config.js` | Reads the secrets out of `.env` and checks they are filled in |
| `git-sync.js` | On the Pi, watches GitHub and pulls new commits by itself |
| `handlers/settings.js` | Per-server settings saved to `data/settings.json` |
| `handlers/permissions.js` | Owner and staff leadership checks |
| `handlers/embeds.js` | Shared colour palette and embed templates |
| `handlers/forms.js` | The modal (pop-up form) definitions |
| `handlers/interactions.js` | Button clicks and form submits |
| `handlers/sheets.js` | Signs in to Google as the service account and reads the four roster columns |
| `handlers/roster.js` | Turns those columns into the low performance and leave lists |
| `handlers/hrpanel.js` | Builds the HR panel embed and keeps the panels updated |
| `handlers/rosterWriter.js` | Every change the bot makes to the Employee Database |
| `handlers/leave.js` | Leave end dates, and returning people to Active when they pass |
| `handlers/newhires.js` | The two week New Hire period, and setting people to Active when it ends |
| `handlers/letters.js` | Fills in the Employment Termination letter PDF for `/fire` |
| `handlers/departments.js` | Maps department names in Discord to the roster's section headers |
| `handlers/hrcommand.js` | The HR permission check and plain-English roster errors |
| `handlers/hrnotices.js` | The welcome message and staff action embeds |
| `handlers/commandlog.js` | The "Command Used" log |
| `handlers/botcomms.js` | `bc!` messages from other bots, and the ticket details `/hire` uses |
| `handlers/rankcommand.js` | `/promote` and `/demote`, built from one definition |
| `handlers/ratingcommand.js` | `/setperformancerating` and `/setactivityrating`, built from one definition |
| `tools/check-hr.js` | Tests every roster write against a simulated sheet |
| `commands/` | One file per slash command |

## Notes

- `.env` and `data/` are gitignored. Nothing with a token or a live setting goes
  to GitHub.
- The bot's role must sit ABOVE any rank role it gives or takes away, or `/hire`,
  `/promote` and `/demote` refuse to run.
- Filenames are lowercase. The Pi runs Linux and is case-sensitive about them,
  even though Windows is not.

## How it runs

- On the Raspberry Pi under PM2 as `ngc-staff` (folder `~/northgate-staff`).
- `git-sync.js` watches GitHub and pulls new commits by itself, so every push
  restarts the live bot. Run `npm run check` after pulling someone else's commit.
- `credentials.json` and `assets/private/termination-template.png` are copied
  onto the Pi by hand, never through git.
- Warnings and errors still print in the terminal, and are also copied to
  #bot-outputs in Beanz can o' beanz Bot Home every 5 seconds
  (`handlers/botoutput.js`). Repeated lines are grouped, tokens and keys are
  replaced with `<REDACTED>`, long output is sent as a `.txt` file, and at most
  10 messages go out a minute. Set `BOT_OUTPUT_CHANNEL_ID` in `.env` to use
  another channel, or leave it empty (`BOT_OUTPUT_CHANNEL_ID=`) to turn it off.
- Optional: put a channel webhook URL in `.env` as `BOT_OUTPUT_WEBHOOK_URL` and
  output goes through the webhook instead, so it still gets out before the bot
  has logged in and while it is crashing. The webhook URL is a secret: it goes in
  `.env` only, never in `config.js`, a commit or a Discord message.

## Status

Live in the staff hub and the main server. Everything in the command table works.
Not built: promotion requests and staff applications.
