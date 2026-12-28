# Caravan

One room for the whole trip. Caravan gives every outing, from a two-hour dinner to a month on the road, a single shared space for the group chat, the money, the photo albums, the polls and the plan, so none of it ends up scattered across five apps.

<p>
  <img src="docs/screenshots/room.jpg" width="200" alt="The trip room, with expenses and a poll in the feed">
  <img src="docs/screenshots/money.jpg" width="200" alt="Money: what you owe and the payments that settle the trip">
  <img src="docs/screenshots/plan.jpg" width="200" alt="Plan: tasks with assignees, done stamps and the task log">
  <img src="docs/screenshots/people.jpg" width="200" alt="People: the trip code and a join request waiting for approval">
</p>

> **Status: early prototype.** It works end to end on a laptop and has been tried with sample data, not yet with real groups. See [Limits](#limits) before relying on it.

## What it does

| Area | What you get |
|---|---|
| **Trips** | A room per trip, with a short code like `COORG-J985` and an invite link |
| **Instant trips** | Leave the trip name blank and a room opens straight away, named after the moment. Use it alone, invite people later, and they see the whole history. Rename it and add dates whenever you like |
| **Joining** | People ask to join by code or link; a trip admin approves each one. Until then they see only the trip's name and dates |
| **Room** | Live group feed: messages, links, polls, trip trivia, and every expense as it is added |
| **Money** | Expenses with receipt photos, equal or exact splits, who owes whom, the fewest payments that settle everyone, and a record of payments made |
| **Photos** | Links to shared albums (Google Photos, iCloud, Drive and so on). Caravan stores the link, never the photos |
| **Plan** | Rides with seats and fuel split between that ride's passengers, an itinerary by day, and tasks you can assign, with a log of who assigned what to whom |
| **Admin** | Approve, decline or remove people, promote other admins, replace a leaked code, and wrap up the trip when it is over |
| **Home** | What you owe and get back across all your trips, your share so far and where most of it went, plus a card per trip showing its balance and anything waiting on you |
| **Settings** | Light, dark or follow-the-phone theme, your default name, and per-trip settings for the trip's name, dates and joining rules |

## Run it

You need [Node.js](https://nodejs.org) 22.5 or newer (the server uses Node's built-in SQLite).

```bash
git clone https://github.com/SAQLAINAP/caravan.git
cd caravan
npm install
npm start
```

The server prints two addresses: one for this computer and one that phones on the same Wi-Fi can open. Data is kept in a `data/` folder next to the code.

| Setting | Default | Meaning |
|---|---|---|
| `PORT` | `4747` | Port the server listens on |
| `CARAVAN_DATA` | `./data` | Where the database and receipt photos are stored |

## Android app

Signed APKs are on the [Releases page](https://github.com/SAQLAINAP/caravan/releases).

The app is a thin shell around a Caravan server. On first launch it asks for your server's address and remembers it. It is not useful without a running server, so for anyone outside your Wi-Fi the server has to be hosted somewhere public first.

APKs are built by GitHub Actions ([android.yml](.github/workflows/android.yml)) whenever a `v*` tag is pushed. To build your own fork you need two repository secrets: `CARAVAN_KEYSTORE_B64` (a base64-encoded PKCS12 keystore with the alias `caravan`) and `CARAVAN_KEYSTORE_PASSWORD`.

## How it is put together

```
caravan/
├── server/index.js      Express API, SQLite storage, live updates over server-sent events
├── web/                 The app itself: Preact + htm, no build step
│   ├── app.js
│   ├── styles.css
│   └── index.html
├── mobile/              Capacitor project for the Android shell
│   ├── www/             The "enter your server address" screen
│   └── android/         Generated Android project
├── docs/                Screenshots and release notes
└── .github/workflows/   APK build and release
```

- **One process, one file of data.** The server is a single Node process with a SQLite database. That is deliberate for a small-scale start; the storage layer is the piece to swap for Postgres when it needs to grow.
- **No build step for the web app.** `web/` is served as-is. Preact and htm come from one vendored module in `node_modules`.
- **Everything in a room is a document.** Messages, expenses, polls, tasks and rides share one table and one live-update channel; balances are worked out on the phone from the expense and payment documents.
- **The server is the referee.** It checks that every split adds up, that only approved members can read or write, and it writes the task log itself so the history cannot be edited from a phone.

## Limits

- **Identity is a name, not an account.** Approval keeps strangers out, but there is no sign-in yet. Someone who changes phones asks to join again and an admin matches them to their old spot.
- **Receipt photos are reachable by link.** Each one sits at a long random address that works for anyone who has it.
- **Single server.** Live updates are held in memory, so this runs as one instance.
- **Not yet tested on a real device.** The Android shell is built in CI and has not been through device testing.

## Roadmap

1. Hosting on Postgres so groups can use it from anywhere
2. Real sign-in (Google or email link)
3. Installable PWA with offline fonts
4. Push notifications in the Android app

## Design

Every trip is a boarding pass. The app is printed on ticket stock in navy ink with a single orange: perforated tear lines between sections, the trip code and dates stamped in monospace, and the "you owe" card cut like a ticket stub. Rows carry small inked stamps for their status (Open, Paid, Done, Waiting), and trip trivia sits slightly crooked, like a note pinned to the ticket. Type is the [IBM Plex](https://fonts.google.com/specimen/IBM+Plex+Sans) family.

## Licence

[MIT](LICENSE). Use it, change it, ship it; keep the copyright notice.
